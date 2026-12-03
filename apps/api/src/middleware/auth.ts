import type { MiddlewareHandler } from 'hono';
import type { AppHonoEnv } from '../types/env.ts';
import { isValidLookupHashSecret } from '../services/crypto.ts';
import {
  SESSION_COOKIE_NAME,
  buildClearSessionCookieHeader,
  buildSessionCookieHeader,
  checkSameOrigin,
  ownerExists,
  parseCookie,
  verifyAndSlideSession,
  verifyCsrf
} from '../services/auth.ts';

const STATE_CHANGING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Global /api/v1/* authentication & tenant-scoping middleware.
 *
 * Exempt paths:
 * - /api/v1/webhooks/* (verified via Meta HMAC-SHA256 or hub.verify_token)
 * - /api/v1/auth/login (rate-limited passphrase auth)
 * - /api/v1/auth/setup (ONLY when no owner exists yet)
 * (/health lives outside /api/v1/*)
 */
export const apiAuthMiddleware: MiddlewareHandler<AppHonoEnv> = async (c, next) => {
  const path = c.req.path;
  const method = c.req.method.toUpperCase();

  // 1. Webhooks verify themselves via Meta signatures/tokens
  if (path.startsWith('/api/v1/webhooks/')) {
    await next();
    return;
  }

  // 2. Login endpoint is public (with same-origin check if Origin/Referer present)
  if (path === '/api/v1/auth/login') {
    if (STATE_CHANGING_METHODS.has(method)) {
      const originErr = checkSameOrigin(c);
      if (originErr) {
        return c.json({ error: 'Security check failed. Please refresh and try again.' }, 403);
      }
    }
    await next();
    return;
  }

  // 3. Setup check GET is public (returns only boolean setupRequired);
  // POST /auth/setup is public ONLY when no owner exists yet
  if (path === '/api/v1/auth/setup') {
    if (method === 'GET') {
      await next();
      return;
    }

    let hasOwner = true;
    try {
      hasOwner = await ownerExists(c.env.DB);
    } catch {
      return c.json({ error: 'Unable to check setup status right now.' }, 503);
    }

    if (!hasOwner) {
      if (STATE_CHANGING_METHODS.has(method)) {
        const originErr = checkSameOrigin(c);
        if (originErr) {
          return c.json({ error: 'Security check failed. Please refresh and try again.' }, 403);
        }
      }
      await next();
      return;
    }
    // Owner already exists -> fall through and require a valid session
  }

  // 4. All other /api/v1/* routes require LOOKUP_HASH_SECRET and a valid session
  const lookupSecret = c.env.LOOKUP_HASH_SECRET;
  if (!isValidLookupHashSecret(lookupSecret)) {
    return c.json({ error: 'Server authentication configuration is incomplete.' }, 503);
  }

  const token = parseCookie(c.req.header('Cookie'), SESSION_COOKIE_NAME);
  if (!token) {
    return c.json({ error: 'Please sign in to continue.' }, 401);
  }

  let verified;
  try {
    verified = await verifyAndSlideSession(c.env.DB, token, lookupSecret as string);
  } catch {
    return c.json({ error: 'Unable to verify your session right now.' }, 503);
  }

  if (!verified) {
    c.header('Set-Cookie', buildClearSessionCookieHeader());
    return c.json({ error: 'Your session has expired. Please sign in again.' }, 401);
  }

  // 5. CSRF enforcement for authenticated state-changing requests
  if (STATE_CHANGING_METHODS.has(method)) {
    const csrfErr = verifyCsrf(c);
    if (csrfErr) {
      return c.json({ error: 'Security check failed. Please refresh the page and try again.' }, 403);
    }
  }

  // 6. Slide cookie expiry and inject tenantId + user into Hono context
  c.header('Set-Cookie', buildSessionCookieHeader(token));
  c.set('tenantId', verified.user.tenantId);
  c.set('user', verified.user);
  c.set('sessionId', verified.sessionId);

  await next();
};

/**
 * Restricts a route to the workspace 'owner' role.
 * Staff accounts receive 403 Forbidden.
 */
export const requireOwner: MiddlewareHandler<AppHonoEnv> = async (c, next) => {
  const user = c.get('user');
  if (!user || user.role !== 'owner') {
    return c.json({ error: 'Only the workspace owner can access or change this setting.' }, 403);
  }
  await next();
};
