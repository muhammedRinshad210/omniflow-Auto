/**
 * OmniFlow Real Smoke Test Script under Wrangler Dev (Local D1)
 *
 * 1. Prepares an isolated local Miniflare persistence directory and applies all migrations.
 * 2. Seeds a smoke tenant (`ten_smoke_01`), app_credentials, WhatsApp/Instagram/Messenger channels, and rules.
 * 3. Boots wrangler dev on port 8787.
 * 4. Tests GET verification handshake across /webhooks/whatsapp, /webhooks/instagram, /webhooks/messenger.
 * 5. Posts HMAC-signed payloads to all 3 channels.
 * 6. Asserts resulting D1 records (`webhook_events` = processed, `messages` simulated replies for all 3 channels).
 */

import { spawn, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { encryptAesGcm } from '../apps/api/src/services/crypto.ts';

const PORT = 8787;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const APP_SECRET = 'smoke_test_app_secret_12345';
const VERIFY_TOKEN = 'smoke_test_verify_token_32chars_';
const SMOKE_ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(21)).toString('base64');
const SMOKE_LOOKUP_SECRET = 'e'.repeat(64);
const PERSIST_REL_DIR = 'apps/api/.wrangler/smoke-state';
const PERSIST_DIR = join(process.cwd(), 'apps', 'api', '.wrangler', 'smoke-state');
const DEV_VARS_PATH = join(process.cwd(), 'apps', 'api', '.dev.vars');

async function generateHmac(secret: string, body: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  return (
    'sha256=' +
    Array.from(new Uint8Array(sig))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  );
}

async function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(maxAttempts = 60): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const res = await fetch(`${BASE_URL}/health`);
      if (res.ok) return true;
    } catch {
      // Still booting
    }
    await sleep(500);
  }
  return false;
}

function escapeSql(str: string): string {
  return str.replace(/'/g, "''");
}

async function prepareSmokeDatabase(): Promise<void> {
  if (existsSync(PERSIST_DIR)) {
    rmSync(PERSIST_DIR, { recursive: true, force: true });
  }
  mkdirSync(PERSIST_DIR, { recursive: true });

  const migrationsDir = join(process.cwd(), 'migrations');
  const migrationFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const migrationSql = migrationFiles
    .map((file) => readFileSync(join(migrationsDir, file), 'utf-8'))
    .join('\n\n');

  const encAppSecret = await encryptAesGcm(APP_SECRET, SMOKE_ENCRYPTION_KEY);
  const encChannelToken = await encryptAesGcm('SMOKE_CHANNEL_TOKEN_123456', SMOKE_ENCRYPTION_KEY);

  const seedSql = `
    INSERT INTO tenants (id, name, slug, is_demo) VALUES ('ten_smoke_01', 'Smoke Test Clinic', 'smoke-test', 0);
    INSERT INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language)
    VALUES ('ten_smoke_01', 'live', 1, '[]', 'ml');
    INSERT INTO app_credentials (tenant_id, meta_app_id, encrypted_app_secret, webhook_verify_token)
    VALUES ('ten_smoke_01', 'smoke_app_01', '${escapeSql(encAppSecret)}', '${escapeSql(VERIFY_TOKEN)}');
    INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, encrypted_access_token, token_preview, webhook_verify_token, status)
    VALUES
      ('conn_smoke_wa', 'ten_smoke_01', 'whatsapp', '999888777', 'Smoke WA', '${escapeSql(encChannelToken)}', 'SMOK...3456', '${escapeSql(VERIFY_TOKEN)}', 'active'),
      ('conn_smoke_ig', 'ten_smoke_01', 'instagram', '17841400000000IG', 'Smoke IG', '${escapeSql(encChannelToken)}', 'SMOK...3456', '${escapeSql(VERIFY_TOKEN)}', 'active'),
      ('conn_smoke_fb', 'ten_smoke_01', 'messenger', '1122334455FBPAGE', 'Smoke FB', '${escapeSql(encChannelToken)}', 'SMOK...3456', '${escapeSql(VERIFY_TOKEN)}', 'active');
    INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active)
    VALUES
      ('rule_smoke_all', 'ten_smoke_01', 'Smoke Price', 'all', 'keyword', '{"keywords":["price","വില"],"match":"contains"}', 'text', '{"en":"Our consultation fee is Rs. 500.","ml":"ഞങ്ങളുടെ ഫീസ് 500 രൂപയാണ്."}', 20, 1);
  `;

  const tempSqlPath = join(tmpdir(), `omniflow_smoke_init_${Date.now()}.sql`);
  writeFileSync(tempSqlPath, `${migrationSql}\n\n${seedSql}`, 'utf-8');
  try {
    execSync(
      `npx wrangler d1 execute omniflow-db --local --config apps/api/wrangler.jsonc --persist-to "${PERSIST_DIR}" --file="${tempSqlPath}"`,
      { stdio: 'pipe' }
    );
  } finally {
    try {
      unlinkSync(tempSqlPath);
    } catch {
      /* ignore */
    }
  }
}

async function main() {
  console.log(`\n======================================================`);
  console.log(`  OmniFlow Multi-Channel Wrangler Dev Smoke Test`);
  console.log(`======================================================\n`);

  const hadDevVars = existsSync(DEV_VARS_PATH);
  const originalDevVars = hadDevVars ? readFileSync(DEV_VARS_PATH, 'utf-8') : null;

  const hardTimeout = setTimeout(() => {
    console.error(`Smoke test exceeded 120s safety timeout. Forcing termination.`);
    cleanup();
    process.exit(1);
  }, 120_000);
  hardTimeout.unref();

  let wranglerProcess: ReturnType<typeof spawn> | null = null;
  let wranglerLogs = '';
  let isCleanedUp = false;

  const cleanup = () => {
    if (isCleanedUp) return;
    isCleanedUp = true;
    console.log(`Shutting down wrangler dev...`);
    if (wranglerProcess?.pid) {
      try {
        if (process.platform === 'win32') {
          execSync(`taskkill /pid ${wranglerProcess.pid} /T /F`, { stdio: 'ignore' });
        } else {
          wranglerProcess.kill('SIGTERM');
        }
      } catch {
        /* ignore */
      }
    }
    try {
      wranglerProcess?.stdout?.destroy();
      wranglerProcess?.stderr?.destroy();
    } catch {
      /* ignore */
    }
    // Restore original .dev.vars
    try {
      if (hadDevVars && originalDevVars !== null) {
        writeFileSync(DEV_VARS_PATH, originalDevVars, 'utf-8');
      } else if (!hadDevVars && existsSync(DEV_VARS_PATH)) {
        unlinkSync(DEV_VARS_PATH);
      }
    } catch {
      /* ignore */
    }
    // Remove temporary smoke persistence state
    try {
      if (existsSync(PERSIST_DIR)) {
        rmSync(PERSIST_DIR, { recursive: true, force: true });
      }
    } catch {
      /* ignore */
    }
  };

  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.on('exit', cleanup);

  try {
    console.log(`Preparing isolated smoke D1 database (migrations + channels + D1 app_credentials)...`);
    await prepareSmokeDatabase();

    // Provide valid smoke crypto secrets in .dev.vars for the duration of the smoke test
    writeFileSync(
      DEV_VARS_PATH,
      [
        'ENVIRONMENT=development',
        `ENCRYPTION_KEY=${SMOKE_ENCRYPTION_KEY}`,
        `LOOKUP_HASH_SECRET=${SMOKE_LOOKUP_SECRET}`,
        `DEFAULT_TENANT_ID=ten_smoke_01`
      ].join('\n') + '\n',
      'utf-8'
    );

    console.log(`Starting wrangler dev on port ${PORT}...`);
    wranglerProcess = spawn(
      'npx',
      [
        'wrangler',
        'dev',
        '--config',
        'apps/api/wrangler.jsonc',
        '--port',
        String(PORT),
        '--persist-to',
        PERSIST_REL_DIR
      ],
      { shell: true, stdio: 'pipe' }
    );

    wranglerProcess.stdout?.on('data', (d) => {
      wranglerLogs += d.toString();
    });
    wranglerProcess.stderr?.on('data', (d) => {
      wranglerLogs += d.toString();
    });

    const isReady = await waitForServer();
    if (!isReady) {
      console.error(`Wrangler dev logs:\n${wranglerLogs}`);
      throw new Error(`Wrangler dev failed to start on port ${PORT} within 30 seconds.`);
    }
    console.log(`Wrangler dev server is READY at ${BASE_URL}\n`);

    // --------------------------------------------------------------------------
    // TEST 1: GET Webhook Verification Handshake across all 3 channels
    // --------------------------------------------------------------------------
    console.log(`--- TEST 1: GET Webhook Verification Handshake (WhatsApp, Instagram, Messenger) ---`);
    for (const ch of ['whatsapp', 'instagram', 'messenger']) {
      const challengeVal = `chal_${ch}_123`;
      const verifyUrl = `${BASE_URL}/api/v1/webhooks/${ch}?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=${challengeVal}`;
      const verifyRes = await fetch(verifyUrl);
      const verifyBody = await verifyRes.text();
      if (verifyRes.status !== 200 || verifyBody !== challengeVal) {
        throw new Error(
          `GET /webhooks/${ch} verification failed: expected 200 '${challengeVal}', got ${verifyRes.status} '${verifyBody}'`
        );
      }
      console.log(`  PASS GET /api/v1/webhooks/${ch} -> ${verifyRes.status} '${verifyBody}'`);
    }

    // --------------------------------------------------------------------------
    // TEST 2: Signed POST Ingestion & Simulated Auto-Reply across all 3 channels
    // --------------------------------------------------------------------------
    console.log(`\n--- TEST 2: Signed POST Webhook Ingestion (WhatsApp, Instagram, Messenger) ---`);
    const ts = Date.now();
    const waId = `wamid.SMOKE_${ts}`;
    const igMid = `ig_mid_SMOKE_${ts}`;
    const fbMid = `fb_mid_SMOKE_${ts}`;

    const fixtures: Array<{ channel: string; path: string; dedupeKey: string; payload: unknown }> = [
      {
        channel: 'whatsapp',
        path: '/api/v1/webhooks/whatsapp',
        dedupeKey: waId,
        payload: {
          object: 'whatsapp_business_account',
          entry: [
            {
              id: 'WH_ACC_ID',
              changes: [
                {
                  field: 'messages',
                  value: {
                    messaging_product: 'whatsapp',
                    metadata: { phone_number_id: '999888777' },
                    contacts: [{ profile: { name: 'Rinshad' }, wa_id: '919876543210' }],
                    messages: [
                      {
                        from: '919876543210',
                        id: waId,
                        timestamp: String(Math.floor(ts / 1000)),
                        text: { body: 'ഹലോ, വില വിവരങ്ങൾ അറിയണം' },
                        type: 'text'
                      }
                    ]
                  }
                }
              ]
            }
          ]
        }
      },
      {
        channel: 'instagram',
        path: '/api/v1/webhooks/instagram',
        dedupeKey: igMid,
        payload: {
          object: 'instagram',
          entry: [
            {
              id: '17841400000000IG',
              time: ts,
              messaging: [
                {
                  sender: { id: 'IGSID_SMOKE_1' },
                  recipient: { id: '17841400000000IG' },
                  timestamp: ts,
                  message: { mid: igMid, text: 'What is the price?' }
                }
              ]
            }
          ]
        }
      },
      {
        channel: 'messenger',
        path: '/api/v1/webhooks/messenger',
        dedupeKey: fbMid,
        payload: {
          object: 'page',
          entry: [
            {
              id: '1122334455FBPAGE',
              time: ts,
              messaging: [
                {
                  sender: { id: 'PSID_SMOKE_1' },
                  recipient: { id: '1122334455FBPAGE' },
                  timestamp: ts,
                  message: { mid: fbMid, text: 'Can you share price details?' }
                }
              ]
            }
          ]
        }
      }
    ];

    for (const fx of fixtures) {
      const bodyStr = JSON.stringify(fx.payload);
      const signature = await generateHmac(APP_SECRET, bodyStr);
      const postRes = await fetch(`${BASE_URL}${fx.path}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Hub-Signature-256': signature
        },
        body: bodyStr
      });
      const postBody = await postRes.text();
      if (postRes.status !== 200 || postBody !== 'EVENT_RECEIVED') {
        throw new Error(`POST ${fx.path} failed: expected 200 'EVENT_RECEIVED', got ${postRes.status} '${postBody}'`);
      }
      console.log(`  PASS POST ${fx.path} -> 200 '${postBody}'`);
    }

    console.log(`\nWaiting 3s for background waitUntil processing to finish...`);
    await sleep(3000);

    // --------------------------------------------------------------------------
    // TEST 3: Assert Local D1 Records across all 3 channels
    // --------------------------------------------------------------------------
    console.log(`\n--- TEST 3: Inspecting & Asserting Local D1 Database Rows ---`);
    const messagesJson = execSync(
      `npx wrangler d1 execute omniflow-db --local --config apps/api/wrangler.jsonc --persist-to "${PERSIST_DIR}" --json --command "SELECT cc.channel_type, m.direction, m.sender_type, m.delivery_status, m.is_simulated, m.body FROM messages m JOIN channel_connections cc ON cc.id = m.channel_connection_id WHERE m.tenant_id = 'ten_smoke_01' ORDER BY m.created_at DESC;"`,
      { encoding: 'utf-8' }
    );
    const messageRows = JSON.parse(messagesJson)[0]?.results || [];
    for (const ch of ['whatsapp', 'instagram', 'messenger']) {
      const hasSim = messageRows.some(
        (r: any) =>
          r.channel_type === ch &&
          r.direction === 'outbound' &&
          r.is_simulated === 1 &&
          r.delivery_status === 'simulated'
      );
      if (!hasSim) {
        throw new Error(`Expected simulated outbound reply for ${ch}, found: ${JSON.stringify(messageRows)}`);
      }
      console.log(`  PASS D1 simulated auto-reply recorded for ${ch}`);
    }

    const eventsJson = execSync(
      `npx wrangler d1 execute omniflow-db --local --config apps/api/wrangler.jsonc --persist-to "${PERSIST_DIR}" --json --command "SELECT channel_type, dedupe_key, processing_status FROM webhook_events WHERE tenant_id = 'ten_smoke_01';"`,
      { encoding: 'utf-8' }
    );
    const eventRows = JSON.parse(eventsJson)[0]?.results || [];
    for (const fx of fixtures) {
      const found = eventRows.find(
        (e: any) => e.channel_type === fx.channel && e.dedupe_key === fx.dedupeKey && e.processing_status === 'processed'
      );
      if (!found) {
        throw new Error(`Expected processed webhook_event for ${fx.channel} (${fx.dedupeKey}), found: ${JSON.stringify(eventRows)}`);
      }
      console.log(`  PASS D1 webhook_events processed for ${fx.channel} (${fx.dedupeKey})`);
    }

    console.log(`\nMulti-channel smoke test completed successfully under wrangler dev!\n`);
  } catch (err: unknown) {
    console.error(`Smoke test failed:`, err);
    process.exitCode = 1;
  } finally {
    clearTimeout(hardTimeout);
    cleanup();
  }
}

main()
  .then(() => {
    if (process.exitCode && process.exitCode !== 0) {
      process.exit(process.exitCode);
    }
  })
  .catch((err) => {
    console.error(`Smoke test unhandled failure:`, err);
    process.exit(1);
  });
