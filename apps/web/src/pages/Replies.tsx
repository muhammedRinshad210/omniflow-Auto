import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowUp,
  Bot,
  Clock,
  FlaskConical,
  HandHeart,
  Pencil,
  Plus,
  Sparkles,
  Trash2
} from 'lucide-react';
import {
  Api,
  ApiError,
  type AutomationRule,
  type ChannelType,
  type RulePayload
} from '../lib/api';
import { useAuth } from '../lib/auth';
import { ChannelIcon, channelLabel } from '../components/ChannelIcon';
import { Badge, Button, Dialog, EmptyState, SkeletonRows, Switch } from '../components/ui';
import { useToast } from '../components/Toast';

type MatchMode = 'contains' | 'exact' | 'starts_with';

interface ParsedTrigger {
  keywords: string[];
  match: MatchMode;
}

interface ParsedResponse {
  en?: string;
  ml?: string;
}

function parseTrigger(rule: AutomationRule): ParsedTrigger {
  try {
    const raw = JSON.parse(rule.trigger_config_json);
    if (Array.isArray(raw)) {
      return { keywords: raw.filter((k) => typeof k === 'string'), match: 'contains' };
    }
    if (raw && typeof raw === 'object') {
      return {
        keywords: Array.isArray(raw.keywords) ? raw.keywords.filter((k: unknown) => typeof k === 'string') : [],
        match:
          raw.match === 'exact' || raw.match === 'starts_with' || raw.match === 'contains'
            ? raw.match
            : 'contains'
      };
    }
  } catch {
    /* ignore */
  }
  return { keywords: [], match: 'contains' };
}

function parseResponse(rule: AutomationRule): ParsedResponse {
  try {
    const raw = JSON.parse(rule.response_content_json);
    if (raw && typeof raw === 'object') {
      return {
        en: typeof raw.en === 'string' ? raw.en : '',
        ml: typeof raw.ml === 'string' ? raw.ml : ''
      };
    }
  } catch {
    /* ignore */
  }
  return { en: '', ml: '' };
}

function parseHours(json: string | null): { startHour: number; endHour: number; timezone: string } {
  try {
    if (json) {
      const p = JSON.parse(json);
      return {
        startHour: typeof p.startHour === 'number' ? p.startHour : 9,
        endHour: typeof p.endHour === 'number' ? p.endHour : 20,
        timezone: typeof p.timezone === 'string' ? p.timezone : 'Asia/Kolkata'
      };
    }
  } catch {
    /* default */
  }
  return { startHour: 9, endHour: 20, timezone: 'Asia/Kolkata' };
}

export default function RepliesPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [editingRule, setEditingRule] = useState<AutomationRule | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AutomationRule | null>(null);

  // Rule form state
  const [ruleName, setRuleName] = useState('');
  const [ruleChannel, setRuleChannel] = useState<'all' | ChannelType>('all');
  const [triggerType, setTriggerType] = useState<'keyword' | 'default_fallback'>('keyword');
  const [matchMode, setMatchMode] = useState<MatchMode>('contains');
  const [keywords, setKeywords] = useState<string[]>([]);
  const [kwInput, setKwInput] = useState('');
  const [replyTab, setReplyTab] = useState<'en' | 'ml'>('en');
  const [replyEn, setReplyEn] = useState('');
  const [replyMl, setReplyMl] = useState('');
  const [priority, setPriority] = useState(50);

  // Live Try-It tester
  const [testChannel, setTestChannel] = useState<ChannelType>('whatsapp');
  const [testInput, setTestInput] = useState('');
  const [testResult, setTestResult] = useState<{
    matched: boolean;
    ruleName: string | null;
    replyText: string | null;
    detectedLanguage: string;
    withinBusinessHours: boolean;
    reason: string;
  } | null>(null);

  // Business hours form state
  const [bhStart, setBhStart] = useState(9);
  const [bhEnd, setBhEnd] = useState(20);
  const [bhTimezone, setBhTimezone] = useState('Asia/Kolkata');

  const rulesQuery = useQuery({
    queryKey: ['rules'],
    queryFn: () => Api.listRules({ limit: 100, offset: 0 })
  });

  const settingsQuery = useQuery({
    queryKey: ['automation-settings'],
    queryFn: () => Api.getAutomationSettings()
  });

  useEffect(() => {
    const s = settingsQuery.data?.settings;
    if (!s) return;
    const bh = parseHours(s.business_hours_json);
    setBhStart(bh.startHour);
    setBhEnd(bh.endHour);
    setBhTimezone(bh.timezone);
  }, [settingsQuery.data]);

  const rules = useMemo(() => {
    const list = [...(rulesQuery.data?.rules || [])];
    return list.sort((a, b) => {
      const aFb = a.trigger_type === 'default_fallback' ? 1 : 0;
      const bFb = b.trigger_type === 'default_fallback' ? 1 : 0;
      if (aFb !== bFb) return aFb - bFb;
      return b.priority - a.priority;
    });
  }, [rulesQuery.data]);

  const keywordRules = useMemo(
    () => rules.filter((r) => r.trigger_type !== 'default_fallback'),
    [rules]
  );

  function openCreate() {
    setEditingRule(null);
    setRuleName('');
    setRuleChannel('all');
    setTriggerType('keyword');
    setMatchMode('contains');
    setKeywords([]);
    setKwInput('');
    setReplyTab('en');
    setReplyEn('');
    setReplyMl('');
    setPriority(60);
    setModalOpen(true);
  }

  function openEdit(rule: AutomationRule) {
    const trig = parseTrigger(rule);
    const resp = parseResponse(rule);
    setEditingRule(rule);
    setRuleName(rule.name);
    setRuleChannel(rule.channel_type);
    setTriggerType(rule.trigger_type === 'default_fallback' ? 'default_fallback' : 'keyword');
    setMatchMode(trig.match);
    setKeywords(trig.keywords);
    setKwInput('');
    setReplyTab(resp.en ? 'en' : 'ml');
    setReplyEn(resp.en || '');
    setReplyMl(resp.ml || '');
    setPriority(rule.priority);
    setModalOpen(true);
  }

  function applyHandoverPreset() {
    setRuleName('Ask to speak with a person');
    setTriggerType('keyword');
    setMatchMode('contains');
    setKeywords(['human', 'agent', 'help', 'staff', 'സഹായം', 'ആളോട്']);
    setReplyEn('Sure — I have alerted our team. A staff member will reply to you shortly.');
    setReplyMl('തീർച്ചയായും — ഞങ്ങളുടെ ടീമിനെ അറിയിച്ചിട്ടുണ്ട്. ഒരു സ്റ്റാഫ് ഉടൻ മറുപടി നൽകും.');
    setPriority(100);
  }

  function addKeywordChip() {
    const parts = kwInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    setKeywords((prev) => Array.from(new Set([...prev, ...parts])));
    setKwInput('');
  }

  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload: RulePayload = {
        name: ruleName.trim(),
        channel_type: ruleChannel,
        trigger_type: triggerType,
        trigger_config_json:
          triggerType === 'default_fallback'
            ? []
            : { keywords, match: matchMode },
        response_content_json: {
          ...(replyEn.trim() ? { en: replyEn.trim() } : {}),
          ...(replyMl.trim() ? { ml: replyMl.trim() } : {})
        },
        priority,
        is_active: editingRule ? editingRule.is_active : 1
      };
      if (editingRule) {
        return Api.updateRule(editingRule.id, payload);
      }
      return Api.createRule(payload);
    },
    onSuccess: () => {
      showToast('success', editingRule ? 'Automatic reply updated.' : 'Automatic reply added.');
      setModalOpen(false);
      queryClient.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not save that reply.');
    }
  });

  function buildPayloadFromRule(rule: AutomationRule, overrides: Partial<RulePayload>): RulePayload {
    const trig = parseTrigger(rule);
    const resp = parseResponse(rule);
    return {
      name: rule.name,
      channel_type: rule.channel_type,
      trigger_type: rule.trigger_type,
      trigger_config_json:
        rule.trigger_type === 'default_fallback'
          ? []
          : { keywords: trig.keywords, match: trig.match },
      response_content_json: {
        ...(resp.en ? { en: resp.en } : {}),
        ...(resp.ml ? { ml: resp.ml } : {})
      },
      priority: rule.priority,
      is_active: rule.is_active,
      ...overrides
    };
  }

  const toggleMutation = useMutation({
    mutationFn: ({ rule, nextActive }: { rule: AutomationRule; nextActive: boolean }) =>
      Api.updateRule(rule.id, buildPayloadFromRule(rule, { is_active: nextActive ? 1 : 0 })),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not update reply status.');
    }
  });

  const movePriorityMutation = useMutation({
    mutationFn: async ({ index, delta }: { index: number; delta: -1 | 1 }) => {
      const current = keywordRules[index];
      const neighbor = keywordRules[index + delta];
      if (!current || !neighbor) return;
      const pCurrent = current.priority;
      const pNeighbor =
        neighbor.priority === current.priority
          ? Math.max(0, Math.min(1000, current.priority + (delta < 0 ? 10 : -10)))
          : neighbor.priority;
      await Promise.all([
        Api.updateRule(current.id, buildPayloadFromRule(current, { priority: pNeighbor })),
        Api.updateRule(neighbor.id, buildPayloadFromRule(neighbor, { priority: pCurrent }))
      ]);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not reorder replies.');
    }
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => Api.deleteRule(id),
    onSuccess: () => {
      showToast('success', 'Automatic reply deleted.');
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ['rules'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not delete reply.');
    }
  });

  const testMutation = useMutation({
    mutationFn: () => Api.testRule({ text: testInput.trim(), channel: testChannel }),
    onSuccess: (res) => {
      setTestResult({
        matched: res.matched,
        ruleName: res.rule?.name || null,
        replyText: res.replyText,
        detectedLanguage: res.detectedLanguage,
        withinBusinessHours: res.withinBusinessHours,
        reason: res.reason
      });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not test that message.');
    }
  });

  const hoursMutation = useMutation({
    mutationFn: async () => {
      const s = settingsQuery.data?.settings;
      let allowlist: string[] = [];
      try {
        allowlist = s?.allowlist_json ? JSON.parse(s.allowlist_json) : [];
      } catch {
        allowlist = [];
      }
      return Api.putAutomationSettings({
        automation_mode: s?.automation_mode || 'test',
        dry_run: s?.dry_run ?? 1,
        allowlist_json: allowlist,
        default_language: s?.default_language || 'ml',
        handover_timeout_minutes: s?.handover_timeout_minutes ?? 30,
        business_hours_json: {
          startHour: bhStart,
          endHour: bhEnd,
          timezone: bhTimezone
        },
        human_agent_tag_enabled: s?.human_agent_tag_enabled ?? 0
      });
    },
    onSuccess: () => {
      showToast('success', 'Business hours saved.');
      queryClient.invalidateQueries({ queryKey: ['automation-settings'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not save business hours.');
    }
  });

  const mode = settingsQuery.data?.settings?.automation_mode || 'test';

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-5 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-evergreen-text">Automatic Replies</h1>
          <p className="text-sm text-evergreen-text-muted mt-1">
            Set friendly instant answers in English and Malayalam when customers reach out.
          </p>
        </div>
        {isOwner && (
          <Button onClick={openCreate}>
            <Plus className="w-4 h-4" />
            Add automatic reply
          </Button>
        )}
      </div>

      {/* Mode Banner */}
      <div
        className={`rounded-card p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
          mode === 'live'
            ? 'bg-evergreen-success-bg border-evergreen-success/30 text-evergreen-success'
            : mode === 'off'
              ? 'bg-evergreen-danger-bg border-evergreen-danger/30 text-evergreen-danger'
              : 'bg-evergreen-urgent-bg border-evergreen-urgent-border text-evergreen-urgent-text'
        }`}
      >
        <div className="flex items-start gap-2.5 text-sm font-medium">
          {mode === 'live' ? (
            <Bot className="w-5 h-5 shrink-0 mt-0.5" />
          ) : (
            <FlaskConical className="w-5 h-5 shrink-0 mt-0.5" />
          )}
          <span>
            {mode === 'live' &&
              'Live mode is on — active automatic replies respond to customers immediately.'}
            {mode === 'test' &&
              'Test mode is active — replies are previewed safely and only sent to approved test contacts.'}
            {mode === 'off' &&
              'Automatic replies are paused — messages wait for your team in Inbox.'}
          </span>
        </div>
        {isOwner && (
          <Link
            to="/settings"
            className="text-xs font-bold underline underline-offset-2 shrink-0 min-h-[44px] px-2 inline-flex items-center"
          >
            Change in Settings
          </Link>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Rules Column */}
        <div className="lg:col-span-7 space-y-3 min-w-0">
          {rulesQuery.isLoading && <SkeletonRows count={4} />}

          {!rulesQuery.isLoading && rules.length === 0 && (
            <EmptyState
              icon={<Sparkles className="w-6 h-6" />}
              title="No automatic replies yet"
              description="Add your first greeting, price check, or location reply in English and Malayalam."
              action={
                isOwner ? (
                  <Button onClick={openCreate}>
                    <Plus className="w-4 h-4" />
                    Add automatic reply
                  </Button>
                ) : undefined
              }
            />
          )}

          {rules.map((rule) => {
            const isFallback = rule.trigger_type === 'default_fallback';
            const trig = parseTrigger(rule);
            const resp = parseResponse(rule);
            const kwIndex = keywordRules.findIndex((r) => r.id === rule.id);

            return (
              <div
                key={rule.id}
                className={`rounded-card border p-4 transition-colors shadow-mist-sm ${
                  isFallback
                    ? 'bg-evergreen-mint-light/50 border-evergreen-primary/40'
                    : 'bg-evergreen-card border-evergreen-border'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-evergreen-text truncate">
                        {rule.name}
                      </h2>
                      {isFallback && <Badge variant="primary">Default fallback</Badge>}
                      <Badge variant="neutral">
                        {rule.channel_type === 'all' ? (
                          'All channels'
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <ChannelIcon channel={rule.channel_type} className="w-3 h-3" />
                            {channelLabel(rule.channel_type)}
                          </span>
                        )}
                      </Badge>
                    </div>

                    {/* Keywords */}
                    {isFallback ? (
                      <p className="text-xs text-evergreen-text-muted mt-1.5">
                        Sent when no keyword reply matches a customer&apos;s message.
                      </p>
                    ) : (
                      <div className="flex flex-wrap items-center gap-1.5 mt-2">
                        <span className="text-xs text-evergreen-text-muted">
                          Matches ({trig.match.replace('_', ' ')}):
                        </span>
                        {trig.keywords.map((kw) => (
                          <span
                            key={kw}
                            className="px-2 py-0.5 rounded-full text-xs font-medium bg-evergreen-surface border border-evergreen-border text-evergreen-text"
                          >
                            {kw}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    <Switch
                      checked={rule.is_active === 1}
                      disabled={!isOwner}
                      label={`Toggle ${rule.name}`}
                      onChange={(next) => toggleMutation.mutate({ rule, nextActive: next })}
                    />
                  </div>
                </div>

                {/* English & Malayalam previews */}
                <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-sm">
                  {resp.en && (
                    <div className="bg-evergreen-surface border border-evergreen-border rounded-card p-2.5">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-evergreen-text-muted mb-1">
                        English
                      </div>
                      <p className="chat-bubble-text text-evergreen-text">{resp.en}</p>
                    </div>
                  )}
                  {resp.ml && (
                    <div className="bg-evergreen-surface border border-evergreen-border rounded-card p-2.5">
                      <div className="text-[11px] font-bold uppercase tracking-wide text-evergreen-text-muted mb-1">
                        മലയാളം (Malayalam)
                      </div>
                      <p className="chat-bubble-text text-evergreen-text">{resp.ml}</p>
                    </div>
                  )}
                </div>

                {/* Actions */}
                {isOwner && (
                  <div className="mt-3 pt-3 border-t border-evergreen-border flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1">
                      {!isFallback && (
                        <>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Up — move ${rule.name} higher`}
                            disabled={kwIndex <= 0 || movePriorityMutation.isPending}
                            onClick={() => movePriorityMutation.mutate({ index: kwIndex, delta: -1 })}
                          >
                            <ArrowUp className="w-4 h-4" />
                            Up
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            aria-label={`Down — move ${rule.name} lower`}
                            disabled={
                              kwIndex < 0 ||
                              kwIndex >= keywordRules.length - 1 ||
                              movePriorityMutation.isPending
                            }
                            onClick={() => movePriorityMutation.mutate({ index: kwIndex, delta: 1 })}
                          >
                            <ArrowDown className="w-4 h-4" />
                            Down
                          </Button>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <Button variant="soft" size="sm" onClick={() => openEdit(rule)}>
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        aria-label={`Delete ${rule.name}`}
                        onClick={() => setDeleteTarget(rule)}
                        className="text-evergreen-danger hover:bg-evergreen-danger-bg"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Delete
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* Right Column: Live Try-It + Business Hours */}
        <div className="lg:col-span-5 space-y-5 min-w-0">
          {/* Try It Box */}
          <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4">
            <div>
              <h2 className="text-lg font-bold text-evergreen-text">Try a customer message</h2>
              <p className="text-xs text-evergreen-text-muted mt-0.5">
                Type anything in English or Malayalam to see which automatic reply will respond.
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label
                  htmlFor="try-channel"
                  className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                >
                  Channel
                </label>
                <select
                  id="try-channel"
                  value={testChannel}
                  onChange={(e) => setTestChannel(e.target.value as ChannelType)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                >
                  <option value="whatsapp">WhatsApp</option>
                  <option value="instagram">Instagram</option>
                  <option value="messenger">Messenger</option>
                </select>
              </div>

              <div>
                <label
                  htmlFor="try-message"
                  className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                >
                  Customer message
                </label>
                <input
                  id="try-message"
                  type="text"
                  value={testInput}
                  onChange={(e) => setTestInput(e.target.value)}
                  placeholder="e.g. വില എത്രയാണ്? or What are your opening hours?"
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text placeholder:text-evergreen-text-muted"
                />
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  onClick={() => testMutation.mutate()}
                  disabled={!testInput.trim()}
                  loading={testMutation.isPending}
                >
                  Test reply
                </Button>
                <button
                  type="button"
                  onClick={() => setTestInput('വില എത്രയാണ്?')}
                  className="min-h-[44px] px-3.5 py-2 rounded-full text-xs font-medium bg-evergreen-surface border border-evergreen-border text-evergreen-text hover:bg-evergreen-mint-light"
                >
                  Sample Malayalam
                </button>
              </div>
            </div>

            {testResult && (
              <div className="rounded-card bg-evergreen-surface border border-evergreen-border p-3.5 space-y-2 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge variant={testResult.matched ? 'success' : 'neutral'}>
                    {testResult.matched ? `Matched: ${testResult.ruleName}` : 'No rule matched'}
                  </Badge>
                  <Badge variant="neutral">
                    Language: {testResult.detectedLanguage === 'ml' ? 'Malayalam' : 'English'}
                  </Badge>
                </div>
                {testResult.replyText ? (
                  <p className="chat-bubble-text text-evergreen-text bg-evergreen-card border border-evergreen-border rounded-card p-3">
                    {testResult.replyText}
                  </p>
                ) : (
                  <p className="text-xs text-evergreen-text-muted">{testResult.reason}</p>
                )}
              </div>
            )}
          </section>

          {/* Business Hours */}
          <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4">
            <div className="flex items-center gap-2">
              <Clock className="w-5 h-5 text-evergreen-primary dark:text-evergreen-mint" />
              <h2 className="text-lg font-bold text-evergreen-text">Business hours</h2>
            </div>
            <p className="text-xs text-evergreen-text-muted">
              Used to check when your shop or clinic is open.
            </p>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label
                  htmlFor="bh-start"
                  className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                >
                  Opens at
                </label>
                <select
                  id="bh-start"
                  value={bhStart}
                  disabled={!isOwner}
                  onChange={(e) => setBhStart(Number(e.target.value))}
                  className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text disabled:opacity-60"
                >
                  {Array.from({ length: 24 }).map((_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')}:00
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label
                  htmlFor="bh-end"
                  className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                >
                  Closes at
                </label>
                <select
                  id="bh-end"
                  value={bhEnd}
                  disabled={!isOwner}
                  onChange={(e) => setBhEnd(Number(e.target.value))}
                  className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text disabled:opacity-60"
                >
                  {Array.from({ length: 24 }).map((_, h) => (
                    <option key={h} value={h}>
                      {String(h).padStart(2, '0')}:00
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label
                htmlFor="bh-tz"
                className="block text-xs font-semibold text-evergreen-text-muted mb-1"
              >
                Timezone
              </label>
              <select
                id="bh-tz"
                value={bhTimezone}
                disabled={!isOwner}
                onChange={(e) => setBhTimezone(e.target.value)}
                className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text disabled:opacity-60"
              >
                <option value="Asia/Kolkata">India Standard Time (Asia/Kolkata)</option>
                <option value="Asia/Dubai">Gulf Standard Time (Asia/Dubai)</option>
                <option value="UTC">UTC</option>
              </select>
            </div>

            {isOwner && (
              <Button
                variant="secondary"
                loading={hoursMutation.isPending}
                onClick={() => hoursMutation.mutate()}
              >
                Save business hours
              </Button>
            )}
          </section>
        </div>
      </div>

      {/* Add / Edit Rule Dialog */}
      <Dialog
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingRule ? 'Edit automatic reply' : 'New automatic reply'}
        maxWidth="max-w-xl"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            saveMutation.mutate();
          }}
          className="space-y-4"
        >
          {!editingRule && (
            <button
              type="button"
              onClick={applyHandoverPreset}
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-card border border-evergreen-border bg-evergreen-surface hover:bg-evergreen-mint-light text-left flex items-center gap-2.5 text-sm font-medium text-evergreen-text"
            >
              <HandHeart className="w-4 h-4 text-evergreen-primary dark:text-evergreen-mint shrink-0" />
              <span>Use &ldquo;Hand over to a person&rdquo; starter template</span>
            </button>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="rule-name"
                className="block text-xs font-semibold text-evergreen-text-muted mb-1"
              >
                Reply name
              </label>
              <input
                id="rule-name"
                type="text"
                required
                value={ruleName}
                onChange={(e) => setRuleName(e.target.value)}
                placeholder="e.g. Price inquiry"
                className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
              />
            </div>

            <div>
              <label
                htmlFor="rule-channel"
                className="block text-xs font-semibold text-evergreen-text-muted mb-1"
              >
                Channel
              </label>
              <select
                id="rule-channel"
                value={ruleChannel}
                onChange={(e) => setRuleChannel(e.target.value as 'all' | ChannelType)}
                className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
              >
                <option value="all">All channels</option>
                <option value="whatsapp">WhatsApp</option>
                <option value="instagram">Instagram</option>
                <option value="messenger">Messenger</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="rule-trigger"
                className="block text-xs font-semibold text-evergreen-text-muted mb-1"
              >
                When to send
              </label>
              <select
                id="rule-trigger"
                value={triggerType}
                onChange={(e) =>
                  setTriggerType(e.target.value as 'keyword' | 'default_fallback')
                }
                className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
              >
                <option value="keyword">When message contains keywords</option>
                <option value="default_fallback">Default fallback (nothing else matches)</option>
              </select>
            </div>

            {triggerType === 'keyword' && (
              <div>
                <label
                  htmlFor="rule-match"
                  className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                >
                  Match style
                </label>
                <select
                  id="rule-match"
                  value={matchMode}
                  onChange={(e) => setMatchMode(e.target.value as MatchMode)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                >
                  <option value="contains">Contains any keyword</option>
                  <option value="starts_with">Starts with keyword</option>
                  <option value="exact">Exact message match</option>
                </select>
              </div>
            )}
          </div>

          {triggerType === 'keyword' && (
            <div>
              <label
                htmlFor="rule-kw-input"
                className="block text-xs font-semibold text-evergreen-text-muted mb-1"
              >
                Keywords (English or Malayalam)
              </label>
              <div className="flex gap-2">
                <input
                  id="rule-kw-input"
                  type="text"
                  value={kwInput}
                  onChange={(e) => setKwInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ',') {
                      e.preventDefault();
                      addKeywordChip();
                    }
                  }}
                  placeholder="Type word and press Add (e.g. price, വില)"
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                />
                <Button variant="soft" onClick={addKeywordChip}>
                  Add
                </Button>
              </div>
              {keywords.length > 0 && (
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {keywords.map((kw) => (
                    <span
                      key={kw}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-evergreen-mint-light text-evergreen-text border border-evergreen-border"
                    >
                      {kw}
                      <button
                        type="button"
                        aria-label={`Remove keyword ${kw}`}
                        onClick={() => setKeywords((prev) => prev.filter((item) => item !== kw))}
                        className="min-w-[44px] min-h-[44px] -my-2.5 -mr-2 inline-flex items-center justify-center hover:text-evergreen-danger font-bold"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Language Tabs */}
          <div>
            <div className="flex items-center gap-2 mb-2" role="tablist" aria-label="Reply language">
              <button
                type="button"
                role="tab"
                aria-selected={replyTab === 'en'}
                onClick={() => setReplyTab('en')}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-full text-xs font-semibold border ${
                  replyTab === 'en'
                    ? 'bg-evergreen-primary text-white border-evergreen-primary'
                    : 'bg-evergreen-surface text-evergreen-text border-evergreen-border'
                }`}
              >
                English reply {replyEn.trim() ? '✓' : ''}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={replyTab === 'ml'}
                onClick={() => setReplyTab('ml')}
                className={`min-h-[40px] px-3.5 py-1.5 rounded-full text-xs font-semibold border ${
                  replyTab === 'ml'
                    ? 'bg-evergreen-primary text-white border-evergreen-primary'
                    : 'bg-evergreen-surface text-evergreen-text border-evergreen-border'
                }`}
              >
                മലയാളം (Malayalam) {replyMl.trim() ? '✓' : ''}
              </button>
            </div>

            {replyTab === 'en' ? (
              <textarea
                rows={4}
                value={replyEn}
                onChange={(e) => setReplyEn(e.target.value)}
                placeholder="Write the English automatic reply..."
                className="w-full px-3.5 py-2.5 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text chat-bubble-text"
              />
            ) : (
              <textarea
                rows={4}
                value={replyMl}
                onChange={(e) => setReplyMl(e.target.value)}
                placeholder="മലയാളത്തിൽ മറുപടി എഴുതുക..."
                className="w-full px-3.5 py-2.5 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text chat-bubble-text"
              />
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button variant="ghost" onClick={() => setModalOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              loading={saveMutation.isPending}
              disabled={
                !ruleName.trim() ||
                (!replyEn.trim() && !replyMl.trim()) ||
                (triggerType === 'keyword' && keywords.length === 0 && !kwInput.trim())
              }
            >
              Save reply
            </Button>
          </div>
        </form>
      </Dialog>

      {/* Delete Confirmation */}
      <Dialog
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete automatic reply?"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <p className="text-sm text-evergreen-text-muted">
            Are you sure you want to remove <strong>{deleteTarget?.name}</strong>? Customers will no
            longer receive this automatic reply.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              loading={deleteMutation.isPending}
              onClick={() => deleteTarget && deleteMutation.mutate(deleteTarget.id)}
            >
              Delete reply
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
