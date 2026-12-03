/**
 * OmniFlow Dashboard API Client
 * Same-origin cookie-based auth (HttpOnly cookie) + X-OmniFlow-CSRF header on mutations.
 */

const BASE = '/api/v1';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function toPlainError(status: number, serverMsg?: string): string {
  if (serverMsg && !/sql|sqlite|stack|syntax|exception|d1_/i.test(serverMsg)) {
    return serverMsg;
  }
  if (status === 401) return 'Please sign in to continue.';
  if (status === 403) return 'Only the workspace owner can make this change.';
  if (status === 404) return 'We could not find what you requested.';
  if (status === 429) return 'Too many attempts. Please wait a few minutes and try again.';
  if (status >= 500) return 'Something went wrong on the server. Please try again shortly.';
  return 'Could not complete that request. Please try again.';
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) || {})
  };
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    headers['X-OmniFlow-CSRF'] = '1';
  }

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      method,
      credentials: 'include',
      headers
    });
  } catch {
    throw new ApiError(0, 'Could not reach the server. Check your internet connection.');
  }

  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON body */
  }

  if (!res.ok) {
    throw new ApiError(res.status, toPlainError(res.status, body?.error));
  }
  return body as T;
}

/* ============================== Types ============================== */

export type ChannelType = 'whatsapp' | 'instagram' | 'messenger';
export type UserRole = 'owner' | 'staff';

export interface AuthUser {
  id: string;
  tenant_id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface TenantInfo {
  id: string;
  name: string;
  is_demo: number;
}

export interface SetupStatusChannel {
  connected: boolean;
  count: number;
  validToken: boolean;
  status: string | null;
  lastCheckedAt: string | null;
  lastErrorPlain: string | null;
  webhookReceived: boolean;
  webhookLastReceivedAt: string | null;
}

export interface SetupChecklistStatus {
  ok: boolean;
  ownerCreated: boolean;
  metaAppSaved: boolean;
  metaApp: {
    metaAppIdSet: boolean;
    appSecretSet: boolean;
    verifyTokenSet: boolean;
  };
  channels: Record<ChannelType, SetupStatusChannel>;
  callbacks: Record<ChannelType, string>;
  webhookEverReceived: boolean;
  automation: {
    mode: 'off' | 'test' | 'live';
    dryRun: boolean;
    allowlistSet: boolean;
    allowlistCount: number;
  };
}

export interface ConversationItem {
  id: string;
  handover_state: 'bot' | 'human_requested' | 'human_assigned';
  last_message_preview: string | null;
  unread_count: number;
  last_customer_message_at: string | null;
  care_window_expires_at: string | null;
  care_window_open: boolean;
  updated_at: string;
  channel_type: ChannelType;
  account_name: string;
  display_name: string | null;
  phone_number_masked: string | null;
}

export interface ConversationsPage {
  ok: boolean;
  conversations: ConversationItem[];
  nextCursor: string | null;
  hasMore: boolean;
  counts: {
    needs_human: number;
    unread: number;
  };
}

export interface ChatMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  sender_type: 'customer' | 'bot' | 'human_agent';
  message_type: string;
  body: string | null;
  delivery_status: 'pending' | 'sent' | 'delivered' | 'read' | 'failed' | 'simulated';
  is_simulated: number;
  error_message: string | null;
  created_at: string;
}

export interface MessagesPage {
  ok: boolean;
  messages: ChatMessage[];
  hasMore: boolean;
  nextBefore: string | null;
  care_window_expires_at: string | null;
  care_window_open: boolean;
  handover_state: 'bot' | 'human_requested' | 'human_assigned';
}

export interface CustomerItem {
  id: string;
  channel_type: ChannelType;
  display_name: string | null;
  phone_number_masked: string | null;
  created_at: string;
  conversation_count: number;
  last_message_at: string | null;
}

export interface AutomationRule {
  id: string;
  tenant_id: string;
  name: string;
  channel_type: 'all' | ChannelType;
  trigger_type: string;
  trigger_config_json: string;
  response_type: string;
  response_content_json: string;
  priority: number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface RulePayload {
  name: string;
  channel_type: 'all' | ChannelType;
  trigger_type: string;
  trigger_config_json: { keywords: string[]; match: 'contains' | 'exact' | 'starts_with' } | never[];
  response_content_json: Record<string, string>;
  priority: number;
  is_active: number;
}

export interface ChannelConnection {
  id: string;
  channel_type: ChannelType;
  account_id: string;
  waba_id: string | null;
  login_type: 'instagram_login' | 'facebook_login';
  page_id: string | null;
  name: string;
  display_name: string | null;
  display_phone_number: string | null;
  token_preview: string;
  status: 'active' | 'disconnected' | 'expired';
  last_checked_at: string | null;
  last_error_plain: string | null;
  webhook_last_received_at: string | null;
  created_at: string;
}

export interface WhatsAppTemplate {
  id: string;
  name: string;
  language: string;
  category: string;
  status: string;
  components: Array<{ type?: string; text?: string }>;
}

export interface AutomationSettings {
  tenant_id: string;
  automation_mode: 'off' | 'test' | 'live';
  dry_run: number;
  allowlist_json: string;
  default_language: 'en' | 'ml';
  handover_timeout_minutes: number | null;
  business_hours_json: string | null;
  human_agent_tag_enabled: number;
  updated_at?: string;
}

export interface UsageMetric {
  estimateToday?: number;
  dailyLimit?: number;
  bytes?: number;
  megabytes?: number;
  limitMegabytes?: number;
  percent?: number;
  label: 'plenty' | 'getting full' | 'almost full';
}

export interface UsageSummary {
  ok: boolean;
  warningLevel?: 'none' | '80' | '95';
  requests: { estimateToday: number; dailyLimit: number; percent?: number; label: 'plenty' | 'getting full' | 'almost full' };
  writes: { estimateToday: number; dailyLimit: number; percent?: number; label: 'plenty' | 'getting full' | 'almost full' };
  storage: { bytes: number; megabytes: number; limitMegabytes: number; percent?: number; label: 'plenty' | 'getting full' | 'almost full' };
}

export interface MetaAppConfig {
  ok: boolean;
  meta_app_id: string;
  app_secret_status: 'set' | 'not_set';
  app_secret_configured: boolean;
  verify_token_status: 'set' | 'not_set';
  verify_token_preview: string | null;
  updated_at: string | null;
}

/* ============================== API Surface ============================== */

export const Api = {
  /* Auth */
  checkSetupRequired: () => request<{ ok: boolean; setupRequired: boolean }>('/auth/setup'),
  setupOwner: (payload: { business_name?: string; name?: string; email?: string; passphrase: string }) =>
    request<{ ok: boolean; user: AuthUser }>('/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  login: (payload: { email?: string; passphrase: string }) =>
    request<{ ok: boolean; user: AuthUser }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  logout: () => request<{ ok: boolean }>('/auth/logout', { method: 'POST', body: JSON.stringify({}) }),
  me: () => request<{ ok: boolean; user: AuthUser; tenant: TenantInfo }>('/auth/me'),
  listUsers: () =>
    request<{ ok: boolean; users: Array<AuthUser & { is_active: number; created_at: string }> }>('/auth/users'),
  createStaff: (payload: { email: string; name: string; passphrase: string }) =>
    request<{ ok: boolean; user: AuthUser }>('/auth/users', { method: 'POST', body: JSON.stringify(payload) }),
  deleteStaff: (id: string) => request<{ ok: boolean }>(`/auth/users/${id}`, { method: 'DELETE' }),

  /* Setup Checklist */
  getSetupStatus: () => request<SetupChecklistStatus>('/setup/status'),

  /* Conversations */
  listConversations: (params: {
    filter?: 'all' | 'needs_human' | 'unread';
    channel?: ChannelType | '';
    cursor?: string | null;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    if (params.filter) qs.set('filter', params.filter);
    if (params.channel) qs.set('channel', params.channel);
    if (params.cursor) qs.set('cursor', params.cursor);
    if (params.limit) qs.set('limit', String(params.limit));
    return request<ConversationsPage>(`/conversations?${qs.toString()}`);
  },
  listMessages: (conversationId: string, params?: { before?: string | null; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params?.before) qs.set('before', params.before);
    if (params?.limit) qs.set('limit', String(params.limit));
    const q = qs.toString();
    return request<MessagesPage>(`/conversations/${conversationId}/messages${q ? `?${q}` : ''}`);
  },
  sendMessage: (conversationId: string, payload: { text: string; client_request_id: string }) =>
    request<{ ok: boolean; deduplicated?: boolean; simulated?: boolean; usedHumanAgentTag?: boolean; message: ChatMessage }>(
      `/conversations/${conversationId}/messages`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  sendTemplate: (
    conversationId: string,
    payload: { template_name: string; language_code?: string; params?: string[]; client_request_id: string }
  ) =>
    request<{ ok: boolean; simulated?: boolean; message: ChatMessage }>(
      `/conversations/${conversationId}/send-template`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  markRead: (conversationId: string) =>
    request<{ ok: boolean }>(`/conversations/${conversationId}/read`, { method: 'POST', body: JSON.stringify({}) }),
  assignHandover: (conversationId: string) =>
    request<{ ok: boolean; state: string }>(`/conversations/${conversationId}/handover/assign`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  resolveHandover: (conversationId: string) =>
    request<{ ok: boolean; state: string }>(`/conversations/${conversationId}/handover/resolve`, {
      method: 'POST',
      body: JSON.stringify({})
    }),

  /* Customers */
  listCustomers: (params: { q?: string; channel?: ChannelType | ''; limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.channel) qs.set('channel', params.channel);
    if (params.limit) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    return request<{ ok: boolean; customers: CustomerItem[]; hasMore: boolean }>(`/customers?${qs.toString()}`);
  },

  /* Rules (Automatic Replies) */
  listRules: (params?: { limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const q = qs.toString();
    return request<{ ok: boolean; rules: AutomationRule[]; hasMore: boolean }>(`/rules${q ? `?${q}` : ''}`);
  },
  createRule: (payload: RulePayload) =>
    request<{ ok: boolean; rule: AutomationRule }>('/rules', { method: 'POST', body: JSON.stringify(payload) }),
  updateRule: (id: string, payload: RulePayload) =>
    request<{ ok: boolean; rule: AutomationRule }>(`/rules/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  deleteRule: (id: string) => request<{ ok: boolean }>(`/rules/${id}`, { method: 'DELETE' }),
  testRule: (payload: { text: string; channel: ChannelType }) =>
    request<{
      ok: boolean;
      matched: boolean;
      rule: { id: string; name: string; trigger_type: string } | null;
      replyText: string | null;
      detectedLanguage: string;
      withinBusinessHours: boolean;
      reason: string;
    }>('/rules/test', { method: 'POST', body: JSON.stringify(payload) }),

  /* Channels */
  listChannels: (params?: { limit?: number; offset?: number }) => {
    const qs = new URLSearchParams();
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset !== undefined) qs.set('offset', String(params.offset));
    const q = qs.toString();
    return request<{ ok: boolean; channels: ChannelConnection[] }>(`/channels${q ? `?${q}` : ''}`);
  },
  createChannel: (payload: {
    channel_type: ChannelType;
    account_id: string;
    waba_id?: string;
    login_type?: 'instagram_login' | 'facebook_login';
    page_id?: string;
    name?: string;
    access_token: string;
  }) => request<{ ok: boolean; channel: ChannelConnection }>('/channels', { method: 'POST', body: JSON.stringify(payload) }),
  updateChannel: (
    id: string,
    payload: {
      name?: string;
      waba_id?: string;
      login_type?: 'instagram_login' | 'facebook_login';
      page_id?: string;
      access_token?: string;
      status?: 'active' | 'disconnected' | 'expired';
    }
  ) =>
    request<{ ok: boolean; channel: ChannelConnection }>(`/channels/${id}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  testChannel: (id: string) =>
    request<{ ok: boolean; status: string; last_error_plain: string | null; channel: ChannelConnection }>(
      `/channels/${id}/test`,
      { method: 'POST', body: JSON.stringify({}) }
    ),
  sendChannelTestMessage: (id: string, to?: string) =>
    request<{ ok: boolean; providerMessageId: string | null; to: string }>(`/channels/${id}/send-test`, {
      method: 'POST',
      body: JSON.stringify({ to })
    }),
  listTemplates: (channelId: string) =>
    request<{ ok: boolean; cached?: boolean; templates: WhatsAppTemplate[]; message?: string }>(
      `/channels/${channelId}/templates`
    ),

  /* Meta App Credentials */
  getMetaApp: () => request<MetaAppConfig>('/settings/meta-app'),
  saveMetaApp: (payload: {
    meta_app_id?: string;
    app_secret?: string;
    webhook_verify_token?: string;
    regenerate_verify_token?: boolean;
  }) => request<MetaAppConfig>('/settings/meta-app', { method: 'PUT', body: JSON.stringify(payload) }),
  rotateVerifyToken: () =>
    request<{ ok: boolean; webhook_verify_token: string; verify_token_preview: string }>(
      '/settings/meta-app/verify-token',
      { method: 'POST', body: JSON.stringify({}) }
    ),

  /* Automation Settings & Usage */
  getAutomationSettings: () =>
    request<{ ok: boolean; settings: AutomationSettings | null }>('/settings/automation'),
  putAutomationSettings: (payload: {
    automation_mode: 'off' | 'test' | 'live';
    dry_run: number;
    allowlist_json: string[] | string;
    default_language: 'en' | 'ml';
    handover_timeout_minutes: number | null;
    business_hours_json: { startHour: number; endHour: number; timezone: string } | null;
    human_agent_tag_enabled: number;
  }) =>
    request<{ ok: boolean; settings: AutomationSettings }>('/settings/automation', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  getUsage: () => request<UsageSummary>('/usage')
};
