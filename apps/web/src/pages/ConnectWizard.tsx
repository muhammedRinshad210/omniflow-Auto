import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Copy,
  HelpCircle,
  Loader2,
  RefreshCw,
  Send,
  ShieldCheck
} from 'lucide-react';
import { Api, ApiError, type ChannelType } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ChannelIcon, channelLabel } from '../components/ChannelIcon';
import { Badge, Button, SkeletonRows } from '../components/ui';
import { useToast } from '../components/Toast';

type WizardStep = 1 | 2 | 3;

function WhereToFind({ summary, steps }: { summary: string; steps: string[] }) {
  return (
    <details className="mt-1.5 rounded-card bg-evergreen-surface border border-evergreen-border px-3 py-2 text-xs text-evergreen-text-muted">
      <summary className="cursor-pointer font-semibold text-evergreen-text flex items-center gap-1.5 list-none">
        <HelpCircle className="w-3.5 h-3.5 text-evergreen-primary dark:text-evergreen-mint shrink-0" />
        <span>Where do I find this? ({summary})</span>
        <ChevronDown className="w-3.5 h-3.5 ml-auto shrink-0" />
      </summary>
      <ol className="list-decimal list-inside space-y-1 mt-2 text-evergreen-text-muted">
        {steps.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ol>
    </details>
  );
}

function validateTokenHygiene(raw: string): { ok: true; token: string } | { ok: false; error: string } {
  const token = raw.replace(/[\r\n]+/g, '').trim();
  if (!token) {
    return { ok: false, error: 'Please paste your Meta access token.' };
  }
  if (/\s/.test(token)) {
    return {
      ok: false,
      error: 'Your access token contains spaces. Copy the single continuous token cleanly from Meta.'
    };
  }
  if (token.length < 20) {
    return {
      ok: false,
      error: 'That access token looks too short. Copy the full System User or Page token from Meta.'
    };
  }
  return { ok: true, token };
}

export default function ConnectWizardPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const initialChannel = (params.get('channel') as ChannelType) || 'whatsapp';
  const initialStepParam = params.get('step');
  const [selectedChannel, setSelectedChannel] = useState<ChannelType>(
    initialChannel === 'instagram' || initialChannel === 'messenger' ? initialChannel : 'whatsapp'
  );
  const [step, setStep] = useState<WizardStep>(
    initialStepParam === 'channel' ? 2 : initialStepParam === 'wait' ? 3 : 1
  );

  // Step 1: Meta App state
  const [metaAppId, setMetaAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [verifyTokenCopyable, setVerifyTokenCopyable] = useState('');

  // Step 2: Channel form state
  const [accountId, setAccountId] = useState('');
  const [wabaId, setWabaId] = useState('');
  const [igLoginType, setIgLoginType] = useState<'instagram_login' | 'facebook_login'>('instagram_login');
  const [pageId, setPageId] = useState('');
  const [channelName, setChannelName] = useState('');
  const [accessTokenInput, setAccessTokenInput] = useState('');
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [savedChannelId, setSavedChannelId] = useState<string | null>(null);
  const [testPhone, setTestPhone] = useState('');
  const [addToAllowlist, setAddToAllowlist] = useState(true);

  // Step 3: Waiting for first message baseline
  const [waitStartedAt, setWaitStartedAt] = useState<number | null>(null);

  const metaAppQuery = useQuery({
    queryKey: ['meta-app'],
    queryFn: () => Api.getMetaApp(),
    enabled: isOwner
  });

  const setupStatusQuery = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => Api.getSetupStatus(),
    refetchInterval: step === 3 ? 3000 : false
  });

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => Api.listChannels({ limit: 50, offset: 0 }),
    enabled: isOwner
  });

  const existingChannel = useMemo(() => {
    const list = channelsQuery.data?.channels || [];
    return list.find((c) => c.channel_type === selectedChannel) || null;
  }, [channelsQuery.data, selectedChannel]);

  useEffect(() => {
    if (metaAppQuery.data?.meta_app_id && !metaAppId) {
      setMetaAppId(metaAppQuery.data.meta_app_id);
    }
  }, [metaAppQuery.data, metaAppId]);

  useEffect(() => {
    if (existingChannel) {
      setSavedChannelId(existingChannel.id);
      setAccountId(existingChannel.account_id);
      setWabaId(existingChannel.waba_id || '');
      setIgLoginType(existingChannel.login_type || 'instagram_login');
      setPageId(existingChannel.page_id || '');
      setChannelName(existingChannel.name || '');
    } else {
      setSavedChannelId(null);
      setAccountId('');
      setWabaId('');
      setIgLoginType('instagram_login');
      setPageId('');
      setChannelName('');
    }
    setAccessTokenInput('');
    setTokenError(null);
  }, [existingChannel, selectedChannel]);

  async function copyText(label: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      showToast('success', `${label} copied to clipboard.`);
    } catch {
      showToast('error', `Could not copy ${label}. Please select and copy it manually.`);
    }
  }

  const rotateVerifyMutation = useMutation({
    mutationFn: () => Api.rotateVerifyToken(),
    onSuccess: (res) => {
      setVerifyTokenCopyable(res.webhook_verify_token);
      queryClient.invalidateQueries({ queryKey: ['meta-app'] });
      queryClient.invalidateQueries({ queryKey: ['setup-status'] });
      showToast('success', 'Fresh Verify Token generated. Copy it into your Meta App Dashboard.');
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not generate Verify Token.');
    }
  });

  const saveMetaAppMutation = useMutation({
    mutationFn: () =>
      Api.saveMetaApp({
        meta_app_id: metaAppId.trim(),
        ...(appSecret.trim() ? { app_secret: appSecret.trim() } : {}),
        ...(verifyTokenCopyable.trim() ? { webhook_verify_token: verifyTokenCopyable.trim() } : {})
      }),
    onSuccess: () => {
      setAppSecret('');
      queryClient.invalidateQueries({ queryKey: ['meta-app'] });
      queryClient.invalidateQueries({ queryKey: ['setup-status'] });
      showToast('success', 'Meta App details saved securely.');
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not save Meta App details.');
    }
  });

  const saveChannelMutation = useMutation({
    mutationFn: async () => {
      setTokenError(null);
      const tokenCheck = existingChannel && !accessTokenInput.trim()
        ? null
        : validateTokenHygiene(accessTokenInput);
      if (tokenCheck && !tokenCheck.ok) {
        setTokenError(tokenCheck.error);
        throw new Error(tokenCheck.error);
      }

      if (existingChannel) {
        const res = await Api.updateChannel(existingChannel.id, {
          name: channelName.trim() || existingChannel.name,
          ...(selectedChannel === 'whatsapp' ? { waba_id: wabaId.trim() } : {}),
          ...(selectedChannel === 'instagram'
            ? { login_type: igLoginType, page_id: igLoginType === 'facebook_login' ? pageId.trim() : undefined }
            : {}),
          ...(tokenCheck && tokenCheck.ok ? { access_token: tokenCheck.token } : {})
        });
        return res.channel;
      }

      if (!tokenCheck || !tokenCheck.ok) {
        throw new Error('Access token is required.');
      }

      const res = await Api.createChannel({
        channel_type: selectedChannel,
        account_id: accountId.trim(),
        ...(selectedChannel === 'whatsapp' && wabaId.trim() ? { waba_id: wabaId.trim() } : {}),
        ...(selectedChannel === 'instagram'
          ? { login_type: igLoginType, ...(igLoginType === 'facebook_login' && pageId.trim() ? { page_id: pageId.trim() } : {}) }
          : {}),
        name: channelName.trim() || `${channelLabel(selectedChannel)} Channel`,
        access_token: tokenCheck.token
      });
      return res.channel;
    },
    onSuccess: (channel) => {
      setSavedChannelId(channel.id);
      setAccessTokenInput('');
      queryClient.invalidateQueries({ queryKey: ['channels'] });
      queryClient.invalidateQueries({ queryKey: ['setup-status'] });
      showToast('success', `${channelLabel(selectedChannel)} saved. Click Test connection next.`);
    },
    onError: (err) => {
      if (err instanceof ApiError) {
        showToast('error', err.message);
      }
    }
  });

  const testChannelMutation = useMutation({
    mutationFn: (id: string) => Api.testChannel(id),
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['channels'] });
      queryClient.invalidateQueries({ queryKey: ['setup-status'] });
      if (res.status === 'active') {
        showToast(
          'success',
          `Verified! Connected to ${res.channel.display_name || res.channel.display_phone_number || res.channel.name}.`
        );
      } else {
        showToast('error', res.last_error_plain || 'Meta could not verify this channel yet.');
      }
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Connection test failed.');
    }
  });

  const sendTestMsgMutation = useMutation({
    mutationFn: async (channelId: string) => {
      const cleanedPhone = testPhone.trim();
      if (addToAllowlist && cleanedPhone) {
        const current = await Api.getAutomationSettings();
        const s = current.settings;
        let existingList: string[] = [];
        try {
          existingList = s?.allowlist_json ? JSON.parse(s.allowlist_json) : [];
        } catch {
          existingList = [];
        }
        if (!existingList.includes(cleanedPhone)) {
          await Api.putAutomationSettings({
            automation_mode: s?.automation_mode || 'test',
            dry_run: s?.dry_run ?? 1,
            allowlist_json: [...existingList, cleanedPhone],
            default_language: s?.default_language || 'ml',
            handover_timeout_minutes: s?.handover_timeout_minutes ?? 30,
            business_hours_json: s?.business_hours_json ? JSON.parse(s.business_hours_json) : null,
            human_agent_tag_enabled: s?.human_agent_tag_enabled ?? 0
          });
        }
      }
      return Api.sendChannelTestMessage(channelId, cleanedPhone || undefined);
    },
    onSuccess: (res) => {
      showToast('success', `Test WhatsApp message sent to ${res.to}! Check your phone.`);
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not send test WhatsApp message.');
    }
  });

  if (!isOwner) {
    return (
      <div className="p-6 max-w-xl mx-auto">
        <div className="bg-evergreen-card border border-evergreen-border rounded-card p-6 text-sm text-evergreen-text-muted">
          Only the workspace owner can configure Meta credentials and connect channels.
        </div>
      </div>
    );
  }

  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const callbacks = setupStatusQuery.data?.callbacks || {
    whatsapp: `${origin}/api/v1/webhooks/whatsapp`,
    instagram: `${origin}/api/v1/webhooks/instagram`,
    messenger: `${origin}/api/v1/webhooks/messenger`
  };

  const channelStatus = setupStatusQuery.data?.channels?.[selectedChannel];
  const lastReceivedMs = channelStatus?.webhookLastReceivedAt
    ? Date.parse(channelStatus.webhookLastReceivedAt)
    : 0;
  const firstMessageArrived = Boolean(
    channelStatus?.webhookReceived && (!waitStartedAt || lastReceivedMs >= waitStartedAt - 10_000)
  );

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-5 max-w-3xl mx-auto space-y-5">
      <div className="flex items-center justify-between gap-2">
        <Link
          to="/channels"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-evergreen-primary dark:text-evergreen-mint min-h-[44px]"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Channels
        </Link>

        {/* Progress Dots */}
        <div className="flex items-center gap-2" aria-label="Setup steps">
          {([1, 2, 3] as WizardStep[]).map((n) => (
            <button
              key={n}
              type="button"
              onClick={() => {
                if (n === 3) setWaitStartedAt(Date.now());
                setStep(n);
              }}
              aria-current={step === n ? 'step' : undefined}
              className={`min-h-[44px] px-3 py-2 rounded-full text-xs font-bold border transition-colors ${
                step === n
                  ? 'bg-evergreen-primary text-white border-evergreen-primary'
                  : step > n
                    ? 'bg-evergreen-mint-light text-evergreen-text border-evergreen-primary/40'
                    : 'bg-evergreen-surface text-evergreen-text-muted border-evergreen-border'
              }`}
            >
              {n}. {n === 1 ? 'Meta App' : n === 2 ? 'Channel' : 'Test Receive'}
            </button>
          ))}
        </div>
      </div>

      {/* STEP 1: SHARED META APP CREDENTIALS */}
      {step === 1 && (
        <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 sm:p-6 shadow-mist-sm space-y-5">
          <div>
            <h1 className="text-xl font-bold text-evergreen-text">Step 1: Your Meta app</h1>
            <p className="text-sm text-evergreen-text-muted mt-1">
              One Meta App serves WhatsApp, Instagram, and Messenger. Save these once.
            </p>
          </div>

          {metaAppQuery.isLoading ? (
            <SkeletonRows count={3} />
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                saveMetaAppMutation.mutate();
              }}
              className="space-y-4"
            >
              <div>
                <label htmlFor="meta-app-id" className="block text-sm font-semibold text-evergreen-text mb-1">
                  App ID
                </label>
                <p className="text-xs text-evergreen-text-muted mb-1.5">
                  Identifies your Meta Developer App (numbers only).
                </p>
                <input
                  id="meta-app-id"
                  type="text"
                  required
                  value={metaAppId}
                  onChange={(e) => setMetaAppId(e.target.value)}
                  placeholder="e.g. 123456789012345"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                />
                <WhereToFind
                  summary="Meta App Dashboard"
                  steps={[
                    'Open developers.facebook.com -> My Apps and select your app.',
                    'In the left sidebar, click App Settings -> Basic.',
                    'Copy the App ID shown at the top of the page.'
                  ]}
                />
              </div>

              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label htmlFor="meta-app-secret" className="text-sm font-semibold text-evergreen-text">
                    App Secret
                  </label>
                  {metaAppQuery.data?.app_secret_configured && (
                    <Badge variant="success">Saved securely</Badge>
                  )}
                </div>
                <p className="text-xs text-evergreen-text-muted mb-1.5">
                  Used to verify that incoming Meta webhook events really come from Meta.
                </p>
                <input
                  id="meta-app-secret"
                  type="password"
                  value={appSecret}
                  onChange={(e) => setAppSecret(e.target.value)}
                  placeholder={
                    metaAppQuery.data?.app_secret_configured
                      ? 'Saved securely (paste only to replace)'
                      : 'Paste your App Secret'
                  }
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                />
                <WhereToFind
                  summary="App Settings -> Basic"
                  steps={[
                    'On the same App Settings -> Basic page, look next to App ID.',
                    'Click Show next to App Secret and re-enter your Meta password if asked.',
                    'Copy and paste it here. OmniFlow encrypts it immediately.'
                  ]}
                />
              </div>

              {/* Verify Token */}
              <div className="rounded-card bg-evergreen-surface border border-evergreen-border p-4 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-evergreen-text">Webhook Verify Token</div>
                    <p className="text-xs text-evergreen-text-muted">
                      Generated by OmniFlow. Paste this exact value into Meta when setting up webhooks.
                    </p>
                  </div>
                  <Button
                    variant="soft"
                    size="sm"
                    loading={rotateVerifyMutation.isPending}
                    onClick={() => rotateVerifyMutation.mutate()}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    {metaAppQuery.data?.verify_token_status === 'set' || verifyTokenCopyable
                      ? 'Regenerate'
                      : 'Generate token'}
                  </Button>
                </div>

                {verifyTokenCopyable ? (
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-3 py-2 rounded-card bg-evergreen-card border border-evergreen-border text-xs font-mono break-all">
                      {verifyTokenCopyable}
                    </code>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => void copyText('Verify Token', verifyTokenCopyable)}
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </Button>
                  </div>
                ) : metaAppQuery.data?.verify_token_preview ? (
                  <div className="text-xs text-evergreen-text-muted">
                    Current Verify Token preview: <code>{metaAppQuery.data.verify_token_preview}</code>.
                    Click <strong>Regenerate</strong> if you need a fresh full token to copy into Meta.
                  </div>
                ) : (
                  <div className="text-xs text-evergreen-text-muted">
                    Click <strong>Generate token</strong> to create a 32-character Verify Token.
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button type="submit" loading={saveMetaAppMutation.isPending}>
                  Save Meta app details
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => setStep(2)}
                >
                  Next: Connect channel
                  <ArrowRight className="w-4 h-4" />
                </Button>
              </div>
            </form>
          )}

          {/* Callback URLs & Webhook Field Checklist */}
          <div className="pt-4 border-t border-evergreen-border space-y-3">
            <h2 className="text-sm font-bold text-evergreen-text">
              Callback URLs &amp; Webhook Fields Checklist
            </h2>
            <p className="text-xs text-evergreen-text-muted">
              Copy each channel&apos;s Callback URL into your Meta App Dashboard and subscribe to the
              exact fields listed below:
            </p>

            <div className="space-y-2.5">
              {(
                [
                  {
                    ch: 'whatsapp' as ChannelType,
                    location: 'WhatsApp -> Configuration -> Webhook',
                    fields: ['messages']
                  },
                  {
                    ch: 'instagram' as ChannelType,
                    location: 'Instagram -> API setup with Instagram login -> Configure webhooks',
                    fields: ['messages']
                  },
                  {
                    ch: 'messenger' as ChannelType,
                    location: 'Messenger -> Messenger API Settings -> Webhooks',
                    fields: ['messages', 'messaging_postbacks']
                  }
                ] as const
              ).map((item) => (
                <div
                  key={item.ch}
                  className="rounded-card bg-evergreen-surface border border-evergreen-border p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-semibold text-sm text-evergreen-text">
                      <ChannelIcon channel={item.ch} className="w-4 h-4" />
                      <span>{channelLabel(item.ch)}</span>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {item.fields.map((f) => (
                        <Badge key={f} variant="primary">
                          ✓ {f}
                        </Badge>
                      ))}
                    </div>
                  </div>
                  <div className="text-[11px] text-evergreen-text-muted">{item.location}</div>
                  <div className="flex items-center gap-2">
                    <code className="flex-1 px-2.5 py-1.5 rounded-[8px] bg-evergreen-card border border-evergreen-border text-xs break-all">
                      {callbacks[item.ch]}
                    </code>
                    <Button
                      variant="soft"
                      size="sm"
                      aria-label={`Copy ${channelLabel(item.ch)} Callback URL`}
                      onClick={() =>
                        void copyText(`${channelLabel(item.ch)} Callback URL`, callbacks[item.ch])
                      }
                    >
                      <Copy className="w-3.5 h-3.5" />
                      Copy
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* STEP 2: PER-CHANNEL CONNECT & TEST */}
      {step === 2 && (
        <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 sm:p-6 shadow-mist-sm space-y-5">
          <div>
            <h1 className="text-xl font-bold text-evergreen-text">
              Step 2: Connect {channelLabel(selectedChannel)}
            </h1>
            <p className="text-sm text-evergreen-text-muted mt-1">
              Paste your IDs and permanent System User or Page access token from Meta.
            </p>
          </div>

          {/* Channel Selector Tabs */}
          <div className="flex flex-wrap gap-2">
            {(['whatsapp', 'instagram', 'messenger'] as ChannelType[]).map((ch) => (
              <button
                key={ch}
                type="button"
                onClick={() => {
                  setSelectedChannel(ch);
                  setParams({ channel: ch, step: 'channel' });
                }}
                className={`min-h-[44px] px-4 py-2 rounded-card text-sm font-semibold border inline-flex items-center gap-2 ${
                  selectedChannel === ch
                    ? 'bg-evergreen-primary text-white border-evergreen-primary'
                    : 'bg-evergreen-surface text-evergreen-text border-evergreen-border hover:bg-evergreen-mint-light'
                }`}
              >
                <ChannelIcon channel={ch} className="w-4 h-4" />
                {channelLabel(ch)}
              </button>
            ))}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              saveChannelMutation.mutate();
            }}
            className="space-y-4"
          >
            {selectedChannel === 'whatsapp' && (
              <>
                <div>
                  <label htmlFor="wa-phone-id" className="block text-sm font-semibold mb-1">
                    Phone Number ID
                  </label>
                  <p className="text-xs text-evergreen-text-muted mb-1.5">
                    The numeric ID Meta assigns to your sender phone line (not your +91 phone number).
                  </p>
                  <input
                    id="wa-phone-id"
                    type="text"
                    required
                    disabled={Boolean(existingChannel)}
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder="e.g. 104422110998877"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm disabled:opacity-70"
                  />
                  <WhereToFind
                    summary="WhatsApp -> API Setup"
                    steps={[
                      'In Meta App Dashboard, expand WhatsApp in the left menu and click API Setup.',
                      'Look under "From" / "Phone number ID" and copy the long numeric ID.'
                    ]}
                  />
                </div>

                <div>
                  <label htmlFor="wa-waba-id" className="block text-sm font-semibold mb-1">
                    WhatsApp Business Account ID (WABA ID)
                  </label>
                  <p className="text-xs text-evergreen-text-muted mb-1.5">
                    Needed so OmniFlow can list your approved WhatsApp message templates.
                  </p>
                  <input
                    id="wa-waba-id"
                    type="text"
                    required
                    value={wabaId}
                    onChange={(e) => setWabaId(e.target.value)}
                    placeholder="e.g. 90887766554433"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm"
                  />
                  <WhereToFind
                    summary="WhatsApp -> API Setup or Business Settings"
                    steps={[
                      'Copy WhatsApp Business Account ID shown right next to Phone number ID in API Setup,',
                      'Or open business.facebook.com -> Business Settings -> Accounts -> WhatsApp accounts.'
                    ]}
                  />
                </div>
              </>
            )}

            {selectedChannel === 'instagram' && (
              <>
                <div>
                  <label htmlFor="ig-login-type" className="block text-sm font-semibold mb-1">
                    Instagram Login Type
                  </label>
                  <p className="text-xs text-evergreen-text-muted mb-1.5">
                    Match whichever setup method you selected in Meta App Dashboard.
                  </p>
                  <select
                    id="ig-login-type"
                    value={igLoginType}
                    onChange={(e) =>
                      setIgLoginType(e.target.value as 'instagram_login' | 'facebook_login')
                    }
                    className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm"
                  >
                    <option value="instagram_login">
                      Instagram Login (Recommended — uses graph.instagram.com)
                    </option>
                    <option value="facebook_login">
                      Facebook Login (Linked Facebook Page — uses graph.facebook.com)
                    </option>
                  </select>
                </div>

                <div>
                  <label htmlFor="ig-account-id" className="block text-sm font-semibold mb-1">
                    Instagram Business Account ID
                  </label>
                  <p className="text-xs text-evergreen-text-muted mb-1.5">
                    The numeric Instagram Professional account ID.
                  </p>
                  <input
                    id="ig-account-id"
                    type="text"
                    required
                    disabled={Boolean(existingChannel)}
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder="e.g. 1784140011223344"
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm disabled:opacity-70"
                  />
                  <WhereToFind
                    summary="Instagram -> API setup"
                    steps={[
                      'In Meta App Dashboard, open Instagram -> API setup with Instagram login (or Business Settings -> Accounts -> Instagram accounts).',
                      'Copy the numeric Account ID for your connected Instagram Professional profile.'
                    ]}
                  />
                </div>

                {igLoginType === 'facebook_login' && (
                  <div>
                    <label htmlFor="ig-page-id" className="block text-sm font-semibold mb-1">
                      Linked Facebook Page ID
                    </label>
                    <p className="text-xs text-evergreen-text-muted mb-1.5">
                      Required when sending Instagram replies through Facebook Login.
                    </p>
                    <input
                      id="ig-page-id"
                      type="text"
                      required
                      value={pageId}
                      onChange={(e) => setPageId(e.target.value)}
                      placeholder="e.g. 102938475610"
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm"
                    />
                  </div>
                )}
              </>
            )}

            {selectedChannel === 'messenger' && (
              <div>
                <label htmlFor="fb-page-id" className="block text-sm font-semibold mb-1">
                  Facebook Page ID
                </label>
                <p className="text-xs text-evergreen-text-muted mb-1.5">
                  The numeric ID of the Facebook Page receiving customer messages.
                </p>
                <input
                  id="fb-page-id"
                  type="text"
                  required
                  disabled={Boolean(existingChannel)}
                  value={accountId}
                  onChange={(e) => setAccountId(e.target.value)}
                  placeholder="e.g. 102938475610"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm disabled:opacity-70"
                />
                <WhereToFind
                  summary="Business Settings -> Pages"
                  steps={[
                    'Open business.facebook.com -> Business Settings -> Accounts -> Pages (or Messenger -> Messenger API Settings in your Meta App).',
                    'Copy the numeric Page ID shown beneath your Page name.'
                  ]}
                />
              </div>
            )}

            <div>
              <label htmlFor="channel-display-label" className="block text-sm font-semibold mb-1">
                Friendly label <span className="text-evergreen-text-muted font-normal">(optional)</span>
              </label>
              <input
                id="channel-display-label"
                type="text"
                value={channelName}
                onChange={(e) => setChannelName(e.target.value)}
                placeholder={`e.g. Main ${channelLabel(selectedChannel)}`}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm"
              />
            </div>

            <div>
              <div className="flex items-center justify-between gap-2 mb-1">
                <label htmlFor="channel-access-token" className="text-sm font-semibold">
                  {selectedChannel === 'messenger' ? 'Page Access Token' : 'Permanent Access Token'}
                </label>
                {existingChannel && (
                  <Badge variant="neutral">Saved: {existingChannel.token_preview}</Badge>
                )}
              </div>
              <p className="text-xs text-evergreen-text-muted mb-1.5">
                Stored encrypted. Never shown back in full after saving.
              </p>
              <input
                id="channel-access-token"
                type="password"
                required={!existingChannel}
                value={accessTokenInput}
                onChange={(e) => {
                  setAccessTokenInput(e.target.value);
                  setTokenError(null);
                }}
                placeholder={
                  existingChannel
                    ? 'Paste a new token only to replace the saved one'
                    : 'Paste permanent System User or Page token'
                }
                className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm"
              />
              {tokenError && (
                <p role="alert" className="text-xs font-medium text-evergreen-danger mt-1.5">
                  {tokenError}
                </p>
              )}
              <WhereToFind
                summary="Business Settings -> System Users"
                steps={[
                  'Open business.facebook.com -> Business Settings -> Users -> System users.',
                  'Create or select an Admin system user, click Assign assets, and grant Full control to your app and accounts.',
                  'Click Generate new token, choose Never expire (or 60 days), check messaging permissions, and copy the token.'
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button type="submit" loading={saveChannelMutation.isPending}>
                Save {channelLabel(selectedChannel)}
              </Button>
              {savedChannelId && (
                <Button
                  variant="secondary"
                  loading={testChannelMutation.isPending}
                  onClick={() => testChannelMutation.mutate(savedChannelId)}
                >
                  <ShieldCheck className="w-4 h-4" />
                  Test connection
                </Button>
              )}
            </div>
          </form>

          {/* Verified Result + WhatsApp Test Message Helper */}
          {existingChannel && (
            <div className="rounded-card bg-evergreen-surface border border-evergreen-border p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm font-bold text-evergreen-text">
                  {existingChannel.display_name || existingChannel.name}
                  {existingChannel.display_phone_number && ` (${existingChannel.display_phone_number})`}
                </div>
                <Badge
                  variant={
                    existingChannel.status === 'active' && !existingChannel.last_error_plain
                      ? 'success'
                      : 'urgent'
                  }
                >
                  {existingChannel.status === 'active' && !existingChannel.last_error_plain
                    ? 'Verified'
                    : 'Needs attention'}
                </Badge>
              </div>
              {existingChannel.last_error_plain && (
                <p className="text-xs font-medium text-evergreen-danger">
                  {existingChannel.last_error_plain}
                </p>
              )}

              {selectedChannel === 'whatsapp' && (
                <div className="pt-2 border-t border-evergreen-border space-y-2.5">
                  <div className="text-xs font-semibold text-evergreen-text">
                    Tip: Add your own number as a test recipient
                  </div>
                  <p className="text-xs text-evergreen-text-muted">
                    If your Meta App is in Development mode, add your personal WhatsApp number under
                    WhatsApp -&gt; API Setup -&gt; To -&gt; Manage phone number list first.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="tel"
                      value={testPhone}
                      onChange={(e) => setTestPhone(e.target.value)}
                      placeholder="Your WhatsApp number (e.g. +919876543210)"
                      aria-label="Test WhatsApp phone number"
                      className="flex-1 min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-card text-sm"
                    />
                    <Button
                      variant="soft"
                      loading={sendTestMsgMutation.isPending}
                      onClick={() => sendTestMsgMutation.mutate(existingChannel.id)}
                    >
                      <Send className="w-4 h-4" />
                      Send me a test message
                    </Button>
                  </div>
                  <label className="inline-flex items-center gap-2 text-xs text-evergreen-text-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={addToAllowlist}
                      onChange={(e) => setAddToAllowlist(e.target.checked)}
                    />
                    <span>Add this number to Test Mode allowlist automatically</span>
                  </label>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between pt-2 border-t border-evergreen-border">
            <Button variant="ghost" onClick={() => setStep(1)}>
              <ArrowLeft className="w-4 h-4" />
              Back to Meta App
            </Button>
            <Button
              onClick={() => {
                setWaitStartedAt(Date.now());
                setStep(3);
              }}
            >
              Next: Wait for first message
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        </section>
      )}

      {/* STEP 3: WAITING FOR THE FIRST MESSAGE */}
      {step === 3 && (
        <section className="bg-evergreen-card border border-evergreen-border rounded-card p-6 shadow-mist-sm text-center space-y-4">
          {firstMessageArrived ? (
            <>
              <div className="w-14 h-14 mx-auto rounded-full bg-evergreen-success-bg text-evergreen-success flex items-center justify-center">
                <CheckCircle2 className="w-8 h-8" />
              </div>
              <h1 className="text-xl font-bold text-evergreen-text">
                {channelLabel(selectedChannel)} is connected and receiving messages
              </h1>
              <p className="text-sm text-evergreen-text-muted max-w-md mx-auto">
                Your live messages will now appear in Inbox automatically. You can connect another
                channel or open Inbox right away.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <Button onClick={() => navigate('/inbox')}>Go to Inbox</Button>
                <Button variant="secondary" onClick={() => setStep(2)}>
                  Connect another channel
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="w-14 h-14 mx-auto rounded-full bg-evergreen-mint-light text-evergreen-primary dark:text-evergreen-mint flex items-center justify-center">
                <Loader2 className="w-7 h-7 animate-spin" />
              </div>
              <h1 className="text-xl font-bold text-evergreen-text">
                Waiting for the first message on {channelLabel(selectedChannel)}…
              </h1>
              <p className="text-sm text-evergreen-text-muted max-w-md mx-auto">
                Send a quick &ldquo;Hi&rdquo; from your personal phone to your business{' '}
                {channelLabel(selectedChannel)} account. This page checks automatically every 3
                seconds.
              </p>
              <div className="flex flex-wrap justify-center gap-2 pt-2">
                <Button variant="ghost" onClick={() => setStep(2)}>
                  <ArrowLeft className="w-4 h-4" />
                  Back to channel settings
                </Button>
                <Button variant="soft" onClick={() => navigate('/inbox')}>
                  Skip to Inbox
                </Button>
              </div>
            </>
          )}
        </section>
      )}
    </div>
  );
}
