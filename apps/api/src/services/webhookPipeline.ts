import type { Context } from 'hono';
import type {
  ChannelLoginType,
  ChannelType,
  NormalizedInboundEvent,
  NormalizedStatusEvent
} from '@omniflow/shared';
import type { Env } from '../types/env.ts';
import {
  computeKeyedLookupHash,
  decryptAesGcm,
  encryptAesGcm,
  isValidEncryptionKey,
  isValidLookupHashSecret,
  timingSafeStringEqual,
  verifyMetaHmac
} from './crypto.ts';
import { resolveWebhookSecrets } from './credentials.ts';
import { maskPhoneNumber } from './masking.ts';
import { evaluateAutomation } from './automation.ts';
import { getChannelAdapter } from '../adapters/registry.ts';

const STATUS_RANKS: Record<string, number> = {
  pending: 1,
  simulated: 1,
  sent: 2,
  delivered: 3,
  read: 4,
  failed: 5
};

function maskSenderId(channelType: ChannelType, raw: string): string {
  if (channelType === 'whatsapp') {
    return maskPhoneNumber(raw);
  }
  if (!raw || raw.length < 8) return '****';
  return `${raw.slice(0, 2)}****${raw.slice(-2)}`;
}

type QueuedInboundItem = {
  kind: 'message';
  tenantId: string;
  channelId: string;
  event: NormalizedInboundEvent;
};

type QueuedStatusItem = {
  kind: 'status';
  tenantId: string;
  channelId: string;
  event: NormalizedStatusEvent;
};

export type QueuedWebhookItem = QueuedInboundItem | QueuedStatusItem;

/**
 * Shared Meta GET webhook challenge verification handler.
 */
export async function handleWebhookVerify(c: Context<{ Bindings: Env }>): Promise<Response> {
  const query = c.req.query();
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];

  let expectedToken: string | null = null;
  try {
    const secrets = await resolveWebhookSecrets(c.env.DB, c.env);
    expectedToken = secrets.verifyToken;
  } catch {
    return c.text('Server misconfiguration', 500);
  }

  if (mode === 'subscribe' && token && expectedToken && timingSafeStringEqual(token, expectedToken)) {
    return c.text(challenge || '', 200);
  }

  return c.text('Forbidden: Invalid verify token or mode', 403);
}

/**
 * Shared Meta POST webhook ingestion handler for WhatsApp, Instagram, and Messenger.
 * 1. Fails closed on missing/invalid cryptographic secrets.
 * 2. Verifies X-Hub-Signature-256 over raw ArrayBuffer BEFORE JSON parsing.
 * 3. Parses via ChannelAdapter (parseWebhook + parseStatusEvents).
 * 4. Persists durable webhook_events rows (skipping unknown channels and batch duplicates).
 * 5. Responds 200 EVENT_RECEIVED immediately and processes asynchronously via waitUntil.
 */
export async function handleWebhookPost(
  c: Context<{ Bindings: Env }>,
  channelType: ChannelType
): Promise<Response> {
  const db = c.env.DB;
  const adapter = getChannelAdapter(channelType);

  if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY) || !isValidLookupHashSecret(c.env.LOOKUP_HASH_SECRET)) {
    console.error(`[${channelType} Webhook] Invalid or missing ENCRYPTION_KEY or LOOKUP_HASH_SECRET.`);
    return c.json({ error: 'Server misconfiguration: invalid or missing cryptographic secrets' }, 500);
  }

  let appSecret: string | null = null;
  try {
    const secrets = await resolveWebhookSecrets(db, c.env);
    appSecret = secrets.appSecret;
  } catch (err) {
    console.error(`[${channelType} Webhook] Failed to load app secret:`, err instanceof Error ? err.message : err);
    return c.json({ error: 'Server misconfiguration' }, 500);
  }

  if (!appSecret) {
    console.error(`[${channelType} Webhook] Meta App Secret is not configured in D1 or Worker secrets.`);
    return c.json({ error: 'Server misconfiguration' }, 500);
  }

  // 1. Raw-body HMAC verification BEFORE JSON parsing
  const rawBody = await c.req.raw.arrayBuffer();
  const signatureHeader = c.req.header('X-Hub-Signature-256');
  const isValid = await verifyMetaHmac(rawBody, signatureHeader, appSecret);
  if (!isValid) {
    return c.json({ error: 'Invalid HMAC signature' }, 401);
  }

  // 2. Parse JSON safely
  let payload: unknown;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody));
  } catch {
    return c.json({ error: 'Malformed JSON payload' }, 400);
  }

  // 3. Normalize inbound messages & status events via ChannelAdapter
  const inboundEvents = adapter.parseWebhook(payload);
  const statusEvents = adapter.parseStatusEvents ? adapter.parseStatusEvents(payload) : [];

  if (inboundEvents.length === 0 && statusEvents.length === 0) {
    return c.text('EVENT_RECEIVED', 200);
  }

  // PII Guard: mask any run of 6+ digits across raw preview
  const rawPreview = JSON.stringify(payload)
    .replace(/\d{6,}/g, (d) => d.slice(0, 2) + '****' + d.slice(-2))
    .slice(0, 500);

  const itemsToDispatch: QueuedWebhookItem[] = [];

  const candidateItems: Array<
    | { kind: 'message'; accountId: string; dedupeKey: string; summaryJson: string; event: NormalizedInboundEvent }
    | { kind: 'status'; accountId: string; dedupeKey: string; summaryJson: string; event: NormalizedStatusEvent }
  > = [
    ...inboundEvents.map((ev) => ({
      kind: 'message' as const,
      accountId: ev.channelAccountId,
      dedupeKey: ev.dedupeKey,
      summaryJson: JSON.stringify(ev.rawSummary),
      event: ev
    })),
    ...statusEvents.map((st) => ({
      kind: 'status' as const,
      accountId: st.channelAccountId,
      dedupeKey: st.dedupeKey,
      summaryJson: JSON.stringify(st.rawSummary),
      event: st
    }))
  ];

  // 4. Durable Ingestion into webhook_events before returning 200
  for (const item of candidateItems) {
    const channel = await db
      .prepare('SELECT id, tenant_id FROM channel_connections WHERE channel_type = ? AND account_id = ? LIMIT 1')
      .bind(channelType, item.accountId)
      .first<{ id: string; tenant_id: string }>();

    if (!channel) {
      console.warn(`[${channelType} Ingestion] Unregistered account_id: ${item.accountId}. Safely ignoring.`);
      continue;
    }

    const eventId = `wh_${crypto.randomUUID()}`;
    const eventType = item.kind === 'message' ? 'message' : 'message_status';

    try {
      await db
        .prepare(
          `INSERT INTO webhook_events (
             id, tenant_id, channel_connection_id, channel_type, event_type, dedupe_key,
             payload_summary_json, raw_payload_preview, processing_status, retention_expires_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'received', strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+14 days'))`
        )
        .bind(
          eventId,
          channel.tenant_id,
          channel.id,
          channelType,
          eventType,
          item.dedupeKey,
          item.summaryJson,
          rawPreview
        )
        .run();

      if (item.kind === 'message') {
        itemsToDispatch.push({
          kind: 'message',
          tenantId: channel.tenant_id,
          channelId: channel.id,
          event: { ...item.event, tenantId: channel.tenant_id }
        });
      } else {
        itemsToDispatch.push({
          kind: 'status',
          tenantId: channel.tenant_id,
          channelId: channel.id,
          event: item.event
        });
      }
    } catch (err: unknown) {
      const errStr = err instanceof Error ? err.message : String(err);
      if (errStr.includes('UNIQUE constraint failed')) {
        console.info(`[${channelType} Ingestion] Duplicate event received (${item.dedupeKey}). Safely skipping.`);
        continue;
      }
      console.error(`[${channelType} Ingestion Error] D1 insert failed:`, errStr);
      return c.text('Internal Server Error', 500);
    }
  }

  // 5. Immediate 200 Acknowledgement & Async Background Dispatch
  if (itemsToDispatch.length > 0) {
    let hasWaitUntil = false;
    try {
      const ctx = c.executionCtx;
      if (ctx && typeof ctx.waitUntil === 'function') {
        hasWaitUntil = true;
        ctx.waitUntil(processWebhookItems(c.env, channelType, itemsToDispatch));
      }
    } catch {
      hasWaitUntil = false;
    }

    if (!hasWaitUntil) {
      await processWebhookItems(c.env, channelType, itemsToDispatch);
    }
  }

  return c.text('EVENT_RECEIVED', 200);
}

/**
 * Shared async background processing pipeline for all channels.
 */
export async function processWebhookItems(
  env: Env,
  channelType: ChannelType,
  items: QueuedWebhookItem[]
): Promise<void> {
  const db = env.DB;
  const adapter = getChannelAdapter(channelType);

  for (const item of items) {
    const dedupeKey = item.event.dedupeKey;
    const tenantId = item.tenantId;

    try {
      const channel = await db
        .prepare(
          `SELECT id, tenant_id, account_id, encrypted_access_token, status, login_type, page_id
           FROM channel_connections
           WHERE id = ? AND tenant_id = ?
           LIMIT 1`
        )
        .bind(item.channelId, tenantId)
        .first<{
          id: string;
          tenant_id: string;
          account_id: string;
          encrypted_access_token: string;
          status: string;
          login_type: ChannelLoginType;
          page_id: string | null;
        }>();

      if (!channel || channel.status !== 'active') {
        await db
          .prepare(
            "UPDATE webhook_events SET processing_status = 'ignored', error_details = 'Channel inactive or not found' WHERE tenant_id = ? AND channel_type = ? AND dedupe_key = ?"
          )
          .bind(tenantId, channelType, dedupeKey)
          .run();
        continue;
      }

      await db
        .prepare(
          "UPDATE channel_connections SET webhook_last_received_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND tenant_id = ?"
        )
        .bind(channel.id, tenantId)
        .run();

      // Status Update Handling (with debounced writes & monotonic status progression)
      if (item.kind === 'status') {
        await applyStatusUpdate(db, env, tenantId, channel.id, item.event, adapter);
        await db
          .prepare(
            "UPDATE webhook_events SET processing_status = 'processed' WHERE tenant_id = ? AND channel_type = ? AND dedupe_key = ?"
          )
          .bind(tenantId, channelType, dedupeKey)
          .run();
        continue;
      }

      // Inbound Message Handling
      const ev = item.event;
      const lookupSecret = env.LOOKUP_HASH_SECRET;
      const encryptionKey = env.ENCRYPTION_KEY;
      if (!lookupSecret || !encryptionKey) {
        throw new Error('Required cryptographic secrets are missing.');
      }

      const lookupHash = await computeKeyedLookupHash(ev.senderRawId, lookupSecret);
      const encryptedSenderId = await encryptAesGcm(ev.senderRawId, encryptionKey);
      const maskedSender = maskSenderId(channelType, ev.senderRawId);

      // Contact upsert
      const contact = await db
        .prepare('SELECT id, display_name FROM contacts WHERE tenant_id = ? AND lookup_hash = ? LIMIT 1')
        .bind(tenantId, lookupHash)
        .first<{ id: string; display_name: string | null }>();

      const contactId = contact?.id || `cnt_${crypto.randomUUID()}`;
      if (!contact) {
        await db
          .prepare(
            `INSERT INTO contacts (
               id, tenant_id, channel_type, encrypted_platform_sender_id,
               lookup_hash, phone_number_masked, display_name
             ) VALUES (?, ?, ?, ?, ?, ?, ?)`
          )
          .bind(contactId, tenantId, channelType, encryptedSenderId, lookupHash, maskedSender, ev.senderDisplayName || null)
          .run();
      } else if (ev.senderDisplayName && ev.senderDisplayName !== contact.display_name) {
        await db
          .prepare("UPDATE contacts SET display_name = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND tenant_id = ?")
          .bind(ev.senderDisplayName, contactId, tenantId)
          .run();
      }

      // Conversation upsert
      let conversation = await db
        .prepare(
          'SELECT id, handover_state, last_customer_message_at FROM conversations WHERE tenant_id = ? AND channel_connection_id = ? AND contact_id = ? LIMIT 1'
        )
        .bind(tenantId, channel.id, contactId)
        .first<{ id: string; handover_state: string; last_customer_message_at: string | null }>();

      const conversationId = conversation?.id || `conv_${crypto.randomUUID()}`;
      const nowUtc = new Date().toISOString();
      const bodyText = ev.body || '';

      if (!conversation) {
        await db
          .prepare(
            `INSERT INTO conversations (
               id, tenant_id, channel_connection_id, contact_id,
               handover_state, last_customer_message_at, last_message_preview, unread_count
             ) VALUES (?, ?, ?, ?, 'bot', ?, ?, 1)`
          )
          .bind(conversationId, tenantId, channel.id, contactId, nowUtc, bodyText.slice(0, 100))
          .run();
        conversation = { id: conversationId, handover_state: 'bot', last_customer_message_at: nowUtc };
      } else {
        await db
          .prepare(
            `UPDATE conversations
             SET last_customer_message_at = ?,
                 last_message_preview = ?,
                 unread_count = unread_count + 1,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(nowUtc, bodyText.slice(0, 100), conversationId, tenantId)
          .run();
      }

      // Inbound message insert
      const inboundMsgId = `msg_in_${crypto.randomUUID()}`;
      await db
        .prepare(
          `INSERT INTO messages (
             id, tenant_id, conversation_id, channel_connection_id,
             direction, sender_type, message_type, provider_message_id,
             body, delivery_status
           ) VALUES (?, ?, ?, ?, 'inbound', 'customer', ?, ?, ?, 'delivered')`
        )
        .bind(inboundMsgId, tenantId, conversationId, channel.id, ev.messageType, ev.providerEventId, bodyText)
        .run();

      // Tenant settings
      const settings = await db
        .prepare(
          'SELECT automation_mode, dry_run, allowlist_json, default_language, handover_timeout_minutes, business_hours_json FROM tenant_settings WHERE tenant_id = ? LIMIT 1'
        )
        .bind(tenantId)
        .first<{
          automation_mode: 'off' | 'test' | 'live';
          dry_run: number;
          allowlist_json: string;
          default_language: string;
          handover_timeout_minutes: number | null;
          business_hours_json: string | null;
        }>();

      const isDryRun = settings ? settings.dry_run === 1 : true;

      // Automation Engine Evaluation
      let decision: { shouldReply: boolean; ruleId?: string; ruleName?: string; replyText?: string; reason?: string } = {
        shouldReply: false,
        reason: 'Non-text message'
      };

      if ((ev.messageType === 'text' || ev.messageType === 'interactive') && bodyText.trim().length > 0) {
        decision = await evaluateAutomation({
          db,
          tenantId,
          conversation,
          settings,
          inboundMsgId,
          normalizedFrom: ev.senderRawId,
          bodyText,
          messageDate: new Date(),
          channelType
        });
      }

      if (!decision.shouldReply && decision.reason) {
        console.info(`[${channelType} Auto-Reply Skipped for ${ev.providerEventId}]: ${decision.reason}`);
      }

      // Outbound auto-reply via ChannelAdapter (with fresh handover race check)
      if (decision.shouldReply && decision.replyText) {
        const latestConv = await db
          .prepare('SELECT handover_state FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1')
          .bind(conversationId, tenantId)
          .first<{ handover_state: string }>();

        if (
          latestConv &&
          latestConv.handover_state !== 'bot' &&
          latestConv.handover_state !== conversation.handover_state
        ) {
          console.info(
            `[${channelType} Auto-Reply Aborted for ${ev.providerEventId}]: Staff handover changed to ${latestConv.handover_state} in flight`
          );
        } else {
          const outboundMsgId = `msg_out_${crypto.randomUUID()}`;

          if (isDryRun) {
            try {
              await db
                .prepare(
                  `INSERT INTO messages (
                     id, tenant_id, conversation_id, channel_connection_id,
                     direction, sender_type, message_type, provider_message_id,
                     body, delivery_status, in_reply_to_message_id, is_simulated
                   ) VALUES (?, ?, ?, ?, 'outbound', 'bot', 'text', NULL, ?, 'simulated', ?, 1)`
                )
                .bind(
                  outboundMsgId,
                  tenantId,
                  conversationId,
                  channel.id,
                  `[SIMULATED AUTO-REPLY] ${decision.replyText}`,
                  inboundMsgId
                )
                .run();
            } catch (simErr: unknown) {
              const simMsg = simErr instanceof Error ? simErr.message : String(simErr);
              if (simMsg.includes('UNIQUE') || simMsg.includes('constraint')) {
                console.warn(`[${channelType} Auto-Reply] Inbound message ${inboundMsgId} already replied. Skipping.`);
              } else {
                throw simErr;
              }
            }
          } else {
            let insertSuccess = false;
            try {
              await db
                .prepare(
                  `INSERT INTO messages (
                     id, tenant_id, conversation_id, channel_connection_id,
                     direction, sender_type, message_type, provider_message_id,
                     body, delivery_status, in_reply_to_message_id, is_simulated
                   ) VALUES (?, ?, ?, ?, 'outbound', 'bot', 'text', NULL, ?, 'pending', ?, 0)`
                )
                .bind(outboundMsgId, tenantId, conversationId, channel.id, decision.replyText, inboundMsgId)
                .run();
              insertSuccess = true;
            } catch (insertErr: unknown) {
              const insertMsg = insertErr instanceof Error ? insertErr.message : String(insertErr);
              if (insertMsg.includes('UNIQUE') || insertMsg.includes('constraint')) {
                console.warn(`[${channelType} Auto-Reply] Inbound message ${inboundMsgId} already replied. Skipping.`);
              } else {
                throw insertErr;
              }
            }

            if (insertSuccess) {
              let decryptedToken: string;
              try {
                decryptedToken = await decryptAesGcm(channel.encrypted_access_token, encryptionKey);
              } catch (decErr) {
                await db
                  .prepare("UPDATE messages SET delivery_status = 'failed', error_message = 'Failed to decrypt access token' WHERE id = ? AND tenant_id = ?")
                  .bind(outboundMsgId, tenantId)
                  .run();
                throw decErr;
              }

              const sendResult = await adapter.send(
                {
                  tenantId,
                  channelType,
                  channelAccountId: channel.account_id,
                  recipientRawId: ev.senderRawId,
                  messageType: 'text',
                  body: decision.replyText,
                  conversationId
                },
                {
                  accessToken: decryptedToken,
                  graphApiVersion: env.GRAPH_API_VERSION,
                  loginType: channel.login_type,
                  pageId: channel.page_id
                }
              );

              if (sendResult.success && sendResult.messageId) {
                await db
                  .prepare("UPDATE messages SET provider_message_id = ?, delivery_status = 'sent' WHERE id = ? AND tenant_id = ?")
                  .bind(sendResult.messageId, outboundMsgId, tenantId)
                  .run();
              } else {
                await db
                  .prepare("UPDATE messages SET delivery_status = 'failed', error_message = ? WHERE id = ? AND tenant_id = ?")
                  .bind(sendResult.errorMessage || 'Failed to dispatch via Meta API', outboundMsgId, tenantId)
                  .run();
              }
            }
          }
        }
      }

      await db
        .prepare(
          "UPDATE webhook_events SET processing_status = 'processed' WHERE tenant_id = ? AND channel_type = ? AND dedupe_key = ?"
        )
        .bind(tenantId, channelType, dedupeKey)
        .run();
    } catch (itemErr: unknown) {
      const rawErr = itemErr instanceof Error ? itemErr.message : String(itemErr);
      const errMessage = rawErr.replace(/\d{6,}/g, (d) => d.slice(0, 2) + '****' + d.slice(-2));
      console.error(`[${channelType} Event Processing Error for ${dedupeKey}]:`, errMessage);
      try {
        await db
          .prepare(
            "UPDATE webhook_events SET processing_status = 'failed', error_details = ? WHERE tenant_id = ? AND channel_type = ? AND dedupe_key = ?"
          )
          .bind(errMessage.slice(0, 300), tenantId, channelType, dedupeKey)
          .run();
      } catch {
        // Best-effort failure marking
      }
    }
  }
}

async function applyStatusUpdate(
  db: Env['DB'],
  env: Env,
  tenantId: string,
  channelId: string,
  statusEvent: NormalizedStatusEvent,
  adapter: ReturnType<typeof getChannelAdapter>
): Promise<void> {
  // Case 1: Specific providerMessageId (WhatsApp status, Messenger/IG delivery.mids)
  if (statusEvent.providerMessageId) {
    const existingMsg = await db
      .prepare(
        'SELECT id, delivery_status FROM messages WHERE tenant_id = ? AND channel_connection_id = ? AND provider_message_id = ? LIMIT 1'
      )
      .bind(tenantId, channelId, statusEvent.providerMessageId)
      .first<{ id: string; delivery_status: string }>();

    if (!existingMsg) return;

    const currentRank = STATUS_RANKS[existingMsg.delivery_status] || 0;
    const newRank = STATUS_RANKS[statusEvent.status] || 0;

    // Debounced write & monotonic guard: skip DB write if status has not strictly advanced
    if (newRank <= currentRank) return;

    let errorMsg: string | null = null;
    if (statusEvent.status === 'failed') {
      errorMsg = adapter.mapError({
        error: {
          code: statusEvent.errorCode,
          message: statusEvent.errorDetails
        }
      }).message;
    }

    await db
      .prepare('UPDATE messages SET delivery_status = ?, error_message = ? WHERE id = ? AND tenant_id = ?')
      .bind(statusEvent.status, errorMsg, existingMsg.id, tenantId)
      .run();
    return;
  }

  // Case 2: Messenger/IG read watermark (marks outbound sent/delivered messages <= watermark as read)
  if (statusEvent.status === 'read' && statusEvent.watermarkMs && statusEvent.recipientId && env.LOOKUP_HASH_SECRET) {
    const lookupHash = await computeKeyedLookupHash(statusEvent.recipientId, env.LOOKUP_HASH_SECRET);
    const contact = await db
      .prepare('SELECT id FROM contacts WHERE tenant_id = ? AND lookup_hash = ? LIMIT 1')
      .bind(tenantId, lookupHash)
      .first<{ id: string }>();
    if (!contact) return;

    const conv = await db
      .prepare(
        'SELECT id FROM conversations WHERE tenant_id = ? AND channel_connection_id = ? AND contact_id = ? LIMIT 1'
      )
      .bind(tenantId, channelId, contact.id)
      .first<{ id: string }>();
    if (!conv) return;

    const watermarkIso = new Date(statusEvent.watermarkMs).toISOString();
    await db
      .prepare(
        `UPDATE messages
         SET delivery_status = 'read'
         WHERE tenant_id = ? AND conversation_id = ? AND direction = 'outbound'
           AND delivery_status IN ('sent', 'delivered')
           AND created_at <= ?`
      )
      .bind(tenantId, conv.id, watermarkIso)
      .run();
  }
}
