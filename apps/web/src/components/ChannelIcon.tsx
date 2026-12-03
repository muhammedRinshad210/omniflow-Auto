import type { ChannelType } from '../lib/api';

export function BrandMark({ className = 'w-8 h-8' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <rect width="48" height="48" rx="13" fill="#145B50" />
      <path
        d="M24 10c-7.2 0-13 5.5-13 12.3 0 2.4.75 4.7 2.1 6.6L11.5 36l7.6-2.1c1.5.55 3.2.85 4.9.85 7.2 0 13-5.5 13-12.3S31.2 10 24 10z"
        fill="#D2EDE6"
      />
      <path d="M25.9 16.5 19 25.2h5l-1.3 6.6 7-8.8h-5l1.2-6.5z" fill="#145B50" />
    </svg>
  );
}

export function ChannelIcon({
  channel,
  className = 'w-4 h-4'
}: {
  channel: ChannelType | 'all';
  className?: string;
}) {
  if (channel === 'whatsapp') {
    return (
      <svg className={`${className} text-[#176B43] dark:text-[#6ED2BE]`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 3a9 9 0 0 0-7.79 13.5L3 21l4.66-1.21A9 9 0 1 0 12 3z"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path
          d="M9.6 8.8c-.2-.4-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.3.3-1 1-1 2.4s1 2.8 1.2 3c.1.2 2 3.2 4.9 4.3 2.4.9 2.9.8 3.4.7.5-.1 1.7-.7 1.9-1.4.2-.7.2-1.3.2-1.4-.1-.1-.3-.2-.6-.3l-1.8-.9c-.3-.1-.5-.2-.7.1-.2.3-.8.9-.9 1.1-.2.2-.3.2-.6.1-.3-.1-1.3-.5-2.4-1.5-.9-.8-1.5-1.8-1.7-2.1-.2-.3 0-.5.1-.6.1-.1.3-.3.4-.5.2-.2.2-.3.3-.5.1-.2 0-.4 0-.5z"
          fill="currentColor"
        />
      </svg>
    );
  }
  if (channel === 'instagram') {
    return (
      <svg className={`${className} text-[#B02A52] dark:text-[#F48FB1]`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="3.5" y="3.5" width="17" height="17" rx="5" stroke="currentColor" strokeWidth="1.9" />
        <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.9" />
        <circle cx="17.2" cy="6.8" r="1.15" fill="currentColor" />
      </svg>
    );
  }
  if (channel === 'messenger') {
    return (
      <svg className={`${className} text-[#1F5E85] dark:text-[#7CC4FA]`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path
          d="M12 3C6.9 3 3 6.75 3 11.4c0 2.65 1.32 5.01 3.42 6.57V21l3.11-1.71c.78.22 1.61.34 2.47.34 5.1 0 9-3.75 9-8.23C21 6.75 17.1 3 12 3z"
          stroke="currentColor"
          strokeWidth="1.9"
          strokeLinejoin="round"
        />
        <path d="M7.5 13.6 10.6 10.3l2.4 2.1 3.5-2.1-3.1 3.3-2.4-2.1-3.5 2.1z" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle cx="12" cy="12" r="8" stroke="currentColor" strokeWidth="1.8" />
      <path d="M4 12h16M12 4a11 11 0 0 1 0 16M12 4a11 11 0 0 0 0 16" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

export function channelLabel(channel: ChannelType | 'all'): string {
  if (channel === 'whatsapp') return 'WhatsApp';
  if (channel === 'instagram') return 'Instagram';
  if (channel === 'messenger') return 'Messenger';
  return 'All channels';
}
