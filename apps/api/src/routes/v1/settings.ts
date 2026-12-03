import { Hono } from 'hono';
import type { AppHonoEnv } from '../../types/env.ts';
import { requireOwner } from '../../middleware/auth.ts';
import {
  encryptAesGcm,
  formatTokenPreview,
  generateVerifyToken,
  isValidEncryptionKey
} from '../../services/crypto.ts';
import { invalidateAppCredentialsCache } from '../../services/credentials.ts';
import {
  upsertTenantAutomationSettings,
  validateAutomationSettingsPayload
} from '../../services/validators.ts';

function formatMetaAppResponse(row: {
  meta_app_id: string;
  encrypted_app_secret: string | null;
  webhook_verify_token: string;
  updated_at: string;
} | null) {
  const appSecretSet = Boolean(row?.encrypted_app_secret);
  const verifyTokenSet = Boolean(row?.webhook_verify_token);
  return {
    meta_app_id: row?.meta_app_id || '',
    app_secret_status: appSecretSet ? ('set' as const) : ('not_set' as const),
    app_secret_configured: appSecretSet,
    verify_token_status: verifyTokenSet ? ('set' as const) : ('not_set' as const),
    verify_token_preview: row?.webhook_verify_token ? formatTokenPreview(row.webhook_verify_token) : null,
    updated_at: row?.updated_at || null
  };
}

export function createSettingsRouter() {
  const router = new Hono<AppHonoEnv>();

  // All settings routes are owner-only
  router.use('*', requireOwner);

  // ------------------------------------------------------------------
  // GET /api/v1/settings/meta-app
  // ------------------------------------------------------------------
  router.get('/meta-app', async (c) => {
    const tenantId = c.get('tenantId');
    const row = await c.env.DB
      .prepare(
        `SELECT meta_app_id, encrypted_app_secret, webhook_verify_token, updated_at
         FROM app_credentials WHERE tenant_id = ? LIMIT 1`
      )
      .bind(tenantId)
      .first<{
        meta_app_id: string;
        encrypted_app_secret: string | null;
        webhook_verify_token: string;
        updated_at: string;
      }>();

    return c.json({ ok: true, ...formatMetaAppResponse(row) });
  });

  // ------------------------------------------------------------------
  // PUT /api/v1/settings/meta-app
  // ------------------------------------------------------------------
  router.put('/meta-app', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    if (!body || typeof body !== 'object') {
      return c.json({ error: 'Body must be a JSON object.' }, 400);
    }

    let metaAppId: string | undefined;
    if (body.meta_app_id !== undefined) {
      if (typeof body.meta_app_id !== 'string' || body.meta_app_id.trim().length > 64) {
        return c.json({ error: 'Meta App ID must be up to 64 characters.' }, 400);
      }
      metaAppId = body.meta_app_id.trim();
    }

    let encryptedSecret: string | undefined;
    if (body.app_secret !== undefined && body.app_secret !== null && String(body.app_secret).trim() !== '') {
      const secret = String(body.app_secret).trim();
      if (secret.length < 8 || secret.length > 256) {
        return c.json({ error: 'Meta App Secret must be between 8 and 256 characters.' }, 400);
      }
      if (!isValidEncryptionKey(c.env.ENCRYPTION_KEY)) {
        return c.json({ error: 'Server encryption key is not configured.' }, 500);
      }
      encryptedSecret = await encryptAesGcm(secret, c.env.ENCRYPTION_KEY as string);
    }

    let verifyToken: string | undefined;
    if (body.webhook_verify_token !== undefined && body.webhook_verify_token !== null) {
      const tok = String(body.webhook_verify_token).trim();
      if (tok.length < 8 || tok.length > 128) {
        return c.json({ error: 'Webhook Verify Token must be between 8 and 128 characters.' }, 400);
      }
      verifyToken = tok;
    }

    const existing = await db
      .prepare(
        `SELECT tenant_id, meta_app_id, encrypted_app_secret, webhook_verify_token
         FROM app_credentials WHERE tenant_id = ? LIMIT 1`
      )
      .bind(tenantId)
      .first<{
        tenant_id: string;
        meta_app_id: string;
        encrypted_app_secret: string | null;
        webhook_verify_token: string;
      }>();

    const nextAppId = metaAppId !== undefined ? metaAppId : (existing?.meta_app_id ?? '');
    const nextEncryptedSecret = encryptedSecret !== undefined ? encryptedSecret : (existing?.encrypted_app_secret ?? null);
    const nextVerifyToken =
      body.regenerate_verify_token === true
        ? generateVerifyToken(32)
        : (verifyToken !== undefined ? verifyToken : (existing?.webhook_verify_token ?? generateVerifyToken(32)));

    if (existing) {
      await db
        .prepare(
          `UPDATE app_credentials
           SET meta_app_id = ?, encrypted_app_secret = ?, webhook_verify_token = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE tenant_id = ?`
        )
        .bind(nextAppId, nextEncryptedSecret, nextVerifyToken, tenantId)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO app_credentials (tenant_id, meta_app_id, encrypted_app_secret, webhook_verify_token)
           VALUES (?, ?, ?, ?)`
        )
        .bind(tenantId, nextAppId, nextEncryptedSecret, nextVerifyToken)
        .run();
    }

    invalidateAppCredentialsCache(tenantId);

    const updated = await db
      .prepare(
        `SELECT meta_app_id, encrypted_app_secret, webhook_verify_token, updated_at
         FROM app_credentials WHERE tenant_id = ? LIMIT 1`
      )
      .bind(tenantId)
      .first<{
        meta_app_id: string;
        encrypted_app_secret: string | null;
        webhook_verify_token: string;
        updated_at: string;
      }>();

    return c.json({ ok: true, ...formatMetaAppResponse(updated) });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/settings/meta-app/verify-token — generate a fresh 32-char token
  // ------------------------------------------------------------------
  router.post('/meta-app/verify-token', async (c) => {
    const tenantId = c.get('tenantId');
    const db = c.env.DB;
    const newToken = generateVerifyToken(32);

    const existing = await db
      .prepare('SELECT tenant_id FROM app_credentials WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<{ tenant_id: string }>();

    if (existing) {
      await db
        .prepare(
          `UPDATE app_credentials
           SET webhook_verify_token = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE tenant_id = ?`
        )
        .bind(newToken, tenantId)
        .run();
    } else {
      await db
        .prepare(
          `INSERT INTO app_credentials (tenant_id, meta_app_id, encrypted_app_secret, webhook_verify_token)
           VALUES (?, '', NULL, ?)`
        )
        .bind(tenantId, newToken)
        .run();
    }

    invalidateAppCredentialsCache(tenantId);

    return c.json({
      ok: true,
      webhook_verify_token: newToken,
      verify_token_preview: formatTokenPreview(newToken)
    });
  });

  // ------------------------------------------------------------------
  // GET /api/v1/settings/automation
  // ------------------------------------------------------------------
  router.get('/automation', async (c) => {
    const tenantId = c.get('tenantId');
    const settings = await c.env.DB
      .prepare('SELECT * FROM tenant_settings WHERE tenant_id = ? LIMIT 1')
      .bind(tenantId)
      .first<any>();

    return c.json({ ok: true, settings: settings || null });
  });

  // ------------------------------------------------------------------
  // PUT /api/v1/settings/automation
  // ------------------------------------------------------------------
  router.put('/automation', async (c) => {
    const tenantId = c.get('tenantId');
    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const check = validateAutomationSettingsPayload(body);
    if (!check.valid || !check.normalized) {
      return c.json({ error: check.error }, 400);
    }

    const updated = await upsertTenantAutomationSettings(c.env.DB, tenantId, check.normalized);
    return c.json({ ok: true, settings: updated });
  });

  return router;
}
