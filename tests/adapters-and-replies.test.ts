import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database } from '@cloudflare/workers-types';
import { honoApp } from '../apps/api/src/index.ts';
import { whatsappAdapter } from '../apps/api/src/adapters/whatsapp/client.ts';
import { instagramAdapter } from '../apps/api/src/adapters/instagram/client.ts';
import { messengerAdapter } from '../apps/api/src/adapters/messenger/client.ts';
import { clearTemplateCache } from '../apps/api/src/adapters/whatsapp/templates.ts';
import { clearAppCredentialsCache } from '../apps/api/src/services/credentials.ts';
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

const APP_SECRET = 'adapter_test_app_secret';
const VERIFY_TOKEN = 'adapter_test_verify_token';
const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(17)).toString('base64');
const LOOKUP_HASH_SECRET = 'c'.repeat(64);
const TOKEN_A = 'adapter_session_a_001';
const TOKEN_B = 'adapter_session_b_002';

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
    META_APP_SECRET: APP_SECRET,
    META_WEBHOOK_VERIFY_TOKEN: VERIFY_TOKEN,
    ENCRYPTION_KEY,
    LOOKUP_HASH_SECRET,
    GRAPH_API_VERSION: 'v22.0',
    ...overrides
  };
}

async function reqA(db: DatabaseSync, path: string, method: string = 'GET', body?: any, extraHeaders: Record<string, string> = {}) {
  return honoApp.request(
    path,
    {
      method,
      headers: {
        'Content-Type': 'application/json',
        Cookie: `omniflow_session=${TOKEN_A}`,
        'X-OmniFlow-CSRF': '1',
        ...extraHeaders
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

describe('ChannelAdapter Layer, IG/Messenger Webhooks, Window/HUMAN_AGENT, Idempotency & Templates', () => {
  let db: DatabaseSync;
  const realFetch = globalThis.fetch;

  after(() => {
    globalThis.fetch = realFetch;
  });

  beforeEach(async () => {
    clearAppCredentialsCache();
    clearTemplateCache();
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

    // Tenant A
    db.prepare("INSERT INTO tenants (id, name, slug) VALUES ('ten_a', 'Clinic A', 'clinic-a')").run();
    db.prepare(
      `INSERT INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language, human_agent_tag_enabled)
       VALUES ('ten_a', 'live', 0, '[]', 'en', 0)`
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

    // Tenant B
    db.prepare("INSERT INTO tenants (id, name, slug) VALUES ('ten_b', 'Clinic B', 'clinic-b')").run();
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

  // --------------------------------------------------------------------------
  // 1. ChannelAdapter unit tests (WhatsApp, Instagram, Messenger)
  // --------------------------------------------------------------------------
  describe('ChannelAdapter parseWebhook, send & mapError', () => {
    test('WhatsApp adapter implements ChannelAdapter (parse, send, error mapping with retryable)', async () => {
      const parsed = whatsappAdapter.parseWebhook({
        object: 'whatsapp_business_account',
        entry: [
          {
            changes: [
              {
                field: 'messages',
                value: {
                  metadata: { phone_number_id: '1001' },
                  contacts: [{ profile: { name: 'Priya' } }],
                  messages: [{ from: '919876543210', id: 'wamid.1', timestamp: '1710000000', type: 'text', text: { body: 'Hi' } }]
                }
              }
            ]
          }
        ]
      });
      assert.equal(parsed.length, 1);
      assert.equal(parsed[0].channelType, 'whatsapp');
      assert.equal(parsed[0].senderRawId, '919876543210');

      const mockFetch: typeof fetch = async () =>
        new Response(JSON.stringify({ messages: [{ id: 'wamid.SENT1' }] }), { status: 200 });
      const sendRes = await whatsappAdapter.send(
        {
          tenantId: 'ten_a',
          channelType: 'whatsapp',
          channelAccountId: '1001',
          recipientRawId: '919876543210',
          messageType: 'text',
          body: 'Hello!',
          conversationId: 'conv_1'
        },
        { accessToken: 'tok_wa', fetchFn: mockFetch }
      );
      assert.equal(sendRes.success, true);
      assert.equal(sendRes.messageId, 'wamid.SENT1');

      assert.equal(whatsappAdapter.mapError({ error: { code: 130429 } }).retryable, true);
      assert.equal(whatsappAdapter.mapError({ error: { code: 190 } }).retryable, false);
      assert.ok(whatsappAdapter.mapError({ error: { code: 131047 } }).message.includes('24 hours'));
      assert.equal(whatsappAdapter.mapError(new Error('network down')).retryable, true);
    });

    test('Instagram adapter supports both instagram_login and facebook_login hosts + error mapping', async () => {
      // instagram_login -> graph.instagram.com/{ig_user_id}/messages
      let calledUrl = '';
      let calledBody: any = null;
      const mockFetch: typeof fetch = async (url, init) => {
        calledUrl = String(url);
        calledBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ message_id: 'ig_sent_1' }), { status: 200 });
      };

      const resIgLogin = await instagramAdapter.send(
        {
          tenantId: 'ten_a',
          channelType: 'instagram',
          channelAccountId: '178414001',
          recipientRawId: 'IGSID_1',
          messageType: 'text',
          body: 'Hi IG!',
          useHumanAgentTag: true,
          conversationId: 'c1'
        },
        { accessToken: 'ig_tok', loginType: 'instagram_login', graphApiVersion: 'v22.0', fetchFn: mockFetch }
      );
      assert.equal(resIgLogin.success, true);
      assert.equal(calledUrl, 'https://graph.instagram.com/v22.0/178414001/messages');
      assert.equal(calledBody.tag, 'HUMAN_AGENT');

      // facebook_login without page_id returns plain-language error
      const missingPage = await instagramAdapter.send(
        {
          tenantId: 'ten_a',
          channelType: 'instagram',
          channelAccountId: '178414001',
          recipientRawId: 'IGSID_1',
          messageType: 'text',
          body: 'Hi IG!',
          conversationId: 'c1'
        },
        { accessToken: 'fb_tok', loginType: 'facebook_login', pageId: null, fetchFn: mockFetch }
      );
      assert.equal(missingPage.success, false);
      assert.ok(missingPage.errorMessage?.includes('Facebook Page ID'));

      // facebook_login with page_id -> graph.facebook.com/{page_id}/messages
      const resFbLogin = await instagramAdapter.send(
        {
          tenantId: 'ten_a',
          channelType: 'instagram',
          channelAccountId: '178414001',
          recipientRawId: 'IGSID_1',
          messageType: 'text',
          body: 'Hi via Page!',
          conversationId: 'c1'
        },
        { accessToken: 'fb_tok', loginType: 'facebook_login', pageId: '99887766', graphApiVersion: 'v22.0', fetchFn: mockFetch }
      );
      assert.equal(resFbLogin.success, true);
      assert.equal(calledUrl, 'https://graph.facebook.com/v22.0/99887766/messages');

      // Error mapping checks
      for (const code of [190, 10, 200, 230, 100, 803, 551, 10900, 10903, 2018278]) {
        const mapped = instagramAdapter.mapError({ error: { code } });
        assert.equal(mapped.retryable, false, `IG code ${code} should not be retryable`);
        assert.ok(mapped.message.length > 10);
      }
      for (const code of [4, 17, 613]) {
        assert.equal(instagramAdapter.mapError({ error: { code } }).retryable, true);
      }
      assert.ok(instagramAdapter.mapError({ error: { code: 10, error_subcode: 2534022 } }).message.includes('24-hour'));
    });

    test('Messenger adapter parses message + postback + delivery + read watermark, sends to /{page_id}/messages', async () => {
      const inbound = messengerAdapter.parseWebhook({
        object: 'page',
        entry: [
          {
            id: 'PAGE_123',
            messaging: [
              { sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_123' }, timestamp: 1710000001000, message: { mid: 'm_echo', text: 'echo', is_echo: true } },
              { sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_123' }, timestamp: 1710000002000, message: { mid: 'm_att', attachments: [{ type: 'image', payload: { url: 'https://x' } }] } },
              { sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_123' }, timestamp: 1710000003000, postback: { title: 'Book Appointment', payload: 'BOOK_NOW' } }
            ]
          }
        ]
      });
      assert.equal(inbound.length, 2, 'echo must be skipped');
      assert.equal(inbound[0].messageType, 'image');
      assert.equal(inbound[0].body, '[IMAGE received]');
      assert.equal(inbound[1].body, 'Book Appointment');
      assert.equal(inbound[1].dedupeKey, 'postback:PSID_1:1710000003000:Book Appointment');

      const statuses = messengerAdapter.parseStatusEvents!({
        object: 'page',
        entry: [
          {
            id: 'PAGE_123',
            messaging: [
              { sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_123' }, timestamp: 1710000010000, delivery: { mids: ['m_out_1'], watermark: 1710000010000 } },
              { sender: { id: 'PSID_1' }, recipient: { id: 'PAGE_123' }, timestamp: 1710000020000, read: { watermark: 1710000020000 } }
            ]
          }
        ]
      });
      assert.equal(statuses.length, 2);
      assert.equal(statuses[0].status, 'delivered');
      assert.equal(statuses[0].providerMessageId, 'm_out_1');
      assert.equal(statuses[1].status, 'read');
      assert.equal(statuses[1].watermarkMs, 1710000020000);

      let calledUrl = '';
      let calledBody: any = null;
      const mockFetch: typeof fetch = async (url, init) => {
        calledUrl = String(url);
        calledBody = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({ message_id: 'fb_sent_1' }), { status: 200 });
      };

      const sent = await messengerAdapter.send(
        {
          tenantId: 'ten_a',
          channelType: 'messenger',
          channelAccountId: 'PAGE_123',
          recipientRawId: 'PSID_1',
          messageType: 'text',
          body: 'Hi from Page!',
          conversationId: 'c2'
        },
        { accessToken: 'page_tok', graphApiVersion: 'v22.0', fetchFn: mockFetch }
      );
      assert.equal(sent.success, true);
      assert.equal(calledUrl, 'https://graph.facebook.com/v22.0/PAGE_123/messages');
      assert.equal(calledBody.messaging_type, 'RESPONSE');

      // HUMAN_AGENT mode on Messenger
      await messengerAdapter.send(
        {
          tenantId: 'ten_a',
          channelType: 'messenger',
          channelAccountId: 'PAGE_123',
          recipientRawId: 'PSID_1',
          messageType: 'text',
          body: 'Human follow-up',
          useHumanAgentTag: true,
          conversationId: 'c2'
        },
        { accessToken: 'page_tok', graphApiVersion: 'v22.0', fetchFn: mockFetch }
      );
      assert.equal(calledBody.messaging_type, 'MESSAGE_TAG');
      assert.equal(calledBody.tag, 'HUMAN_AGENT');

      for (const code of [190, 10, 200, 230, 100, 803, 551, 10900, 10903, 2018001, 2018278]) {
        assert.equal(messengerAdapter.mapError({ error: { code } }).retryable, false);
      }
      for (const code of [4, 17, 613]) {
        assert.equal(messengerAdapter.mapError({ error: { code } }).retryable, true);
      }
    });
  });

  // --------------------------------------------------------------------------
  // 2. Messenger canonical webhook + postback + delivery + read + allowlist
  // --------------------------------------------------------------------------
  describe('Messenger /api/v1/webhooks/messenger & Test-Mode Allowlist', () => {
    test('Canonical /webhooks/messenger handles GET verify, postback auto-reply, delivery & read watermark updates, and test-mode PSID allowlist', async () => {
      const encToken = await encryptAesGcm('PAGE_ACCESS_TOKEN_1234', ENCRYPTION_KEY);
      db.prepare(
        `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
         VALUES ('conn_fb', 'ten_a', 'messenger', 'PAGE_999', 'Clinic Page', ?, 'PAGE...1234', 'tok', 'active')`
      ).run(encToken);

      db.prepare(
        `INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active)
         VALUES ('rule_pb', 'ten_a', 'Booking', 'messenger', 'keyword', '{"keywords":["book"],"match":"contains"}', 'text', '{"en":"Booking confirmed!"}', 10, 1)`
      ).run();

      // Enable test-mode with PSID allowlist (alphanumeric PSID must NOT be stripped to digits!)
      db.prepare("UPDATE tenant_settings SET automation_mode = 'test', dry_run = 0, allowlist_json = '[\"PSID_ALLOWED\"]' WHERE tenant_id = 'ten_a'").run();

      // GET verification
      const getRes = await honoApp.request(
        `/api/v1/webhooks/messenger?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=chal_fb`,
        { method: 'GET' },
        makeEnv(db)
      );
      assert.equal(getRes.status, 200);
      assert.equal(await getRes.text(), 'chal_fb');

      // Mock Graph API outbound send
      let sentToPsid = '';
      (globalThis as any).fetch = async (_url: any, init: any) => {
        const body = JSON.parse(String(init?.body));
        sentToPsid = body.recipient.id;
        return new Response(JSON.stringify({ message_id: 'mid.OUTBOUND_FB_1' }), { status: 200 });
      };

      // Blocked PSID (not in allowlist) sends postback -> stored inbound, NO outbound
      const blockedPayload = JSON.stringify({
        object: 'page',
        entry: [{ id: 'PAGE_999', messaging: [{ sender: { id: 'PSID_BLOCKED' }, recipient: { id: 'PAGE_999' }, timestamp: 1710000001000, postback: { title: 'Book now', payload: 'BOOK' } }] }]
      });
      await honoApp.request(
        '/api/v1/webhooks/messenger',
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': await signHmac(APP_SECRET, blockedPayload) }, body: blockedPayload },
        makeEnv(db)
      );
      assert.equal(sentToPsid, '');

      // Allowed PSID sends postback -> triggers rule & sends via /{page_id}/messages
      const allowedPayload = JSON.stringify({
        object: 'page',
        entry: [{ id: 'PAGE_999', messaging: [{ sender: { id: 'PSID_ALLOWED' }, recipient: { id: 'PAGE_999' }, timestamp: 1710000002000, postback: { title: 'Book slot', payload: 'BOOK' } }] }]
      });
      await honoApp.request(
        '/api/v1/webhooks/messenger',
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': await signHmac(APP_SECRET, allowedPayload) }, body: allowedPayload },
        makeEnv(db)
      );
      assert.equal(sentToPsid, 'PSID_ALLOWED');

      const outMsg1 = db.prepare("SELECT id, delivery_status FROM messages WHERE provider_message_id = 'mid.OUTBOUND_FB_1'").get() as any;
      assert.equal(outMsg1.delivery_status, 'sent');

      // Delivery webhook marks mid.OUTBOUND_FB_1 as 'delivered'
      const delivPayload = JSON.stringify({
        object: 'page',
        entry: [{ id: 'PAGE_999', messaging: [{ sender: { id: 'PSID_ALLOWED' }, recipient: { id: 'PAGE_999' }, timestamp: 1710000005000, delivery: { mids: ['mid.OUTBOUND_FB_1'], watermark: 1710000005000 } }] }]
      });
      await honoApp.request(
        '/api/v1/webhooks/messenger',
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': await signHmac(APP_SECRET, delivPayload) }, body: delivPayload },
        makeEnv(db)
      );
      const outMsg2 = db.prepare("SELECT delivery_status FROM messages WHERE id = ?").get(outMsg1.id) as any;
      assert.equal(outMsg2.delivery_status, 'delivered');

      // Read watermark in future marks outbound message as 'read'
      const futureWatermark = Date.now() + 60_000;
      const readPayload = JSON.stringify({
        object: 'page',
        entry: [{ id: 'PAGE_999', messaging: [{ sender: { id: 'PSID_ALLOWED' }, recipient: { id: 'PAGE_999' }, timestamp: futureWatermark, read: { watermark: futureWatermark } }] }]
      });
      await honoApp.request(
        '/api/v1/webhooks/messenger',
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': await signHmac(APP_SECRET, readPayload) }, body: readPayload },
        makeEnv(db)
      );
      const outMsg3 = db.prepare("SELECT delivery_status FROM messages WHERE id = ?").get(outMsg1.id) as any;
      assert.equal(outMsg3.delivery_status, 'read');
    });

    test('Instagram test-mode allowlist matches IGSID strings accurately', async () => {
      db.prepare(
        `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
         VALUES ('conn_ig', 'ten_a', 'instagram', 'IG_ACC_1', 'IG', 'v1:a:b', 'IGXX...1234', 'tok', 'active')`
      ).run();
      db.prepare(
        `INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active)
         VALUES ('rule_ig', 'ten_a', 'IG Hi', 'instagram', 'keyword', '{"keywords":["hi"],"match":"contains"}', 'text', '{"en":"Hey IG!"}', 10, 1)`
      ).run();
      db.prepare("UPDATE tenant_settings SET automation_mode = 'test', dry_run = 1, allowlist_json = '[\"IGSID_ALPHA\"]' WHERE tenant_id = 'ten_a'").run();

      const p1 = JSON.stringify({
        object: 'instagram',
        entry: [{ id: 'IG_ACC_1', messaging: [{ sender: { id: 'IGSID_BETA' }, recipient: { id: 'IG_ACC_1' }, timestamp: 1710000001, message: { mid: 'ig_m1', text: 'hi' } }] }]
      });
      await honoApp.request(
        '/api/v1/webhooks/instagram',
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': await signHmac(APP_SECRET, p1) }, body: p1 },
        makeEnv(db)
      );
      assert.equal((db.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction = 'outbound'").get() as any).c, 0);

      const p2 = JSON.stringify({
        object: 'instagram',
        entry: [{ id: 'IG_ACC_1', messaging: [{ sender: { id: 'IGSID_ALPHA' }, recipient: { id: 'IG_ACC_1' }, timestamp: 1710000002, message: { mid: 'ig_m2', text: 'hi' } }] }]
      });
      await honoApp.request(
        '/api/v1/webhooks/instagram',
        { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': await signHmac(APP_SECRET, p2) }, body: p2 },
        makeEnv(db)
      );
      assert.equal((db.prepare("SELECT COUNT(*) AS c FROM messages WHERE direction = 'outbound'").get() as any).c, 1);
    });
  });

  // --------------------------------------------------------------------------
  // 3. Human Agent Replies, Care Window, HUMAN_AGENT Tag, Idempotency & Templates
  // --------------------------------------------------------------------------
  describe('POST /conversations/:id/messages, Care Window, HUMAN_AGENT & WhatsApp Templates', () => {
    test('Idempotency key prevents duplicate sends and sets handover_state = human_assigned', async () => {
      const encToken = await encryptAesGcm('EAAG_WA_TOKEN_1234', ENCRYPTION_KEY);
      const encWaId = await encryptAesGcm('919876543210', ENCRYPTION_KEY);
      const hash = await computeKeyedLookupHash('919876543210', LOOKUP_HASH_SECRET);

      db.prepare(
        `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, waba_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
         VALUES ('conn_wa', 'ten_a', 'whatsapp', '111222', 'WABA_99', 'WA', ?, 'EAAG...1234', 'tok', 'active')`
      ).run(encToken);
      db.prepare(
        `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, phone_number_masked, display_name)
         VALUES ('cnt_wa', 'ten_a', 'whatsapp', ?, ?, '+91 98**** 3210', 'Priya')`
      ).run(encWaId, hash);
      db.prepare(
        `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, handover_state, last_customer_message_at)
         VALUES ('conv_wa', 'ten_a', 'conn_wa', 'cnt_wa', 'bot', ?)`
      ).run(new Date(Date.now() - 3600_000).toISOString());

      let fetchCalls = 0;
      (globalThis as any).fetch = async () => {
        fetchCalls += 1;
        return new Response(JSON.stringify({ messages: [{ id: `wamid.STAFF_${fetchCalls}` }] }), { status: 200 });
      };

      const r1 = await reqA(db, '/api/v1/conversations/conv_wa/messages', 'POST', {
        text: 'Hello, staff here!',
        client_request_id: 'req-uuid-001'
      });
      assert.equal(r1.status, 200);
      const j1: any = await r1.json();
      assert.equal(j1.message.sender_type, 'human_agent');
      assert.equal(fetchCalls, 1);

      const convRow = db.prepare("SELECT handover_state FROM conversations WHERE id = 'conv_wa'").get() as any;
      assert.equal(convRow.handover_state, 'human_assigned', 'staff reply pauses bot');

      // Retry with same client_request_id -> deduplicated without calling Meta API again
      const r2 = await reqA(db, '/api/v1/conversations/conv_wa/messages', 'POST', {
        text: 'Hello, staff here!',
        client_request_id: 'req-uuid-001'
      });
      assert.equal(r2.status, 200);
      const j2: any = await r2.json();
      assert.equal(j2.deduplicated, true);
      assert.equal(j2.message.id, j1.message.id);
      assert.equal(fetchCalls, 1, 'Meta API must NOT be called twice for same idempotency key');
    });

    test('24h window blocks WhatsApp text (prompts template); IG/Messenger use HUMAN_AGENT between 24h-7d only when enabled; >7d hard-blocked', async () => {
      const encToken = await encryptAesGcm('EAAG_TOKEN_1234', ENCRYPTION_KEY);
      const encSender = await encryptAesGcm('USER_ID_123', ENCRYPTION_KEY);
      const hash = await computeKeyedLookupHash('USER_ID_123', LOOKUP_HASH_SECRET);

      db.prepare(
        `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, login_type, name, encrypted_access_token, token_preview, webhook_verify_token, status)
         VALUES
           ('conn_wa', 'ten_a', 'whatsapp', '111', 'instagram_login', 'WA', ?, 'EAAG...1234', 'tok', 'active'),
           ('conn_ig', 'ten_a', 'instagram', '222', 'instagram_login', 'IG', ?, 'EAAG...1234', 'tok', 'active'),
           ('conn_fb', 'ten_a', 'messenger', '333', 'instagram_login', 'FB', ?, 'EAAG...1234', 'tok', 'active')`
      ).run(encToken, encToken, encToken);

      db.prepare(
        `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash)
         VALUES
           ('cnt_u', 'ten_a', 'instagram', ?, ?),
           ('cnt_u2', 'ten_a', 'messenger', ?, ?)`
      ).run(encSender, hash, encSender, hash);

      const twoDaysAgo = new Date(Date.now() - 48 * 3600_000).toISOString();
      const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600_000).toISOString();

      db.prepare(
        `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, last_customer_message_at)
         VALUES
           ('conv_wa_2d', 'ten_a', 'conn_wa', 'cnt_u', ?),
           ('conv_ig_2d', 'ten_a', 'conn_ig', 'cnt_u', ?),
           ('conv_fb_2d', 'ten_a', 'conn_fb', 'cnt_u', ?),
           ('conv_fb_8d', 'ten_a', 'conn_fb', 'cnt_u2', ?)`
      ).run(twoDaysAgo, twoDaysAgo, twoDaysAgo, eightDaysAgo);

      // With human_agent_tag_enabled = 0, all 2-day-old threads are blocked with 409
      const waBlocked = await reqA(db, '/api/v1/conversations/conv_wa_2d/messages', 'POST', { text: 'Hi' });
      assert.equal(waBlocked.status, 409);
      assert.ok(((await waBlocked.json()) as any).error.includes('template'));

      const igBlocked = await reqA(db, '/api/v1/conversations/conv_ig_2d/messages', 'POST', { text: 'Hi' });
      assert.equal(igBlocked.status, 409);
      assert.ok(((await igBlocked.json()) as any).error.includes('Human Agent'));

      const fbBlocked = await reqA(db, '/api/v1/conversations/conv_fb_2d/messages', 'POST', { text: 'Hi' });
      assert.equal(fbBlocked.status, 409);

      // Enable human_agent_tag_enabled = 1 via settings/automation
      await reqA(db, '/api/v1/settings/automation', 'PUT', {
        automation_mode: 'live',
        dry_run: 0,
        human_agent_tag_enabled: 1
      });

      const sentPayloads: any[] = [];
      (globalThis as any).fetch = async (_url: any, init: any) => {
        sentPayloads.push(JSON.parse(String(init?.body)));
        return new Response(JSON.stringify({ message_id: `mid.${sentPayloads.length}` }), { status: 200 });
      };

      // IG & Messenger succeed with HUMAN_AGENT tag for 2-day-old threads
      const igOk: any = await (await reqA(db, '/api/v1/conversations/conv_ig_2d/messages', 'POST', { text: 'Human IG reply' })).json();
      assert.equal(igOk.ok, true);
      assert.equal(igOk.usedHumanAgentTag, true);
      assert.equal(sentPayloads[0].tag, 'HUMAN_AGENT');

      const fbOk: any = await (await reqA(db, '/api/v1/conversations/conv_fb_2d/messages', 'POST', { text: 'Human FB reply' })).json();
      assert.equal(fbOk.ok, true);
      assert.equal(fbOk.usedHumanAgentTag, true);
      assert.equal(sentPayloads[1].messaging_type, 'MESSAGE_TAG');
      assert.equal(sentPayloads[1].tag, 'HUMAN_AGENT');

      // WhatsApp still blocked after 24h; > 7 days still hard-blocked on Messenger even with tag enabled
      assert.equal((await reqA(db, '/api/v1/conversations/conv_wa_2d/messages', 'POST', { text: 'Hi' })).status, 409);
      const fb8d = await reqA(db, '/api/v1/conversations/conv_fb_8d/messages', 'POST', { text: 'Too late' });
      assert.equal(fb8d.status, 409);
      assert.ok(((await fb8d.json()) as any).error.includes('7 days'));
    });

    test('WhatsApp GET /channels/:id/templates (10-min cache, missing waba_id, empty templates) and POST send-template + tenant isolation', async () => {
      const encToken = await encryptAesGcm('EAAG_WA_TOKEN_1234', ENCRYPTION_KEY);
      const encWaId = await encryptAesGcm('919876543210', ENCRYPTION_KEY);
      const hash = await computeKeyedLookupHash('919876543210', LOOKUP_HASH_SECRET);

      db.prepare(
        `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, waba_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
         VALUES
           ('conn_wa_no_waba', 'ten_a', 'whatsapp', '111', NULL, 'WA No WABA', ?, 'EAAG...1234', 'tok', 'active'),
           ('conn_wa_waba', 'ten_a', 'whatsapp', '222', 'WABA_123', 'WA With WABA', ?, 'EAAG...1234', 'tok', 'active')`
      ).run(encToken, encToken);
      db.prepare(
        `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash)
         VALUES ('cnt_wa_t', 'ten_a', 'whatsapp', ?, ?)`
      ).run(encWaId, hash);
      // Closed 24h window (3 days ago)
      db.prepare(
        `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, handover_state, last_customer_message_at)
         VALUES ('conv_wa_closed', 'ten_a', 'conn_wa_waba', 'cnt_wa_t', 'bot', ?)`
      ).run(new Date(Date.now() - 72 * 3600_000).toISOString());

      // Missing waba_id -> plain-language 400
      const noWaba = await reqA(db, '/api/v1/channels/conn_wa_no_waba/templates');
      assert.equal(noWaba.status, 400);
      assert.ok(((await noWaba.json()) as any).error.includes('WABA ID'));

      // Fetch approved templates (cached 10 min)
      let metaCalls = 0;
      (globalThis as any).fetch = async (url: any) => {
        metaCalls += 1;
        if (String(url).includes('/message_templates')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'tpl_1', name: 'appointment_reminder', language: 'en_US', category: 'UTILITY', status: 'APPROVED', components: [] }]
            }),
            { status: 200 }
          );
        }
        return new Response(JSON.stringify({ messages: [{ id: 'wamid.TEMPLATE_1' }] }), { status: 200 });
      };

      const tpl1: any = await (await reqA(db, '/api/v1/channels/conn_wa_waba/templates')).json();
      assert.equal(tpl1.templates.length, 1);
      assert.equal(tpl1.cached, false);
      assert.equal(metaCalls, 1);

      const tpl2: any = await (await reqA(db, '/api/v1/channels/conn_wa_waba/templates')).json();
      assert.equal(tpl2.cached, true);
      assert.equal(metaCalls, 1, 'second templates call within 10 min must use cache');

      // Send approved template on closed 24h conversation
      const sendTpl: any = await (
        await reqA(db, '/api/v1/conversations/conv_wa_closed/send-template', 'POST', {
          template_name: 'appointment_reminder',
          language_code: 'en_US',
          params: ['4:00 PM'],
          client_request_id: 'tpl-req-1'
        })
      ).json();
      assert.equal(sendTpl.ok, true);
      assert.equal(sendTpl.message.message_type, 'template');
      assert.equal(sendTpl.message.provider_message_id, 'wamid.TEMPLATE_1');

      // Plain-language message when 0 approved templates exist
      clearTemplateCache();
      (globalThis as any).fetch = async () => new Response(JSON.stringify({ data: [] }), { status: 200 });
      const emptyTpl: any = await (await reqA(db, '/api/v1/channels/conn_wa_waba/templates')).json();
      assert.equal(emptyTpl.templates.length, 0);
      assert.ok(emptyTpl.message.includes('No approved WhatsApp templates'));

      // Tenant isolation: Tenant B cannot access Tenant A templates, messages, or send-template
      assert.equal((await reqB(db, '/api/v1/channels/conn_wa_waba/templates')).status, 404);
      assert.equal((await reqB(db, '/api/v1/conversations/conv_wa_closed/messages', 'POST', { text: 'hijack' })).status, 404);
      assert.equal(
        (await reqB(db, '/api/v1/conversations/conv_wa_closed/send-template', 'POST', { template_name: 'x' })).status,
        404
      );
    });
  });
});
