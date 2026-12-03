import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PORT = 4181;
const BASE_URL = `http://127.0.0.1:${PORT}`;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json'
};

function startStaticServer(distDir, port) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const reqPath = (req.url || '/').split('?')[0];
      const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
      let filePath = path.join(distDir, safePath === '/' ? 'index.html' : safePath);
      if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        filePath = path.join(distDir, 'index.html');
      }
      const ext = path.extname(filePath);
      res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
      fs.createReadStream(filePath).pipe(res);
    });
    server.on('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}

function createInteractiveMockState() {
  const state = {
    ownerCreated: false,
    loggedIn: false,
    metaAppSaved: false,
    metaAppId: '',
    channels: [],
    conversations: [
      {
        id: 'conv_wa_rahul',
        handover_state: 'bot',
        last_message_preview: 'നാളെ ഡോക്ടറെ കാണാൻ പറ്റുമോ?',
        unread_count: 1,
        last_customer_message_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        care_window_expires_at: new Date(Date.now() + 23 * 3600_000).toISOString(),
        care_window_open: true,
        updated_at: new Date(Date.now() - 5 * 60_000).toISOString(),
        channel_type: 'whatsapp',
        account_name: 'Main WhatsApp',
        display_name: 'Rahul Nair',
        phone_number_masked: '+91••••4321'
      }
    ],
    messages: [
      {
        id: 'm1',
        direction: 'inbound',
        sender_type: 'customer',
        message_type: 'text',
        body: 'നാളെ ഡോക്ടറെ കാണാൻ പറ്റുമോ?',
        delivery_status: 'delivered',
        is_simulated: 0,
        error_message: null,
        created_at: new Date(Date.now() - 5 * 60_000).toISOString()
      }
    ]
  };
  return state;
}

async function attachApiMocks(page, state) {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(/^\/api\/v1/, '');
    const method = req.method();
    const json = (body, status = 200) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (p === '/auth/setup' && method === 'GET') {
      return json({ ok: true, setupRequired: !state.ownerCreated });
    }
    if (p === '/auth/setup' && method === 'POST') {
      state.ownerCreated = true;
      state.loggedIn = true;
      return json({
        ok: true,
        user: { id: 'usr_1', tenant_id: 'ten_1', email: 'owner@clinic.in', name: 'Asha', role: 'owner' }
      }, 201);
    }
    if (p === '/auth/me') {
      if (!state.loggedIn) return json({ error: 'Please sign in to continue.' }, 401);
      return json({
        ok: true,
        user: { id: 'usr_1', tenant_id: 'ten_1', email: 'owner@clinic.in', name: 'Asha', role: 'owner' },
        tenant: { id: 'ten_1', name: 'Evergreen Clinic', is_demo: 0 }
      });
    }
    if (p === '/setup/status') {
      const wa = state.channels.find((c) => c.channel_type === 'whatsapp');
      return json({
        ok: true,
        ownerCreated: state.ownerCreated,
        metaAppSaved: state.metaAppSaved,
        metaApp: { metaAppIdSet: Boolean(state.metaAppId), appSecretSet: state.metaAppSaved, verifyTokenSet: state.metaAppSaved },
        channels: {
          whatsapp: {
            connected: Boolean(wa),
            count: wa ? 1 : 0,
            validToken: Boolean(wa && wa.status === 'active'),
            status: wa?.status || null,
            lastCheckedAt: wa?.last_checked_at || null,
            lastErrorPlain: null,
            webhookReceived: Boolean(wa?.webhook_last_received_at),
            webhookLastReceivedAt: wa?.webhook_last_received_at || null
          },
          instagram: { connected: false, count: 0, validToken: false, status: null, lastCheckedAt: null, lastErrorPlain: null, webhookReceived: false, webhookLastReceivedAt: null },
          messenger: { connected: false, count: 0, validToken: false, status: null, lastCheckedAt: null, lastErrorPlain: null, webhookReceived: false, webhookLastReceivedAt: null }
        },
        callbacks: {
          whatsapp: `${BASE_URL}/api/v1/webhooks/whatsapp`,
          instagram: `${BASE_URL}/api/v1/webhooks/instagram`,
          messenger: `${BASE_URL}/api/v1/webhooks/messenger`
        },
        webhookEverReceived: Boolean(wa?.webhook_last_received_at),
        automation: { mode: 'test', dryRun: true, allowlistSet: true, allowlistCount: 1 }
      });
    }
    if (p === '/settings/meta-app' && method === 'GET') {
      return json({
        ok: true,
        meta_app_id: state.metaAppId,
        app_secret_status: state.metaAppSaved ? 'set' : 'not_set',
        app_secret_configured: state.metaAppSaved,
        verify_token_status: state.metaAppSaved ? 'set' : 'not_set',
        verify_token_preview: state.metaAppSaved ? 'omni...abcd' : null,
        updated_at: null
      });
    }
    if (p === '/settings/meta-app' && method === 'PUT') {
      const body = JSON.parse(req.postData() || '{}');
      state.metaAppId = body.meta_app_id || state.metaAppId;
      state.metaAppSaved = true;
      return json({
        ok: true,
        meta_app_id: state.metaAppId,
        app_secret_status: 'set',
        app_secret_configured: true,
        verify_token_status: 'set',
        verify_token_preview: 'omni...abcd',
        updated_at: new Date().toISOString()
      });
    }
    if (p === '/settings/meta-app/verify-token' && method === 'POST') {
      return json({ ok: true, webhook_verify_token: 'AbCdEfGhIjKlMnOpQrStUvWxYz012345', verify_token_preview: 'AbCd...2345' });
    }
    if (p === '/channels' && method === 'GET') {
      return json({ ok: true, channels: state.channels });
    }
    if (p === '/channels' && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const ch = {
        id: `ch_${body.channel_type}`,
        channel_type: body.channel_type,
        account_id: body.account_id,
        waba_id: body.waba_id || null,
        login_type: body.login_type || 'instagram_login',
        page_id: body.page_id || null,
        name: body.name || 'Main WhatsApp',
        display_name: 'Evergreen Clinic',
        display_phone_number: '+91 98765 00000',
        token_preview: 'EAAG...ZZZZ',
        status: 'active',
        last_checked_at: new Date().toISOString(),
        last_error_plain: null,
        webhook_last_received_at: null,
        created_at: new Date().toISOString()
      };
      state.channels.push(ch);
      return json({ ok: true, channel: ch }, 201);
    }
    if (p.match(/^\/channels\/[^/]+\/test$/) && method === 'POST') {
      const ch = state.channels[0];
      return json({ ok: true, status: 'active', last_error_plain: null, channel: ch });
    }
    if (p.match(/^\/channels\/[^/]+\/send-test$/) && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      if (state.channels[0]) state.channels[0].webhook_last_received_at = new Date().toISOString();
      return json({ ok: true, providerMessageId: 'wamid.test1', to: body.to || '+919876543210' });
    }
    if (p === '/conversations' && method === 'GET') {
      return json({ ok: true, conversations: state.conversations, nextCursor: null, hasMore: false, counts: { needs_human: 0, unread: 1 } });
    }
    if (p.match(/^\/conversations\/[^/]+\/messages$/) && method === 'GET') {
      return json({
        ok: true,
        messages: state.messages,
        hasMore: false,
        nextBefore: null,
        care_window_expires_at: state.conversations[0].care_window_expires_at,
        care_window_open: true,
        handover_state: state.conversations[0].handover_state
      });
    }
    if (p.match(/^\/conversations\/[^/]+\/messages$/) && method === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      const m = {
        id: `m_${Date.now()}`,
        direction: 'outbound',
        sender_type: 'human_agent',
        message_type: 'text',
        body: body.text,
        delivery_status: 'sent',
        is_simulated: 0,
        error_message: null,
        created_at: new Date().toISOString()
      };
      state.messages.push(m);
      state.conversations[0].handover_state = 'human_assigned';
      return json({ ok: true, message: m });
    }
    if (p.match(/^\/conversations\/[^/]+\/handover\/assign$/)) {
      state.conversations[0].handover_state = 'human_assigned';
      return json({ ok: true, state: 'human_assigned' });
    }
    if (p.match(/^\/conversations\/[^/]+\/handover\/resolve$/)) {
      state.conversations[0].handover_state = 'bot';
      return json({ ok: true, state: 'bot' });
    }
    if (p === '/rules') {
      return json({
        ok: true,
        rules: [
          {
            id: 'r1', tenant_id: 'ten_1', name: 'Hours', channel_type: 'all', trigger_type: 'keyword',
            trigger_config_json: JSON.stringify({ keywords: ['hours', 'സമയം'], match: 'contains' }),
            response_type: 'text',
            response_content_json: JSON.stringify({ en: '9 AM to 8 PM', ml: 'രാവിലെ 9 മുതൽ രാത്രി 8 വരെ' }),
            priority: 90, is_active: 1, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
          }
        ],
        hasMore: false
      });
    }
    if (p === '/customers') {
      return json({
        ok: true,
        customers: [{ id: 'cust_1', channel_type: 'whatsapp', display_name: 'Rahul Nair', phone_number_masked: '+91••••4321', created_at: '2026-12-01T00:00:00Z', conversation_count: 1, last_message_at: state.conversations[0].updated_at }],
        hasMore: false
      });
    }
    if (p === '/settings/automation') {
      return json({
        ok: true,
        settings: { tenant_id: 'ten_1', automation_mode: 'test', dry_run: 1, allowlist_json: '["+919876543210"]', default_language: 'ml', handover_timeout_minutes: 30, business_hours_json: '{"startHour":9,"endHour":20,"timezone":"Asia/Kolkata"}', human_agent_tag_enabled: 0 }
      });
    }
    if (p === '/usage') {
      return json({
        ok: true,
        warningLevel: 'none',
        requests: { estimateToday: 100, dailyLimit: 100000, percent: 0, label: 'plenty' },
        writes: { estimateToday: 40, dailyLimit: 100000, percent: 0, label: 'plenty' },
        storage: { bytes: 102400, megabytes: 0.1, limitMegabytes: 500, percent: 0, label: 'plenty' }
      });
    }
    if (p === '/auth/users') {
      return json({ ok: true, users: [{ id: 'usr_1', tenant_id: 'ten_1', email: 'owner@clinic.in', name: 'Asha', role: 'owner', is_active: 1, created_at: '2026-12-01T00:00:00Z' }] });
    }
    return json({ ok: true });
  });
}

async function auditViewportScreen(page, route, width, height, theme = 'light') {
  await page.setViewportSize({ width, height });
  if (theme === 'dark') {
    await page.evaluate(() => {
      localStorage.setItem('omniflow_theme', 'dark');
      document.documentElement.classList.add('dark');
    });
  } else {
    await page.evaluate(() => {
      localStorage.setItem('omniflow_theme', 'light');
      document.documentElement.classList.remove('dark');
    });
  }

  await page.goto(`${BASE_URL}${route}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(300);

  const layout = await page.evaluate(() => {
    const scrollW = document.documentElement.scrollWidth;
    const clientW = document.documentElement.clientWidth;
    const smallTargets = [];
    const interactive = document.querySelectorAll('button, a, input, select, textarea, [role="switch"]');
    for (const el of interactive) {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) continue;
      // Ignore small checkboxes inside larger labels or hidden sr-only inputs
      const style = window.getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none') continue;
      if (el.tagName === 'INPUT' && el.getAttribute('type') === 'checkbox') continue;
      if (rect.height < 44 || rect.width < 44) {
        smallTargets.push({
          tag: el.tagName,
          text: (el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 40),
          w: Math.round(rect.width),
          h: Math.round(rect.height)
        });
      }
    }
    return { scrollW, clientW, overflow: scrollW > clientW + 1, smallTargets };
  });

  const axeRes = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  return {
    route,
    width,
    height,
    theme,
    overflow: layout.overflow,
    scrollW: layout.scrollW,
    clientW: layout.clientW,
    smallTargets: layout.smallTargets,
    axeViolations: axeRes.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => ({ target: n.target, failureSummary: n.failureSummary }))
    }))
  };
}

async function main() {
  const server = await startStaticServer(path.join(webDir, 'dist'), PORT);
  let browser;
  try {
    browser = await chromium.launch({ executablePath: CHROME_PATH, headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    const state = createInteractiveMockState();
    await attachApiMocks(page, state);

    // 1. Audit First-Run Journey end-to-end
    await page.goto(`${BASE_URL}/login`, { waitUntil: 'networkidle' });
    const loginAxe = await auditViewportScreen(page, '/login', 320, 640, 'light');

    await page.fill('#setup-business', 'Evergreen Clinic');
    await page.fill('#setup-name', 'Asha');
    await page.fill('#auth-passphrase', 'clinic-secret-pass-123');
    await page.click('button[type="submit"]');
    await page.waitForURL('**/inbox');
    await page.waitForSelector('text=Finish setting up your inbox');

    // Step through Connect Wizard
    await page.goto(`${BASE_URL}/channels/connect`, { waitUntil: 'networkidle' });
    await page.waitForSelector('text=Step 1: Your Meta app');
    await page.fill('#meta-app-id', '1234567890');
    await page.fill('#meta-app-secret', 'supersecret12345');
    await page.click('button:has-text("Save Meta app details")');
    await page.click('button:has-text("Next: Connect channel")');
    await page.waitForSelector('text=Step 2: Connect WhatsApp');
    await page.fill('#wa-phone-id', '104422110');
    await page.fill('#wa-waba-id', '90887766');
    await page.fill('#channel-access-token', 'EAAGVeryValidSystemUserToken123456789');
    await page.click('button:has-text("Save WhatsApp")');
    await page.waitForSelector('button:has-text("Test connection")');
    await page.click('button:has-text("Test connection")');
    await page.fill('input[aria-label="Test WhatsApp phone number"]', '+919876543210');
    await page.click('button:has-text("Send me a test message")');
    await page.click('button:has-text("Next: Wait for first message")');
    await page.waitForSelector('text=WhatsApp is connected and receiving messages');

    // Go to Inbox, Take over, Reply, Hand back
    await page.click('button:has-text("Go to Inbox")');
    await page.waitForURL('**/inbox');
    await page.click('text=Rahul Nair');
    await page.waitForSelector('button:has-text("Take over")');
    await page.click('button:has-text("Take over")');
    await page.fill('#reply-composer', 'Morning slot at 10 AM is booked for you.');
    await page.click('button[aria-label="Send reply"]');
    await page.waitForSelector('text=Morning slot at 10 AM is booked for you.');
    await page.click('button:has-text("Hand back to bot")');

    // 2. Audit all screens across 320, 360, 390, 768, 1280 + dark mode
    const routes = ['/inbox', '/inbox/conv_wa_rahul', '/customers', '/replies', '/channels', '/channels/connect', '/settings'];
    const viewports = [
      [320, 640],
      [360, 640],
      [390, 844],
      [768, 1024],
      [1280, 800]
    ];

    const findings = [loginAxe];
    for (const r of routes) {
      for (const [w, h] of viewports) {
        findings.push(await auditViewportScreen(page, r, w, h, 'light'));
      }
      // Also audit dark mode ("Evergreen Night") at 390 and 1280
      findings.push(await auditViewportScreen(page, r, 390, 844, 'dark'));
      findings.push(await auditViewportScreen(page, r, 1280, 800, 'dark'));
    }

    const overflowIssues = findings.filter((f) => f.overflow);
    const smallTargetIssues = findings.filter((f) => f.smallTargets.length > 0);
    const axeIssues = findings.filter((f) => f.axeViolations.length > 0);

    console.log(JSON.stringify({
      totalAuditedViews: findings.length,
      overflowCount: overflowIssues.length,
      overflowIssues,
      smallTargetViewCount: smallTargetIssues.length,
      smallTargetIssues,
      axeViolationViewCount: axeIssues.length,
      axeIssues
    }, null, 2));
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
