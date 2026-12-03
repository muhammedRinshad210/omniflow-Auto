import { Hono } from 'hono';
import { healthRouter } from './routes/health.ts';
import { whatsappWebhookRouter } from './routes/webhooks/whatsapp.ts';
import { createMessagingWebhookRouter } from './routes/webhooks/messaging.ts';
import { createAdminRouter } from './routes/admin.ts';
import { createAuthRouter } from './routes/auth.ts';
import { createSettingsRouter } from './routes/v1/settings.ts';
import { createChannelsRouter } from './routes/v1/channels.ts';
import { createSetupRouter } from './routes/v1/setup.ts';
import { createConversationsRouter } from './routes/v1/conversations.ts';
import { createCustomersRouter } from './routes/v1/customers.ts';
import { createRulesRouter } from './routes/v1/rules.ts';
import { createUsageRouter } from './routes/v1/usage.ts';
import { apiAuthMiddleware } from './middleware/auth.ts';
import { purgeExpiredWebhookEvents } from './services/purge.ts';
import type { AppHonoEnv, Env } from './types/env.ts';

const app = new Hono<AppHonoEnv>();

// Global Security Headers Middleware
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.header('Permissions-Policy', 'interest-cohort=(), camera=(), microphone=(), geolocation=()');
  c.header(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'"
  );
  if (c.req.url.startsWith('https://')) {
    c.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
});

// Session + CSRF + Tenant Scoping Middleware for all /api/v1/* routes
// (Exemptions: /api/v1/webhooks/*, /api/v1/auth/login, and /api/v1/auth/setup when no owner exists)
app.use('/api/v1/*', apiAuthMiddleware);

// Mount routes
app.route('/', healthRouter);
app.route('/api/v1/auth', createAuthRouter());
app.route('/api/v1/settings', createSettingsRouter());
app.route('/api/v1/channels', createChannelsRouter());
app.route('/api/v1/setup', createSetupRouter());
app.route('/api/v1/conversations', createConversationsRouter());
app.route('/api/v1/customers', createCustomersRouter());
app.route('/api/v1/rules', createRulesRouter());
app.route('/api/v1/usage', createUsageRouter());
app.route('/api/v1/webhooks', whatsappWebhookRouter);
app.route('/api/v1/webhooks', createMessagingWebhookRouter('messenger'));
app.route('/api/v1/webhooks', createMessagingWebhookRouter('facebook'));
app.route('/api/v1/webhooks', createMessagingWebhookRouter('instagram'));
app.route('/api/v1/admin', createAdminRouter());

// Static SPA fallback (Phase 3 dashboard).
// With run_worker_first = true, every request reaches the Worker first.
// Non-API paths are forwarded to the Static Assets binding, which serves the
// compiled Vite SPA and falls back to index.html (single-page-application)
// for client-side routes like /login or /inbox.
app.all('*', (c) => {
  const assets = (c.env as Env | undefined)?.ASSETS;
  if (assets && typeof assets.fetch === 'function') {
    return assets.fetch(c.req.raw);
  }
  return c.json({ error: 'Not Found', path: c.req.path }, 404);
});

// 404 handler
app.notFound((c) => {
  return c.json({ error: 'Not Found', path: c.req.path }, 404);
});

// Global error handler
app.onError((err, c) => {
  console.error(`[Unhandled Error] ${c.req.method} ${c.req.path}:`, err);
  return c.json({ error: 'Internal Server Error' }, 500);
});

export const honoApp = app;

export default {
  fetch: app.fetch,
  async scheduled(
    _event: { cron: string; scheduledTime: number },
    env: Env,
    ctx: { waitUntil: (p: Promise<any>) => void }
  ) {
    ctx.waitUntil(purgeExpiredWebhookEvents(env.DB));
  }
};
