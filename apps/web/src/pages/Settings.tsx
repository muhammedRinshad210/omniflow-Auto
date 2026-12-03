import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  LogOut,
  Moon,
  PauseCircle,
  ShieldAlert,
  Sun,
  Trash2,
  UserPlus,
  Volume2,
  VolumeX
} from 'lucide-react';
import { Api, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import { getSoundAlertsEnabled, setSoundAlertsEnabled } from '../lib/notifications';
import { Badge, Button, Dialog, SkeletonRows, Switch } from '../components/ui';
import { useToast } from '../components/Toast';

function formatUsageLabel(label: 'plenty' | 'getting full' | 'almost full'): {
  text: string;
  variant: 'success' | 'urgent' | 'danger';
} {
  if (label === 'almost full') return { text: 'Almost full', variant: 'danger' };
  if (label === 'getting full') return { text: 'Getting full', variant: 'urgent' };
  return { text: 'Plenty left', variant: 'success' };
}

export default function SettingsPage() {
  const { user, tenant, logout } = useAuth();
  const isOwner = user?.role === 'owner';
  const { choice, setChoice } = useTheme();
  const { showToast } = useToast();
  const queryClient = useQueryClient();

  const [soundEnabled, setSoundEnabled] = useState(getSoundAlertsEnabled);
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false);

  // Automation state
  const [mode, setMode] = useState<'off' | 'test' | 'live'>('test');
  const [defaultLang, setDefaultLang] = useState<'en' | 'ml'>('ml');
  const [timeoutMinutes, setTimeoutMinutes] = useState<number>(30);
  const [humanAgentTag, setHumanAgentTag] = useState<boolean>(false);
  const [allowlist, setAllowlist] = useState<string[]>([]);
  const [allowInput, setAllowInput] = useState('');
  const [businessHours, setBusinessHours] = useState<{
    startHour: number;
    endHour: number;
    timezone: string;
  }>({ startHour: 9, endHour: 20, timezone: 'Asia/Kolkata' });

  // Staff creation state
  const [staffName, setStaffName] = useState('');
  const [staffEmail, setStaffEmail] = useState('');
  const [staffPassphrase, setStaffPassphrase] = useState('');

  const settingsQuery = useQuery({
    queryKey: ['automation-settings'],
    queryFn: () => Api.getAutomationSettings()
  });

  const usageQuery = useQuery({
    queryKey: ['usage'],
    queryFn: () => Api.getUsage(),
    enabled: isOwner
  });

  const usersQuery = useQuery({
    queryKey: ['staff-users'],
    queryFn: () => Api.listUsers(),
    enabled: isOwner
  });

  useEffect(() => {
    const s = settingsQuery.data?.settings;
    if (!s) return;
    setMode(s.automation_mode);
    setDefaultLang(s.default_language || 'ml');
    setTimeoutMinutes(s.handover_timeout_minutes ?? 30);
    setHumanAgentTag(s.human_agent_tag_enabled === 1);
    try {
      const parsed = JSON.parse(s.allowlist_json || '[]');
      setAllowlist(Array.isArray(parsed) ? parsed : []);
    } catch {
      setAllowlist([]);
    }
    try {
      if (s.business_hours_json) {
        const bh = JSON.parse(s.business_hours_json);
        setBusinessHours({
          startHour: typeof bh.startHour === 'number' ? bh.startHour : 9,
          endHour: typeof bh.endHour === 'number' ? bh.endHour : 20,
          timezone: typeof bh.timezone === 'string' ? bh.timezone : 'Asia/Kolkata'
        });
      }
    } catch {
      /* keep default */
    }
  }, [settingsQuery.data]);

  const saveSettingsMutation = useMutation({
    mutationFn: (override?: { automation_mode?: 'off' | 'test' | 'live'; dry_run?: number }) =>
      Api.putAutomationSettings({
        automation_mode: override?.automation_mode ?? mode,
        dry_run: override?.dry_run ?? (mode === 'live' ? 0 : 1),
        allowlist_json: allowlist,
        default_language: defaultLang,
        handover_timeout_minutes: timeoutMinutes,
        business_hours_json: businessHours,
        human_agent_tag_enabled: humanAgentTag ? 1 : 0
      }),
    onSuccess: (res) => {
      setMode(res.settings.automation_mode);
      queryClient.invalidateQueries({ queryKey: ['automation-settings'] });
      queryClient.invalidateQueries({ queryKey: ['setup-status'] });
      showToast('success', 'Settings saved.');
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not save settings.');
    }
  });

  const createStaffMutation = useMutation({
    mutationFn: () =>
      Api.createStaff({
        name: staffName.trim(),
        email: staffEmail.trim(),
        passphrase: staffPassphrase
      }),
    onSuccess: () => {
      setStaffName('');
      setStaffEmail('');
      setStaffPassphrase('');
      queryClient.invalidateQueries({ queryKey: ['staff-users'] });
      showToast('success', 'Team member account created.');
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not add team member.');
    }
  });

  const deleteStaffMutation = useMutation({
    mutationFn: (id: string) => Api.deleteStaff(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['staff-users'] });
      showToast('success', 'Team member removed.');
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not remove team member.');
    }
  });

  function addAllowlistNumber() {
    const val = allowInput.trim();
    if (!val) return;
    setAllowlist((prev) => Array.from(new Set([...prev, val])));
    setAllowInput('');
  }

  function handleModeClick(next: 'off' | 'test' | 'live') {
    if (!isOwner) return;
    if (next === 'live' && mode !== 'live') {
      setLiveConfirmOpen(true);
      return;
    }
    setMode(next);
    saveSettingsMutation.mutate({ automation_mode: next, dry_run: next === 'live' ? 0 : 1 });
  }

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-5 max-w-4xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-evergreen-text">Settings</h1>
          <p className="text-sm text-evergreen-text-muted mt-1">
            {tenant?.name || 'Workspace'} • Signed in as {user?.name} ({user?.role})
          </p>
        </div>

        <Button variant="soft" onClick={() => void logout()}>
          <LogOut className="w-4 h-4" />
          Sign out
        </Button>
      </div>

      {/* Appearance & Alerts (Available to both Owner and Staff) */}
      <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4">
        <h2 className="text-lg font-bold text-evergreen-text">Personal preferences</h2>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 py-1">
          <div>
            <div className="text-sm font-semibold text-evergreen-text">Theme</div>
            <div className="text-xs text-evergreen-text-muted">
              Choose Evergreen Mist (light), Evergreen Night (dark), or match your device.
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'system', label: 'Auto' },
                { id: 'light', label: 'Light', icon: Sun },
                { id: 'dark', label: 'Dark', icon: Moon }
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setChoice(opt.id)}
                className={`min-h-[44px] px-3.5 py-2 rounded-card text-xs font-semibold border inline-flex items-center gap-1.5 ${
                  choice === opt.id
                    ? 'bg-evergreen-primary text-white border-evergreen-primary'
                    : 'bg-evergreen-surface text-evergreen-text border-evergreen-border hover:bg-evergreen-mint-light'
                }`}
              >
                {'icon' in opt && <opt.icon className="w-3.5 h-3.5" />}
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center justify-between gap-3 pt-3 border-t border-evergreen-border">
          <div className="flex items-start gap-2.5">
            {soundEnabled ? (
              <Volume2 className="w-5 h-5 text-evergreen-primary dark:text-evergreen-mint mt-0.5" />
            ) : (
              <VolumeX className="w-5 h-5 text-evergreen-text-muted mt-0.5" />
            )}
            <div>
              <div className="text-sm font-semibold text-evergreen-text">
                Soft chime for new human requests
              </div>
              <div className="text-xs text-evergreen-text-muted">
                Plays a gentle bell when the number of customers waiting for help increases.
              </div>
            </div>
          </div>
          <Switch
            checked={soundEnabled}
            label="Toggle soft chime for new human requests"
            onChange={(next) => {
              setSoundEnabled(next);
              setSoundAlertsEnabled(next);
            }}
          />
        </div>
      </section>

      {/* Owner Controls */}
      {isOwner ? (
        <>
          {/* Emergency Pause + Automation Mode */}
          <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-evergreen-text">Automatic reply mode</h2>
                <p className="text-xs text-evergreen-text-muted mt-0.5">
                  Control whether OmniFlow replies automatically, runs in safe test mode, or pauses.
                </p>
              </div>
              <Button
                variant="danger"
                loading={saveSettingsMutation.isPending && mode !== 'off'}
                onClick={() => handleModeClick('off')}
                disabled={mode === 'off'}
              >
                <PauseCircle className="w-4 h-4" />
                Pause all automatic replies
              </Button>
            </div>

            {settingsQuery.isLoading ? (
              <SkeletonRows count={2} />
            ) : (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {(
                    [
                      {
                        id: 'off',
                        title: 'Paused (Off)',
                        desc: 'No automatic replies are sent. Humans handle all chats.'
                      },
                      {
                        id: 'test',
                        title: 'Test mode',
                        desc: 'Safely test replies with your team numbers before going live.'
                      },
                      {
                        id: 'live',
                        title: 'Live',
                        desc: 'Active automatic replies respond to all incoming customers.'
                      }
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleModeClick(item.id)}
                      className={`text-left p-3.5 rounded-card border transition-colors min-h-[84px] ${
                        mode === item.id
                          ? 'bg-evergreen-mint-light border-evergreen-primary shadow-mist-sm'
                          : 'bg-evergreen-surface border-evergreen-border hover:bg-evergreen-mint-light/40'
                      }`}
                    >
                      <div className="font-bold text-sm text-evergreen-text">{item.title}</div>
                      <div className="text-xs text-evergreen-text-muted mt-1">{item.desc}</div>
                    </button>
                  ))}
                </div>

                {/* Test mode allowlist */}
                <div className="pt-2 border-t border-evergreen-border space-y-2.5">
                  <label
                    htmlFor="allowlist-input"
                    className="block text-sm font-semibold text-evergreen-text"
                  >
                    Approved test numbers / IDs
                  </label>
                  <p className="text-xs text-evergreen-text-muted">
                    While in Test mode, only messages from these numbers or IDs trigger live test
                    replies.
                  </p>
                  <div className="flex gap-2">
                    <input
                      id="allowlist-input"
                      type="text"
                      value={allowInput}
                      onChange={(e) => setAllowInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          addAllowlistNumber();
                        }
                      }}
                      placeholder="e.g. +919876543210"
                      className="flex-1 min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                    />
                    <Button variant="soft" onClick={addAllowlistNumber}>
                      Add
                    </Button>
                  </div>
                  {allowlist.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {allowlist.map((num) => (
                        <span
                          key={num}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-evergreen-surface border border-evergreen-border text-evergreen-text"
                        >
                          {num}
                          <button
                            type="button"
                            aria-label={`Remove ${num}`}
                            onClick={() => setAllowlist((prev) => prev.filter((x) => x !== num))}
                            className="min-w-[44px] min-h-[44px] -my-2.5 -mr-2 inline-flex items-center justify-center hover:text-evergreen-danger font-bold"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* Language + Timeout + 7-day human tag */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-evergreen-border">
                  <div>
                    <label
                      htmlFor="default-lang"
                      className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                    >
                      Default reply language
                    </label>
                    <select
                      id="default-lang"
                      value={defaultLang}
                      onChange={(e) => setDefaultLang(e.target.value as 'en' | 'ml')}
                      className="w-full min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                    >
                      <option value="ml">Malayalam first (with English fallback)</option>
                      <option value="en">English first (with Malayalam fallback)</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="handover-timeout"
                      className="block text-xs font-semibold text-evergreen-text-muted mb-1"
                    >
                      Return to automatic replies after (minutes)
                    </label>
                    <input
                      id="handover-timeout"
                      type="number"
                      min={5}
                      max={1440}
                      value={timeoutMinutes}
                      onChange={(e) => setTimeoutMinutes(Number(e.target.value) || 30)}
                      className="w-full min-h-[44px] px-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3 pt-2 border-t border-evergreen-border">
                  <div>
                    <div className="text-sm font-semibold text-evergreen-text">
                      7-day human support extension (Instagram &amp; Messenger)
                    </div>
                    <div className="text-xs text-evergreen-text-muted">
                      Allows human staff to reply up to 7 days after a customer messages on
                      Instagram or Messenger. Requires Meta App Review approval on your Meta app.
                    </div>
                  </div>
                  <Switch
                    checked={humanAgentTag}
                    label="Toggle 7-day human support extension"
                    onChange={setHumanAgentTag}
                  />
                </div>

                <div>
                  <Button
                    loading={saveSettingsMutation.isPending}
                    onClick={() => saveSettingsMutation.mutate(undefined)}
                  >
                    Save automation settings
                  </Button>
                </div>
              </>
            )}
          </section>

          {/* Staff Accounts */}
          <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4">
            <div>
              <h2 className="text-lg font-bold text-evergreen-text">Team accounts</h2>
              <p className="text-xs text-evergreen-text-muted mt-0.5">
                Staff members can answer customer chats and view customers, without changing
                channels or workspace settings.
              </p>
            </div>

            <form
              onSubmit={(e) => {
                e.preventDefault();
                createStaffMutation.mutate();
              }}
              className="grid grid-cols-1 sm:grid-cols-4 gap-2.5"
            >
              <input
                type="text"
                required
                value={staffName}
                onChange={(e) => setStaffName(e.target.value)}
                placeholder="Name"
                aria-label="Staff name"
                className="min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
              />
              <input
                type="email"
                required
                value={staffEmail}
                onChange={(e) => setStaffEmail(e.target.value)}
                placeholder="Email"
                aria-label="Staff email"
                className="min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
              />
              <input
                type="password"
                required
                minLength={10}
                value={staffPassphrase}
                onChange={(e) => setStaffPassphrase(e.target.value)}
                placeholder="Passphrase (10+ chars)"
                aria-label="Staff passphrase"
                className="min-h-[44px] px-3 py-2 rounded-card border border-evergreen-border bg-evergreen-surface text-sm text-evergreen-text"
              />
              <Button
                type="submit"
                loading={createStaffMutation.isPending}
                disabled={!staffName.trim() || !staffEmail.trim() || staffPassphrase.length < 10}
              >
                <UserPlus className="w-4 h-4" />
                Add staff
              </Button>
            </form>

            {usersQuery.isLoading ? (
              <SkeletonRows count={2} />
            ) : (
              <div className="space-y-2">
                {(usersQuery.data?.users || []).map((member) => (
                  <div
                    key={member.id}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-card bg-evergreen-surface border border-evergreen-border"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-bold text-evergreen-text truncate">
                        {member.name}
                      </div>
                      <div className="text-xs text-evergreen-text-muted truncate">
                        {member.email}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Badge variant={member.role === 'owner' ? 'primary' : 'neutral'}>
                        {member.role === 'owner' ? 'Owner' : 'Staff'}
                      </Badge>
                      {member.role !== 'owner' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove ${member.name}`}
                          onClick={() => deleteStaffMutation.mutate(member.id)}
                          className="text-evergreen-danger hover:bg-evergreen-danger-bg"
                        >
                          <Trash2 className="w-4 h-4" />
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Daily Capacity / Usage */}
          <section className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4">
            <div>
              <h2 className="text-lg font-bold text-evergreen-text">Plan capacity</h2>
              <p className="text-xs text-evergreen-text-muted mt-0.5">
                Current headroom for daily activity and message storage.
              </p>
            </div>

            {usageQuery.isLoading ? (
              <SkeletonRows count={1} />
            ) : usageQuery.data ? (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {[
                  {
                    title: 'Daily activity',
                    detail: `${usageQuery.data.requests.estimateToday.toLocaleString()} / ${usageQuery.data.requests.dailyLimit.toLocaleString()}`,
                    meta: formatUsageLabel(usageQuery.data.requests.label)
                  },
                  {
                    title: 'Saved updates today',
                    detail: `${usageQuery.data.writes.estimateToday.toLocaleString()} / ${usageQuery.data.writes.dailyLimit.toLocaleString()}`,
                    meta: formatUsageLabel(usageQuery.data.writes.label)
                  },
                  {
                    title: 'Message storage',
                    detail: `${usageQuery.data.storage.megabytes.toFixed(1)} MB / ${usageQuery.data.storage.limitMegabytes} MB`,
                    meta: formatUsageLabel(usageQuery.data.storage.label)
                  }
                ].map((card) => (
                  <div
                    key={card.title}
                    className="rounded-card bg-evergreen-surface border border-evergreen-border p-3.5 space-y-1.5"
                  >
                    <div className="text-xs font-semibold text-evergreen-text-muted">
                      {card.title}
                    </div>
                    <div className="text-sm font-bold text-evergreen-text">{card.detail}</div>
                    <Badge variant={card.meta.variant}>{card.meta.text}</Badge>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        </>
      ) : (
        <div className="bg-evergreen-card border border-evergreen-border rounded-card p-5 text-sm text-evergreen-text-muted">
          You are signed in with a Staff account. Only the workspace owner can change automatic
          reply modes, team accounts, or channels.
        </div>
      )}

      {/* Confirm Live Mode Dialog */}
      <Dialog
        open={liveConfirmOpen}
        onClose={() => setLiveConfirmOpen(false)}
        title="Switch automatic replies to Live?"
        maxWidth="max-w-md"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-2.5 text-sm text-evergreen-text-muted">
            <ShieldAlert className="w-5 h-5 text-evergreen-urgent-text shrink-0 mt-0.5" />
            <p>
              In Live mode, active automatic replies will be sent immediately to real customers on
              your connected channels. Make sure your rules and business hours look right first.
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setLiveConfirmOpen(false)}>
              Stay in Test mode
            </Button>
            <Button
              onClick={() => {
                setLiveConfirmOpen(false);
                setMode('live');
                saveSettingsMutation.mutate({ automation_mode: 'live', dry_run: 0 });
              }}
            >
              Turn Live mode on
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
