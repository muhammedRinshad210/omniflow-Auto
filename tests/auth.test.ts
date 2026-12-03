import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { D1Database } from '@cloudflare/workers-types';
import { honoApp } from '../apps/api/src/index.ts';
import {
  PBKDF2_ITERATIONS,
  hashPassphrase,
  verifyPassphrase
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

const ENCRYPTION_KEY = Buffer.from(new Uint8Array(32).fill(5)).toString('base64');
const LOOKUP_HASH_SECRET = 'f'.repeat(64);

function makeEnv(db: DatabaseSync, overrides: Record<string, any> = {}) {
  return {
    DB: createTestD1(db),
    ENCRYPTION_KEY,
    LOOKUP_HASH_SECRET,
    ...overrides
  };
}

function extractCookieToken(setCookieHeader: string | null): string {
  assert.ok(setCookieHeader, 'Set-Cookie header must be present');
  const match = setCookieHeader.match(/omniflow_session=([^;]+)/);
  assert.ok(match, 'omniflow_session cookie must be set');
  return decodeURIComponent(match[1]);
}

describe('Auth, Sessions, CSRF, Rate Limiting & Staff RBAC Tests', () => {
  let db: DatabaseSync;

  beforeEach(() => {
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
  });

  test('PBKDF2-SHA256 hashes with random salt, versioned format, and fits 10ms CPU budget', async () => {
    const h1 = await hashPassphrase('correct-horse-battery-staple');
    const h2 = await hashPassphrase('correct-horse-battery-staple');

    assert.ok(h1.startsWith(`pbkdf2_sha256$${PBKDF2_ITERATIONS}$`));
    assert.notEqual(h1, h2, 'per-user random salt must produce unique hashes');
    assert.equal(await verifyPassphrase('correct-horse-battery-staple', h1), true);
    assert.equal(await verifyPassphrase('wrong-passphrase', h1), false);

    // Measure average verification CPU time (warm, unaffected by parallel suite wall-clock contention)
    const runs = 10;
    const cpuStart = process.cpuUsage();
    for (let i = 0; i < runs; i++) {
      await verifyPassphrase('correct-horse-battery-staple', h1);
    }
    const cpuDelta = process.cpuUsage(cpuStart);
    const avgCpuMs = (cpuDelta.user + cpuDelta.system) / 1000 / runs;
    assert.ok(avgCpuMs < 10, `PBKDF2 verify avg CPU (${avgCpuMs.toFixed(2)}ms) must fit within 10ms budget`);
  });

  test('First-run setup creates single owner once, rejects short passphrases, and locks out afterward', async () => {
    // 1. Before setup: GET /auth/setup is public and reports setupRequired: true
    const checkBefore = await honoApp.request('/api/v1/auth/setup', { method: 'GET' }, makeEnv(db));
    assert.equal(checkBefore.status, 200);
    const checkJson: any = await checkBefore.json();
    assert.equal(checkJson.setupRequired, true);

    // 2. Reject short passphrase (< 10 chars)
    const shortRes = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'short', email: 'priya@clinic.test', name: 'Priya' })
      },
      makeEnv(db)
    );
    assert.equal(shortRes.status, 400);

    // 3. Valid setup creates owner + tenant + HttpOnly; Secure; SameSite=Lax cookie
    const setupRes = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: 'priya@clinic.test',
          name: 'Priya',
          business_name: 'Mist Clinic',
          passphrase: 'evergreen-mist-passphrase'
        })
      },
      makeEnv(db)
    );
    assert.equal(setupRes.status, 201);
    const setupJson: any = await setupRes.json();
    assert.equal(setupJson.user.role, 'owner');
    assert.equal(setupJson.user.password_hash, undefined);

    const setCookie = setupRes.headers.get('Set-Cookie');
    assert.ok(setCookie?.includes('HttpOnly'));
    assert.ok(setCookie?.includes('Secure'));
    assert.ok(setCookie?.includes('SameSite=Lax'));
    const token = extractCookieToken(setCookie);

    // D1 stores keyed HMAC of token, never raw token
    const sesRow = db.prepare('SELECT token_hash FROM sessions LIMIT 1').get() as any;
    assert.ok(sesRow.token_hash);
    assert.notEqual(sesRow.token_hash, token);

    // 4. Subsequent unauthenticated /auth/setup is blocked (401)
    const secondUnauth = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'another-long-passphrase' })
      },
      makeEnv(db)
    );
    assert.equal(secondUnauth.status, 401);

    // 5. Subsequent authenticated /auth/setup is blocked (403)
    const secondAuth = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `omniflow_session=${token}`,
          'X-OmniFlow-CSRF': '1'
        },
        body: JSON.stringify({ passphrase: 'another-long-passphrase' })
      },
      makeEnv(db)
    );
    assert.equal(secondAuth.status, 403);
  });

  test('Login success, failure, and fail-closed rate limit (5 failures / 15 min per IP hash)', async () => {
    await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@test.com', passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );

    // 5 failed login attempts from IP 203.0.113.10
    for (let i = 0; i < 5; i++) {
      const failRes = await honoApp.request(
        '/api/v1/auth/login',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
          body: JSON.stringify({ email: 'owner@test.com', passphrase: 'wrong-password-123' })
        },
        makeEnv(db)
      );
      assert.equal(failRes.status, 401);
    }

    // Raw IP must never be stored in login_attempts
    const attemptRow = db.prepare('SELECT ip_hash, failed_count FROM login_attempts LIMIT 1').get() as any;
    assert.equal(attemptRow.failed_count, 5);
    assert.equal(attemptRow.ip_hash.includes('203.0.113.10'), false);

    // 6th attempt from same IP is blocked with 429 even with correct passphrase
    const blockedRes = await honoApp.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.10' },
        body: JSON.stringify({ email: 'owner@test.com', passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );
    assert.equal(blockedRes.status, 429);
    assert.ok(blockedRes.headers.get('Retry-After'));

    // Different IP can still log in successfully
    const okRes = await honoApp.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.99' },
        body: JSON.stringify({ email: 'owner@test.com', passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );
    assert.equal(okRes.status, 200);
    const token = extractCookieToken(okRes.headers.get('Set-Cookie'));
    const meRes = await honoApp.request(
      '/api/v1/auth/me',
      { method: 'GET', headers: { Cookie: `omniflow_session=${token}` } },
      makeEnv(db)
    );
    assert.equal(meRes.status, 200);
  });

  test('Session expiry rejects and deletes expired session, and logout revokes session', async () => {
    const setupRes = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@test.com', passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );
    const token = extractCookieToken(setupRes.headers.get('Set-Cookie'));

    // Force session expiration in D1
    db.prepare("UPDATE sessions SET expires_at = '2020-01-01T00:00:00.000Z'").run();

    const expiredRes = await honoApp.request(
      '/api/v1/auth/me',
      { method: 'GET', headers: { Cookie: `omniflow_session=${token}` } },
      makeEnv(db)
    );
    assert.equal(expiredRes.status, 401);
    const remaining = db.prepare('SELECT COUNT(*) AS c FROM sessions').get() as any;
    assert.equal(remaining.c, 0, 'expired session must be deleted from D1');

    // Login again and test logout
    const loginRes = await honoApp.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );
    const freshToken = extractCookieToken(loginRes.headers.get('Set-Cookie'));
    const logoutRes = await honoApp.request(
      '/api/v1/auth/logout',
      {
        method: 'POST',
        headers: { Cookie: `omniflow_session=${freshToken}`, 'X-OmniFlow-CSRF': '1' }
      },
      makeEnv(db)
    );
    assert.equal(logoutRes.status, 200);

    const afterLogout = await honoApp.request(
      '/api/v1/auth/me',
      { method: 'GET', headers: { Cookie: `omniflow_session=${freshToken}` } },
      makeEnv(db)
    );
    assert.equal(afterLogout.status, 401);
  });

  test('CSRF protection rejects missing custom header and mismatched Origin/Sec-Fetch-Site', async () => {
    const setupRes = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );
    const token = extractCookieToken(setupRes.headers.get('Set-Cookie'));

    // Missing X-OmniFlow-CSRF header
    const noHeader = await honoApp.request(
      '/api/v1/settings/automation',
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: `omniflow_session=${token}` },
        body: JSON.stringify({ automation_mode: 'test' })
      },
      makeEnv(db)
    );
    assert.equal(noHeader.status, 403);

    // Cross-origin Origin header
    const badOrigin = await honoApp.request(
      '/api/v1/settings/automation',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `omniflow_session=${token}`,
          'X-OmniFlow-CSRF': '1',
          Origin: 'https://evil.attacker'
        },
        body: JSON.stringify({ automation_mode: 'test' })
      },
      makeEnv(db)
    );
    assert.equal(badOrigin.status, 403);

    // Cross-site Sec-Fetch-Site
    const crossSite = await honoApp.request(
      '/api/v1/settings/automation',
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `omniflow_session=${token}`,
          'X-OmniFlow-CSRF': '1',
          'Sec-Fetch-Site': 'cross-site'
        },
        body: JSON.stringify({ automation_mode: 'test' })
      },
      makeEnv(db)
    );
    assert.equal(crossSite.status, 403);
  });

  test('Staff role can access inbox/customers/usage, but is blocked (403) from channels, credentials, settings, and user management', async () => {
    const setupRes = await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'owner@clinic.test', passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );
    const ownerToken = extractCookieToken(setupRes.headers.get('Set-Cookie'));

    // Owner creates staff account
    const createStaff = await honoApp.request(
      '/api/v1/auth/users',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Cookie: `omniflow_session=${ownerToken}`,
          'X-OmniFlow-CSRF': '1'
        },
        body: JSON.stringify({
          email: 'rahul@clinic.test',
          name: 'Rahul',
          passphrase: 'staff-passphrase-1234'
        })
      },
      makeEnv(db)
    );
    assert.equal(createStaff.status, 201);
    const staffJson: any = await createStaff.json();
    assert.equal(staffJson.user.role, 'staff');
    assert.equal(staffJson.user.password_hash, undefined);

    // Staff logs in
    const staffLogin = await honoApp.request(
      '/api/v1/auth/login',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'rahul@clinic.test', passphrase: 'staff-passphrase-1234' })
      },
      makeEnv(db)
    );
    assert.equal(staffLogin.status, 200);
    const staffToken = extractCookieToken(staffLogin.headers.get('Set-Cookie'));

    // Allowed routes for staff
    for (const path of ['/api/v1/auth/me', '/api/v1/conversations', '/api/v1/customers', '/api/v1/rules', '/api/v1/usage']) {
      const res = await honoApp.request(
        path,
        { method: 'GET', headers: { Cookie: `omniflow_session=${staffToken}` } },
        makeEnv(db)
      );
      assert.equal(res.status, 200, `staff should be allowed on GET ${path}`);
    }

    // Owner-only routes blocked with 403 for staff
    const blockedChecks: Array<{ path: string; method: string; body?: any }> = [
      { path: '/api/v1/settings/meta-app', method: 'GET' },
      { path: '/api/v1/settings/meta-app', method: 'PUT', body: { meta_app_id: '123' } },
      { path: '/api/v1/settings/automation', method: 'GET' },
      { path: '/api/v1/settings/automation', method: 'PUT', body: { automation_mode: 'live' } },
      { path: '/api/v1/channels', method: 'GET' },
      { path: '/api/v1/channels', method: 'POST', body: { channel_type: 'whatsapp', account_id: '1', access_token: '1234567890' } },
      { path: '/api/v1/channels/ch_1/test', method: 'POST', body: {} },
      { path: '/api/v1/rules', method: 'POST', body: { name: 'R', channel_type: 'whatsapp', trigger_type: 'default_fallback', response_content_json: { en: 'hi' } } },
      { path: '/api/v1/auth/users', method: 'GET' },
      { path: '/api/v1/auth/users', method: 'POST', body: { email: 'x@y.com', name: 'X', passphrase: 'long-enough-pass' } }
    ];

    for (const check of blockedChecks) {
      const res = await honoApp.request(
        check.path,
        {
          method: check.method,
          headers: {
            'Content-Type': 'application/json',
            Cookie: `omniflow_session=${staffToken}`,
            'X-OmniFlow-CSRF': '1'
          },
          body: check.body ? JSON.stringify(check.body) : undefined
        },
        makeEnv(db)
      );
      assert.equal(res.status, 403, `staff must be blocked (403) from ${check.method} ${check.path}`);
    }
  });

  test('All protected /api/v1/* endpoints return 401 when unauthenticated', async () => {
    await honoApp.request(
      '/api/v1/auth/setup',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase: 'valid-owner-passphrase-1' })
      },
      makeEnv(db)
    );

    const protectedPaths = [
      '/api/v1/auth/me',
      '/api/v1/settings/meta-app',
      '/api/v1/settings/automation',
      '/api/v1/channels',
      '/api/v1/setup/status',
      '/api/v1/conversations',
      '/api/v1/customers',
      '/api/v1/rules',
      '/api/v1/usage',
      '/api/v1/admin/overview'
    ];

    for (const path of protectedPaths) {
      const res = await honoApp.request(path, { method: 'GET' }, makeEnv(db));
      assert.equal(res.status, 401, `${path} must reject unauthenticated request with 401`);
    }
  });
});
