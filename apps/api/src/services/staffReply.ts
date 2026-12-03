import type { ChannelLoginType, ChannelType } from '@omniflow/shared';
import { decryptAesGcm, isValidEncryptionKey } from './crypto.ts';
import { getChannelAdapter } from '../adapters/registry.ts';
import type { Env } from '../types/env.ts';

export interface StaffReplyResult {
  status: number;
  body: Record<string, any>;
}

const ONE_DAY_MS = 24 * 3600 * 1000;
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000;

function normalizeClientRequestId(raw: unknown): { valid: boolean; value: string | null } {
  if (raw === undefined || raw === null || raw === '') return { valid: true, value: null };
  if (typeof raw !== 'string') return { valid: false, value: null };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { valid: true, value: null };
  if (trimmed.length > 128) return { valid: false, value: null };
  return { valid: true, value: trimmed };
}

function evaluateHumanReplyWindow(params: {
  channelType: ChannelType;
  lastCustomerMessageAt: string | null;
  humanAgentTagEnabled: boolean;
  nowMs?: number;
}): { allowed: true; useHumanAgentTag: boolean } | { allowed: false; reason: string } {
  if (!params.lastCustomerMessageAt) {
    return { allowed: true, useHumanAgentTag: false };
  }
  const lastMs = Date.parse(params.lastCustomerMessageAt);
  if (isNaN(lastMs)) {
    return { allowed: true, useHumanAgentTag: false };
  }

  const nowMs = params.nowMs ?? Date.now();
  const elapsedMs = nowMs - lastMs;

  if (elapsedMs <= ONE_DAY_MS) {
    return { allowed: true, useHumanAgentTag: false };
  }

  if (params.channelType === 'whatsapp') {
    return {
      allowed: false,
      reason: 'The 24-hour WhatsApp customer care window has closed. Send an approved WhatsApp template message instead.'
    };
  }

  if (elapsedMs > SEVEN_DAYS_MS) {
    return {
      allowed: false,
      reason: 'More than 7 days have passed since the customer last messaged. Meta does not allow replies outside 7 days.'
    };
  }

  if (!params.humanAgentTagEnabled) {
    return {
      allowed: false,
      reason:
        'The 24-hour messaging window has closed. Enable the 7-day Human Agent tag in Automation Settings (requires Meta App Review) or wait for the customer to message you again.'
    };
  }

  return { allowed: true, useHumanAgentTag: true };
}

/**
 * Dispatches a staff (human_agent) text reply via the channel's ChannelAdapter.
 * Strictly tenant-scoped; respects care window, 7-day HUMAN_AGENT tag setting,
 * client_request_id idempotency, and dry_run mode. Sets handover_state = 'human_assigned'.
 */
export async function dispatchStaffReply(params: {
  env: Env;
  tenantId: string;
  conversationId: string;
  text: string;
  clientRequestId?: unknown;
}): Promise<StaffReplyResult> {
  const { env, tenantId, conversationId, text } = params;
  const db = env.DB;

  const trimmed = typeof text === 'string' ? text.trim() : '';
  if (trimmed.length < 1 || trimmed.length > 4096) {
    return { status: 400, body: { error: 'text must be 1-4096 characters' } };
  }

  const idempCheck = normalizeClientRequestId(params.clientRequestId);
  if (!idempCheck.valid) {
    return { status: 400, body: { error: 'client_request_id must be a string up to 128 characters' } };
  }
  const clientRequestId = idempCheck.value;

  const conversation = await db
    .prepare(
      `SELECT id, channel_connection_id, contact_id, handover_state, status, last_customer_message_at
       FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
    .bind(conversationId, tenantId)
    .first<{
      id: string;
      channel_connection_id: string;
      contact_id: string;
      handover_state: string;
      status: string;
      last_customer_message_at: string | null;
    }>();

  if (!conversation) {
    return { status: 404, body: { error: 'Conversation not found' } };
  }
  if (conversation.status === 'archived' || conversation.status === 'closed') {
    return { status: 409, body: { error: 'This conversation is closed or archived. Reopen it before replying.' } };
  }

  // Idempotency check before any side effects or Meta API calls
  if (clientRequestId) {
    const existing = await db
      .prepare(
        `SELECT * FROM messages
         WHERE tenant_id = ? AND conversation_id = ? AND client_request_id = ? LIMIT 1`
      )
      .bind(tenantId, conversation.id, clientRequestId)
      .first<any>();
    if (existing) {
      return {
        status: 200,
        body: {
          ok: true,
          deduplicated: true,
          simulated: existing.is_simulated === 1,
          message: existing
        }
      };
    }
  }

  const connection = await db
    .prepare(
      `SELECT id, tenant_id, channel_type, account_id, encrypted_access_token, status, login_type, page_id
       FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
    .bind(conversation.channel_connection_id, tenantId)
    .first<{
      id: string;
      tenant_id: string;
      channel_type: ChannelType;
      account_id: string;
      encrypted_access_token: string;
      status: string;
      login_type: ChannelLoginType;
      page_id: string | null;
    }>();

  if (!connection) {
    return { status: 404, body: { error: 'Channel account not found for this conversation' } };
  }
  if (connection.status !== 'active') {
    return { status: 409, body: { error: 'This channel account is not active. Reconnect it in Channels first.' } };
  }

  const contact = await db
    .prepare('SELECT id, encrypted_platform_sender_id FROM contacts WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(conversation.contact_id, tenantId)
    .first<{ id: string; encrypted_platform_sender_id: string }>();

  if (!contact) {
    return { status: 404, body: { error: 'Contact not found' } };
  }

  const settings = await db
    .prepare('SELECT dry_run, human_agent_tag_enabled FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
    .bind(tenantId)
    .first<{ dry_run: number; human_agent_tag_enabled: number }>();

  const isDryRun = settings ? settings.dry_run === 1 : true;
  const humanAgentTagEnabled = settings ? settings.human_agent_tag_enabled === 1 : false;

  const windowDecision = evaluateHumanReplyWindow({
    channelType: connection.channel_type,
    lastCustomerMessageAt: conversation.last_customer_message_at,
    humanAgentTagEnabled
  });
  if (!windowDecision.allowed) {
    return { status: 409, body: { error: windowDecision.reason } };
  }

  if (!isValidEncryptionKey(env.ENCRYPTION_KEY)) {
    return { status: 500, body: { error: 'Server misconfiguration: ENCRYPTION_KEY missing or invalid' } };
  }

  const messageId = `msg_out_${crypto.randomUUID()}`;

  if (isDryRun) {
    try {
      await db
        .prepare(
          `INSERT INTO messages (
             id, tenant_id, conversation_id, channel_connection_id,
             direction, sender_type, message_type, provider_message_id,
             body, delivery_status, is_simulated, client_request_id
           ) VALUES (?, ?, ?, ?, 'outbound', 'human_agent', 'text', NULL, ?, 'simulated', 1, ?)`
        )
        .bind(
          messageId,
          tenantId,
          conversation.id,
          connection.id,
          `[SIMULATED STAFF REPLY] ${trimmed}`,
          clientRequestId
        )
        .run();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (clientRequestId && (msg.includes('UNIQUE') || msg.includes('constraint'))) {
        const existing = await db
          .prepare('SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND client_request_id = ? LIMIT 1')
          .bind(tenantId, conversation.id, clientRequestId)
          .first<any>();
        if (existing) {
          return { status: 200, body: { ok: true, deduplicated: true, simulated: true, message: existing } };
        }
      }
      throw err;
    }

    await db
      .prepare(
        `UPDATE conversations
         SET handover_state = 'human_assigned', last_message_preview = ?, unread_count = 0,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(trimmed.slice(0, 100), conversation.id, tenantId)
      .run();

    const created = await db
      .prepare('SELECT * FROM messages WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(messageId, tenantId)
      .first<any>();
    return {
      status: 200,
      body: {
        ok: true,
        simulated: true,
        usedHumanAgentTag: windowDecision.useHumanAgentTag,
        message: created
      }
    };
  }

  let accessToken: string;
  let recipientId: string;
  try {
    accessToken = await decryptAesGcm(connection.encrypted_access_token, env.ENCRYPTION_KEY as string);
    recipientId = await decryptAesGcm(contact.encrypted_platform_sender_id, env.ENCRYPTION_KEY as string);
  } catch {
    return {
      status: 500,
      body: { error: 'Failed to decrypt stored credentials. Reconnect the channel account.' }
    };
  }

  const adapter = getChannelAdapter(connection.channel_type);
  const sendResult = await adapter.send(
    {
      tenantId,
      channelType: connection.channel_type,
      channelAccountId: connection.account_id,
      recipientRawId: recipientId,
      messageType: 'text',
      body: trimmed,
      useHumanAgentTag: windowDecision.useHumanAgentTag,
      conversationId: conversation.id
    },
    {
      accessToken,
      graphApiVersion: env.GRAPH_API_VERSION,
      loginType: connection.login_type,
      pageId: connection.page_id
    }
  );

  await db
    .prepare(
      `INSERT INTO messages (
         id, tenant_id, conversation_id, channel_connection_id,
         direction, sender_type, message_type, provider_message_id,
         body, delivery_status, error_message, is_simulated, client_request_id
       ) VALUES (?, ?, ?, ?, 'outbound', 'human_agent', 'text', ?, ?, ?, ?, 0, ?)`
    )
    .bind(
      messageId,
      tenantId,
      conversation.id,
      connection.id,
      sendResult.success && sendResult.messageId ? sendResult.messageId : null,
      trimmed,
      sendResult.success ? 'sent' : 'failed',
      sendResult.success ? null : sendResult.errorMessage || 'Dispatch failed',
      clientRequestId
    )
    .run();

  await db
    .prepare(
      `UPDATE conversations
       SET handover_state = 'human_assigned', last_message_preview = ?, unread_count = 0,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND tenant_id = ?`
    )
    .bind(trimmed.slice(0, 100), conversation.id, tenantId)
    .run();

  const created = await db
    .prepare('SELECT * FROM messages WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(messageId, tenantId)
    .first<any>();

  return {
    status: 200,
    body: {
      ok: true,
      simulated: false,
      usedHumanAgentTag: windowDecision.useHumanAgentTag,
      message: created
    }
  };
}

/**
 * Sends an approved WhatsApp template message (allowed even when the 24h care window is closed).
 */
export async function dispatchWhatsAppTemplate(params: {
  env: Env;
  tenantId: string;
  conversationId: string;
  templateName: string;
  languageCode?: string;
  templateParams?: string[];
  templateComponents?: unknown[];
  clientRequestId?: unknown;
}): Promise<StaffReplyResult> {
  const { env, tenantId, conversationId } = params;
  const db = env.DB;

  const templateName = typeof params.templateName === 'string' ? params.templateName.trim() : '';
  if (!templateName || templateName.length > 512) {
    return { status: 400, body: { error: 'template_name is required (1-512 characters).' } };
  }

  const languageCode =
    typeof params.languageCode === 'string' && params.languageCode.trim().length > 0
      ? params.languageCode.trim()
      : 'en_US';

  const idempCheck = normalizeClientRequestId(params.clientRequestId);
  if (!idempCheck.valid) {
    return { status: 400, body: { error: 'client_request_id must be a string up to 128 characters' } };
  }
  const clientRequestId = idempCheck.value;

  const conversation = await db
    .prepare(
      `SELECT id, channel_connection_id, contact_id, status
       FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
    .bind(conversationId, tenantId)
    .first<{ id: string; channel_connection_id: string; contact_id: string; status: string }>();

  if (!conversation) {
    return { status: 404, body: { error: 'Conversation not found' } };
  }
  if (conversation.status === 'archived' || conversation.status === 'closed') {
    return { status: 409, body: { error: 'This conversation is closed or archived. Reopen it before sending.' } };
  }

  if (clientRequestId) {
    const existing = await db
      .prepare('SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND client_request_id = ? LIMIT 1')
      .bind(tenantId, conversation.id, clientRequestId)
      .first<any>();
    if (existing) {
      return {
        status: 200,
        body: { ok: true, deduplicated: true, simulated: existing.is_simulated === 1, message: existing }
      };
    }
  }

  const connection = await db
    .prepare(
      `SELECT id, channel_type, account_id, encrypted_access_token, status
       FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1`
    )
    .bind(conversation.channel_connection_id, tenantId)
    .first<{
      id: string;
      channel_type: ChannelType;
      account_id: string;
      encrypted_access_token: string;
      status: string;
    }>();

  if (!connection) {
    return { status: 404, body: { error: 'Channel account not found for this conversation' } };
  }
  if (connection.channel_type !== 'whatsapp') {
    return { status: 400, body: { error: 'Template messages are only supported on WhatsApp conversations.' } };
  }
  if (connection.status !== 'active') {
    return { status: 409, body: { error: 'This WhatsApp account is not active. Reconnect it in Channels first.' } };
  }

  const contact = await db
    .prepare('SELECT id, encrypted_platform_sender_id FROM contacts WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(conversation.contact_id, tenantId)
    .first<{ id: string; encrypted_platform_sender_id: string }>();

  if (!contact) {
    return { status: 404, body: { error: 'Contact not found' } };
  }

  const settings = await db
    .prepare('SELECT dry_run FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
    .bind(tenantId)
    .first<{ dry_run: number }>();
  const isDryRun = settings ? settings.dry_run === 1 : true;

  if (!isValidEncryptionKey(env.ENCRYPTION_KEY)) {
    return { status: 500, body: { error: 'Server misconfiguration: ENCRYPTION_KEY missing or invalid' } };
  }

  const messageId = `msg_out_${crypto.randomUUID()}`;
  const previewText = `[Template: ${templateName}]`;

  if (isDryRun) {
    await db
      .prepare(
        `INSERT INTO messages (
           id, tenant_id, conversation_id, channel_connection_id,
           direction, sender_type, message_type, provider_message_id,
           body, payload_json, delivery_status, is_simulated, client_request_id
         ) VALUES (?, ?, ?, ?, 'outbound', 'human_agent', 'template', NULL, ?, ?, 'simulated', 1, ?)`
      )
      .bind(
        messageId,
        tenantId,
        conversation.id,
        connection.id,
        `[SIMULATED TEMPLATE] ${templateName} (${languageCode})`,
        JSON.stringify({ templateName, languageCode, params: params.templateParams || [] }),
        clientRequestId
      )
      .run();

    await db
      .prepare(
        `UPDATE conversations
         SET handover_state = 'human_assigned', last_message_preview = ?, unread_count = 0,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(previewText.slice(0, 100), conversation.id, tenantId)
      .run();

    const created = await db
      .prepare('SELECT * FROM messages WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(messageId, tenantId)
      .first<any>();
    return { status: 200, body: { ok: true, simulated: true, message: created } };
  }

  let accessToken: string;
  let recipientId: string;
  try {
    accessToken = await decryptAesGcm(connection.encrypted_access_token, env.ENCRYPTION_KEY as string);
    recipientId = await decryptAesGcm(contact.encrypted_platform_sender_id, env.ENCRYPTION_KEY as string);
  } catch {
    return { status: 500, body: { error: 'Failed to decrypt stored credentials. Reconnect the WhatsApp account.' } };
  }

  const adapter = getChannelAdapter('whatsapp');
  const sendResult = await adapter.send(
    {
      tenantId,
      channelType: 'whatsapp',
      channelAccountId: connection.account_id,
      recipientRawId: recipientId,
      messageType: 'template',
      templateName,
      templateLanguage: languageCode,
      templateParams: params.templateParams,
      templateComponents: params.templateComponents,
      conversationId: conversation.id
    },
    {
      accessToken,
      graphApiVersion: env.GRAPH_API_VERSION
    }
  );

  await db
    .prepare(
      `INSERT INTO messages (
         id, tenant_id, conversation_id, channel_connection_id,
         direction, sender_type, message_type, provider_message_id,
         body, payload_json, delivery_status, error_message, is_simulated, client_request_id
       ) VALUES (?, ?, ?, ?, 'outbound', 'human_agent', 'template', ?, ?, ?, ?, ?, 0, ?)`
    )
    .bind(
      messageId,
      tenantId,
      conversation.id,
      connection.id,
      sendResult.success && sendResult.messageId ? sendResult.messageId : null,
      previewText,
      JSON.stringify({ templateName, languageCode, params: params.templateParams || [] }),
      sendResult.success ? 'sent' : 'failed',
      sendResult.success ? null : sendResult.errorMessage || 'Template send failed',
      clientRequestId
    )
    .run();

  await db
    .prepare(
      `UPDATE conversations
       SET handover_state = 'human_assigned', last_message_preview = ?, unread_count = 0,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       WHERE id = ? AND tenant_id = ?`
    )
    .bind(previewText.slice(0, 100), conversation.id, tenantId)
    .run();

  const created = await db
    .prepare('SELECT * FROM messages WHERE id = ? AND tenant_id = ? LIMIT 1')
    .bind(messageId, tenantId)
    .first<any>();

  return { status: 200, body: { ok: true, simulated: false, message: created } };
}
