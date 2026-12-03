import { Hono } from 'hono';
import type { ChannelLoginType, ChannelType } from '@omniflow/shared';
import type { AppHonoEnv } from '../../types/env.ts';
import { requireOwner } from '../../middleware/auth.ts';
import {
  decryptAesGcm,
  encryptAesGcm,
  formatTokenPreview,
  isValidEncryptionKey
} from '../../services/crypto.ts';
import { normalizePhoneNumber } from '../../services/masking.ts';
import {
  VALID_ACCOUNT_STATUSES,
  VALID_CHANNELS,
  VALID_IG_LOGIN_TYPES,
  parsePagination
} from '../../services/validators.ts';
import { verifyChannelConnection } from '../../adapters/meta/verify.ts';
import { getChannelAdapter } from '../../adapters/registry.ts';
import {
  invalidateTemplateCache,
  listApprovedWhatsAppTemplates
} from '../../adapters/whatsapp/templates.ts';

const CHANNEL_SELECT_COLS = `
  id, channel_type, account_id, waba_id, login_type, page_id, name, display_name,
  display_phone_number, token_preview, token_expires_at, status, last_checked_at,
  last_error_plain, webhook_last_received_at, created_at, updated_at
`;

export function createChannelsRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/channels — owner-only
  // ------------------------------------------------------------------
  router.get('/', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const { limit, offset } = parsePagination(c.req.query('limit'), c.req.query('offset'), 50, 100);

    const result = await c.env.DB
      .prepare(
        `SELECT ${CHANNEL_SELECT_COLS}
         FROM channel_connections
         WHERE tenant_id = ?
         ORDER BY created_at ASC
         LIMIT ? OFFSET ?`
      )
      .bind(tenantId, limit, offset)
      .all<any>();

    return c.json({ ok: true, channels: result.results || [], limit, offset });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/channels — owner-only
  // ------------------------------------------------------------------
  router.post('/', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY)) {
      return c.json({ error: 'Server encryption key is not configured.' }, 500);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const channelType = body?.channel_type;
    if (!(VALID_CHANNELS as readonly string[]).includes(channelType)) {
      return c.json({ error: `channel_type must be one of: ${VALID_CHANNELS.join(', ')}` }, 400);
    }

    const accountId = typeof body?.account_id === 'string' ? body.account_id.trim() : '';
    if (accountId.length < 1 || accountId.length > 64) {
      return c.json({ error: 'account_id must be 1-64 characters' }, 400);
    }

    const accessToken = typeof body?.access_token === 'string' ? body.access_token.trim() : '';
    if (accessToken.length < 10) {
      return c.json({ error: 'access_token must be at least 10 characters' }, 400);
    }
    if (/\s/.test(accessToken)) {
      return c.json(
        { error: 'Access token contains spaces or line breaks. Please copy the full token cleanly from Meta.' },
        400
      );
    }

    const loginType: ChannelLoginType =
      body?.login_type !== undefined ? body.login_type : 'instagram_login';
    if (!(VALID_IG_LOGIN_TYPES as readonly string[]).includes(loginType)) {
      return c.json({ error: `login_type must be one of: ${VALID_IG_LOGIN_TYPES.join(', ')}` }, 400);
    }

    const pageId =
      typeof body?.page_id === 'string' && body.page_id.trim() ? body.page_id.trim().slice(0, 64) : null;
    if (channelType === 'instagram' && loginType === 'facebook_login' && !pageId) {
      return c.json(
        { error: 'Linked Facebook Page ID (page_id) is required when using Facebook Login for Instagram.' },
        400
      );
    }

    const name =
      typeof body?.name === 'string' && body.name.trim().length > 0
        ? body.name.trim().slice(0, 100)
        : `${channelType} account`;
    const wabaId = typeof body?.waba_id === 'string' && body.waba_id.trim() ? body.waba_id.trim().slice(0, 64) : null;
    const displayName =
      typeof body?.display_name === 'string' && body.display_name.trim()
        ? body.display_name.trim().slice(0, 100)
        : null;
    const displayPhoneNumber =
      typeof body?.display_phone_number === 'string' && body.display_phone_number.trim()
        ? body.display_phone_number.trim().slice(0, 32)
        : null;
    const tokenExpiresAt =
      typeof body?.token_expires_at === 'string' && !isNaN(Date.parse(body.token_expires_at))
        ? new Date(body.token_expires_at).toISOString()
        : null;

    const encryptedToken = await encryptAesGcm(accessToken, c.env.ENCRYPTION_KEY as string);
    const tokenPreview = formatTokenPreview(accessToken);
    const id = `conn_${crypto.randomUUID()}`;

    try {
      await c.env.DB
        .prepare(
          `INSERT INTO channel_connections (
             id, tenant_id, channel_type, account_id, waba_id, login_type, page_id, name,
             display_name, display_phone_number, encrypted_access_token, token_preview,
             token_expires_at, webhook_verify_token, status
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'managed_via_app_credentials', 'active')`
        )
        .bind(
          id,
          tenantId,
          channelType,
          accountId,
          wabaId,
          loginType,
          pageId,
          name,
          displayName,
          displayPhoneNumber,
          encryptedToken,
          tokenPreview,
          tokenExpiresAt
        )
        .run();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE') || msg.includes('constraint')) {
        return c.json({ error: 'This channel account is already connected.' }, 409);
      }
      return c.json({ error: 'Could not save channel connection.' }, 500);
    }

    const created = await c.env.DB
      .prepare(`SELECT ${CHANNEL_SELECT_COLS} FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .bind(id, tenantId)
      .first<any>();

    return c.json({ ok: true, channel: created }, 201);
  });

  // ------------------------------------------------------------------
  // PUT /api/v1/channels/:id — owner-only
  // ------------------------------------------------------------------
  router.put('/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const existing = await c.env.DB
      .prepare('SELECT id, channel_type, login_type, page_id FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(id, tenantId)
      .first<{ id: string; channel_type: ChannelType; login_type: ChannelLoginType; page_id: string | null }>();
    if (!existing) {
      return c.json({ error: 'Channel not found' }, 404);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const sets: string[] = [];
    const binds: any[] = [];

    if (body?.name !== undefined) {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name.length < 1 || name.length > 100) {
        return c.json({ error: 'name must be 1-100 characters' }, 400);
      }
      sets.push('name = ?');
      binds.push(name);
    }

    if (body?.status !== undefined) {
      if (!(VALID_ACCOUNT_STATUSES as readonly string[]).includes(body.status)) {
        return c.json({ error: `status must be one of: ${VALID_ACCOUNT_STATUSES.join(', ')}` }, 400);
      }
      sets.push('status = ?');
      binds.push(body.status);
    }

    if (body?.waba_id !== undefined) {
      sets.push('waba_id = ?');
      binds.push(typeof body.waba_id === 'string' && body.waba_id.trim() ? body.waba_id.trim().slice(0, 64) : null);
    }

    if (body?.login_type !== undefined) {
      if (!(VALID_IG_LOGIN_TYPES as readonly string[]).includes(body.login_type)) {
        return c.json({ error: `login_type must be one of: ${VALID_IG_LOGIN_TYPES.join(', ')}` }, 400);
      }
      sets.push('login_type = ?');
      binds.push(body.login_type);
    }

    if (body?.page_id !== undefined) {
      sets.push('page_id = ?');
      binds.push(typeof body.page_id === 'string' && body.page_id.trim() ? body.page_id.trim().slice(0, 64) : null);
    }

    if (body?.display_name !== undefined) {
      sets.push('display_name = ?');
      binds.push(typeof body.display_name === 'string' && body.display_name.trim() ? body.display_name.trim().slice(0, 100) : null);
    }

    if (body?.display_phone_number !== undefined) {
      sets.push('display_phone_number = ?');
      binds.push(
        typeof body.display_phone_number === 'string' && body.display_phone_number.trim()
          ? body.display_phone_number.trim().slice(0, 32)
          : null
      );
    }

    if (body?.token_expires_at !== undefined) {
      if (body.token_expires_at === null) {
        sets.push('token_expires_at = ?');
        binds.push(null);
      } else if (typeof body.token_expires_at === 'string' && !isNaN(Date.parse(body.token_expires_at))) {
        sets.push('token_expires_at = ?');
        binds.push(new Date(body.token_expires_at).toISOString());
      } else {
        return c.json({ error: 'token_expires_at must be a valid ISO timestamp or null' }, 400);
      }
    }

    if (body?.access_token !== undefined) {
      const token = typeof body.access_token === 'string' ? body.access_token.trim() : '';
      if (token.length < 10) {
        return c.json({ error: 'access_token must be at least 10 characters' }, 400);
      }
      if (/\s/.test(token)) {
        return c.json(
          { error: 'Access token contains spaces or line breaks. Please copy the full token cleanly from Meta.' },
          400
        );
      }
      if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY)) {
        return c.json({ error: 'Server encryption key is not configured.' }, 500);
      }
      sets.push('encrypted_access_token = ?', 'token_preview = ?', 'last_error_plain = ?');
      binds.push(await encryptAesGcm(token, c.env.ENCRYPTION_KEY as string));
      binds.push(formatTokenPreview(token));
      binds.push(null);
      if (body?.status === undefined) {
        sets.push('status = ?');
        binds.push('active');
      }
    }

    if (sets.length === 0) {
      return c.json({ error: 'Nothing to update.' }, 400);
    }

    sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
    binds.push(id, tenantId);

    await c.env.DB
      .prepare(`UPDATE channel_connections SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`)
      .bind(...binds)
      .run();

    invalidateTemplateCache(id);

    const updated = await c.env.DB
      .prepare(`SELECT ${CHANNEL_SELECT_COLS} FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .bind(id, tenantId)
      .first<any>();

    return c.json({ ok: true, channel: updated });
  });

  // ------------------------------------------------------------------
  // DELETE /api/v1/channels/:id — owner-only
  // ------------------------------------------------------------------
  router.delete('/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const res = await c.env.DB
      .prepare('DELETE FROM channel_connections WHERE id = ? AND tenant_id = ?')
      .bind(id, tenantId)
      .run();

    if ((res.meta.rows_written ?? 0) === 0) {
      return c.json({ error: 'Channel not found' }, 404);
    }

    invalidateTemplateCache(id);
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/channels/:id/test — owner-only
  // ------------------------------------------------------------------
  router.post('/:id/test', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const channel = await c.env.DB
      .prepare(
        `SELECT id, channel_type, account_id, login_type, page_id, encrypted_access_token, display_name, display_phone_number
         FROM channel_connections
         WHERE id = ? AND tenant_id = ?
         LIMIT 1`
      )
      .bind(id, tenantId)
      .first<{
        id: string;
        channel_type: ChannelType;
        account_id: string;
        login_type: ChannelLoginType;
        page_id: string | null;
        encrypted_access_token: string;
        display_name: string | null;
        display_phone_number: string | null;
      }>();

    if (!channel) {
      return c.json({ error: 'Channel not found' }, 404);
    }

    if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY)) {
      return c.json({ error: 'Server encryption key is not configured.' }, 500);
    }

    let accessToken: string;
    try {
      accessToken = await decryptAesGcm(channel.encrypted_access_token, c.env.ENCRYPTION_KEY as string);
    } catch {
      return c.json({ error: 'Could not decrypt saved token. Please paste a new access token.' }, 500);
    }

    const result = await verifyChannelConnection({
      channelType: channel.channel_type,
      accountId: channel.account_id,
      loginType: channel.login_type,
      accessToken,
      graphApiVersion: c.env.GRAPH_API_VERSION
    });

    const checkedAt = new Date().toISOString();
    const nextDisplayName = result.ok && result.displayName ? result.displayName : channel.display_name;
    const nextDisplayPhone =
      result.ok && result.displayPhoneNumber ? result.displayPhoneNumber : channel.display_phone_number;

    await c.env.DB
      .prepare(
        `UPDATE channel_connections
         SET status = ?,
             last_checked_at = ?,
             last_error_plain = ?,
             display_name = ?,
             display_phone_number = ?,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND tenant_id = ?`
      )
      .bind(
        result.status,
        checkedAt,
        result.errorPlain ?? null,
        nextDisplayName,
        nextDisplayPhone,
        channel.id,
        tenantId
      )
      .run();

    const updated = await c.env.DB
      .prepare(`SELECT ${CHANNEL_SELECT_COLS} FROM channel_connections WHERE id = ? AND tenant_id = ? LIMIT 1`)
      .bind(channel.id, tenantId)
      .first<any>();

    return c.json({
      ok: result.ok,
      status: result.status,
      last_checked_at: checkedAt,
      last_error_plain: result.errorPlain ?? null,
      channel: updated
    });
  });

  // ------------------------------------------------------------------
  // GET /api/v1/channels/:id/templates — approved WhatsApp templates (cached 10 min)
  // Accessible to owner and staff for Inbox template sending.
  // ------------------------------------------------------------------
  router.get('/:id/templates', async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    const channel = await c.env.DB
      .prepare(
        `SELECT id, channel_type, waba_id, encrypted_access_token
         FROM channel_connections
         WHERE id = ? AND tenant_id = ?
         LIMIT 1`
      )
      .bind(id, tenantId)
      .first<{
        id: string;
        channel_type: ChannelType;
        waba_id: string | null;
        encrypted_access_token: string;
      }>();

    if (!channel) {
      return c.json({ error: 'Channel not found' }, 404);
    }
    if (channel.channel_type !== 'whatsapp') {
      return c.json({ error: 'Message templates are only available for WhatsApp channels.' }, 400);
    }
    if (!channel.waba_id || !channel.waba_id.trim()) {
      return c.json(
        { error: 'WhatsApp Business Account ID (waba_id) is missing. Please add your WABA ID in Channels first.' },
        400
      );
    }
    if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY)) {
      return c.json({ error: 'Server encryption key is not configured.' }, 500);
    }

    let accessToken: string;
    try {
      accessToken = await decryptAesGcm(channel.encrypted_access_token, c.env.ENCRYPTION_KEY as string);
    } catch {
      return c.json({ error: 'Could not decrypt saved token. Please paste a new access token.' }, 500);
    }

    const res = await listApprovedWhatsAppTemplates({
      tenantId,
      channelId: channel.id,
      wabaId: channel.waba_id.trim(),
      accessToken,
      graphApiVersion: c.env.GRAPH_API_VERSION
    });

    if (!res.ok) {
      return c.json({ error: res.errorMessage || 'Could not load templates from Meta.' }, 502);
    }

    if (res.templates.length === 0) {
      return c.json({
        ok: true,
        cached: res.cached,
        templates: [],
        message: 'No approved WhatsApp templates were found for this WABA. Create and get a template approved in Meta Business Manager first.'
      });
    }

    return c.json({
      ok: true,
      cached: res.cached,
      templates: res.templates
    });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/channels/:id/send-test — send a test WhatsApp message
  // Respects Test mode allowlist so only approved test numbers are messaged.
  // ------------------------------------------------------------------
  router.post('/:id/send-test', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const id = c.req.param('id');

    let body: any = {};
    try {
      body = await c.req.json();
    } catch {
      body = {};
    }

    const channel = await c.env.DB
      .prepare(
        `SELECT id, channel_type, account_id, encrypted_access_token, status
         FROM channel_connections
         WHERE id = ? AND tenant_id = ?
         LIMIT 1`
      )
      .bind(id, tenantId)
      .first<{
        id: string;
        channel_type: ChannelType;
        account_id: string;
        encrypted_access_token: string;
        status: string;
      }>();

    if (!channel) {
      return c.json({ error: 'Channel not found' }, 404);
    }
    if (channel.channel_type !== 'whatsapp') {
      return c.json(
        { error: 'Direct test messages can only be sent from WhatsApp channels. For Instagram or Messenger, send a DM to your business account.' },
        400
      );
    }
    if (channel.status === 'disconnected') {
      return c.json({ error: 'This WhatsApp channel is disconnected. Reconnect it first.' }, 409);
    }
    if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY)) {
      return c.json({ error: 'Server encryption key is not configured.' }, 500);
    }

    const settings = await c.env.DB
      .prepare('SELECT automation_mode, allowlist_json FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<{ automation_mode: string; allowlist_json: string }>();

    let allowlist: string[] = [];
    try {
      const parsed = JSON.parse(settings?.allowlist_json || '[]');
      if (Array.isArray(parsed)) {
        allowlist = parsed.map((n) => normalizePhoneNumber(String(n))).filter(Boolean);
      }
    } catch {
      allowlist = [];
    }

    const rawTo = typeof body?.to === 'string' && body.to.trim() ? body.to.trim() : allowlist[0] || '';
    const normalizedTo = normalizePhoneNumber(rawTo);
    if (!normalizedTo || normalizedTo.length < 8 || normalizedTo.length > 16) {
      return c.json(
        { error: 'Please enter a valid WhatsApp phone number with country code (for example, +919876543210).' },
        400
      );
    }

    const mode = settings?.automation_mode || 'test';
    if (mode === 'test' && !allowlist.includes(normalizedTo)) {
      return c.json(
        {
          error:
            'In Test mode, add this phone number to your Test Allowlist in Settings (or check "Add to test allowlist") before sending a test message.'
        },
        400
      );
    }

    let accessToken: string;
    try {
      accessToken = await decryptAesGcm(channel.encrypted_access_token, c.env.ENCRYPTION_KEY as string);
    } catch {
      return c.json({ error: 'Could not decrypt saved token. Please paste a new access token.' }, 500);
    }

    const adapter = getChannelAdapter('whatsapp');
    const result = await adapter.send(
      {
        tenantId,
        channelType: 'whatsapp',
        channelAccountId: channel.account_id,
        recipientRawId: normalizedTo,
        messageType: 'text',
        body: 'OmniFlow test message: your WhatsApp channel is connected and working!',
        conversationId: `test_${channel.id}`
      },
      {
        accessToken,
        graphApiVersion: c.env.GRAPH_API_VERSION
      }
    );

    if (!result.success) {
      if (result.errorCode === 190) {
        await c.env.DB
          .prepare(
            `UPDATE channel_connections
             SET status = 'expired', last_error_plain = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
             WHERE id = ? AND tenant_id = ?`
          )
          .bind(result.errorMessage || 'Your Meta access token expired.', channel.id, tenantId)
          .run();
      }
      return c.json(
        { ok: false, error: result.errorMessage || 'Meta could not send the test message.' },
        502
      );
    }

    return c.json({
      ok: true,
      providerMessageId: result.messageId || null,
      to: normalizedTo
    });
  });

  return router;
}
