import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database } from '@cloudflare/workers-types';
import { honoApp } from '../apps/api/src/index.ts';
import { clearAppCredentialsCache, resolveWebhookSecrets } from '../apps/api/src/services/credentials.ts';

function createTestD1(db: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      return {
        bind(...args: any[]) {
          return {
            async run() {
              const info = db.prepare(sql).run(...args);
              return { success: true, meta: { rows_written: Number(info.changes) } };
            },
            async all<T = any>() {
              const rows = db.prepare(sql).all(...args) as T[];
              return { success: true, results: rows };
            },
            async first<T = any>(col?: string): Promise<T | null> {
              const row = db.prepare(sql).get(...args) as any;
              if (!row) return null;
              return col ? row[col] : (row as T);
            }
          };
        },
        async run() {
          const info = db.prepare(sql).run();
          return { success: true, meta: { rows_written: Number(info.changes) } };
        },
        async all<T = any>() {
          const rows = db.prepare(sql).all() as T[];
          return { success: true, results: rows };
        },
        async first<T = any>(col?: string): Promise<T | null> {
          const row = db.prepare(sql).get() as any;
          if (!row) return null;
          return col ? row[col] : (row as T);
        }
      };
    }
  } as unknown as D1Database;
}

const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(11)).toString('base64');
const LOOKUP_HASH_SECRET = 'c'.repeat(64);

async function signHmac(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return 'sha256=' + Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function makeEnv(db: DatabaseSync, overrides: Record<string, any> = {}) {
  return {
    DB: createTestD1(db),
    ENCRYPTION_KEY,
    LOOKUP_HASH_SECRET,
    ...overrides
  };
}

describe('Meta App Credentials, Cache & D1/Env Webhook Verification Tests', () => {
  let db: DatabaseSync;
  let ownerCookie = '';

  beforeEach(async () => {
    clearAppCredentialsCache();
    db = new DatabaseSync(':memory:');
    for (const file of [
      '0001_initial_schema.sql',
      '0002_tenant_settings.sql',
      '0003_automation_settings.sql',
      '0004_auth_sessions.sql',
      '0005_app_credentials.sql',
      '0006_channel_and_inbox_columns.sql',
      '0007_channels_human_agent_and_idempotency.sql'
    ]) {
      db.exec(readFileSync(join(process.cwd(), 'migrations', file), 'utf-8'));
    }

    const setupRes = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@meta.test', passphrase: 'strong-passphrase-1234' })
      },
      makeEnv(db)
    );
    const setCookie = setupRes.headers.get('Set-Cookie')!;
    ownerCookie = setCookie.split(';')[0];
  });

  test('Meta app credentials encrypt app_secret at rest, generate 32-char verify token, and never leak secrets in API responses', async () => {
    const rawAppSecret = 'meta_app_secret_super_sensitive_9988';
    const putRes = await honoApp.request(
      '/api/v1/settings/meta-app',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: ownerCookie,
          'X-OmniFlow-CSRF': '1'
        },
        body: JSON.stringify({
          meta_app_id: '123456789012345',
          app_secret: rawAppSecret
        })
      },
      makeEnv(db)
    );
    assert.equal(putRes.status, 200);
    const putText = await putRes.text();
    assert.equal(putText.includes(rawAppSecret), false, 'raw app secret must never appear in PUT response');

    const putJson = JSON.parse(putText);
    assert.equal(putJson.meta_app_id, '123456789012345');
    assert.equal(putJson.app_secret_status, 'set');
    assert.equal(putJson.verify_token_status, 'set');
    assert.ok(putJson.verify_token_preview);

    // Check D1 row directly: encrypted_app_secret starts with v1: and verify token is 32 chars
    const dbRow = db.prepare('SELECT encrypted_app_secret, webhook_verify_token FROM app_credentials LIMIT 1').get() as any;
    assert.ok(dbRow.encrypted_app_secret.startsWith('v1:'));
    assert.equal(dbRow.encrypted_app_secret.includes(rawAppSecret), false);
    assert.equal(dbRow.webhook_verify_token.length, 32);

    // GET /settings/meta-app never leaks raw app_secret or raw webhook_verify_token
    const getRes = await honoApp.request(
      '/api/v1/settings/meta-app',
      { method: 'GET', headers: { Cookie: ownerCookie } },
      makeEnv(db)
    );
    assert.equal(getRes.status, 200);
    const getText = await getRes.text();
    assert.equal(getText.includes(rawAppSecret), false);
    assert.equal(getText.includes(dbRow.webhook_verify_token), false);

    // Explicit generate verify-token endpoint returns a new 32-char token for copying to Meta
    const genRes = await honoApp.request(
      '/api/v1/settings/meta-app/verify-token',
      {
        method: 'POST',
        headers: { Cookie: ownerCookie, 'X-OmniFlow-CSRF': '1' }
      },
      makeEnv(db)
    );
    assert.equal(genRes.status, 200);
    const genJson: any = await genRes.json();
    assert.equal(genJson.webhook_verify_token.length, 32);
    assert.notEqual(genJson.webhook_verify_token, dbRow.webhook_verify_token);
  });

  test('Webhooks verify challenge and raw-body HMAC using D1-stored app_credentials (WhatsApp, IG, Messenger)', async () => {
    const d1AppSecret = 'd1_stored_meta_secret_abc123';
    const d1VerifyToken = 'd1_verify_token_32chars_01234567';

    await honoApp.request(
      '/api/v1/settings/meta-app',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie, 'X-OmniFlow-CSRF': '1' },
        body: JSON.stringify({
          meta_app_id: 'app_1',
          app_secret: d1AppSecret,
          webhook_verify_token: d1VerifyToken
        })
      },
      makeEnv(db)
    );

    // Add a WhatsApp channel connection so webhook_last_received_at can be observed
    await honoApp.request(
      '/api/v1/channels',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie, 'X-OmniFlow-CSRF': '1' },
        body: JSON.stringify({
          channel_type: 'whatsapp',
          account_id: '555666777',
          access_token: 'EAAG-CHANNEL-TOKEN-123456'
        })
      },
      makeEnv(db)
    );

    // GET verify handshake uses D1 verify token even when env META_WEBHOOK_VERIFY_TOKEN is unset or different
    for (const ep of ['/api/v1/webhooks/whatsapp', '/api/v1/webhooks/instagram', '/api/v1/webhooks/facebook']) {
      const ok = await honoApp.request(
        `${ep}?hub.mode=subscribe&hub.verify_token=${d1VerifyToken}&hub.challenge=chal_99`,
        { method: 'GET' },
        makeEnv(db, { META_WEBHOOK_VERIFY_TOKEN: 'wrong_env_fallback' })
      );
      assert.equal(ok.status, 200, `${ep} should verify against D1 verify token`);
      assert.equal(await ok.text(), 'chal_99');

      const bad = await honoApp.request(
        `${ep}?hub.mode=subscribe&hub.verify_token=wrong_env_fallback&hub.challenge=chal_99`,
        { method: 'GET' },
        makeEnv(db, { META_WEBHOOK_VERIFY_TOKEN: 'wrong_env_fallback' })
      );
      assert.equal(bad.status, 403);
    }

    // POST HMAC uses D1 encrypted_app_secret (with META_APP_SECRET unset)
    const waPayload = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '555666777' },
                contacts: [{ profile: { name: 'Customer' }, wa_id: '919876543210' }],
                messages: [{ from: '919876543210', id: 'wamid.D1SECRET_1', timestamp: '1710000000', text: { body: 'Hi' }, type: 'text' }]
              }
            }
          ]
        }
      ]
    });
    const sig = await signHmac(d1AppSecret, waPayload);
    const postRes = await honoApp.request(
      '/api/v1/webhooks/whatsapp',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig },
        body: waPayload
      },
      makeEnv(db)
    );
    assert.equal(postRes.status, 200);

    const ch = db.prepare("SELECT webhook_last_received_at FROM channel_connections WHERE account_id = '555666777'").get() as any;
    assert.ok(ch.webhook_last_received_at, 'webhook_last_received_at must be updated on valid webhook');
  });

  test('Webhooks fall back to env secrets when D1 app_credentials is not set, and 60s cache prevents repeated D1/AES decrypt', async () => {
    // 1. Env fallback works when app_credentials has no row
    const envOnly = makeEnv(db, {
      META_APP_SECRET: 'env_fallback_secret',
      META_WEBHOOK_VERIFY_TOKEN: 'env_fallback_verify'
    });
    const getFallback = await honoApp.request(
      '/api/v1/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=env_fallback_verify&hub.challenge=42',
      { method: 'GET' },
      envOnly
    );
    assert.equal(getFallback.status, 200);
    assert.equal(await getFallback.text(), '42');

    // 2. Cache behavior: save D1 secret, resolve once (cacheHit=false), resolve again (cacheHit=true)
    clearAppCredentialsCache();
    await honoApp.request(
      '/api/v1/settings/meta-app',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: ownerCookie, 'X-OmniFlow-CSRF': '1' },
        body: JSON.stringify({ app_secret: 'cached_secret_value_123', webhook_verify_token: 'cached_verify_token_12345' })
      },
      makeEnv(db)
    );

    const r1 = await resolveWebhookSecrets(createTestD1(db), makeEnv(db) as any);
    assert.equal(r1.cacheHit, false);
    assert.equal(r1.appSecret, 'cached_secret_value_123');

    const r2 = await resolveWebhookSecrets(createTestD1(db), makeEnv(db) as any);
    assert.equal(r2.cacheHit, true);
    assert.equal(r2.appSecret, 'cached_secret_value_123');
  });
});
