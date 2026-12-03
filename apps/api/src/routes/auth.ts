import { Hono } from 'hono';
import type { AppHonoEnv } from '../types/env.ts';
import {
  hashPassphrase,
  hashSessionToken,
  verifyPassphrase,
  isValidLookupHashSecret
} from '../services/crypto.ts';
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  checkLoginRateLimit,
  clearLoginFailures,
  computeIpHash,
  createUserSession,
  extractClientIp,
  ownerExists,
  parseCookie,
  recordLoginFailure,
  resolvePrimaryTenant
} from '../services/auth.ts';
import { requireOwner } from '../middleware/auth.ts';

const MIN_PASSPHRASE_LENGTH = 10;
const MAX_PASSPHRASE_LENGTH = 256;

function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 3 || trimmed.length > 160 || !trimmed.includes('@')) return null;
  return trimmed;
}

export function createAuthRouter() {
  const router = new Hono<AppHonoEnv>();

  // ------------------------------------------------------------------
  // GET /api/v1/auth/setup — reports whether first-run setup is needed
  // ------------------------------------------------------------------
  router.get('/setup', async (c) => {
    const hasOwner = await ownerExists(c.env.DB);
    return c.json({ ok: true, setupRequired: !hasOwner });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/auth/setup — creates the single owner (allowed once)
  // ------------------------------------------------------------------
  router.post('/setup', async (c) => {
    const db = c.env.DB;
    if (await ownerExists(db)) {
      return c.json({ error: 'Workspace owner is already configured. Please sign in instead.' }, 403);
    }

    const lookupSecret = c.env.LOOKUP_HASH_SECRET;
    if (!isValidLookupHashSecret(lookupSecret)) {
      return c.json({ error: 'Server authentication secret (LOOKUP_HASH_SECRET) is not configured.' }, 503);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const passphrase = typeof body?.passphrase === 'string' ? body.passphrase : '';
    if (passphrase.length < MIN_PASSPHRASE_LENGTH || passphrase.length > MAX_PASSPHRASE_LENGTH) {
      return c.json(
        { error: `Please choose a passphrase between ${MIN_PASSPHRASE_LENGTH} and ${MAX_PASSPHRASE_LENGTH} characters.` },
        400
      );
    }

    let email = 'owner@omniflow.local';
    if (body?.email !== undefined && String(body.email).trim().length > 0) {
      const normalized = normalizeEmail(body.email);
      if (!normalized) {
        return c.json({ error: 'Please enter a valid email address.' }, 400);
      }
      email = normalized;
    }

    const name =
      typeof body?.name === 'string' && body.name.trim().length > 0
        ? body.name.trim().slice(0, 80)
        : 'Owner';

    const businessName =
      typeof body?.business_name === 'string' && body.business_name.trim().length > 0
        ? body.business_name.trim().slice(0, 100)
        : 'OmniFlow Workspace';

    // Resolve existing live tenant or create the initial single-tenant workspace
    let tenant = await resolvePrimaryTenant(db, c.env.DEFAULT_TENANT_ID);
    if (!tenant) {
      const newTenantId = c.env.DEFAULT_TENANT_ID || 'ten_default';
      const slug = businessName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'default';
      await db
        .prepare('INSERT OR IGNORE INTO tenants (id, name, slug, is_demo) VALUES (?, ?, ?, 0)')
        .bind(newTenantId, businessName, `${slug}-${newTenantId.slice(-4)}`)
        .run();
      await db
        .prepare(
          `INSERT OR IGNORE INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language)
           VALUES (?, 'off', 1, '[]', 'en')`
        )
        .bind(newTenantId)
        .run();
      tenant = { id: newTenantId, name: businessName, is_demo: 0 };
    } else {
      await db
        .prepare(
          `INSERT OR IGNORE INTO tenant_settings (tenant_id, automation_mode, dry_run, allowlist_json, default_language)
           VALUES (?, 'off', 1, '[]', 'en')`
        )
        .bind(tenant.id)
        .run();
    }

    const passwordHash = await hashPassphrase(passphrase);
    const userId = `usr_${crypto.randomUUID()}`;

    try {
      await db
        .prepare(
          `INSERT INTO users (id, tenant_id, email, name, role, password_hash, is_active)
           VALUES (?, ?, ?, ?, 'owner', ?, 1)`
        )
        .bind(userId, tenant.id, email, name, passwordHash)
        .run();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE') || msg.includes('constraint')) {
        return c.json({ error: 'Workspace owner is already configured. Please sign in instead.' }, 403);
      }
      return c.json({ error: 'Could not create owner account.' }, 500);
    }

    const session = await createUserSession(db, tenant.id, userId, lookupSecret as string);
    c.header('Set-Cookie', buildSessionCookieHeader(session.token));

    return c.json(
      {
        ok: true,
        user: {
          id: userId,
          tenant_id: tenant.id,
          email,
          name,
          role: 'owner'
        }
      },
      201
    );
  });

  // ------------------------------------------------------------------
  // POST /api/v1/auth/login — rate-limited passphrase login
  // ------------------------------------------------------------------
  router.post('/login', async (c) => {
    const db = c.env.DB;
    const lookupSecret = c.env.LOOKUP_HASH_SECRET;
    if (!isValidLookupHashSecret(lookupSecret)) {
      return c.json({ error: 'Authentication service is not configured.' }, 503);
    }

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const passphrase = typeof body?.passphrase === 'string' ? body.passphrase : '';
    if (!passphrase) {
      return c.json({ error: 'Please enter your passphrase.' }, 400);
    }

    const tenant = await resolvePrimaryTenant(db, c.env.DEFAULT_TENANT_ID);
    if (!tenant) {
      return c.json({ error: 'No workspace is set up yet. Complete first-time setup first.' }, 401);
    }

    const ipHash = await computeIpHash(extractClientIp(c), lookupSecret as string);

    // Fail-closed rate limit check BEFORE password verification
    let rateLimit;
    try {
      rateLimit = await checkLoginRateLimit(db, tenant.id, ipHash);
    } catch {
      return c.json({ error: 'Unable to verify login rate limit right now. Please try again shortly.' }, 503);
    }

    if (!rateLimit.allowed) {
      if (rateLimit.retryAfterSeconds) {
        c.header('Retry-After', String(rateLimit.retryAfterSeconds));
      }
      return c.json(
        { error: 'Too many failed sign-in attempts. Please wait 15 minutes and try again.' },
        429
      );
    }

    const emailInput = typeof body?.email === 'string' && body.email.trim().length > 0
      ? body.email.trim().toLowerCase()
      : null;

    const userRow = emailInput
      ? await db
          .prepare(
            `SELECT id, tenant_id, email, name, role, password_hash, is_active
             FROM users
             WHERE tenant_id = ? AND email = ?
             LIMIT 1`
          )
          .bind(tenant.id, emailInput)
          .first<{
            id: string;
            tenant_id: string;
            email: string;
            name: string;
            role: 'owner' | 'staff';
            password_hash: string;
            is_active: number;
          }>()
      : await db
          .prepare(
            `SELECT id, tenant_id, email, name, role, password_hash, is_active
             FROM users
             WHERE tenant_id = ? AND role = 'owner'
             LIMIT 1`
          )
          .bind(tenant.id)
          .first<{
            id: string;
            tenant_id: string;
            email: string;
            name: string;
            role: 'owner' | 'staff';
            password_hash: string;
            is_active: number;
          }>();

    const valid =
      userRow &&
      userRow.is_active === 1 &&
      (await verifyPassphrase(passphrase, userRow.password_hash));

    if (!valid || !userRow) {
      try {
        await recordLoginFailure(db, tenant.id, ipHash);
      } catch {
        return c.json({ error: 'Unable to process sign-in right now.' }, 503);
      }
      return c.json({ error: 'Incorrect email or passphrase.' }, 401);
    }

    await clearLoginFailures(db, tenant.id, ipHash);

    // Session fixation defense: revoke any prior incoming session cookie before rotating
    const priorToken = parseCookie(c.req.header('Cookie'), SESSION_COOKIE_NAME);
    if (priorToken) {
      const priorHash = await hashSessionToken(priorToken, lookupSecret as string);
      await db
        .prepare('DELETE FROM sessions WHERE token_hash = ? AND tenant_id = ?')
        .bind(priorHash, tenant.id)
        .run();
    }

    const session = await createUserSession(db, tenant.id, userRow.id, lookupSecret as string);
    c.header('Set-Cookie', buildSessionCookieHeader(session.token));

    return c.json({
      ok: true,
      user: {
        id: userRow.id,
        tenant_id: userRow.tenant_id,
        email: userRow.email,
        name: userRow.name,
        role: userRow.role
      }
    });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/auth/logout — revokes current session
  // ------------------------------------------------------------------
  router.post('/logout', async (c) => {
    const tenantId = c.get('tenantId');
    const sessionId = c.get('sessionId');
    await c.env.DB
      .prepare('DELETE FROM sessions WHERE id = ? AND tenant_id = ?')
      .bind(sessionId, tenantId)
      .run();

    c.header('Set-Cookie', buildClearSessionCookieHeader());
    return c.json({ ok: true });
  });

  // ------------------------------------------------------------------
  // GET /api/v1/auth/me — current authenticated user & tenant summary
  // ------------------------------------------------------------------
  router.get('/me', async (c) => {
    const tenantId = c.get('tenantId');
    const user = c.get('user');

    const tenant = await c.env.DB
      .prepare('SELECT id, name, is_demo FROM tenants WHERE id = ? LIMIT 1')
      .bind(tenantId)
      .first<{ id: string; name: string; is_demo: number }>();

    return c.json({
      ok: true,
      user: {
        id: user.id,
        tenant_id: user.tenantId,
        email: user.email,
        name: user.name,
        role: user.role
      },
      tenant: tenant || { id: tenantId, name: 'OmniFlow Workspace', is_demo: 0 }
    });
  });

  // ------------------------------------------------------------------
  // GET /api/v1/auth/users — list team members (owner-only)
  // ------------------------------------------------------------------
  router.get('/users', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const result = await c.env.DB
      .prepare(
        `SELECT id, tenant_id, email, name, role, is_active, created_at
         FROM users
         WHERE tenant_id = ?
         ORDER BY created_at ASC
         LIMIT 50`
      )
      .bind(tenantId)
      .all<any>();

    return c.json({ ok: true, users: result.results || [] });
  });

  // ------------------------------------------------------------------
  // POST /api/v1/auth/users — owner creates a staff account
  // ------------------------------------------------------------------
  router.post('/users', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'Please send valid JSON.' }, 400);
    }

    const email = normalizeEmail(body?.email);
    if (!email) {
      return c.json({ error: 'Please enter a valid staff email address.' }, 400);
    }

    const name = typeof body?.name === 'string' ? body.name.trim().slice(0, 80) : '';
    if (!name) {
      return c.json({ error: 'Please enter a staff member name.' }, 400);
    }

    const passphrase = typeof body?.passphrase === 'string' ? body.passphrase : '';
    if (passphrase.length < MIN_PASSPHRASE_LENGTH || passphrase.length > MAX_PASSPHRASE_LENGTH) {
      return c.json(
        { error: `Staff passphrase must be between ${MIN_PASSPHRASE_LENGTH} and ${MAX_PASSPHRASE_LENGTH} characters.` },
        400
      );
    }

    const passwordHash = await hashPassphrase(passphrase);
    const id = `usr_${crypto.randomUUID()}`;

    try {
      await c.env.DB
        .prepare(
          `INSERT INTO users (id, tenant_id, email, name, role, password_hash, is_active)
           VALUES (?, ?, ?, ?, 'staff', ?, 1)`
        )
        .bind(id, tenantId, email, name, passwordHash)
        .run();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE') || msg.includes('constraint')) {
        return c.json({ error: 'A team member with this email already exists.' }, 409);
      }
      return c.json({ error: 'Could not create staff account.' }, 500);
    }

    return c.json(
      {
        ok: true,
        user: { id, tenant_id: tenantId, email, name, role: 'staff', is_active: 1 }
      },
      201
    );
  });

  // ------------------------------------------------------------------
  // DELETE /api/v1/auth/users/:id — owner removes a staff account
  // ------------------------------------------------------------------
  router.delete('/users/:id', requireOwner, async (c) => {
    const tenantId = c.get('tenantId');
    const targetId = c.req.param('id');

    const target = await c.env.DB
      .prepare('SELECT id, role FROM users WHERE id = ? AND tenant_id = ? LIMIT 1')
      .bind(targetId, tenantId)
      .first<{ id: string; role: string }>();

    if (!target) {
      return c.json({ error: 'Team member not found.' }, 404);
    }
    if (target.role === 'owner') {
      return c.json({ error: 'The workspace owner account cannot be deleted.' }, 400);
    }

    await c.env.DB
      .prepare("DELETE FROM users WHERE id = ? AND tenant_id = ? AND role = 'staff'")
      .bind(targetId, tenantId)
      .run();

    return c.json({ ok: true });
  });

  return router;
}
