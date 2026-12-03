/**
 * OmniFlow Demo Workspace Seeding Script (Isolated, Sanitized Sample Data)
 *
 * Usage:
 *   npm run seed:demo
 *   npm run seed:demo -- --remote
 *
 * Security & Isolation:
 * - Always creates/refreshes a dedicated demo tenant (`ten_demo_sample`, `is_demo = 1`).
 * - Never touches live client tenants (`is_demo = 0`).
 * - Uses sanitized fake identifiers encrypted with AES-256-GCM and keyed HMAC lookup hashes.
 * - Contains zero real phone numbers or live Meta credentials.
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  computeKeyedLookupHash,
  encryptAesGcm,
  formatTokenPreview,
  isValidEncryptionKey,
  isValidLookupHashSecret
} from '../apps/api/src/services/crypto.ts';

function loadDevVarsFallback(): Record<string, string> {
  const varsPath = join(process.cwd(), 'apps', 'api', '.dev.vars');
  if (!existsSync(varsPath)) return {};
  const out: Record<string, string> = {};
  const lines = readFileSync(varsPath, 'utf-8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    out[k] = v;
  }
  return out;
}

function escapeSql(str: string): string {
  return str.replace(/'/g, "''");
}

async function main() {
  const isRemote = process.argv.includes('--remote');
  const targetLabel = isRemote ? '--remote' : '--local';
  const devVars = loadDevVarsFallback();

  const encryptionKey = process.env.ENCRYPTION_KEY || devVars.ENCRYPTION_KEY;
  const lookupSecret = process.env.LOOKUP_HASH_SECRET || devVars.LOOKUP_HASH_SECRET;

  if (!isValidEncryptionKey(encryptionKey) || !isValidLookupHashSecret(lookupSecret)) {
    console.error('Error: Valid ENCRYPTION_KEY (32-byte base64) and LOOKUP_HASH_SECRET (even-length hex) are required.');
    console.error('Set them in environment variables or apps/api/.dev.vars.');
    process.exit(1);
  }

  const demoTenantId = 'ten_demo_sample';
  const dummyWaToken = 'DEMO_WA_TOKEN_NOT_REAL_0001';
  const dummyIgToken = 'DEMO_IG_TOKEN_NOT_REAL_0002';
  const dummyFbToken = 'DEMO_FB_TOKEN_NOT_REAL_0003';

  const encWaToken = await encryptAesGcm(dummyWaToken, encryptionKey as string);
  const encIgToken = await encryptAesGcm(dummyIgToken, encryptionKey as string);
  const encFbToken = await encryptAesGcm(dummyFbToken, encryptionKey as string);

  // Sanitized fake contact identifiers (never real numbers)
  const contacts = [
    {
      id: 'cnt_demo_wa_1',
      channel: 'whatsapp',
      rawId: '000000000001',
      masked: '+91 98**** 0001',
      name: 'Anjali Menon (Sample)',
      hash: await computeKeyedLookupHash('000000000001', lookupSecret as string),
      encId: await encryptAesGcm('000000000001', encryptionKey as string)
    },
    {
      id: 'cnt_demo_wa_2',
      channel: 'whatsapp',
      rawId: '000000000002',
      masked: '+91 98**** 0002',
      name: 'Karthik Nair (Sample)',
      hash: await computeKeyedLookupHash('000000000002', lookupSecret as string),
      encId: await encryptAesGcm('000000000002', encryptionKey as string)
    },
    {
      id: 'cnt_demo_ig_1',
      channel: 'instagram',
      rawId: 'IG_DEMO_0001',
      masked: 'IG****01',
      name: '@demo_shopper_ig',
      hash: await computeKeyedLookupHash('IG_DEMO_0001', lookupSecret as string),
      encId: await encryptAesGcm('IG_DEMO_0001', encryptionKey as string)
    },
    {
      id: 'cnt_demo_fb_1',
      channel: 'messenger',
      rawId: 'FB_DEMO_0001',
      masked: 'FB****01',
      name: 'Meera Thomas (Sample)',
      hash: await computeKeyedLookupHash('FB_DEMO_0001', lookupSecret as string),
      encId: await encryptAesGcm('FB_DEMO_0001', encryptionKey as string)
    }
  ];

  const now = Date.now();
  const iso = (offsetMinutes: number) => new Date(now + offsetMinutes * 60_000).toISOString();

  const statements: string[] = [
    `-- Isolated Demo Workspace (is_demo = 1)`,
    `DELETE FROM tenants WHERE id = '${demoTenantId}' AND is_demo = 1;`,
    `INSERT INTO tenants (id, name, slug, is_active, is_demo, timezone) VALUES ('${demoTenantId}', 'OmniFlow Demo Clinic', 'demo-workspace', 1, 1, 'Asia/Kolkata');`,
    `INSERT INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language, handover_timeout_minutes, business_hours_json) VALUES ('${demoTenantId}', 'test', 1, '[]', 'ml', 30, '{"startHour":9,"endHour":18,"timezone":"Asia/Kolkata"}');`,

    `-- Demo Channel Connections (non-real placeholder IDs)`,
    `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, display_name, display_phone_number, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('conn_demo_wa', '${demoTenantId}', 'whatsapp', 'demo_wa_phone_01', 'Demo WhatsApp', 'OmniFlow Demo Clinic', '+91 00000 00000', '${escapeSql(encWaToken)}', '${formatTokenPreview(dummyWaToken)}', 'demo_verify_token', 'active');`,
    `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, display_name, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('conn_demo_ig', '${demoTenantId}', 'instagram', 'demo_ig_acct_01', 'Demo Instagram', '@omniflow_demo', '${escapeSql(encIgToken)}', '${formatTokenPreview(dummyIgToken)}', 'demo_verify_token', 'active');`,
    `INSERT INTO channel_connections (id, tenant_id, channel_type, account_id, name, display_name, encrypted_access_token, token_preview, webhook_verify_token, status) VALUES ('conn_demo_fb', '${demoTenantId}', 'messenger', 'demo_fb_page_01', 'Demo Facebook Page', 'OmniFlow Demo Page', '${escapeSql(encFbToken)}', '${formatTokenPreview(dummyFbToken)}', 'demo_verify_token', 'active');`
  ];

  for (const c of contacts) {
    statements.push(
      `INSERT INTO contacts (id, tenant_id, channel_type, encrypted_platform_sender_id, lookup_hash, phone_number_masked, display_name) VALUES ('${c.id}', '${demoTenantId}', '${c.channel}', '${escapeSql(c.encId)}', '${c.hash}', '${escapeSql(c.masked)}', '${escapeSql(c.name)}');`
    );
  }

  statements.push(
    `-- Demo Conversations`,
    `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, status, handover_state, last_customer_message_at, last_message_preview, unread_count, updated_at) VALUES ('conv_demo_1', '${demoTenantId}', 'conn_demo_wa', 'cnt_demo_wa_1', 'open', 'human_requested', '${iso(-10)}', 'ഡോക്ടറെ കാണാൻ സമയം കിട്ടുമോ?', 2, '${iso(-10)}');`,
    `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, status, handover_state, last_customer_message_at, last_message_preview, unread_count, updated_at) VALUES ('conv_demo_2', '${demoTenantId}', 'conn_demo_wa', 'cnt_demo_wa_2', 'open', 'bot', '${iso(-45)}', '[SIMULATED AUTO-REPLY] Our consultation fee is Rs. 500.', 0, '${iso(-44)}');`,
    `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, status, handover_state, last_customer_message_at, last_message_preview, unread_count, updated_at) VALUES ('conv_demo_3', '${demoTenantId}', 'conn_demo_ig', 'cnt_demo_ig_1', 'open', 'human_assigned', '${iso(-120)}', 'We have reserved your slot for 4 PM!', 0, '${iso(-115)}');`,
    `INSERT INTO conversations (id, tenant_id, channel_connection_id, contact_id, status, handover_state, last_customer_message_at, last_message_preview, unread_count, updated_at) VALUES ('conv_demo_4', '${demoTenantId}', 'conn_demo_fb', 'cnt_demo_fb_1', 'open', 'bot', '${iso(-1800)}', 'What are your weekend timings?', 1, '${iso(-1800)}');`,

    `-- Demo Bilingual Messages (English & Malayalam)`,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_1a', '${demoTenantId}', 'conv_demo_1', 'conn_demo_wa', 'inbound', 'customer', 'text', 'wamid.DEMO_1A', 'നമസ്കാരം, കൺസൾട്ടേഷൻ വില എത്രയാണ്?', 'delivered', 0, '${iso(-15)}');`,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_1b', '${demoTenantId}', 'conv_demo_1', 'conn_demo_wa', 'outbound', 'bot', 'text', NULL, '[SIMULATED AUTO-REPLY] ഞങ്ങളുടെ സേവനങ്ങൾ 500 രൂപ മുതൽ ലഭ്യമാണ്.', 'simulated', 1, '${iso(-14)}');`,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_1c', '${demoTenantId}', 'conv_demo_1', 'conn_demo_wa', 'inbound', 'customer', 'text', 'wamid.DEMO_1C', 'ഡോക്ടറെ കാണാൻ സമയം കിട്ടുമോ?', 'delivered', 0, '${iso(-10)}');`,

    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_2a', '${demoTenantId}', 'conv_demo_2', 'conn_demo_wa', 'inbound', 'customer', 'text', 'wamid.DEMO_2A', 'Hello, what is the consultation price?', 'delivered', 0, '${iso(-45)}');`,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_2b', '${demoTenantId}', 'conv_demo_2', 'conn_demo_wa', 'outbound', 'bot', 'text', NULL, '[SIMULATED AUTO-REPLY] Our consultation fee is Rs. 500.', 'simulated', 1, '${iso(-44)}');`,

    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_3a', '${demoTenantId}', 'conv_demo_3', 'conn_demo_ig', 'inbound', 'customer', 'text', 'ig.DEMO_3A', 'Can I book an appointment at 4 PM?', 'delivered', 0, '${iso(-120)}');`,
    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_3b', '${demoTenantId}', 'conv_demo_3', 'conn_demo_ig', 'outbound', 'human_agent', 'text', NULL, 'We have reserved your slot for 4 PM!', 'simulated', 1, '${iso(-115)}');`,

    `INSERT INTO messages (id, tenant_id, conversation_id, channel_connection_id, direction, sender_type, message_type, provider_message_id, body, delivery_status, is_simulated, created_at) VALUES ('msg_demo_4a', '${demoTenantId}', 'conv_demo_4', 'conn_demo_fb', 'inbound', 'customer', 'text', 'fb.DEMO_4A', 'What are your weekend timings?', 'delivered', 0, '${iso(-1800)}');`,

    `-- Demo Bilingual Automation Rules`,
    `INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active) VALUES ('rule_demo_greeting', '${demoTenantId}', 'Demo Greeting', 'all', 'keyword', '{"keywords":["hi","hello","നമസ്കാരം"],"match":"contains"}', 'text', '{"en":"Hello! Welcome to OmniFlow Demo Clinic. How can we help?","ml":"നമസ്കാരം! ഓംനിഫ്ലോ ഡെമോ ക്ലിനിക്കിലേക്ക് സ്വാഗതം. എങ്ങനെ സഹായിക്കാം?"}', 20, 1);`,
    `INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active) VALUES ('rule_demo_price', '${demoTenantId}', 'Demo Pricing', 'all', 'keyword', '{"keywords":["price","rate","fee","വില"],"match":"contains"}', 'text', '{"en":"Our consultation fee starts at Rs. 500.","ml":"ഞങ്ങളുടെ സേവനങ്ങൾ 500 രൂപ മുതൽ ലഭ്യമാണ്."}', 30, 1);`,
    `INSERT INTO automation_rules (id, tenant_id, name, channel_type, trigger_type, trigger_config_json, response_type, response_content_json, priority, is_active) VALUES ('rule_demo_fallback', '${demoTenantId}', 'Demo Fallback', 'all', 'default_fallback', '[]', 'text', '{"en":"Thank you! A team member will reply shortly.","ml":"നന്ദി! ഞങ്ങളുടെ പ്രതിനിധി ഉടൻ ബന്ധപ്പെടുന്നതാണ്."}', 0, 1);`
  );

  const sql = statements.join('\n');
  const tempSqlPath = join(tmpdir(), `omniflow_demo_seed_${Date.now()}.sql`);
  writeFileSync(tempSqlPath, sql, 'utf-8');

  try {
    console.log(`Seeding isolated demo workspace (${targetLabel})...`);
    execSync(
      `npx wrangler d1 execute omniflow-db ${targetLabel} --config apps/api/wrangler.jsonc --file="${tempSqlPath}"`,
      { stdio: 'inherit' }
    );
    console.log(`Demo workspace '${demoTenantId}' seeded successfully (is_demo = 1).`);
  } finally {
    try {
      unlinkSync(tempSqlPath);
    } catch {
      /* ignore */
    }
  }
}

main().catch((err) => {
  console.error('Demo seed failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
