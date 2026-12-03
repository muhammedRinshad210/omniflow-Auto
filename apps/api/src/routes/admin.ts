import { Hono } from 'hono';
import { encryptAesGcm, isValidEncryptionKey } from '../services/crypto.ts';
import { requireOwner } from '../middleware/auth.ts';
import { dispatchStaffReply } from '../services/staffReply.ts';
import {
  VALID_ACCOUNT_STATUSES,
  VALID_CHANNELS,
  upsertTenantAutomationSettings,
  validateAutomationSettingsPayload,
  validateRulePayload
} from '../services/validators.ts';
import type { AppHonoEnv } from '../types/env.ts';

const VALID_HANDOVER_STATES = ['bot', 'human_requested', 'human_assigned'];

/**
 * Legacy /api/v1/admin router kept for Stage 2 compatibility.
 * Protected by the global /api/v1/* session + CSRF + tenant_id middleware.
 */
export function createAdminRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /session — login validation
  // ------------------------------------------------------------------
  router.get('/session', (c) => {
    const user = c.get('user');
    return c.json({ ok: true, app: c.env.APP_NAME || 'OmniFlow', user });
  });

  // ------------------------------------------------------------------
  // GET /overview — dashboard summary counters
  // ------------------------------------------------------------------
  router.get('/overview', async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');

    const counts = await db
      .prepare(`
        SELECT
          (SELECT COUNT(*) FROM channel_connections WHERE tenant_id = ? AND status = 'active') AS active_accounts,
          (SELECT COUNT(*) FROM automation_rules WHERE tenant_id = ? AND is_active = 1) AS active_rules,
          (SELECT COUNT(*) FROM conversations WHERE tenant_id = ?) AS total_conversations,
          (SELECT COUNT(*) FROM conversations WHERE tenant_id = ? AND handover_state != 'bot') AS handover_conversations,
          (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND direction = 'inbound') AS total_inbound,
          (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND direction = 'outbound' AND is_simulated = 0) AS total_outbound,
          (SELECT COUNT(*) FROM messages WHERE tenant_id = ? AND created_at >= strftime('%Y-%m-%dT00:00:00Z', 'now')) AS messages_today
      `)
      .bind(tenantId, tenantId, tenantId, tenantId, tenantId, tenantId, tenantId)
      .first<any>();

    return c.json({ ok: true, tenantId, stats: counts });
  });

  // ------------------------------------------------------------------
  // GET /settings & PUT /settings (owner-only)
  // ------------------------------------------------------------------
  router.get('/settings', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const settings = await c.env.DB
      .prepare('SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<any>();

    return c.json({ ok: true, settings: settings || null });
  });

  router.put('/settings', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    const check = validateAutomationSettingsPayload(body);
    if (!check.valid || !check.normalized) {
      return c.json({ error: check.error }, 400);
    }

    const updated = await upsertTenantAutomationSettings(c.env.DB, tenantId, check.normalized);
    return c.json({ ok: true, settings: updated });
  });

  // ------------------------------------------------------------------
  // Rules CRUD
  // ------------------------------------------------------------------
  router.get('/rules', async (c) => {
    const tenantId = c.get('tenantId');
    const result = await c.env.DB
      .prepare('SELECT * FROM automation_rules WHERE tenant_id = ? ORDER BY priority DESC, created_at ASC LIMIT 100')
      .bind(tenantId)
      .all<any>();

    return c.json({ ok: true, rules: result.results || [] });
  });

  router.post('/rules', requireOwner, async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    const check = validateRulePayload(body, false);
    if (!check.valid || !check.normalized) {
      return c.json({ error: check.error }, 400);
    }

    const id = `rule_${crypto.randomUUID()}`;
    try {
      await db
        .prepare(`
          INSERT INTO automation_rules (
            id, tenant_id, name, channel_type, trigger_type, trigger_config_json,
            response_type, response_content_json, priority, is_active
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `)
        .bind(
          id, tenantId, check.normalized.name, check.normalized.channel_type,
          check.normalized.trigger_type, check.normalized.trigger_config_json,
          check.normalized.response_type, check.normalized.response_content_json,
          check.normalized.priority, check.normalized.is_active
        )
        .run();
    } catch (err: unknown) {
      const errStr = err instanceof Error ? err.message : String(err);
      if (errStr.includes('UNIQUE')) return c.json({ error: 'A rule with this id already exists' }, 409);
      return c.json({ error: 'Failed to create rule' }, 500);
    }

    const created = await db
      .prepare('SELECT * FROM automation_rules WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(id, tenantId)
      .first<any>();
    return c.json({ ok: true, rule: created }, 201);
  });

  router.put('/rules/:id', requireOwner, async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');
    const ruleId = c.req.param('id');

    const existing = await db
      .prepare('SELECT id FROM automation_rules WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(ruleId, tenantId)
      .first<{ id: string }>();
    if (!existing) return c.json({ error: 'Rule not found' }, 404);

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    const check = validateRulePayload(body, false);
    if (!check.valid || !check.normalized) {
      return c.json({ error: check.error }, 400);
    }

    await db
      .prepare(`
        UPDATE automation_rules
        SET name = ?, channel_type = ?, trigger_type = ?, trigger_config_json = ?,
            response_type = ?, response_content_json = ?, priority = ?, is_active = ?,
            updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND tenant_id = ?
      `)
      .bind(
        check.normalized.name, check.normalized.channel_type, check.normalized.trigger_type,
        check.normalized.trigger_config_json, check.normalized.response_type,
        check.normalized.response_content_json, check.normalized.priority,
        check.normalized.is_active, ruleId, tenantId
      )
      .run();

    const updated = await db
      .prepare('SELECT * FROM automation_rules WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(ruleId, tenantId)
      .first<any>();
    return c.json({ ok: true, rule: updated });
  });

  router.delete('/rules/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const ruleId = c.req.param('id');
    await c.env.DB
      .prepare('DELETE FROM automation_rules WHERE id = ? AND tenant_id = ?')
      .bind(ruleId, tenantId)
      .run();

    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // Accounts (channel_connections, owner-only)
  // ------------------------------------------------------------------
  router.get('/accounts', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const result = await c.env.DB
      .prepare(`SELECT id, channel_type, account_id, name, token_preview, status, created_at
                FROM channel_connections WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 50`)
      .bind(tenantId)
      .all<any>();

    return c.json({ ok: true, accounts: result.results || [] });
  });

  router.post('/accounts', requireOwner, async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');

    const encryptionKey = c.env.ENCRYPTION_KEY;
    if (!isValidEncryptionKey(encryptionKey)) {
      return c.json({ error: 'Server misconfiguration: ENCRYPTION_KEY missing or invalid' }, 500);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    const channelType = body.channel_type;
    if (!(VALID_CHANNELS as readonly string[]).includes(channelType)) {
      return c.json({ error: `channel_type must be one of: ${VALID_CHANNELS.join(', ')}` }, 400);
    }
    const accountId = typeof body.account_id === 'string' ? body.account_id.trim() : '';
    if (accountId.length < 1 || accountId.length > 64) {
      return c.json({ error: 'account_id must be 1-64 characters' }, 400);
    }
    const accessToken = typeof body.access_token === 'string' ? body.access_token.trim() : '';
    if (accessToken.length < 10) {
      return c.json({ error: 'access_token must be at least 10 characters' }, 400);
    }
    const name = typeof body.name === 'string' && body.name.trim().length > 0 ? body.name.trim().slice(0, 100) : `${channelType} account`;

    const encryptedToken = await encryptAesGcm(accessToken, encryptionKey as string);
    const tokenPreview = `...${accessToken.slice(-4)}`;
    const id = `conn_${crypto.randomUUID()}`;

    try {
      await db
        .prepare(`
          INSERT INTO channel_connections (
            id, tenant_id, channel_type, account_id, name,
            encrypted_access_token, token_preview, webhook_verify_token, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, 'managed_via_env', 'active')
        `)
        .bind(id, tenantId, channelType, accountId, name, encryptedToken, tokenPreview)
        .run();
    } catch (err: unknown) {
      const errStr = err instanceof Error ? err.message : String(err);
      if (errStr.includes('UNIQUE')) {
        return c.json({ error: 'An account with this channel_type and account_id already exists' }, 409);
      }
      return c.json({ error: 'Failed to create account' }, 500);
    }

    return c.json({ ok: true, account: { id, channel_type: channelType, account_id: accountId, name, token_preview: tokenPreview, status: 'active' } }, 201);
  });

  router.put('/accounts/:id', requireOwner, async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');
    const accountId = c.req.param('id');

    const existing = await db
      .prepare('SELECT id, token_preview FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(accountId, tenantId)
      .first<{ id: string }>();
    if (!existing) return c.json({ error: 'Account not found' }, 404);

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    if (body.status !== undefined && !(VALID_ACCOUNT_STATUSES as readonly string[]).includes(body.status)) {
      return c.json({ error: `status must be one of: ${VALID_ACCOUNT_STATUSES.join(', ')}` }, 400);
    }
    if (body.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 1 || name.length > 100) {
        return c.json({ error: 'name must be 1-100 characters' }, 400);
      }
    }
    if (body.access_token !== undefined) {
      const token = typeof body.access_token === 'string' ? body.access_token.trim() : '';
      if (token.length < 10) {
        return c.json({ error: 'access_token must be at least 10 characters' }, 400);
      }
    }

    const sets: string[] = [];
    const binds: any[] = [];

    if (body.name !== undefined) {
      sets.push('name = ?');
      binds.push(body.name.trim().slice(0, 100));
    }
    if (body.status !== undefined) {
      sets.push('status = ?');
      binds.push(body.status);
    }
    if (body.access_token !== undefined) {
      const encryptionKey = c.env.ENCRYPTION_KEY;
      if (!isValidEncryptionKey(encryptionKey)) {
        return c.json({ error: 'Server misconfiguration: ENCRYPTION_KEY missing or invalid' }, 500);
      }
      const token = (body.access_token as string).trim();
      sets.push('encrypted_access_token = ?', 'token_preview = ?');
      binds.push(await encryptAesGcm(token, encryptionKey as string));
      binds.push(`...${token.slice(-4)}`);
    }

    if (sets.length === 0) {
      return c.json({ error: 'Nothing to update. Provide name, status, and/or access_token.' }, 400);
    }

    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
    binds.push(accountId, tenantId);

    await db
      .prepare(`UPDATE channel_connections SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`)
      .bind(...binds)
      .run();

    const updated = await db
      .prepare(`SELECT id, channel_type, account_id, name, token_preview, status, created_at
                FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .bind(accountId, tenantId)
      .first<any>();

    return c.json({ ok: true, account: updated });
  });

  router.delete('/accounts/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const accountId = c.req.param('id');
    await c.env.DB
      .prepare('DELETE FROM channel_connections WHERE id = ? AND tenant_id = ?')
      .bind(accountId, tenantId)
      .run();

    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // Conversations (inbox)
  // ------------------------------------------------------------------
  router.get('/conversations', async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');

    const channelFilter = c.req.query('channel');
    if (channelFilter && !(VALID_CHANNELS as readonly string[]).includes(channelFilter)) {
      return c.json({ error: `channel must be one of: ${VALID_CHANNELS.join(', ')}` }, 400);
    }

    const result = await db
      .prepare(`
        SELECT
          conv.id, conv.handover_state, conv.last_message_preview, conv.unread_count,
          conv.last_customer_message_at, conv.updated_at,
          cc.channel_type, cc.name AS account_name,
          ct.display_name, ct.phone_number_masked
        FROM conversations conv
        JOIN channel_connections cc ON cc.id = conv.channel_connection_id AND cc.tenant_id = conv.tenant_id
        LEFT JOIN contacts ct ON ct.id = conv.contact_id AND ct.tenant_id = conv.tenant_id
        WHERE conv.tenant_id = ? ${channelFilter ? 'AND cc.channel_type = ?' : ''}
        ORDER BY conv.updated_at DESC
        LIMIT 100
      `)
      .bind(...(channelFilter ? [tenantId, channelFilter] : [tenantId]))
      .all<any>();

    return c.json({ ok: true, conversations: result.results || [] });
  });

  router.get('/conversations/:id/messages', async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    const conversation = await db
      .prepare('SELECT id FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(conversationId, tenantId)
      .first<{ id: string }>();
    if (!conversation) return c.json({ error: 'Conversation not found' }, 404);

    const result = await db
      .prepare(`SELECT id, direction, sender_type, message_type, body, delivery_status,
                is_simulated, error_message, created_at
                FROM messages WHERE conversation_id = ? AND tenant_id = ?
                ORDER BY created_at ASC LIMIT 200`)
      .bind(conversationId, tenantId)
      .all<any>();

    return c.json({ ok: true, messages: result.results || [] });
  });

  router.post('/conversations/:id/handover', async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    if (!VALID_HANDOVER_STATES.includes(body?.state)) {
      return c.json({ error: `state must be one of: ${VALID_HANDOVER_STATES.join(', ')}` }, 400);
    }

    const conversation = await db
      .prepare('SELECT id FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(conversationId, tenantId)
      .first<{ id: string }>();
    if (!conversation) return c.json({ error: 'Conversation not found' }, 404);

    await db
      .prepare(`
        UPDATE conversations
        SET handover_state = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE id = ? AND tenant_id = ?
      `)
      .bind(body.state, conversationId, tenantId)
      .run();

    return c.json({ ok: true, state: body.state });
  });

  router.post('/conversations/:id/read', async (c) => {
    const db = c.env.DB;
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    const conversation = await db
      .prepare('SELECT id FROM conversations WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(conversationId, tenantId)
      .first<{ id: string }>();
    if (!conversation) return c.json({ error: 'Conversation not found' }, 404);

    await db
      .prepare("UPDATE conversations SET unread_count = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND tenant_id = ?")
      .bind(conversationId, tenantId)
      .run();

    return c.json({ ok: true });
  });

  router.post('/conversations/:id/reply', async (c) => {
    const tenantId = c.get('tenantId');
    const conversationId = c.req.param('id');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Malformed JSON body' }, 400);
    }

    const result = await dispatchStaffReply({
      env: c.env,
      tenantId,
      conversationId,
      text: body?.text
    });

    return c.json(result.body, result.status as any);
  });

  // ------------------------------------------------------------------
  // GET /webhook-info (owner-only)
  // ------------------------------------------------------------------
  router.get('/webhook-info', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    let origin = '';
    try {
      origin = new URL(c.req.url).origin;
    } catch {
      origin = '';
    }

    const appCreds = await c.env.DB
      .prepare('SELECT encrypted_app_secret, webhook_verify_token FROM app_credentials WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<{ encrypted_app_secret: string | null; webhook_verify_token: string }>();

    return c.json({
      ok: true,
      baseUrl: origin,
      verifyTokenConfigured: Boolean(appCreds?.webhook_verify_token || c.env.META_WEBHOOK_VERIFY_TOKEN),
      appSecretConfigured: Boolean(appCreds?.encrypted_app_secret || c.env.META_APP_SECRET),
      webhooks: {
        whatsapp: `${origin}/api/v1/webhooks/whatsapp`,
        instagram: `${origin}/api/v1/webhooks/instagram`,
        messenger: `${origin}/api/v1/webhooks/messenger`
      }
    });
  });

  // ------------------------------------------------------------------
  // GET /contacts
  // ------------------------------------------------------------------
  router.get('/contacts', async (c) => {
    const tenantId = c.get('tenantId');
    const result = await c.env.DB
      .prepare(`
        SELECT
          ct.id, ct.channel_type, ct.display_name, ct.phone_number_masked,
          ct.created_at,
          COUNT(DISTINCT conv.id) AS conversation_count,
          MAX(m.created_at) AS last_message_at
        FROM contacts ct
        LEFT JOIN conversations conv ON conv.contact_id = ct.id AND conv.tenant_id = ct.tenant_id
        LEFT JOIN messages m ON m.conversation_id = conv.id AND m.tenant_id = ct.tenant_id
        WHERE ct.tenant_id = ?
        GROUP BY ct.id
        ORDER BY ct.created_at DESC
        LIMIT 200
      `)
      .bind(tenantId)
      .all<any>();

    return c.json({ ok: true, contacts: result.results || [] });
  });

  // ------------------------------------------------------------------
  // GET /stats/daily
  // ------------------------------------------------------------------
  router.get('/stats/daily', async (c) => {
    const tenantId = c.get('tenantId');
    const since = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10) + 'T00:00:00.000Z';

    const result = await c.env.DB
      .prepare(`
        SELECT strftime('%Y-%m-%d', created_at) AS day,
          SUM(CASE WHEN direction = 'inbound' THEN 1 ELSE 0 END) AS inbound,
          SUM(CASE WHEN direction = 'outbound' THEN 1 ELSE 0 END) AS outbound
        FROM messages
        WHERE tenant_id = ? AND created_at >= ?
        GROUP BY day
        ORDER BY day ASC
      `)
      .bind(tenantId, since)
      .all<{ day: string; inbound: number; outbound: number }>();

    const byDay = new Map<string, { day: string; inbound: number; outbound: number }>();
    for (const row of result.results || []) {
      byDay.set(row.day, { day: row.day, inbound: Number(row.inbound) || 0, outbound: Number(row.outbound) || 0 });
    }
    const series: Array<{ day: string; inbound: number; outbound: number }> = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(Date.now() - i * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      series.push(byDay.get(d) || { day: d, inbound: 0, outbound: 0 });
    }

    return c.json({ ok: true, series });
  });

  return router;
}
