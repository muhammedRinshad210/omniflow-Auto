import { useEffect, useRef } from 'react';
import { NavLink, Outlet, useLocation, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Inbox, Users, Zap, Radio, Settings, LogOut, Moon, Sun, WifiOff } from 'lucide-react';
import { Api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { useTheme } from '../lib/theme';
import {
  getSoundAlertsEnabled,
  playSoftNotificationChime,
  updateTitleAndFavicon,
  useAdaptivePollInterval,
  useOnlineStatus
} from '../lib/notifications';
import { BrandMark } from './ChannelIcon';

const NAV_ITEMS = [
  { to: '/inbox', label: 'Inbox', icon: Inbox },
  { to: '/customers', label: 'Customers', icon: Users },
  { to: '/replies', label: 'Replies', icon: Zap },
  { to: '/channels', label: 'Channels', icon: Radio },
  { to: '/settings', label: 'Settings', icon: Settings }
] as const;

export function AppShell() {
  const { user, tenant, logout } = useAuth();
  const { resolved, setChoice } = useTheme();
  const online = useOnlineStatus();
  const pollMs = useAdaptivePollInterval();
  const navigate = useNavigate();
  const location = useLocation();
  const { conversationId } = useParams();
  const prevNeedsHumanRef = useRef<number | null>(null);

  const isMobileThreadOpen = Boolean(conversationId && location.pathname.startsWith('/inbox/'));

  // Lightweight background poll for Needs Human count, title & favicon badge
  const { data: countsData } = useQuery({
    queryKey: ['conversations-counts'],
    queryFn: () => Api.listConversations({ filter: 'all', limit: 1 }),
    refetchInterval: pollMs,
    staleTime: 4000
  });

  const needsHumanCount = countsData?.counts?.needs_human ?? 0;

  const { data: setupStatus } = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => Api.getSetupStatus(),
    staleTime: 30_000
  });

  const { data: usageData } = useQuery({
    queryKey: ['usage'],
    queryFn: () => Api.getUsage(),
    enabled: user?.role === 'owner',
    staleTime: 60_000
  });

  const expiredChannels = (['whatsapp', 'instagram', 'messenger'] as const).filter(
    (ch) => setupStatus?.channels?.[ch]?.status === 'expired'
  );

  const maxUsagePct = usageData
    ? Math.max(
        usageData.requests.percent ?? Math.round((usageData.requests.estimateToday / Math.max(1, usageData.requests.dailyLimit)) * 100),
        usageData.writes.percent ?? Math.round((usageData.writes.estimateToday / Math.max(1, usageData.writes.dailyLimit)) * 100),
        usageData.storage.percent ?? Math.round((usageData.storage.megabytes / Math.max(1, usageData.storage.limitMegabytes)) * 100)
      )
    : 0;
  const quotaAlertLevel = usageData?.warningLevel || (maxUsagePct >= 95 ? '95' : maxUsagePct >= 80 ? '80' : 'none');

  useEffect(() => {
    updateTitleAndFavicon(needsHumanCount);
    if (
      prevNeedsHumanRef.current !== null &&
      needsHumanCount > prevNeedsHumanRef.current &&
      getSoundAlertsEnabled()
    ) {
      playSoftNotificationChime();
    }
    prevNeedsHumanRef.current = needsHumanCount;
  }, [needsHumanCount]);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const toggleThemeQuick = () => {
    setChoice(resolved === 'dark' ? 'light' : 'dark');
  };

  return (
    <div className="min-h-[100dvh] flex flex-col md:flex-row bg-evergreen-bg text-evergreen-text overflow-x-hidden">
      {/* Desktop Left Sidebar (>= 768px) */}
      <aside className="hidden md:flex md:w-52 lg:w-64 md:flex-col md:shrink-0 bg-evergreen-surface border-r border-evergreen-border sticky top-0 h-[100dvh] p-3 lg:p-4">
        <button
          type="button"
          onClick={() => navigate('/inbox')}
          className="flex items-center gap-2.5 px-2 py-1.5 mb-5 rounded-card hover:bg-evergreen-card/50 text-left min-h-[44px]"
        >
          <BrandMark className="w-9 h-9 shrink-0" />
          <div className="min-w-0">
            <div className="text-lg font-bold text-evergreen-primary dark:text-evergreen-mint leading-tight">
              OmniFlow
            </div>
            <div className="text-xs text-evergreen-text-muted truncate">{tenant?.name || 'Workspace'}</div>
          </div>
        </button>

        <nav className="flex-1 space-y-1" aria-label="Main navigation">
          {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                `flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-card text-sm font-semibold transition-colors ${
                  isActive
                    ? 'bg-evergreen-primary text-white shadow-mist-sm'
                    : 'text-evergreen-text hover:bg-evergreen-card/70'
                }`
              }
            >
              <Icon className="w-5 h-5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
              {to === '/inbox' && needsHumanCount > 0 && (
                <span className="ml-auto px-2 py-0.5 text-xs font-bold rounded-badge bg-evergreen-urgent-bg text-evergreen-urgent-text border border-evergreen-urgent-border">
                  {needsHumanCount}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="pt-3 mt-3 border-t border-evergreen-border space-y-2">
          <div className="flex items-center justify-between gap-2 px-2 py-1">
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{user?.name || 'Team Member'}</div>
              <div className="text-xs text-evergreen-text-muted capitalize">{user?.role || 'staff'}</div>
            </div>
            <button
              type="button"
              onClick={toggleThemeQuick}
              aria-label={resolved === 'dark' ? 'Switch to Evergreen Mist light theme' : 'Switch to Evergreen Night dark theme'}
              className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-card text-evergreen-text-muted hover:bg-evergreen-card hover:text-evergreen-text"
            >
              {resolved === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full flex items-center gap-3 px-3 py-2.5 min-h-[44px] rounded-card text-sm font-semibold text-evergreen-text-muted hover:bg-evergreen-card hover:text-evergreen-danger"
          >
            <LogOut className="w-5 h-5 shrink-0" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col md:h-[100dvh] md:overflow-hidden">
        {/* Demo Workspace Banner (DESIGN_SYSTEM.md §6.6) */}
        {tenant?.is_demo === 1 && (
          <div
            role="status"
            className="bg-evergreen-surface border-b-2 border-evergreen-gold px-4 py-2 text-center text-xs sm:text-sm font-semibold text-evergreen-text flex items-center justify-center gap-2"
          >
            <span className="w-2.5 h-2.5 rounded-full bg-evergreen-gold shrink-0" aria-hidden="true" />
            <span>Demo Workspace (Sample Data Only • Real numbers are never contacted)</span>
          </div>
        )}

        {/* Expired Connection Banner (shown on every screen when Meta Graph returns 190) */}
        {expiredChannels.length > 0 && (
          <div
            role="alert"
            className="bg-evergreen-danger-bg text-evergreen-danger border-b border-evergreen-danger/30 px-4 py-2.5 text-xs sm:text-sm font-medium flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {expiredChannels.map((c) => c[0].toUpperCase() + c.slice(1)).join(', ')} connection
                needs attention — your Meta access expired. Paste a new permanent key in Channels
                to resume replies.
              </span>
            </div>
            {user?.role === 'owner' && (
              <button
                type="button"
                onClick={() => navigate(`/channels/connect?channel=${expiredChannels[0]}&step=channel`)}
                className="min-h-[44px] px-3.5 py-2 rounded-badge bg-evergreen-danger text-white text-xs font-bold shrink-0"
              >
                Update connection
              </button>
            )}
          </div>
        )}

        {/* 80% / 95% Free-Tier Quota Warning Banner (owner-only) */}
        {user?.role === 'owner' && quotaAlertLevel !== 'none' && (
          <div
            role="status"
            className={`px-4 py-2 text-xs sm:text-sm font-medium flex flex-wrap items-center justify-between gap-2 border-b ${
              quotaAlertLevel === '95'
                ? 'bg-evergreen-danger-bg text-evergreen-danger border-evergreen-danger/30'
                : 'bg-evergreen-urgent-bg text-evergreen-urgent-text border-evergreen-urgent-border'
            }`}
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>
                {quotaAlertLevel === '95'
                  ? 'Daily free-tier capacity is almost full (95%+). Consider pausing automatic replies or upgrading your plan.'
                  : 'You have used over 80% of today’s free-tier allowance.'}
              </span>
            </div>
            <button
              type="button"
              onClick={() => navigate('/settings')}
              className="underline font-bold text-xs shrink-0"
            >
              View usage
            </button>
          </div>
        )}

        {/* Friendly Offline Banner */}
        {!online && (
          <div
            role="status"
            aria-live="polite"
            className="bg-evergreen-urgent-bg text-evergreen-urgent-text border-b border-evergreen-urgent-border px-4 py-2 text-xs sm:text-sm font-medium flex items-center justify-center gap-2"
          >
            <WifiOff className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>You are offline. New updates are paused until your connection returns.</span>
          </div>
        )}

        {/* Mobile Top Bar (< 768px, hidden inside full-screen mobile thread) */}
        {!isMobileThreadOpen && (
          <header
            className="md:hidden sticky top-0 z-30 flex items-center justify-between gap-2 px-3 bg-evergreen-bg/95 backdrop-blur border-b border-evergreen-border"
            style={{ paddingTop: 'env(safe-area-inset-top, 0px)', minHeight: '56px' }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <BrandMark className="w-8 h-8 shrink-0" />
              <span className="font-bold text-base text-evergreen-primary dark:text-evergreen-mint truncate">
                OmniFlow
              </span>
            </div>
            <div className="flex items-center gap-1">
              {needsHumanCount > 0 && (
                <button
                  type="button"
                  onClick={() => navigate('/inbox?filter=needs_human')}
                  className="min-h-[44px] px-2.5 rounded-badge text-xs font-bold bg-evergreen-urgent-bg text-evergreen-urgent-text border border-evergreen-urgent-border flex items-center gap-1"
                >
                  Needs human • {needsHumanCount}
                </button>
              )}
              <button
                type="button"
                onClick={toggleThemeQuick}
                aria-label={resolved === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                className="min-w-[44px] min-h-[44px] inline-flex items-center justify-center rounded-card text-evergreen-text-muted hover:bg-evergreen-surface"
              >
                {resolved === 'dark' ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              </button>
            </div>
          </header>
        )}

        {/* Page Outlet */}
        <main
          className={`flex-1 min-w-0 md:min-h-0 md:overflow-hidden ${
            isMobileThreadOpen
              ? 'pb-0'
              : 'pb-[calc(72px+env(safe-area-inset-bottom,0px))] md:pb-0'
          }`}
        >
          <Outlet />
        </main>

        {/* Mobile Bottom Tab Bar (< 768px, hidden inside full-screen mobile conversation) */}
        {!isMobileThreadOpen && (
          <nav
            aria-label="Primary mobile navigation"
            className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-evergreen-card/95 backdrop-blur border-t border-evergreen-border"
            style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
          >
            <div className="grid grid-cols-5">
              {NAV_ITEMS.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  className={({ isActive }) =>
                    `relative flex flex-col items-center justify-center gap-0.5 min-h-[56px] min-w-[44px] py-1.5 text-[11px] font-semibold transition-colors ${
                      isActive
                        ? 'text-evergreen-primary dark:text-evergreen-mint'
                        : 'text-evergreen-text-muted'
                    }`
                  }
                >
                  <Icon className="w-5 h-5" aria-hidden="true" />
                  <span>{label}</span>
                  {to === '/inbox' && needsHumanCount > 0 && (
                    <span
                      aria-label={`${needsHumanCount} chats need human help`}
                      className="absolute top-1.5 right-[calc(50%-18px)] min-w-[18px] h-[18px] px-1 rounded-badge bg-evergreen-urgent-bg text-evergreen-urgent-text border border-evergreen-urgent-border text-[10px] font-bold inline-flex items-center justify-center"
                    >
                      {needsHumanCount > 99 ? '99+' : needsHumanCount}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          </nav>
        )}
      </div>
    </div>
  );
}
