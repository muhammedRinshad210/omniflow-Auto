import { Component, type ButtonHTMLAttributes, type ReactNode, useEffect, useRef } from 'react';
import { AlertTriangle, X } from 'lucide-react';

/* =============================== Button =============================== */

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'soft' | 'danger' | 'ghost';
  size?: 'md' | 'sm';
  loading?: boolean;
}

const BTN_VARIANTS = {
  primary:
    'bg-evergreen-primary text-white hover:bg-evergreen-primary-hover shadow-mist-sm',
  secondary:
    'bg-transparent border-[1.5px] border-evergreen-primary text-evergreen-primary dark:text-evergreen-mint dark:border-evergreen-mint hover:bg-evergreen-mint-light',
  soft:
    'bg-evergreen-surface text-evergreen-text hover:bg-evergreen-mint-light border border-evergreen-border',
  danger:
    'bg-evergreen-danger-bg text-evergreen-danger border border-evergreen-danger/40 hover:opacity-90',
  ghost:
    'bg-transparent text-evergreen-text-muted hover:bg-evergreen-surface hover:text-evergreen-text'
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled,
  className = '',
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  const sizeCls = size === 'sm' ? 'min-h-[44px] px-3 py-2 text-sm rounded-[10px]' : 'min-h-[44px] px-4 py-2.5 text-sm rounded-card';
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={`inline-flex items-center justify-center gap-2 font-semibold transition-colors duration-150 whitespace-nowrap disabled:opacity-55 disabled:cursor-not-allowed ${sizeCls} ${BTN_VARIANTS[variant]} ${className}`}
      {...rest}
    >
      {loading && (
        <span
          className="inline-block w-4 h-4 border-2 border-current border-t-transparent rounded-full animate-spin"
          aria-hidden="true"
        />
      )}
      {children}
    </button>
  );
}

/* =============================== Badge ================================ */

export function Badge({
  variant = 'neutral',
  className = '',
  children
}: {
  variant?: 'primary' | 'neutral' | 'success' | 'urgent' | 'danger' | 'gold';
  className?: string;
  children: ReactNode;
}) {
  const styles = {
    primary: 'bg-evergreen-mint-light text-evergreen-text border border-evergreen-border',
    neutral: 'bg-evergreen-surface text-evergreen-text-muted border border-evergreen-border',
    success: 'bg-evergreen-success-bg text-evergreen-success border border-evergreen-success/30',
    urgent: 'bg-evergreen-urgent-bg text-evergreen-urgent-text border border-evergreen-urgent-border',
    danger: 'bg-evergreen-danger-bg text-evergreen-danger border border-evergreen-danger/30',
    gold: 'bg-evergreen-surface text-evergreen-text border border-evergreen-gold'
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-badge text-xs font-semibold leading-5 whitespace-nowrap ${styles[variant]} ${className}`}
    >
      {children}
    </span>
  );
}

/* =============================== Switch =============================== */

export function Switch({
  checked,
  onChange,
  label,
  id,
  disabled = false
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  id?: string;
  disabled?: boolean;
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex items-center min-h-[44px] min-w-[44px] justify-center cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed`}
    >
      <span
        className={`w-11 h-6 rounded-full transition-colors duration-150 flex items-center px-0.5 ${
          checked ? 'bg-evergreen-primary' : 'bg-evergreen-border'
        }`}
      >
        <span
          className={`w-5 h-5 rounded-full bg-white shadow transition-transform duration-150 ${
            checked ? 'translate-x-5' : 'translate-x-0'
          }`}
        />
      </span>
    </button>
  );
}

/* =========================== Focus-Trapped Dialog ====================== */

export function Dialog({
  open,
  onClose,
  title,
  children,
  maxWidth = 'max-w-lg'
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  maxWidth?: string;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    previousFocusRef.current = document.activeElement as HTMLElement | null;

    const panel = panelRef.current;
    const focusables = panel?.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    focusables?.[0]?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === 'Tab' && panel) {
        const list = Array.from(
          panel.querySelectorAll<HTMLElement>(
            'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
          )
        );
        if (list.length === 0) return;
        const first = list[0];
        const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      previousFocusRef.current?.focus();
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/45 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="dialog-title"
        className={`w-full ${maxWidth} bg-evergreen-card text-evergreen-text border border-evergreen-border rounded-t-2xl sm:rounded-card shadow-mist-md max-h-[90dvh] flex flex-col`}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-evergreen-border">
          <h2 id="dialog-title" className="text-lg font-bold">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="min-w-[44px] min-h-[44px] -mr-2 inline-flex items-center justify-center rounded-card text-evergreen-text-muted hover:bg-evergreen-surface hover:text-evergreen-text"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

/* =========================== Skeleton & Empty ========================= */

export function SkeletonRows({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading">
      {Array.from({ length: count }).map((_, i) => (
        <div
          key={i}
          className="h-16 rounded-card bg-evergreen-surface/80 animate-pulse border border-evergreen-border/50"
        />
      ))}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action
}: {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="bg-evergreen-card border border-evergreen-border rounded-card p-8 text-center flex flex-col items-center gap-3 shadow-mist-sm">
      {icon && (
        <div className="w-12 h-12 rounded-full bg-evergreen-surface text-evergreen-primary dark:text-evergreen-mint flex items-center justify-center">
          {icon}
        </div>
      )}
      <h3 className="text-base font-bold text-evergreen-text">{title}</h3>
      <p className="text-sm text-evergreen-text-muted max-w-md">{description}</p>
      {action && <div className="mt-1">{action}</div>}
    </div>
  );
}

/* ============================ Error Boundary ========================== */

interface ErrorBoundaryState {
  hasError: boolean;
}

export class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-[100dvh] bg-evergreen-bg text-evergreen-text flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-evergreen-card border border-evergreen-border rounded-card p-6 text-center shadow-mist-md space-y-3">
            <div className="w-12 h-12 mx-auto rounded-full bg-evergreen-urgent-bg text-evergreen-urgent-text flex items-center justify-center">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h1 className="text-xl font-bold">Something paused unexpectedly</h1>
            <p className="text-sm text-evergreen-text-muted">
              Don&apos;t worry — your messages are safe. Reload the page to continue.
            </p>
            <Button onClick={() => window.location.reload()}>Reload page</Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
