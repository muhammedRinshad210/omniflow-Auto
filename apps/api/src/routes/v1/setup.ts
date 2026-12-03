import { Hono } from 'hono';
import type { ChannelType } from '@omniflow/shared';
import type { AppHonoEnv } from '../../types/env.ts';

export function createSetupRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/setup/status — setup wizard checklist computed from DB
  // Never returns raw secrets, app secrets, or access tokens.
  // ------------------------------------------------------------------
  router.get('/status', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;

    let origin = '';
    try {
      origin = new URL(c.req.url).origin;
    } catch {
      origin = '';
    }

    const ownerRow = await db
      .prepare("SELECT id FROM users WHERE tenant_id = ? AND role = 'owner' LIMIT 1")
      .bind(tenantId)
      .first<{ id: string }>();

    const appCreds = await db
      .prepare(
        `SELECT meta_app_id, encrypted_app_secret, webhook_verify_token
         FROM app_credentials WHERE tenant_id = ? LIMIT 1`
      )
      .bind(tenantId)
      .first<{
        meta_app_id: string;
        encrypted_app_secret: string | null;
        webhook_verify_token: string;
      }>();

    const channelRows = await db
      .prepare(
        `SELECT channel_type, status, last_checked_at, last_error_plain, webhook_last_received_at
         FROM channel_connections
         WHERE tenant_id = ?
         ORDER BY created_at ASC
         LIMIT 50`
      )
      .bind(tenantId)
      .all<{
        channel_type: ChannelType;
        status: string;
        last_checked_at: string | null;
        last_error_plain: string | null;
        webhook_last_received_at: string | null;
      }>();

    const settings = await db
      .prepare(
        `SELECT automation_mode, dry_run, allowlist_json
         FROM tenant_settings WHERE tenant_id = ? LIMIT 1`
      )
      .bind(tenantId)
      .first<{
        automation_mode: 'off' | 'test' | 'live';
        dry_run: number;
        allowlist_json: string;
      }>();

    const anyWebhookEvent = await db
      .prepare('SELECT id FROM webhook_events WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<{ id: string }>();

    const byChannel: Record<
      ChannelType,
      {
        connected: boolean;
        count: number;
        validToken: boolean;
        status: string | null;
        lastCheckedAt: string | null;
        lastErrorPlain: string | null;
        webhookReceived: boolean;
        webhookLastReceivedAt: string | null;
      }
    > = {
      whatsapp: {
        connected: false,
        count: 0,
        validToken: false,
        status: null,
        lastCheckedAt: null,
        lastErrorPlain: null,
        webhookReceived: false,
        webhookLastReceivedAt: null
      },
      instagram: {
        connected: false,
        count: 0,
        validToken: false,
        status: null,
        lastCheckedAt: null,
        lastErrorPlain: null,
        webhookReceived: false,
        webhookLastReceivedAt: null
      },
      messenger: {
        connected: false,
        count: 0,
        validToken: false,
        status: null,
        lastCheckedAt: null,
        lastErrorPlain: null,
        webhookReceived: false,
        webhookLastReceivedAt: null
      }
    };

    let anyChannelWebhookReceived = false;
    for (const row of channelRows.results || []) {
      const entry = byChannel[row.channel_type];
      if (!entry) continue;
      entry.connected = true;
      entry.count += 1;
      if (row.status === 'active') {
        entry.validToken = true;
      }
      if (row.status === 'expired' || entry.status === 'expired') {
        entry.status = 'expired';
      } else if (entry.status !== 'active') {
        entry.status = row.status;
      } else {
        entry.status = 'active';
      }
      if (row.last_checked_at && (!entry.lastCheckedAt || row.last_checked_at > entry.lastCheckedAt)) {
        entry.lastCheckedAt = row.last_checked_at;
        entry.lastErrorPlain = row.last_error_plain;
      } else if (!entry.lastCheckedAt && row.last_error_plain) {
        entry.lastErrorPlain = row.last_error_plain;
      }
      if (row.webhook_last_received_at) {
        anyChannelWebhookReceived = true;
        entry.webhookReceived = true;
        if (!entry.webhookLastReceivedAt || row.webhook_last_received_at > entry.webhookLastReceivedAt) {
          entry.webhookLastReceivedAt = row.webhook_last_received_at;
        }
      }
    }

    let allowlist: string[] = [];
    try {
      const parsed = JSON.parse(settings?.allowlist_json || '[]');
      if (Array.isArray(parsed)) allowlist = parsed.filter((x) => typeof x === 'string' && x.trim().length > 0);
    } catch {
      allowlist = [];
    }

    const metaAppSaved = Boolean(appCreds?.encrypted_app_secret && appCreds?.webhook_verify_token);

    return c.json({
      ok: true,
      ownerCreated: ownerRow !== null,
      metaAppSaved,
      metaApp: {
        metaAppIdSet: Boolean(appCreds?.meta_app_id),
        appSecretSet: Boolean(appCreds?.encrypted_app_secret || c.env.META_APP_SECRET),
        appSecretSavedInDb: Boolean(appCreds?.encrypted_app_secret),
        verifyTokenSet: Boolean(appCreds?.webhook_verify_token || c.env.META_WEBHOOK_VERIFY_TOKEN),
        verifyTokenSavedInDb: Boolean(appCreds?.webhook_verify_token)
      },
      channels: byChannel,
      callbacks: {
        whatsapp: `${origin}/api/v1/webhooks/whatsapp`,
        instagram: `${origin}/api/v1/webhooks/instagram`,
        messenger: `${origin}/api/v1/webhooks/messenger`
      },
      webhookEverReceived: anyChannelWebhookReceived || anyWebhookEvent !== null,
      automation: {
        mode: settings?.automation_mode || 'off',
        dryRun: settings ? settings.dry_run === 1 : true,
        allowlistSet: allowlist.length > 0,
        allowlistCount: allowlist.length
      }
    });
  });

  return router;
}
