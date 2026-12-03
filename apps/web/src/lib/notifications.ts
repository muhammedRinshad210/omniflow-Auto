import { useEffect, useState } from 'react';

const SOUND_KEY = 'omniflow.sound_alerts';

export function getSoundAlertsEnabled(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === '1';
  } catch {
    return false;
  }
}

export function setSoundAlertsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, enabled ? '1' : '0');
  } catch {
    /* ignore */
  }
}

/**
 * Plays a gentle, short chime using Web Audio API when a new human request arrives.
 */
export function playSoftNotificationChime(): void {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime); // D5
    osc.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12); // A5
    gain.gain.setValueAtTime(0.06, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
    setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 500);
  } catch {
    /* ignore audio context restrictions */
  }
}

/**
 * Updates browser document title and SVG favicon to display the Needs Human count.
 */
export function updateTitleAndFavicon(needsHumanCount: number): void {
  if (typeof document === 'undefined') return;
  document.title = needsHumanCount > 0 ? `(${needsHumanCount}) OmniFlow` : 'OmniFlow — Customer Inbox';

  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) return;

  if (needsHumanCount <= 0) {
    link.href = '/icons/icon.svg';
    return;
  }

  const label = needsHumanCount > 99 ? '99+' : String(needsHumanCount);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
    <rect width="64" height="64" rx="16" fill="#145B50"/>
    <path d="M32 14c-10.5 0-19 7.8-19 17.5 0 3.5 1.1 6.8 3 9.5L13.8 51l10.8-3c2.3.8 4.8 1.2 7.4 1.2 10.5 0 19-7.8 19-17.5S42.5 14 32 14z" fill="#D2EDE6"/>
    <circle cx="50" cy="14" r="13" fill="#B3261E"/>
    <text x="50" y="18.5" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="700" fill="#FFFFFF">${label}</text>
  </svg>`;
  link.href = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

export function useOnlineStatus(): boolean {
  const [online, setOnline] = useState<boolean>(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);
  return online;
}

export function useTabVisible(): boolean {
  const [visible, setVisible] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.visibilityState !== 'hidden' : true
  );
  useEffect(() => {
    const onChange = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  return visible;
}

/**
 * Returns adaptive polling interval per mobile-first battery & quota budget:
 * - 8,000 ms when tab is visible and online
 * - 60,000 ms when tab is hidden and online
 * - false (paused) when offline
 */
export function useAdaptivePollInterval(): number | false {
  const online = useOnlineStatus();
  const visible = useTabVisible();
  if (!online) return false;
  return visible ? 8000 : 60000;
}
