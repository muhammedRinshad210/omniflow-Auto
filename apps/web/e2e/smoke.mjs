import { chromium } from '@playwright/test';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(webDir, '../..');
const screenshotsDir = path.join(repoRoot, 'docs', 'screenshots');
fs.mkdirSync(screenshotsDir, { recursive: true });

const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const PREVIEW_PORT = 4179;
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`;

const MOCK_USER = {
  id: 'usr_owner',
  tenant_id: 'ten_demo',
  email: 'asha@greenleafclinic.in',
  name: 'Dr. Asha Menon',
  role: 'owner'
};

const MOCK_TENANT = {
  id: 'ten_demo',
  name: 'Greenleaf Clinic',
  is_demo: 1
};

const MOCK_SETUP_STATUS = {
  ok: true,
  ownerCreated: true,
  metaAppSaved: true,
  metaApp: { metaAppIdSet: true, appSecretSet: true, verifyTokenSet: true },
  channels: {
    whatsapp: {
      connected: true,
      count: 1,
      validToken: true,
      status: 'active',
      lastCheckedAt: '2026-12-03T04:15:00.000Z',
      lastErrorPlain: null,
      webhookReceived: true,
      webhookLastReceivedAt: '2026-12-03T04:30:00.000Z'
    },
    instagram: {
      connected: true,
      count: 1,
      validToken: true,
      status: 'active',
      lastCheckedAt: '2026-12-03T04:10:00.000Z',
      lastErrorPlain: null,
      webhookReceived: true,
      webhookLastReceivedAt: '2026-12-03T04:20:00.000Z'
    },
    messenger: {
      connected: false,
      count: 0,
      validToken: false,
      status: null,
      lastCheckedAt: null,
      lastErrorPlain: null,
      webhookReceived: false,
      webhookLastReceivedAt: null
    }
  },
  callbacks: {
    whatsapp: `${BASE_URL}/api/v1/webhooks/whatsapp`,
    instagram: `${BASE_URL}/api/v1/webhooks/instagram`,
    messenger: `${BASE_URL}/api/v1/webhooks/messenger`
  },
  webhookEverReceived: true,
  automation: {
    mode: 'test',
    dryRun: true,
    allowlistSet: true,
    allowlistCount: 2
  }
};

const MOCK_CONVERSATIONS = [
  {
    id: 'conv_wa_rahul',
    handover_state: 'human_requested',
    last_message_preview: 'നാളെ രാവിലെ 10 മണിക്ക് അപ്പോയിന്റ്മെന്റ് കിട്ടുമോ?',
    unread_count: 2,
    last_customer_message_at: new Date(Date.now() - 3 * 60_000).toISOString(),
    care_window_expires_at: new Date(Date.now() + 23 * 3600_000).toISOString(),
    care_window_open: true,
    updated_at: new Date(Date.now() - 3 * 60_000).toISOString(),
    channel_type: 'whatsapp',
    account_name: 'Greenleaf Clinic WhatsApp',
    display_name: 'Rahul Nair',
    phone_number_masked: '+91••••4321'
  },
  {
    id: 'conv_ig_meera',
    handover_state: 'bot',
    last_message_preview: 'Skin clinic timings please?',
    unread_count: 0,
    last_customer_message_at: new Date(Date.now() - 45 * 60_000).toISOString(),
    care_window_expires_at: new Date(Date.now() + 22 * 3600_000).toISOString(),
    care_window_open: true,
    updated_at: new Date(Date.now() - 45 * 60_000).toISOString(),
    channel_type: 'instagram',
    account_name: '@greenleaf.kochi',
    display_name: 'Meera Krishnan',
    phone_number_masked: 'IG •••89'
  },
  {
    id: 'conv_fb_arjun',
    handover_state: 'human_assigned',
    last_message_preview: 'Thank you for confirming the lab report.',
    unread_count: 0,
    last_customer_message_at: new Date(Date.now() - 28 * 3600_000).toISOString(),
    care_window_expires_at: new Date(Date.now() - 4 * 3600_000).toISOString(),
    care_window_open: false,
    updated_at: new Date(Date.now() - 4 * 3600_000).toISOString(),
    channel_type: 'messenger',
    account_name: 'Greenleaf Kochi Page',
    display_name: 'Arjun Menon',
    phone_number_masked: 'FB •••14'
  }
];

const MOCK_MESSAGES = [
  {
    id: 'm1',
    direction: 'inbound',
    sender_type: 'customer',
    message_type: 'text',
    body: 'നമസ്കാരം, കൺസൾട്ടേഷൻ സമയം അറിയാമോ?',
    delivery_status: 'delivered',
    is_simulated: 0,
    error_message: null,
    created_at: new Date(Date.now() - 25 * 60_000).toISOString()
  },
  {
    id: 'm2',
    direction: 'outbound',
    sender_type: 'bot',
    message_type: 'text',
    body: 'നമസ്കാരം! തിങ്കൾ മുതൽ ശനി വരെ രാവിലെ 9:00 മുതൽ രാത്രി 8:00 വരെ ക്ലിനിക്ക് തുറന്നിരിക്കും.',
    delivery_status: 'read',
    is_simulated: 1,
    error_message: null,
    created_at: new Date(Date.now() - 24 * 60_000).toISOString()
  },
  {
    id: 'm3',
    direction: 'inbound',
    sender_type: 'customer',
    message_type: 'text',
    body: 'നാളെ രാവിലെ 10 മണിക്ക് അപ്പോയിന്റ്മെന്റ് കിട്ടുമോ?',
    delivery_status: 'delivered',
    is_simulated: 0,
    error_message: null,
    created_at: new Date(Date.now() - 3 * 60_000).toISOString()
  }
];

const MOCK_RULES = [
  {
    id: 'rule_hours',
    tenant_id: 'ten_demo',
    name: 'Clinic Hours & Location',
    channel_type: 'all',
    trigger_type: 'keyword',
    trigger_config_json: JSON.stringify({
      keywords: ['time', 'timing', 'hours', 'സമയം'],
      match: 'contains'
    }),
    response_type: 'text',
    response_content_json: JSON.stringify({
      en: 'We are open Mon-Sat from 9:00 AM to 8:00 PM near MG Road, Kochi.',
      ml: 'തിങ്കൾ മുതൽ ശനി വരെ രാവിലെ 9:00 മുതൽ രാത്രി 8:00 വരെ ക്ലിനിക്ക് തുറന്നിരിക്കും.'
    }),
    priority: 90,
    is_active: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z'
  },
  {
    id: 'rule_fee',
    tenant_id: 'ten_demo',
    name: 'Consultation Fees',
    channel_type: 'whatsapp',
    trigger_type: 'keyword',
    trigger_config_json: JSON.stringify({
      keywords: ['fee', 'price', 'വില', 'ഫീസ്'],
      match: 'contains'
    }),
    response_type: 'text',
    response_content_json: JSON.stringify({
      en: 'General consultation fee is Rs. 300.',
      ml: 'ജനറൽ കൺസൾട്ടേഷൻ ഫീസ് 300 രൂപയാണ്.'
    }),
    priority: 70,
    is_active: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z'
  },
  {
    id: 'rule_fallback',
    tenant_id: 'ten_demo',
    name: 'Friendly Default Reply',
    channel_type: 'all',
    trigger_type: 'default_fallback',
    trigger_config_json: '[]',
    response_type: 'text',
    response_content_json: JSON.stringify({
      en: 'Thanks for reaching out! Our front desk team will reply shortly.',
      ml: 'സന്ദേശത്തിന് നന്ദി! ഞങ്ങളുടെ ടീം ഉടൻ മറുപടി നൽകുന്നതാണ്.'
    }),
    priority: 0,
    is_active: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z'
  }
];

const MOCK_CHANNELS = [
  {
    id: 'ch_wa',
    channel_type: 'whatsapp',
    account_id: '104422110',
    waba_id: '90887766',
    login_type: 'instagram_login',
    page_id: null,
    name: 'Greenleaf WhatsApp',
    display_name: 'Greenleaf Clinic (+91 98470 11223)',
    display_phone_number: '+91 98470 11223',
    token_preview: 'EAAG...9Z',
    status: 'active',
    last_checked_at: '2026-12-03T04:15:00.000Z',
    last_error_plain: null,
    webhook_last_received_at: '2026-12-03T04:30:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z'
  },
  {
    id: 'ch_ig',
    channel_type: 'instagram',
    account_id: '178414001',
    waba_id: null,
    login_type: 'instagram_login',
    page_id: null,
    name: 'Greenleaf Instagram',
    display_name: '@greenleaf.kochi',
    display_phone_number: null,
    token_preview: 'IGAA...2P',
    status: 'active',
    last_checked_at: '2026-12-03T04:10:00.000Z',
    last_error_plain: null,
    webhook_last_received_at: '2026-12-03T04:20:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z'
  }
];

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

async function setupApiMocks(page) {
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(/^\/api\/v1/, '');

    const json = (body, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body)
      });

    if (p === '/auth/setup' && req.method() === 'GET') {
      return json({ ok: true, setupRequired: false });
    }
    if (p === '/auth/me') {
      return json({ ok: true, user: MOCK_USER, tenant: MOCK_TENANT });
    }
    if (p === '/setup/status') {
      return json(MOCK_SETUP_STATUS);
    }
    if (p === '/conversations' && req.method() === 'GET') {
      const filter = url.searchParams.get('filter') || 'all';
      const channel = url.searchParams.get('channel') || '';
      const filtered = MOCK_CONVERSATIONS.filter((c) => {
        if (filter === 'needs_human' && c.handover_state !== 'human_requested') return false;
        if (channel && c.channel_type !== channel) return false;
        return true;
      });
      return json({
        ok: true,
        conversations: filtered,
        nextCursor: null,
        hasMore: false,
        counts: { needs_human: 1, unread: 1 }
      });
    }
    if (p.match(/^\/conversations\/[^/]+\/messages$/) && req.method() === 'GET') {
      return json({
        ok: true,
        messages: MOCK_MESSAGES,
        hasMore: false,
        nextBefore: null,
        care_window_expires_at: MOCK_CONVERSATIONS[0].care_window_expires_at,
        care_window_open: true,
        handover_state: 'human_requested'
      });
    }
    if (p.match(/^\/conversations\/[^/]+\/read$/)) {
      return json({ ok: true });
    }
    if (p === '/rules' && req.method() === 'GET') {
      return json({ ok: true, rules: MOCK_RULES, hasMore: false });
    }
    if (p === '/channels' && req.method() === 'GET') {
      return json({ ok: true, channels: MOCK_CHANNELS });
    }
    if (p === '/customers' && req.method() === 'GET') {
      return json({
        ok: true,
        customers: [
          {
            id: 'cust_rahul',
            channel_type: 'whatsapp',
            display_name: 'Rahul Nair',
            phone_number_masked: '+91••••4321',
            created_at: '2026-12-01T00:00:00.000Z',
            conversation_count: 2,
            last_message_at: MOCK_CONVERSATIONS[0].updated_at
          }
        ],
        hasMore: false
      });
    }
    if (p === '/settings/automation' && req.method() === 'GET') {
      return json({
        ok: true,
        settings: {
          tenant_id: 'ten_demo',
          automation_mode: 'test',
          dry_run: 1,
          allowlist_json: JSON.stringify(['+919847011223']),
          default_language: 'ml',
          handover_timeout_minutes: 30,
          business_hours_json: JSON.stringify({
            startHour: 9,
            endHour: 20,
            timezone: 'Asia/Kolkata'
          }),
          human_agent_tag_enabled: 0
        }
      });
    }
    if (p === '/usage') {
      return json({
        ok: true,
        requests: { estimateToday: 240, dailyLimit: 100000, label: 'plenty' },
        writes: { estimateToday: 45, dailyLimit: 100000, label: 'plenty' },
        storage: { bytes: 204800, megabytes: 0.2, limitMegabytes: 500, label: 'plenty' }
      });
    }
    if (p === '/auth/users') {
      return json({
        ok: true,
        users: [{ ...MOCK_USER, is_active: 1, created_at: '2026-12-01T00:00:00.000Z' }]
      });
    }
    return json({ ok: true });
  });
}

async function assertPlainLanguageAndNoOverflow(page, label) {
  const { text, scrollWidth, clientWidth } = await page.evaluate(() => ({
    text: document.body.innerText || '',
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  const badMatch = text.match(/\b(webhook|payload|token)s?\b/i);
  if (badMatch) {
    throw new Error(`Forbidden word "${badMatch[0]}" found on ${label}`);
  }
  if (scrollWidth > clientWidth + 1) {
    throw new Error(`Horizontal overflow detected on ${label}: scrollWidth=${scrollWidth} > clientWidth=${clientWidth}`);
  }
}

async function main() {
  const distDir = path.join(webDir, 'dist');
  const server = await startStaticServer(distDir, PREVIEW_PORT);

  let browser;
  try {
    browser = await chromium.launch({
      executablePath: CHROME_PATH,
      headless: true
    });

    // Check 320px narrow mobile overflow guarantee
    const narrowCtx = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const narrowPage = await narrowCtx.newPage();
    await setupApiMocks(narrowPage);
    await narrowPage.goto(`${BASE_URL}/inbox`, { waitUntil: 'networkidle' });
    await narrowPage.waitForSelector('text=Rahul Nair');
    await assertPlainLanguageAndNoOverflow(narrowPage, '320px inbox');
    await narrowCtx.close();

    // Mobile 360x640 screenshots
    const mobCtx = await browser.newContext({ viewport: { width: 360, height: 640 } });
    const mobPage = await mobCtx.newPage();
    await setupApiMocks(mobPage);

    await mobPage.goto(`${BASE_URL}/inbox`, { waitUntil: 'networkidle' });
    await mobPage.waitForSelector('text=Rahul Nair');
    await assertPlainLanguageAndNoOverflow(mobPage, 'inbox-mobile');
    await mobPage.screenshot({ path: path.join(screenshotsDir, 'inbox-mobile.png') });

    await mobPage.click('text=Rahul Nair');
    await mobPage.waitForSelector('text=നമസ്കാരം');
    await assertPlainLanguageAndNoOverflow(mobPage, 'conversation-mobile');
    await mobPage.screenshot({ path: path.join(screenshotsDir, 'conversation-mobile.png') });

    await mobPage.goto(`${BASE_URL}/replies`, { waitUntil: 'networkidle' });
    await mobPage.waitForSelector('text=Clinic Hours & Location');
    await assertPlainLanguageAndNoOverflow(mobPage, 'replies-mobile');
    await mobPage.screenshot({ path: path.join(screenshotsDir, 'replies-mobile.png') });

    await mobPage.goto(`${BASE_URL}/channels`, { waitUntil: 'networkidle' });
    await mobPage.waitForSelector('text=Greenleaf Clinic (+91 98470 11223)');
    await assertPlainLanguageAndNoOverflow(mobPage, 'channels-mobile');
    await mobPage.screenshot({ path: path.join(screenshotsDir, 'channels-mobile.png') });
    await mobCtx.close();

    // Desktop 1280x800 screenshots
    const deskCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const deskPage = await deskCtx.newPage();
    await setupApiMocks(deskPage);

    await deskPage.goto(`${BASE_URL}/inbox`, { waitUntil: 'networkidle' });
    await deskPage.waitForSelector('text=Rahul Nair');
    await assertPlainLanguageAndNoOverflow(deskPage, 'inbox-desktop');
    await deskPage.screenshot({ path: path.join(screenshotsDir, 'inbox-desktop.png') });

    await deskPage.click('text=Rahul Nair');
    await deskPage.waitForSelector('text=നമസ്കാരം');
    await assertPlainLanguageAndNoOverflow(deskPage, 'conversation-desktop');
    await deskPage.screenshot({ path: path.join(screenshotsDir, 'conversation-desktop.png') });

    await deskPage.goto(`${BASE_URL}/replies`, { waitUntil: 'networkidle' });
    await deskPage.waitForSelector('text=Clinic Hours & Location');
    await assertPlainLanguageAndNoOverflow(deskPage, 'replies-desktop');
    await deskPage.screenshot({ path: path.join(screenshotsDir, 'replies-desktop.png') });

    await deskPage.goto(`${BASE_URL}/channels`, { waitUntil: 'networkidle' });
    await deskPage.waitForSelector('text=Greenleaf Clinic (+91 98470 11223)');
    await assertPlainLanguageAndNoOverflow(deskPage, 'channels-desktop');
    await deskPage.screenshot({ path: path.join(screenshotsDir, 'channels-desktop.png') });
    await deskCtx.close();

    console.log('Playwright smoke tests and 8 screenshots passed successfully.');
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
