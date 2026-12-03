import type { Context } from 'hono';
import type { D1Database } from '@cloudflare/workers-types';
import {
  computeKeyedLookupHash,
  generateRandomToken,
  hashSessionToken
} from './crypto.ts';
import type { AuthUser } from '../types/env.ts';

export const SESSION_COOKIE_NAME = 'omniflow_session';
export const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days
export const CSRF_HEADER_NAME = 'X-OmniFlow-CSRF';
export const RATE_LIMIT_MAX_FAILURES = 5;
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Resolves the primary non-demo tenant for single-tenant operations.
 * Falls back to any tenant if only a demo tenant exists.
 */
export async function resolvePrimaryTenant(
  db: D1Database,
  preferredTenantId?: string
): Promise<{ id: string; name: string; is_demo: number } | null> {
  if (preferredTenantId) {
    const preferred = await db
      .prepare('SELECT id, name, is_demo FROM tenants WHERE id = ? LIMIT 1')
      .bind(preferredTenantId)
      .first<{ id: string; name: string; is_demo: number }>();
    if (preferred) return preferred;
  }

  const liveTenant = await db
    .prepare('SELECT id, name, is_demo FROM tenants WHERE is_demo = 0 ORDER BY created_at ASC LIMIT 1')
    .first<{ id: string; name: string; is_demo: number }>();
  if (liveTenant) return liveTenant;

  return db
    .prepare('SELECT id, name, is_demo FROM tenants ORDER BY created_at ASC LIMIT 1')
    .first<{ id: string; name: string; is_demo: number }>();
}

/**
 * Checks whether an owner user already exists in D1.
 */
export async function ownerExists(db: D1Database): Promise<boolean> {
  const row = await db
    .prepare("SELECT id FROM users WHERE role = 'owner' LIMIT 1")
    .first<{ id: string }>();
  return row !== null;
}

/**
 * Parses a named cookie from the Cookie request header.
 */
export function parseCookie(cookieHeader: string | undefined | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      const rawVal = part.slice(idx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return null;
}

export function buildSessionCookieHeader(token: string, maxAgeSeconds: number = SESSION_TTL_SECONDS): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

export function extractClientIp(c: Context): string {
  const cfIp = c.req.header('CF-Connecting-IP');
  if (cfIp && cfIp.trim()) return cfIp.trim();
  const xff = c.req.header('X-Forwarded-For');
  if (xff && xff.trim()) {
    const first = xff.split(',')[0]?.trim();
    if (first) return first;
  }
  return 'unknown';
}

/**
 * Verifies Origin / Referer / Sec-Fetch-Site against the request URL origin.
 * Returns an error message string if invalid, or null if valid.
 */
export function checkSameOrigin(c: Context): string | null {
  let expectedOrigin = '';
  try {
    expectedOrigin = new URL(c.req.url).origin;
  } catch {
    return 'Invalid request URL';
  }

  const secFetchSite = c.req.header('Sec-Fetch-Site');
  if (secFetchSite && secFetchSite.toLowerCase() === 'cross-site') {
    return 'Cross-site requests are not allowed';
  }

  const origin = c.req.header('Origin');
  if (origin !== undefined) {
    if (!origin || origin === 'null' || origin !== expectedOrigin) {
      return 'Origin mismatch';
    }
    return null;
  }

  const referer = c.req.header('Referer');
  if (referer !== undefined) {
    try {
      if (new URL(referer).origin !== expectedOrigin) {
        return 'Referer origin mismatch';
      }
    } catch {
      return 'Invalid Referer header';
    }
  }

  return null;
}

/**
 * Enforces CSRF protection for state-changing authenticated calls:
 * requires both custom header (X-OmniFlow-CSRF) and same-origin verification.
 */
export function verifyCsrf(c: Context): string | null {
  const customHeader = c.req.header(CSRF_HEADER_NAME);
  if (!customHeader || customHeader.trim().length === 0) {
    return 'Missing security header';
  }

  return checkSameOrigin(c);
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds?: number;
}

/**
 * Checks login rate limit for (tenantId, ipHash). Fail-closed on any unexpected error.
 */
export async function checkLoginRateLimit(
  db: D1Database,
  tenantId: string,
  ipHash: string,
  nowMs: number = Date.now()
): Promise<RateLimitResult> {
  const row = await db
    .prepare(
      `SELECT failed_count, first_failed_at, locked_until
       FROM login_attempts
       WHERE tenant_id = ? AND ip_hash = ?
       LIMIT 1`
    )
    .bind(tenantId, ipHash)
    .first<{ failed_count: number; first_failed_at: string; locked_until: string | null }>();

  if (!row) return { allowed: true };

  if (row.locked_until) {
    const lockedUntilMs = Date.parse(row.locked_until);
    if (!isNaN(lockedUntilMs) && lockedUntilMs > nowMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000))
      };
    }
  }

  const firstFailedMs = Date.parse(row.first_failed_at);
  if (!isNaN(firstFailedMs) && nowMs - firstFailedMs <= RATE_LIMIT_WINDOW_MS) {
    if (row.failed_count >= RATE_LIMIT_MAX_FAILURES) {
      const expiresMs = firstFailedMs + RATE_LIMIT_WINDOW_MS;
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((expiresMs - nowMs) / 1000))
      };
    }
  }

  return { allowed: true };
}

export async function recordLoginFailure(
  db: D1Database,
  tenantId: string,
  ipHash: string,
  nowMs: number = Date.now()
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const existing = await db
    .prepare(
      `SELECT failed_count, first_failed_at
       FROM login_attempts
       WHERE tenant_id = ? AND ip_hash = ?
       LIMIT 1`
    )
    .bind(tenantId, ipHash)
    .first<{ failed_count: number; first_failed_at: string }>();

  if (!existing) {
    await db
      .prepare(
        `INSERT INTO login_attempts (tenant_id, ip_hash, failed_count, first_failed_at, last_failed_at, locked_until)
         VALUES (?, ?, 1, ?, ?, NULL)`
      )
      .bind(tenantId, ipHash, nowIso, nowIso)
      .run();
    return;
  }

  const firstFailedMs = Date.parse(existing.first_failed_at);
  const windowExpired = isNaN(firstFailedMs) || nowMs - firstFailedMs > RATE_LIMIT_WINDOW_MS;

  if (windowExpired) {
    await db
      .prepare(
        `UPDATE login_attempts
         SET failed_count = 1, first_failed_at = ?, last_failed_at = ?, locked_until = NULL
         WHERE tenant_id = ? AND ip_hash = ?`
      )
      .bind(nowIso, nowIso, tenantId, ipHash)
      .run();
    return;
  }

  const nextCount = existing.failed_count + 1;
  const lockedUntil = nextCount >= RATE_LIMIT_MAX_FAILURES
    ? new Date(nowMs + RATE_LIMIT_WINDOW_MS).toISOString()
    : null;

  await db
    .prepare(
      `UPDATE login_attempts
       SET failed_count = ?, last_failed_at = ?, locked_until = ?
       WHERE tenant_id = ? AND ip_hash = ?`
    )
    .bind(nextCount, nowIso, lockedUntil, tenantId, ipHash)
    .run();
}

export async function clearLoginFailures(
  db: D1Database,
  tenantId: string,
  ipHash: string
): Promise<void> {
  await db
    .prepare('DELETE FROM login_attempts WHERE tenant_id = ? AND ip_hash = ?')
    .bind(tenantId, ipHash)
    .run();
}

export async function createUserSession(
  db: D1Database,
  tenantId: string,
  userId: string,
  lookupSecret: string,
  nowMs: number = Date.now()
): Promise<{ sessionId: string; token: string; expiresAt: string }> {
  const sessionId = `ses_${crypto.randomUUID()}`;
  const token = generateRandomToken(32);
  const tokenHash = await hashSessionToken(token, lookupSecret);
  const nowIso = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();

  await db
    .prepare(
      `INSERT INTO sessions (id, tenant_id, user_id, token_hash, expires_at, last_seen_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(sessionId, tenantId, userId, tokenHash, expiresAt, nowIso, nowIso)
    .run();

  return { sessionId, token, expiresAt };
}

export interface VerifiedSession {
  sessionId: string;
  user: AuthUser;
  expiresAt: string;
}

export async function verifyAndSlideSession(
  db: D1Database,
  token: string,
  lookupSecret: string,
  nowMs: number = Date.now()
): Promise<VerifiedSession | null> {
  const tokenHash = await hashSessionToken(token, lookupSecret);
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.tenant_id, s.user_id, s.expires_at,
              u.email, u.name, u.role, u.is_active
       FROM sessions s
       JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id
       WHERE s.token_hash = ?
       LIMIT 1`
    )
    .bind(tokenHash)
    .first<{
      session_id: string;
      tenant_id: string;
      user_id: string;
      expires_at: string;
      email: string;
      name: string;
      role: 'owner' | 'staff';
      is_active: number;
    }>();

  if (!row || row.is_active !== 1) return null;

  const expiresMs = Date.parse(row.expires_at);
  if (isNaN(expiresMs) || expiresMs <= nowMs) {
    await db
      .prepare('DELETE FROM sessions WHERE id = ? AND tenant_id = ?')
      .bind(row.session_id, row.tenant_id)
      .run();
    return null;
  }

  const nowIso = new Date(nowMs).toISOString();
  const newExpiresAt = new Date(nowMs + SESSION_TTL_SECONDS * 1000).toISOString();

  await db
    .prepare(
      `UPDATE sessions
       SET expires_at = ?, last_seen_at = ?
       WHERE id = ? AND tenant_id = ?`
    )
    .bind(newExpiresAt, nowIso, row.session_id, row.tenant_id)
    .run();

  return {
    sessionId: row.session_id,
    expiresAt: newExpiresAt,
    user: {
      id: row.user_id,
      tenantId: row.tenant_id,
      email: row.email,
      name: row.name,
      role: row.role
    }
  };
}

export async function computeIpHash(ip: string, lookupSecret: string): Promise<string> {
  return computeKeyedLookupHash(`ip:${ip}`, lookupSecret);
}
