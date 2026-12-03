import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database } from '@cloudflare/workers-types';
import { honoApp } from '../apps/api/src/index.ts';
import {
  PBKDF2_ITERATIONS,
  computeKeyedLookupHash,
  encryptAesGcm,
  hashPassphrase,
  isValidEncryptionKey,
  verifyPassphrase
} from '../apps/api/src/services/crypto.ts';
import {
  isWithinBusinessHours,
  matchSingleKeyword
} from '../apps/api/src/services/automation.ts';
import { processWebhookItems } from '../apps/api/src/services/webhookPipeline.ts';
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

function setupFreshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  const migFiles = readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort();
  for (const file of migFiles) {
    db.exec(readFileSync(join('migrations', file), 'utf8'));
  }
  return db;
}

const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(7)).toString('base64');
const LOOKUP_HASH_SECRET = 'a'.repeat(64);
const META_APP_SECRET = 'audit-app-secret-12345';

function makeEnv(db: DatabaseSync, overrides: Record<string, any> = {}) {
  return {
    DB: createTestD1(db),
    ENCRYPTION_KEY,
    LOOKUP_HASH_SECRET,
    META_APP_SECRET,
    META_WEBHOOK_VERIFY_TOKEN: 'audit_verify_token_32_chars_long1',
    ...overrides
  } as any;
}

async function signPayload(bodyStr: string, secret: string): Promise<string> {
  const hmac = crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');
  return `sha256=${hmac}`;
}

describe('Comprehensive Security, Correctness & Free-Tier Audit Suite', () => {
  test('Security headers include strict CSP and session fixation revokes old cookie on login', async () => {
    const db = setupFreshDb();
    clearAppCredentialsCache();

    // 1. Setup owner
    const setupRes = await honoApp.request(
      'https://app.example.com/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://app.example.com' },
        body: JSON.stringify({ email: 'owner@clinic.in', name: 'Asha', passphrase: 'owner-secure-passphrase' })
      },
      makeEnv(db)
    );
    assert.equal(setupRes.status, 201);
    const csp = setupRes.headers.get('Content-Security-Policy') || '';
    assert.match(csp, /default-src 'self'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'none'/);
    assert.ok(setupRes.headers.get('Strict-Transport-Security'));

    const cookieHeader1 = setupRes.headers.get('Set-Cookie') || '';
    const token1 = cookieHeader1.match(/omniflow_session=([^;]+)/)?.[1] || '';
    assert.ok(token1.length > 20);
    assert.match(cookieHeader1, /HttpOnly/i);
    assert.match(cookieHeader1, /Secure/i);
    assert.match(cookieHeader1, /SameSite=Lax/i);

    // GET /auth/setup stays public and reports setupRequired: false cleanly without 401
    const checkAfter = await honoApp.request('https://app.example.com/api/v1/auth/setup', {}, makeEnv(db));
    assert.equal(checkAfter.status, 200);
    assert.equal(((await checkAfter.json()) as any).setupRequired, false);

    // 2. Re-login presenting old session cookie -> old session is revoked in D1 (anti-fixation)
    const loginRes = await honoApp.request(
      'https://app.example.com/api/v1/auth/login',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://app.example.com',
          Cookie: `omniflow_session=${token1}`
        },
        body: JSON.stringify({ email: 'owner@clinic.in', passphrase: 'owner-secure-passphrase' })
      },
      makeEnv(db)
    );
    assert.equal(loginRes.status, 200);
    const token2 = (loginRes.headers.get('Set-Cookie') || '').match(/omniflow_session=([^;]+)/)?.[1] || '';
    assert.notEqual(token2, token1);

    // Old token1 must no longer be accepted
    const staleMe = await honoApp.request(
      'https://app.example.com/api/v1/auth/me',
      { headers: { Cookie: `omniflow_session=${token1}` } },
      makeEnv(db)
    );
    assert.equal(staleMe.status, 401);

    // New token2 succeeds
    const freshMe = await honoApp.request(
      'https://app.example.com/api/v1/auth/me',
      { headers: { Cookie: `omniflow_session=${token2}` } },
      makeEnv(db)
    );
    assert.equal(freshMe.status, 200);
  });

  test('EXPLAIN QUERY PLAN proves zero full table scans across all API D1 queries', () => {
    const db = setupFreshDb();

    // Insert minimal sample rows so SQLite query planner behaves realistically
    db.exec(`
      INSERT INTO tenants (id, name, slug, is_demo) VALUES ('t1', 'Demo', 'demo', 0);
      INSERT INTO users (id, tenant_id, email, name, role, password_hash) VALUES ('u1', 't1', 'o@t.com', 'O', 'owner', 'h');
      INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
        VALUES ('c1', 't1', 'whatsapp', 'acc1', 'WA', 'v1:00:00', 'aa..bb', 'vt', 'active');
      INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, display_name)
        VALUES ('ct1', 't1', 'whatsapp', 'v1:00:00', 'lh1', 'Alice');
      INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id)
        VALUES ('cv1', 't1', 'c1', 'ct1');
    `);

    const queries: Array<[string, any[]]> = [
      // Auth & middleware
      ["SELECT id FROM users WHERE role = 'owner' LIMIT 1", []],
      ['SELECT id, name, is_demo FROM tenants WHERE is_demo = 0 ORDER BY created_at ASC LIMIT 1', []],
      ['SELECT id, name, is_demo FROM tenants WHERE id = ? LIMIT 1', ['t1']],
      ['SELECT s.id, s.tenant_id, s.expires_at, u.role FROM sessions s JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id WHERE s.token_hash = ? LIMIT 1', ['x']],
      ['SELECT failed_count, first_failed_at, locked_until FROM login_attempts WHERE tenant_id = ? AND ip_hash = ? LIMIT 1', ['t1', 'ip1']],
      ['SELECT id, tenant_id, email, name, role, password_hash, is_active FROM users WHERE tenant_id = ? AND email = ? LIMIT 1', ['t1', 'o@t.com']],
      // Setup & Credentials
      ['SELECT meta_app_id, encrypted_app_secret, webhook_verify_token FROM app_credentials WHERE tenant_id = ? LIMIT 1', ['t1']],
      ['SELECT channel_type, status, last_checked_at, last_error_plain, webhook_last_received_at FROM channel_connections WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 50', ['t1']],
      ['SELECT automation_mode, dry_run, allowlist_json FROM tenant_settings WHERE tenant_id = ? LIMIT 1', ['t1']],
      ['SELECT id FROM webhook_events WHERE tenant_id = ? LIMIT 1', ['t1']],
      // Conversations & Inbox
      ["SELECT conv.id, cc.channel_type, ct.display_name FROM conversations conv JOIN channel_connections cc ON cc.id = conv.channel_connection_id AND cc.tenant_id = conv.tenant_id LEFT JOIN contacts ct ON ct.id = conv.contact_id AND ct.tenant_id = conv.tenant_id WHERE conv.tenant_id = ? AND conv.handover_state = 'human_requested' ORDER BY conv.updated_at DESC, conv.id DESC LIMIT 25", ['t1']],
      ["SELECT COUNT(*) AS c FROM conversations WHERE tenant_id = ? AND handover_state = 'human_requested'", ['t1']],
      ['SELECT COUNT(*) AS c FROM conversations WHERE tenant_id = ? AND unread_count > 0', ['t1']],
      ['SELECT id, direction, body FROM messages WHERE tenant_id = ? AND conversation_id = ? ORDER BY created_at DESC, id DESC LIMIT 50', ['t1', 'cv1']],
      ['SELECT id FROM messages WHERE tenant_id = ? AND in_reply_to_message_id = ? LIMIT 1', ['t1', 'm1']],
      ['SELECT * FROM messages WHERE tenant_id = ? AND conversation_id = ? AND client_request_id = ? LIMIT 1', ['t1', 'cv1', 'req1']],
      // Customers
      ['SELECT ct.id, COUNT(DISTINCT conv.id) AS cc, MAX(m.created_at) AS lm FROM contacts ct LEFT JOIN conversations conv ON conv.contact_id = ct.id AND conv.tenant_id = ct.tenant_id LEFT JOIN messages m ON m.conversation_id = conv.id AND m.tenant_id = ct.tenant_id WHERE ct.tenant_id = ? GROUP BY ct.id ORDER BY ct.created_at DESC LIMIT 25', ['t1']],
      // Rules & Automation
      ["SELECT * FROM automation_rules WHERE tenant_id = ? AND is_active = 1 AND (channel_type = ? OR channel_type = 'all') ORDER BY priority DESC, created_at ASC LIMIT 100", ['t1', 'whatsapp']],
      ['SELECT * FROM automation_rules WHERE tenant_id = ? ORDER BY priority DESC, created_at ASC LIMIT 50 OFFSET 0', ['t1']],
      ["SELECT created_at FROM messages WHERE tenant_id = ? AND conversation_id = ? AND sender_type = 'human_agent' ORDER BY created_at DESC LIMIT 1", ['t1', 'cv1']],
      // Webhook pipeline
      ['SELECT id, tenant_id FROM channel_connections WHERE channel_type = ? AND account_id = ? LIMIT 1', ['whatsapp', 'acc1']],
      ['SELECT id, display_name FROM contacts WHERE tenant_id = ? AND lookup_hash = ? LIMIT 1', ['t1', 'lh1']],
      ['SELECT id, handover_state, last_customer_message_at FROM conversations WHERE tenant_id = ? AND channel_connection_id = ? AND contact_id = ? LIMIT 1', ['t1', 'c1', 'ct1']],
      ['SELECT id, delivery_status FROM messages WHERE tenant_id = ? AND channel_connection_id = ? AND provider_message_id = ? LIMIT 1', ['t1', 'c1', 'pm1']],
      ['SELECT COUNT(*) AS c FROM webhook_events WHERE tenant_id = ? AND created_at >= ?', ['t1', '2026-12-01T00:00:00Z']],
      ['DELETE FROM webhook_events WHERE retention_expires_at <= ?', ['2026-12-01T00:00:00Z']]
    ];

    for (const [sql, params] of queries) {
      const planRows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as Array<{ detail: string }>;
      const details = planRows.map((r) => r.detail).join(' | ');
      assert.equal(
        /\bSCAN\b/i.test(details),
        false,
        `Full table SCAN detected for SQL:\n${sql}\nPlan: ${details}`
      );
    }
  });

  test('Crypto key validation, PBKDF2 latency (<10ms budget) and 60s secret cache', async () => {
    // 32-byte Base64 valid; hex rejected
    assert.equal(isValidEncryptionKey(Buffer.from(crypto.randomBytes(32)).toString('base64')), true);
    assert.equal(isValidEncryptionKey(Buffer.from(crypto.randomBytes(32)).toString('hex')), false);

    // Measure warm PBKDF2-SHA256 CPU budget (10,000 iterations) averaged over 5 calls
    await hashPassphrase('warmup-passphrase', PBKDF2_ITERATIONS);
    const t0 = performance.now();
    for (let i = 0; i < 5; i++) {
      await hashPassphrase('clinic-pass-1234', PBKDF2_ITERATIONS);
    }
    const avgMs = (performance.now() - t0) / 5;
    const hashed = await hashPassphrase('clinic-pass-1234', PBKDF2_ITERATIONS);
    assert.ok(avgMs < 10, `Expected warm PBKDF2 hash < 10 ms average for Workers Free Tier, got ${avgMs.toFixed(2)} ms`);
    assert.equal(await verifyPassphrase('clinic-pass-1234', hashed), true);

    // App credentials cache test
    const db = setupFreshDb();
    clearAppCredentialsCache();
    db.exec(`INSERT INTO tenants (id, name, slug, is_demo) VALUES ('t1', 'T1', 't1', 0);`);
    const encSecret = await encryptAesGcm('secret-abc-1234', ENCRYPTION_KEY);
    db.prepare('INSERT INTO app_credentials (tenant_id, meta_app_id, encrypted_app_secret, webhook_verify_token) VALUES (?, ?, ?, ?)')
      .run('t1', 'app1', encSecret, 'verify-tok-12345678901234567890');

    const env = makeEnv(db);
    const first = await resolveWebhookSecrets(env.DB, env, 't1');
    const second = await resolveWebhookSecrets(env.DB, env, 't1');
    assert.equal(first.cacheHit, false);
    assert.equal(second.cacheHit, true);
    assert.equal(second.appSecret, 'secret-abc-1234');
  });

  test('Replay idempotency: replaying identical batch 3 times across WA, IG, Messenger yields exactly 1 reply per inbound message', async () => {
    const db = setupFreshDb();
    clearAppCredentialsCache();
    db.exec(`
      INSERT INTO tenants (id, name, slug, is_demo) VALUES ('t1', 'T1', 't1', 0);
      INSERT INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language)
        VALUES ('t1', 'live', 1, '[]', 'en');
      INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active)
        VALUES ('r_all', 't1', 'Greeting', 'all', 'keyword', '{"keywords":["hello"],"match":"contains"}', 'text', '{"en":"Hello there!"}', 100, 1);
    `);

    const tok = await encryptAesGcm('EAAG-DUMMY-TOKEN-123456789', ENCRYPTION_KEY);
    db.prepare(`INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('ch_wa', 't1', 'whatsapp', 'wa_phone_1', 'WA', ?, 'EAAG..6789', 'vt', 'active')`).run(tok);
    db.prepare(`INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('ch_ig', 't1', 'instagram', 'ig_acc_1', 'IG', ?, 'EAAG..6789', 'vt', 'active')`).run(tok);
    db.prepare(`INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('ch_fb', 't1', 'messenger', 'fb_page_1', 'FB', ?, 'EAAG..6789', 'vt', 'active')`).run(tok);

    const payloads = {
      whatsapp: JSON.stringify({
        object: 'whatsapp_business_account',
        entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: 'wa_phone_1' }, messages: [{ id: 'wa_m1', from: '919876543210', timestamp: '1710000000', type: 'text', text: { body: 'hello' } }] } }] }]
      }),
      instagram: JSON.stringify({
        object: 'instagram',
        entry: [{ id: 'ig_acc_1', messaging: [{ sender: { id: 'ig_user_1' }, recipient: { id: 'ig_acc_1' }, timestamp: 1710000000000, message: { mid: 'ig_m1', text: 'hello' } }] }]
      }),
      messenger: JSON.stringify({
        object: 'page',
        entry: [{ id: 'fb_page_1', messaging: [{ sender: { id: 'fb_psid_1' }, recipient: { id: 'fb_page_1' }, timestamp: 1710000000000, message: { mid: 'fb_m1', text: 'hello' } }] }]
      })
    };

    const env = makeEnv(db);
    for (const [channel, bodyStr] of Object.entries(payloads)) {
      const sig = await signPayload(bodyStr, META_APP_SECRET);
      for (let i = 0; i < 3; i++) {
        const res = await honoApp.request(
          `/api/v1/webhooks/${channel}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig },
            body: bodyStr
          },
          env
        );
        assert.equal(res.status, 200);
      }
      const inCount = db.prepare(`SELECT COUNT(*) AS c FROM messages m JOIN channel_connections cc ON cc.id = m.channel_connection_id WHERE cc.channel_type = ? AND m.direction = 'inbound'`).get(channel) as any;
      const outCount = db.prepare(`SELECT COUNT(*) AS c FROM messages m JOIN channel_connections cc ON cc.id = m.channel_connection_id WHERE cc.channel_type = ? AND m.direction = 'outbound'`).get(channel) as any;
      assert.equal(inCount.c, 1, `${channel} expected exactly 1 inbound message after 3 replays`);
      assert.equal(outCount.c, 1, `${channel} expected exactly 1 outbound reply after 3 replays`);
    }
  });

  test('Handover race guard stops bot reply when staff takes over mid-flight', async () => {
    const db = setupFreshDb();
    db.exec(`
      INSERT INTO tenants (id, name, slug, is_demo) VALUES ('t1', 'T1', 't1', 0);
      INSERT INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language)
        VALUES ('t1', 'live', 1, '[]', 'en');
      INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active)
        VALUES ('r_hi', 't1', 'Hi', 'all', 'keyword', '{"keywords":["hi"],"match":"contains"}', 'text', '{"en":"Auto hi!"}', 100, 1);
    `);
    const tok = await encryptAesGcm('EAAG-DUMMY-TOKEN-123456789', ENCRYPTION_KEY);
    db.prepare(`INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('ch_1', 't1', 'whatsapp', 'wa_1', 'WA', ?, 'EAAG..6789', 'vt', 'active')`).run(tok);

    const senderLookupHash = await computeKeyedLookupHash('919999888877', LOOKUP_HASH_SECRET);
    db.prepare(
      `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, display_name) VALUES ('ct_1', 't1', 'whatsapp', 'v1:00:00', ?, 'R')`
    ).run(senderLookupHash);
    db.exec(`
      INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, handover_state) VALUES ('cv_1', 't1', 'ch_1', 'ct_1', 'bot');
    `);

    // Simulate a race: right as automation_rules are queried, a staff member clicks Take over -> human_assigned
    const baseD1 = createTestD1(db);
    let raceTriggered = false;
    const racingDb = {
      prepare(sql: string) {
        if (!raceTriggered && sql.includes('FROM automation_rules')) {
          raceTriggered = true;
          db.exec("UPDATE conversations SET handover_state = 'human_assigned' WHERE id = 'cv_1'");
        }
        return baseD1.prepare(sql);
      }
    } as unknown as D1Database;

    const racingEnv = { ...makeEnv(db), DB: racingDb };

    await processWebhookItems(racingEnv, 'whatsapp', [{
      kind: 'message',
      tenantId: 't1',
      channelId: 'ch_1',
      event: {
        tenantId: 't1',
        channelType: 'whatsapp',
        channelAccountId: 'wa_1',
        providerEventId: 'wamid.race1',
        dedupeKey: 'wamid.race1',
        senderRawId: '919999888877',
        messageType: 'text',
        body: 'hi',
        timestampUtc: new Date().toISOString(),
        rawSummary: { type: 'text' }
      }
    }]);

    assert.equal(raceTriggered, true);
    const botReplies = db.prepare(`SELECT COUNT(*) AS c FROM messages WHERE direction = 'outbound' AND sender_type = 'bot'`).get() as any;
    assert.equal(botReplies.c, 0, 'Bot must abort reply when staff takes over mid-flight');
  });

  test('Business hours across timezones & midnight-crossing schedules + Malayalam NFC/ZWJ/Manglish', () => {
    // 1. Asia/Kolkata (UTC+5:30): 10:00Z is 15:30 IST -> inside 09..20; 16:00Z is 21:30 IST -> outside 09..20
    const istHours = JSON.stringify({ startHour: 9, endHour: 20, timezone: 'Asia/Kolkata' });
    assert.equal(isWithinBusinessHours(istHours, new Date('2026-12-03T10:00:00.000Z')), true);
    assert.equal(isWithinBusinessHours(istHours, new Date('2026-12-03T16:00:00.000Z')), false);

    // 2. Second timezone (America/New_York UTC-5 in Dec): 18:00Z = 13:00 EST
    const nyHours = JSON.stringify({ startHour: 9, endHour: 17, timezone: 'America/New_York' });
    assert.equal(isWithinBusinessHours(nyHours, new Date('2026-12-03T18:00:00.000Z')), true);
    assert.equal(isWithinBusinessHours(nyHours, new Date('2026-12-03T23:00:00.000Z')), false);

    // 3. Midnight-crossing hours in UTC (20:00 to 04:00)
    const nightHours = JSON.stringify({ startHour: 20, endHour: 4, timezone: 'UTC' });
    assert.equal(isWithinBusinessHours(nightHours, new Date('2026-12-03T21:30:00.000Z')), true);
    assert.equal(isWithinBusinessHours(nightHours, new Date('2026-12-03T02:15:00.000Z')), true);
    assert.equal(isWithinBusinessHours(nightHours, new Date('2026-12-03T12:00:00.000Z')), false);
    assert.equal(isWithinBusinessHours(nightHours, new Date('2026-12-03T04:00:00.000Z')), false);

    // 4. Malayalam NFC / NFD normalization
    const kwNfc = 'വില'.normalize('NFC');
    const txtNfd = 'ഈ മരുന്നിന്റെ വില എത്രയാണ്?'.normalize('NFD');
    assert.equal(matchSingleKeyword(txtNfd, kwNfc, 'contains'), true);

    // 5. Malayalam chillu ZWJ variant (ന് + virama + ZWJ === ൻ) & stray ZWNJ removal
    const atomicChillu = 'ടോക്കൺ'; // contains atomic ൺ
    const zwjChillu = 'ടോക്കണ്\u200D'; // decomposed ണ്‍
    assert.equal(matchSingleKeyword(zwjChillu, atomicChillu, 'exact'), true);
    assert.equal(matchSingleKeyword('സ\u200Cമയം എപ്പോൾ ആണ്?', 'സമയം', 'contains'), true);

    // 6. Mixed Manglish phrasing
    assert.equal(matchSingleKeyword('clinic സമയം ETHRA മണി വരെ?', 'ethra', 'contains'), true);
    assert.equal(matchSingleKeyword('clinic സമയം ETHRA മണി വരെ?', 'സമയം', 'contains'), true);
  });
});
