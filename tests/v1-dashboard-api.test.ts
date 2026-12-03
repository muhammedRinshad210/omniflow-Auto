import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database } from '@cloudflare/workers-types';
import { honoApp } from '../apps/api/src/index.ts';
import {
  computeKeyedLookupHash,
  encryptAesGcm,
  hashPassphrase,
  hashSessionToken
} from '../apps/api/src/services/crypto.ts';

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

const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(13)).toString('base64');
const LOOKUP_HASH_SECRET = 'd'.repeat(64);
const TOKEN_A = 'tenant_a_session_token_001';
const TOKEN_B = 'tenant_b_session_token_002';

function makeEnv(db: DatabaseSync) {
  return {
    DB: createTestD1(db),
    ENCRYPTION_KEY,
    LOOKUP_HASH_SECRET
  };
}

async function reqA(db: DatabaseSync, path: string, method: string = 'GET', body?: any) {
  return honoApp.request(
    path,
    {
      method,
      headers: {
        'Content-Type': 'application/json',
        Cookie: `omniflow_session=${TOKEN_A}`,
        'X-OmniFlow-CSRF': '1'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    },
    makeEnv(db)
  );
}

async function reqB(db: DatabaseSync, path: string, method: string = 'GET', body?: any) {
  return honoApp.request(
    path,
    {
      method,
      headers: {
        'Content-Type': 'application/json',
        Cookie: `omniflow_session=${TOKEN_B}`,
        'X-OmniFlow-CSRF': '1'
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    },
    makeEnv(db)
  );
}

describe('Dashboard v1 REST API, Channels Test, Setup Status, Pagination & Tenant Isolation Tests', () => {
  let db: DatabaseSync;
  const realFetch = globalThis.fetch;

  after(() => {
    globalThis.fetch = realFetch;
  });

  beforeEach(async () => {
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

    // Tenant A (primary)
    db.prepare("INSERT INTO tenants (id, name, slug) VALUES ('ten_a', 'Tenant A', 'ten-a')").run();
    db.prepare(
      `INSERT INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language)
       VALUES ('ten_a', 'test', 1, '["919876543210"]', 'ml')`
    ).run();
    const pwA = await hashPassphrase('owner-a-passphrase');
    db.prepare(
      `INSERT INTO users (id, tenant_id, email, name, role, password_hash)
       VALUES ('usr_a', 'ten_a', 'a@test.local', 'Owner A', 'owner', ?)`
    ).run(pwA);
    db.prepare(
      `INSERT INTO sessions (id, tenant_id, user_id, token_hash, expires_at)
       VALUES ('ses_a', 'ten_a', 'usr_a', ?, '2099-01-01T00:00:00.000Z')`
    ).run(await hashSessionToken(TOKEN_A, LOOKUP_HASH_SECRET));

    // Tenant B (isolation check)
    db.prepare("INSERT INTO tenants (id, name, slug) VALUES ('ten_b', 'Tenant B', 'ten-b')").run();
    const pwB = await hashPassphrase('owner-b-passphrase');
    db.prepare(
      `INSERT INTO users (id, tenant_id, email, name, role, password_hash)
       VALUES ('usr_b', 'ten_b', 'b@test.local', 'Owner B', 'owner', ?)`
    ).run(pwB);
    db.prepare(
      `INSERT INTO sessions (id, tenant_id, user_id, token_hash, expires_at)
       VALUES ('ses_b', 'ten_b', 'usr_b', ?, '2099-01-01T00:00:00.000Z')`
    ).run(await hashSessionToken(TOKEN_B, LOOKUP_HASH_SECRET));
  });

  test('Channels CRUD & POST /channels/:id/test (success + error 190 + IG/Messenger codes, no secret leakage)', async () => {
    const rawToken = 'EAAG-CHANNEL-SECRET-TOKEN-9988';
    const createRes = await reqA(db, '/api/v1/channels', 'POST', {
      channel_type: 'whatsapp',
      account_id: '100200300',
      waba_id: '900800700',
      name: 'Clinic WA',
      access_token: rawToken
    });
    assert.equal(createRes.status, 201);
    const createText = await createRes.text();
    assert.equal(createText.includes(rawToken), false);
    const { channel } = JSON.parse(createText);
    assert.equal(channel.token_preview, 'EAAG...9988');
    assert.equal(channel.waba_id, '900800700');

    // Mock Graph API success
    let calledAuth = '';
    let calledUrl = '';
    (globalThis as any).fetch = async (url: any, init: any) => {
      calledUrl = String(url);
      calledAuth = init.headers.Authorization;
      return new Response(
        JSON.stringify({ id: '100200300', display_phone_number: '+91 98765 43210', verified_name: 'Mist Clinic' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const testOk = await reqA(db, `/api/v1/channels/${channel.id}/test`, 'POST', {});
    assert.equal(testOk.status, 200);
    const testOkJson: any = await testOk.json();
    assert.equal(testOkJson.ok, true);
    assert.equal(testOkJson.status, 'active');
    assert.equal(testOkJson.channel.display_name, 'Mist Clinic');
    assert.equal(testOkJson.channel.display_phone_number, '+91 98765 43210');
    assert.ok(testOkJson.last_checked_at);
    assert.equal(calledAuth, `Bearer ${rawToken}`);
    assert.ok(calledUrl.includes('/100200300?fields='));
    assert.equal(calledUrl.includes(rawToken), false, 'token must never be in URL query');

    // Mock Meta Error 190 (expired token)
    (globalThis as any).fetch = async () =>
      new Response(JSON.stringify({ error: { code: 190, message: 'Token expired' } }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' }
      });

    const test190 = await reqA(db, `/api/v1/channels/${channel.id}/test`, 'POST', {});
    assert.equal(test190.status, 200);
    const test190Json: any = await test190.json();
    assert.equal(test190Json.ok, false);
    assert.equal(test190Json.status, 'expired');
    assert.ok(test190Json.last_error_plain.includes('expired'));

    // Create Instagram channel & test error code 230 mapping
    const igRes = await reqA(db, '/api/v1/channels', 'POST', {
      channel_type: 'instagram',
      account_id: '17841400001',
      access_token: 'IG-SECRET-TOKEN-1234'
    });
    const igId = ((await igRes.json()) as any).channel.id;
    (globalThis as any).fetch = async () =>
      new Response(JSON.stringify({ error: { code: 230, message: 'Permissions error' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' }
      });
    const igTest: any = await (await reqA(db, `/api/v1/channels/${igId}/test`, 'POST', {})).json();
    assert.equal(igTest.ok, false);
    assert.equal(igTest.status, 'disconnected');
    assert.ok(igTest.last_error_plain.includes('permission'));
  });

  test('GET /api/v1/setup/status computes complete checklist from DB', async () => {
    await reqA(db, '/api/v1/settings/meta-app', 'PUT', {
      meta_app_id: 'meta_app_999',
      app_secret: 'secret_value_12345'
    });
    await reqA(db, '/api/v1/channels', 'POST', {
      channel_type: 'whatsapp',
      account_id: 'wa_1',
      access_token: 'EAAG-TEST-TOKEN-1234'
    });
    db.prepare("UPDATE channel_connections SET webhook_last_received_at = '2026-11-30T10:00:00.000Z' WHERE tenant_id = 'ten_a'").run();

    const res = await reqA(db, '/api/v1/setup/status');
    assert.equal(res.status, 200);
    const json: any = await res.json();
    assert.equal(json.ownerCreated, true);
    assert.equal(json.metaAppSaved, true);
    assert.equal(json.metaApp.appSecretSet, true);
    assert.equal(json.channels.whatsapp.connected, true);
    assert.equal(json.channels.whatsapp.validToken, true);
    assert.equal(json.channels.whatsapp.webhookReceived, true);
    assert.equal(json.channels.instagram.connected, false);
    assert.equal(json.callbacks.whatsapp, 'http://localhost/api/v1/webhooks/whatsapp');
    assert.equal(json.callbacks.instagram, 'http://localhost/api/v1/webhooks/instagram');
    assert.equal(json.callbacks.messenger, 'http://localhost/api/v1/webhooks/messenger');
    assert.equal(json.webhookEverReceived, true);
    assert.equal(json.automation.mode, 'test');
    assert.equal(json.automation.allowlistSet, true);
  });

  test('Conversations pagination, filters (all|needs_human|unread), O(1) unread index, messages ?before=, handover & reply', async () => {
    db.prepare(
      `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
       VALUES ('conn_a', 'ten_a', 'whatsapp', '999', 'WA', 'v1:a:b', 'EAAG...1234', 'tok', 'active')`
    ).run();

    const enc1 = await encryptAesGcm('919876543210', ENCRYPTION_KEY);
    const hash1 = await computeKeyedLookupHash('919876543210', LOOKUP_HASH_SECRET);
    db.prepare(
      `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, phone_number_masked, display_name)
       VALUES ('cnt_1', 'ten_a', 'whatsapp', ?, ?, '+91 98**** 3210', 'Priya')`
    ).run(enc1, hash1);

    const enc2 = await encryptAesGcm('919876543211', ENCRYPTION_KEY);
    const hash2 = await computeKeyedLookupHash('919876543211', LOOKUP_HASH_SECRET);
    db.prepare(
      `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, phone_number_masked, display_name)
       VALUES ('cnt_2', 'ten_a', 'whatsapp', ?, ?, '+91 98**** 3211', 'Rahul')`
    ).run(enc2, hash2);

    db.prepare(
      `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, handover_state, last_customer_message_at, last_message_preview, unread_count, updated_at)
       VALUES
         ('conv_1', 'ten_a', 'conn_a', 'cnt_1', 'human_requested', '2026-11-30T10:00:00.000Z', 'Need help', 2, '2026-11-30T10:00:00.000Z'),
         ('conv_2', 'ten_a', 'conn_a', 'cnt_2', 'bot', '2026-11-30T09:00:00.000Z', 'Hi', 0, '2026-11-30T09:00:00.000Z')`
    ).run();

    // Verify SQLite uses our partial index for unread counts
    const plan = db
      .prepare("EXPLAIN QUERY PLAN SELECT COUNT(*) FROM conversations WHERE tenant_id = 'ten_a' AND unread_count > 0")
      .all() as any[];
    assert.ok(JSON.stringify(plan).includes('idx_conversations_unread_nonzero'));

    // Cursor pagination limit=1
    const p1: any = await (await reqA(db, '/api/v1/conversations?filter=all&limit=1')).json();
    assert.equal(p1.conversations.length, 1);
    assert.equal(p1.conversations[0].id, 'conv_1');
    assert.equal(p1.hasMore, true);
    assert.ok(p1.nextCursor);
    assert.ok(p1.conversations[0].care_window_expires_at);
    assert.equal(p1.counts.needs_human, 1);
    assert.equal(p1.counts.unread, 1);

    const p2: any = await (await reqA(db, `/api/v1/conversations?filter=all&limit=1&cursor=${encodeURIComponent(p1.nextCursor)}`)).json();
    assert.equal(p2.conversations.length, 1);
    assert.equal(p2.conversations[0].id, 'conv_2');
    assert.equal(p2.hasMore, false);

    // Filter needs_human & unread
    const nh: any = await (await reqA(db, '/api/v1/conversations?filter=needs_human')).json();
    assert.equal(nh.conversations.length, 1);
    assert.equal(nh.conversations[0].id, 'conv_1');

    const ur: any = await (await reqA(db, '/api/v1/conversations?filter=unread')).json();
    assert.equal(ur.conversations.length, 1);
    assert.equal(ur.conversations[0].id, 'conv_1');

    // Messages ?before= pagination
    for (let i = 1; i <= 3; i++) {
      db.prepare(
        `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, body, created_at)
         VALUES (?, 'ten_a', 'conv_1', 'conn_a', 'inbound', 'customer', 'text', ?, ?)`
      ).run(`msg_${i}`, `Message ${i}`, `2026-11-30T10:0${i}:00.000Z`);
    }

    const mPage1: any = await (await reqA(db, '/api/v1/conversations/conv_1/messages?limit=2')).json();
    assert.equal(mPage1.messages.length, 2);
    assert.equal(mPage1.messages[0].id, 'msg_2');
    assert.equal(mPage1.messages[1].id, 'msg_3');
    assert.equal(mPage1.hasMore, true);

    const mPage2: any = await (await reqA(db, `/api/v1/conversations/conv_1/messages?limit=2&before=${encodeURIComponent(mPage1.nextBefore)}`)).json();
    assert.equal(mPage2.messages.length, 1);
    assert.equal(mPage2.messages[0].id, 'msg_1');
    assert.equal(mPage2.hasMore, false);

    // Handover assign & resolve + mark read
    const assignRes = await reqA(db, '/api/v1/conversations/conv_1/handover/assign', 'POST', {});
    assert.equal(assignRes.status, 200);
    assert.equal(((await assignRes.json()) as any).state, 'human_assigned');

    const resolveRes = await reqA(db, '/api/v1/conversations/conv_1/handover/resolve', 'POST', {});
    assert.equal(resolveRes.status, 200);
    assert.equal(((await resolveRes.json()) as any).state, 'bot');

    const readRes = await reqA(db, '/api/v1/conversations/conv_1/read', 'POST', {});
    assert.equal(readRes.status, 200);
    const convRow = db.prepare("SELECT unread_count FROM conversations WHERE id = 'conv_1'").get() as any;
    assert.equal(convRow.unread_count, 0);
  });

  test('Customers search by name and normalized phone via keyed HMAC, Rules CRUD + dry test, Automation settings, and Usage', async () => {
    const enc = await encryptAesGcm('919876543210', ENCRYPTION_KEY);
    const hash = await computeKeyedLookupHash('919876543210', LOOKUP_HASH_SECRET);
    db.prepare(
      `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, phone_number_masked, display_name)
       VALUES ('cnt_s1', 'ten_a', 'whatsapp', ?, ?, '+91 98**** 3210', 'Anjali Clinic')`
    ).run(enc, hash);

    // Phone search with formatted input (+91 98765-43210)
    const byPhone: any = await (await reqA(db, '/api/v1/customers?q=%2B91%2098765-43210')).json();
    assert.equal(byPhone.customers.length, 1);
    assert.equal(byPhone.customers[0].display_name, 'Anjali Clinic');
    assert.equal(JSON.stringify(byPhone).includes('919876543210'), false);

    // Name search
    const byName: any = await (await reqA(db, '/api/v1/customers?q=anjali&channel=whatsapp')).json();
    assert.equal(byName.customers.length, 1);

    // Rules CRUD + dry test (never inserts into messages)
    const ruleRes = await reqA(db, '/api/v1/rules', 'POST', {
      name: 'Malayalam Pricing',
      channel_type: 'whatsapp',
      trigger_type: 'keyword',
      trigger_config_json: { keywords: ['price', 'വില'], match: 'contains' },
      response_content_json: { en: 'Price is Rs 500', ml: 'വില 500 രൂപ' },
      priority: 50
    });
    assert.equal(ruleRes.status, 201);

    const dryTest: any = await (await reqA(db, '/api/v1/rules/test', 'POST', { text: 'വില എത്ര?', channel: 'whatsapp' })).json();
    assert.equal(dryTest.matched, true);
    assert.equal(dryTest.replyText, 'വില 500 രൂപ');
    assert.equal((db.prepare('SELECT COUNT(*) AS c FROM messages').get() as any).c, 0, 'dry test must never insert messages');

    // Automation settings GET/PUT
    const setRes: any = await (
      await reqA(db, '/api/v1/settings/automation', 'PUT', {
        automation_mode: 'live',
        dry_run: 0,
        allowlist: ['919876543210'],
        default_language: 'en'
      })
    ).json();
    assert.equal(setRes.settings.automation_mode, 'live');
    assert.equal(setRes.settings.dry_run, 0);

    // Usage endpoint
    const usage: any = await (await reqA(db, '/api/v1/usage')).json();
    assert.equal(usage.ok, true);
    assert.equal(usage.requests.label, 'plenty');
    assert.equal(usage.writes.label, 'plenty');
    assert.equal(usage.storage.label, 'plenty');
  });

  test('Tenant isolation on every new v1 route: Tenant B cannot read or mutate Tenant A resources', async () => {
    const chRes: any = await (
      await reqA(db, '/api/v1/channels', 'POST', {
        channel_type: 'whatsapp',
        account_id: 'wa_iso_1',
        access_token: 'EAAG-TENANT-A-SECRET-1234'
      })
    ).json();
    const chId = chRes.channel.id;

    const ruleRes: any = await (
      await reqA(db, '/api/v1/rules', 'POST', {
        name: 'A Rule',
        channel_type: 'whatsapp',
        trigger_type: 'keyword',
        trigger_config_json: { keywords: ['secret'], match: 'contains' },
        response_content_json: { en: 'Tenant A secret reply' },
        priority: 10
      })
    ).json();
    const ruleId = ruleRes.rule.id;

    await reqA(db, '/api/v1/settings/meta-app', 'PUT', {
      meta_app_id: 'app_A_only',
      app_secret: 'secret_A_only_123'
    });

    const enc = await encryptAesGcm('919000000001', ENCRYPTION_KEY);
    const hash = await computeKeyedLookupHash('919000000001', LOOKUP_HASH_SECRET);
    db.prepare(
      `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, phone_number_masked, display_name)
       VALUES ('cnt_a_iso', 'ten_a', 'whatsapp', ?, ?, '+91 90**** 0001', 'Tenant A Customer')`
    ).run(enc, hash);
    db.prepare(
      `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, handover_state, last_message_preview, unread_count)
       VALUES ('conv_a_iso', 'ten_a', ?, 'cnt_a_iso', 'human_requested', 'Secret A msg', 1)`
    ).run(chId);

    // Tenant B sees empty lists and 404 on Tenant A IDs
    assert.equal(((await (await reqB(db, '/api/v1/channels')).json()) as any).channels.length, 0);
    assert.equal((await reqB(db, `/api/v1/channels/${chId}`, 'PUT', { name: 'Hacked' })).status, 404);
    assert.equal((await reqB(db, `/api/v1/channels/${chId}`, 'DELETE')).status, 404);
    assert.equal((await reqB(db, `/api/v1/channels/${chId}/test`, 'POST', {})).status, 404);

    assert.equal(((await (await reqB(db, '/api/v1/settings/meta-app')).json()) as any).meta_app_id, '');
    assert.equal(((await (await reqB(db, '/api/v1/settings/automation')).json()) as any).settings, null);
    assert.equal(((await (await reqB(db, '/api/v1/setup/status')).json()) as any).metaAppSaved, false);

    assert.equal(((await (await reqB(db, '/api/v1/conversations')).json()) as any).conversations.length, 0);
    assert.equal((await reqB(db, '/api/v1/conversations/conv_a_iso/messages')).status, 404);
    assert.equal((await reqB(db, '/api/v1/conversations/conv_a_iso/read', 'POST', {})).status, 404);
    assert.equal((await reqB(db, '/api/v1/conversations/conv_a_iso/handover/assign', 'POST', {})).status, 404);
    assert.equal((await reqB(db, '/api/v1/conversations/conv_a_iso/handover/resolve', 'POST', {})).status, 404);
    assert.equal((await reqB(db, '/api/v1/conversations/conv_a_iso/reply', 'POST', { text: 'hijack' })).status, 404);

    assert.equal(((await (await reqB(db, '/api/v1/customers')).json()) as any).customers.length, 0);
    assert.equal(((await (await reqB(db, '/api/v1/rules')).json()) as any).rules.length, 0);
    assert.equal((await reqB(db, `/api/v1/rules/${ruleId}`, 'PUT', { name: 'x', channel_type: 'whatsapp', trigger_type: 'default_fallback', response_content_json: { en: 'x' } })).status, 404);
    assert.equal((await reqB(db, `/api/v1/rules/${ruleId}`, 'DELETE')).status, 404);
    assert.equal(((await (await reqB(db, '/api/v1/rules/test', 'POST', { text: 'secret', channel: 'whatsapp' })).json()) as any).matched, false);
    assert.equal(((await (await reqB(db, '/api/v1/usage')).json()) as any).requests.estimateToday, 0);
  });
});
