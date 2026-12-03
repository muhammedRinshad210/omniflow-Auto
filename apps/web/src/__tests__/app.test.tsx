import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '../lib/auth';
import { ThemeProvider } from '../lib/theme';
import { ToastProvider } from '../components/Toast';
import { AppRoutes, createAppQueryClient } from '../App';
import {
  Api,
  ApiError,
  type AutomationRule,
  type AutomationSettings,
  type ChannelConnection,
  type ChatMessage,
  type ConversationItem,
  type CustomerItem,
  type SetupChecklistStatus
} from '../lib/api';

const OWNER_USER = {
  id: 'usr_owner',
  tenant_id: 'ten_1',
  email: 'owner@clinic.in',
  name: 'Asha Menon',
  role: 'owner' as const
};

const DEMO_TENANT = {
  id: 'ten_1',
  name: 'Greenleaf Clinic',
  is_demo: 0
};

const CHECKLIST_INCOMPLETE: SetupChecklistStatus = {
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
      lastCheckedAt: '2026-12-03T04:00:00.000Z',
      lastErrorPlain: null,
      webhookReceived: false,
      webhookLastReceivedAt: null
    },
    instagram: {
      connected: false,
      count: 0,
      validToken: false,
      status: null,
      lastCheckedAt: null,
      lastErrorPlain: null,
      webhookReceived: false,
      webhookLastReceivedAt: null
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
    whatsapp: 'https://example.com/api/v1/webhooks/whatsapp',
    instagram: 'https://example.com/api/v1/webhooks/instagram',
    messenger: 'https://example.com/api/v1/webhooks/messenger'
  },
  webhookEverReceived: false,
  automation: {
    mode: 'test',
    dryRun: true,
    allowlistSet: true,
    allowlistCount: 1
  }
};

const SAMPLE_CONVERSATIONS: ConversationItem[] = [
  {
    id: 'conv_wa_1',
    handover_state: 'human_requested',
    last_message_preview: 'നാളെ ഡോക്ടറെ കാണാൻ പറ്റുമോ?',
    unread_count: 1,
    last_customer_message_at: '2026-12-03T04:30:00.000Z',
    care_window_expires_at: '2026-12-04T04:30:00.000Z',
    care_window_open: true,
    updated_at: '2026-12-03T04:30:00.000Z',
    channel_type: 'whatsapp',
    account_name: 'Greenleaf WhatsApp',
    display_name: 'Rahul Nair',
    phone_number_masked: '+91••••4321'
  },
  {
    id: 'conv_ig_1',
    handover_state: 'bot',
    last_message_preview: 'What are your consultation fees?',
    unread_count: 0,
    last_customer_message_at: '2026-12-01T04:30:00.000Z',
    care_window_expires_at: '2026-12-02T04:30:00.000Z',
    care_window_open: false,
    updated_at: '2026-12-02T04:30:00.000Z',
    channel_type: 'instagram',
    account_name: 'greenleaf.clinic',
    display_name: 'Meera Krishnan',
    phone_number_masked: 'IG •••88'
  }
];

const SAMPLE_MESSAGES: ChatMessage[] = [
  {
    id: 'msg_1',
    direction: 'inbound',
    sender_type: 'customer',
    message_type: 'text',
    body: 'നാളെ ഡോക്ടറെ കാണാൻ പറ്റുമോ?',
    delivery_status: 'delivered',
    is_simulated: 0,
    error_message: null,
    created_at: '2026-12-03T04:29:00.000Z'
  },
  {
    id: 'msg_2',
    direction: 'outbound',
    sender_type: 'human_agent',
    message_type: 'text',
    body: 'Yes, morning slots are open from 9:30 AM.',
    delivery_status: 'read',
    is_simulated: 0,
    error_message: null,
    created_at: '2026-12-03T04:30:00.000Z'
  }
];

const SAMPLE_RULES: AutomationRule[] = [
  {
    id: 'rule_price',
    tenant_id: 'ten_1',
    name: 'Consultation Fee',
    channel_type: 'all',
    trigger_type: 'keyword',
    trigger_config_json: JSON.stringify({ keywords: ['fee', 'price', 'വില'], match: 'contains' }),
    response_type: 'text',
    response_content_json: JSON.stringify({
      en: 'Consultation is Rs. 300.',
      ml: 'കൺസൾട്ടേഷൻ ഫീസ് 300 രൂപയാണ്.'
    }),
    priority: 80,
    is_active: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z'
  },
  {
    id: 'rule_fallback',
    tenant_id: 'ten_1',
    name: 'Friendly Fallback',
    channel_type: 'all',
    trigger_type: 'default_fallback',
    trigger_config_json: '[]',
    response_type: 'text',
    response_content_json: JSON.stringify({
      en: 'Thanks for messaging us! Our team will reply shortly.',
      ml: 'സന്ദേശത്തിന് നന്ദി! ഞങ്ങളുടെ ടീം ഉടൻ മറുപടി നൽകും.'
    }),
    priority: 0,
    is_active: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z'
  }
];

const SAMPLE_CHANNELS: ChannelConnection[] = [
  {
    id: 'ch_wa_1',
    channel_type: 'whatsapp',
    account_id: '100200300',
    waba_id: '900800700',
    login_type: 'instagram_login',
    page_id: null,
    name: 'Greenleaf WhatsApp',
    display_name: 'Greenleaf Clinic',
    display_phone_number: '+91 98765 00000',
    token_preview: 'EAAG...9Z',
    status: 'active',
    last_checked_at: '2026-12-03T04:00:00.000Z',
    last_error_plain: null,
    webhook_last_received_at: '2026-12-03T04:30:00.000Z',
    created_at: '2026-12-01T00:00:00.000Z'
  }
];

const SAMPLE_CUSTOMERS: CustomerItem[] = [
  {
    id: 'cust_1',
    channel_type: 'whatsapp',
    display_name: 'Rahul Nair',
    phone_number_masked: '+91••••4321',
    created_at: '2026-12-01T00:00:00.000Z',
    conversation_count: 2,
    last_message_at: '2026-12-03T04:30:00.000Z'
  }
];

const SAMPLE_SETTINGS: AutomationSettings = {
  tenant_id: 'ten_1',
  automation_mode: 'test',
  dry_run: 1,
  allowlist_json: JSON.stringify(['+919876543210']),
  default_language: 'ml',
  handover_timeout_minutes: 30,
  business_hours_json: JSON.stringify({ startHour: 9, endHour: 20, timezone: 'Asia/Kolkata' }),
  human_agent_tag_enabled: 0
};

function renderAppAt(initialRoute: string) {
  const qc = createAppQueryClient();
  return render(
    <QueryClientProvider client={qc}>
      <ThemeProvider>
        <AuthProvider>
          <ToastProvider>
            <MemoryRouter initialEntries={[initialRoute]}>
              <AppRoutes />
            </MemoryRouter>
          </ToastProvider>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  );
}

function mockAuthenticatedWorkspace() {
  vi.spyOn(Api, 'checkSetupRequired').mockResolvedValue({ ok: true, setupRequired: false });
  vi.spyOn(Api, 'me').mockResolvedValue({ ok: true, user: OWNER_USER, tenant: DEMO_TENANT });
  vi.spyOn(Api, 'getSetupStatus').mockResolvedValue(CHECKLIST_INCOMPLETE);
  vi.spyOn(Api, 'listConversations').mockImplementation(async (params) => {
    const filtered =
      params.filter === 'needs_human'
        ? SAMPLE_CONVERSATIONS.filter((c) => c.handover_state === 'human_requested')
        : SAMPLE_CONVERSATIONS;
    return {
      ok: true,
      conversations: filtered,
      nextCursor: null,
      hasMore: false,
      counts: { needs_human: 1, unread: 1 }
    };
  });
  vi.spyOn(Api, 'listMessages').mockResolvedValue({
    ok: true,
    messages: SAMPLE_MESSAGES,
    hasMore: false,
    nextBefore: null,
    care_window_expires_at: '2026-12-04T04:30:00.000Z',
    care_window_open: true,
    handover_state: 'human_requested'
  });
  vi.spyOn(Api, 'markRead').mockResolvedValue({ ok: true });
  vi.spyOn(Api, 'listCustomers').mockResolvedValue({
    ok: true,
    customers: SAMPLE_CUSTOMERS,
    hasMore: false
  });
  vi.spyOn(Api, 'listRules').mockResolvedValue({
    ok: true,
    rules: SAMPLE_RULES,
    hasMore: false
  });
  vi.spyOn(Api, 'listChannels').mockResolvedValue({
    ok: true,
    channels: SAMPLE_CHANNELS
  });
  vi.spyOn(Api, 'getAutomationSettings').mockResolvedValue({
    ok: true,
    settings: SAMPLE_SETTINGS
  });
  vi.spyOn(Api, 'getUsage').mockResolvedValue({
    ok: true,
    requests: { estimateToday: 120, dailyLimit: 100000, label: 'plenty' },
    writes: { estimateToday: 40, dailyLimit: 100000, label: 'plenty' },
    storage: { bytes: 102400, megabytes: 0.1, limitMegabytes: 500, label: 'plenty' }
  });
  vi.spyOn(Api, 'listUsers').mockResolvedValue({
    ok: true,
    users: [{ ...OWNER_USER, is_active: 1, created_at: '2026-12-01T00:00:00.000Z' }]
  });
}

describe('OmniFlow Web App', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows first-run owner setup and enforces 10-char passphrase', async () => {
    vi.spyOn(Api, 'checkSetupRequired').mockResolvedValue({ ok: true, setupRequired: true });
    vi.spyOn(Api, 'me').mockRejectedValue(new ApiError(401, 'Please sign in to continue.'));
    const setupSpy = vi.spyOn(Api, 'setupOwner').mockResolvedValue({ ok: true, user: OWNER_USER });

    renderAppAt('/login');

    expect(await screen.findByText(/Create your OmniFlow workspace/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/^Passphrase/i), { target: { value: 'short' } });
    fireEvent.click(screen.getByRole('button', { name: /Create owner account/i }));

    expect(await screen.findByText(/at least 10 characters/i)).toBeInTheDocument();
    expect(setupSpy).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/^Passphrase/i), {
      target: { value: 'very-secure-passphrase-1' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Create owner account/i }));

    await waitFor(() => {
      expect(setupSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('renders Setup Checklist and switches Inbox filter to Needs human', async () => {
    mockAuthenticatedWorkspace();
    renderAppAt('/inbox');

    expect((await screen.findAllByText(/Rahul Nair/i)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Meera Krishnan/i)).toBeInTheDocument();
    expect(await screen.findByText(/Finish setting up your inbox/i)).toBeInTheDocument();

    const convList = screen.getByLabelText('Conversations list');
    fireEvent.click(within(convList).getByRole('button', { name: /^Needs human/i }));

    await waitFor(() => {
      expect(screen.queryByText(/Meera Krishnan/i)).not.toBeInTheDocument();
    });
    expect((await screen.findAllByText(/Rahul Nair/i)).length).toBeGreaterThan(0);
  });

  it('opens a conversation and sends a human reply and approved WhatsApp template', async () => {
    mockAuthenticatedWorkspace();
    const sendSpy = vi.spyOn(Api, 'sendMessage').mockResolvedValue({
      ok: true,
      message: {
        id: 'msg_3',
        direction: 'outbound',
        sender_type: 'human_agent',
        message_type: 'text',
        body: 'Slot confirmed for 10 AM!',
        delivery_status: 'sent',
        is_simulated: 0,
        error_message: null,
        created_at: '2026-12-03T04:31:00.000Z'
      }
    });
    vi.spyOn(Api, 'listTemplates').mockResolvedValue({
      ok: true,
      templates: [
        {
          id: 'tpl_1',
          name: 'appointment_reminder',
          language: 'en_US',
          category: 'UTILITY',
          status: 'APPROVED',
          components: [{ type: 'BODY', text: 'Your visit is confirmed for {{1}}.' }]
        }
      ]
    });
    const tplSendSpy = vi.spyOn(Api, 'sendTemplate').mockResolvedValue({
      ok: true,
      message: {
        id: 'msg_4',
        direction: 'outbound',
        sender_type: 'human_agent',
        message_type: 'template',
        body: 'appointment_reminder',
        delivery_status: 'sent',
        is_simulated: 0,
        error_message: null,
        created_at: '2026-12-03T04:32:00.000Z'
      }
    });

    renderAppAt('/inbox/conv_wa_1');

    expect(await screen.findByText(/Yes, morning slots are open/i)).toBeInTheDocument();

    const composer = screen.getByPlaceholderText(/Write a reply/i);
    fireEvent.change(composer, { target: { value: 'Slot confirmed for 10 AM!' } });
    fireEvent.click(screen.getByRole('button', { name: /Send reply/i }));

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledWith(
        'conv_wa_1',
        expect.objectContaining({ text: 'Slot confirmed for 10 AM!' })
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Send approved template/i }));
    expect(await screen.findByText(/appointment_reminder/i)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/Choose a template/i), {
      target: { value: 'appointment_reminder' }
    });
    fireEvent.click(screen.getByRole('button', { name: /^Send template$/i }));

    await waitFor(() => {
      expect(tplSendSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('allows creating an automatic reply and running Try It in Replies', async () => {
    mockAuthenticatedWorkspace();
    const testSpy = vi.spyOn(Api, 'testRule').mockResolvedValue({
      ok: true,
      matched: true,
      rule: { id: 'rule_price', name: 'Consultation Fee', trigger_type: 'keyword' },
      replyText: 'കൺസൾട്ടേഷൻ ഫീസ് 300 രൂപയാണ്.',
      detectedLanguage: 'ml',
      withinBusinessHours: true,
      reason: 'Matched Consultation Fee'
    });

    renderAppAt('/replies');

    expect(await screen.findByText(/Consultation Fee/i)).toBeInTheDocument();
    expect(screen.getByText(/Default fallback/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Customer message/i), {
      target: { value: 'വില എത്രയാണ്?' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Test reply/i }));

    await waitFor(() => {
      expect(testSpy).toHaveBeenCalledWith({ text: 'വില എത്രയാണ്?', channel: 'whatsapp' });
    });
    expect(await screen.findByText(/Matched: Consultation Fee/i)).toBeInTheDocument();
  });

  it('never uses forbidden technical jargon in Inbox, Replies, Channels, or Settings', async () => {
    mockAuthenticatedWorkspace();
    for (const route of ['/inbox', '/customers', '/replies', '/channels', '/settings']) {
      const { container } = renderAppAt(route);
      await waitFor(() => {
        expect(container.textContent?.length).toBeGreaterThan(20);
      });
      // Give lazy pages time to finish loading
      await new Promise((r) => setTimeout(r, 80));
      const text = container.textContent || '';
      expect(text).not.toMatch(/\b(webhook|payload|token)s?\b/i);
      cleanup();
    }
  });

  it('renders Connect Wizard Meta App step and validates token hygiene in channel step', async () => {
    mockAuthenticatedWorkspace();
    vi.spyOn(Api, 'getMetaApp').mockResolvedValue({
      ok: true,
      meta_app_id: '99887766',
      app_secret_status: 'set',
      app_secret_configured: true,
      verify_token_status: 'set',
      verify_token_preview: 'omni...1234',
      updated_at: '2026-12-03T04:00:00.000Z'
    });
    const rotateSpy = vi.spyOn(Api, 'rotateVerifyToken').mockResolvedValue({
      ok: true,
      webhook_verify_token: 'new_32_char_verify_token_example_1234',
      verify_token_preview: 'new_...1234'
    });

    renderAppAt('/channels/connect');

    expect(await screen.findByText(/Step 1: Your Meta app/i)).toBeInTheDocument();
    expect(screen.getByText(/messaging_postbacks/i)).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: /Regenerate/i }));
    await waitFor(() => {
      expect(rotateSpy).toHaveBeenCalledTimes(1);
    });
    expect(await screen.findByText(/new_32_char_verify_token_example_1234/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Next: Connect channel/i }));
    expect(await screen.findByText(/Step 2: Connect WhatsApp/i)).toBeInTheDocument();

    // Test token hygiene rejects broken token with spaces
    fireEvent.change(screen.getByLabelText(/Permanent Access Token/i), {
      target: { value: 'EAAG broken token with spaces' }
    });
    fireEvent.change(screen.getByLabelText(/WhatsApp Business Account ID/i), {
      target: { value: '900800700' }
    });
    fireEvent.click(screen.getByRole('button', { name: /Save WhatsApp/i }));
    expect(await screen.findByText(/contains spaces/i)).toBeInTheDocument();
  });

  it('shows expired channel banner and 80% quota warning banner', async () => {
    mockAuthenticatedWorkspace();
    vi.spyOn(Api, 'getSetupStatus').mockResolvedValue({
      ...CHECKLIST_INCOMPLETE,
      channels: {
        ...CHECKLIST_INCOMPLETE.channels,
        whatsapp: {
          ...CHECKLIST_INCOMPLETE.channels.whatsapp,
          status: 'expired',
          validToken: false,
          lastErrorPlain: 'Token expired'
        }
      }
    });
    vi.spyOn(Api, 'getUsage').mockResolvedValue({
      ok: true,
      warningLevel: '80',
      requests: { estimateToday: 82000, dailyLimit: 100000, percent: 82, label: 'getting full' },
      writes: { estimateToday: 1000, dailyLimit: 100000, percent: 1, label: 'plenty' },
      storage: { bytes: 102400, megabytes: 0.1, limitMegabytes: 500, percent: 0, label: 'plenty' }
    });

    renderAppAt('/inbox');

    expect(await screen.findByText(/WhatsApp connection needs attention/i)).toBeInTheDocument();
    expect(await screen.findByText(/used over 80% of today/i)).toBeInTheDocument();
  });
});
