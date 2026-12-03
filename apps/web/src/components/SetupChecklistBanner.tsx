import { useQuery } from '@tanstack/react-query';
import { CheckCircle2, Circle, ArrowRight } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Api } from '../lib/api';
import { Button } from './ui';

/**
 * Setup Checklist banner shown at the top of Inbox until every setup step is complete.
 * Uses plain everyday language (never "webhook", "payload", or "token").
 */
export function SetupChecklistBanner() {
  const navigate = useNavigate();
  const { data } = useQuery({
    queryKey: ['setup-status'],
    queryFn: () => Api.getSetupStatus(),
    staleTime: 30_000
  });

  if (!data) return null;

  const anyChannelConnected =
    data.channels.whatsapp.connected ||
    data.channels.instagram.connected ||
    data.channels.messenger.connected;
  const anyChannelVerified =
    data.channels.whatsapp.validToken ||
    data.channels.instagram.validToken ||
    data.channels.messenger.validToken;

  const steps = [
    {
      id: 'owner',
      label: 'Workspace created',
      done: data.ownerCreated,
      actionLabel: null,
      to: null
    },
    {
      id: 'meta',
      label: 'Meta app details saved',
      done: data.metaAppSaved,
      actionLabel: 'Add Meta app',
      to: '/channels/connect?step=app'
    },
    {
      id: 'channel',
      label: 'At least one messaging channel connected',
      done: anyChannelConnected && anyChannelVerified,
      actionLabel: anyChannelConnected ? 'Check channels' : 'Connect channel',
      to: anyChannelConnected ? '/channels' : '/channels/connect'
    },
    {
      id: 'received',
      label: 'First customer message received',
      done: data.webhookEverReceived,
      actionLabel: 'Check status',
      to: '/channels'
    },
    {
      id: 'automation',
      label: 'Automatic replies configured',
      done: data.automation.mode !== 'off',
      actionLabel: 'Choose reply mode',
      to: '/settings'
    }
  ];

  const completedCount = steps.filter((s) => s.done).length;
  if (completedCount === steps.length) {
    return null; // Disappears automatically when setup is done
  }

  const nextStep = steps.find((s) => !s.done && s.to);

  return (
    <section
      aria-label="Workspace setup checklist"
      className="bg-evergreen-surface border border-evergreen-border rounded-card p-4 mb-4 shadow-mist-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div>
          <h2 className="text-sm font-bold text-evergreen-text">
            Finish setting up your inbox ({completedCount} of {steps.length} ready)
          </h2>
          <p className="text-xs text-evergreen-text-muted">
            Complete each step below so customer messages start arriving automatically.
          </p>
        </div>
        {nextStep && nextStep.to && nextStep.actionLabel && (
          <Button size="sm" onClick={() => navigate(nextStep.to!)}>
            {nextStep.actionLabel}
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
          </Button>
        )}
      </div>

      <ul className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
        {steps.map((step) => (
          <li
            key={step.id}
            className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-xs font-medium ${
              step.done
                ? 'bg-evergreen-card border-evergreen-border text-evergreen-text'
                : 'bg-evergreen-card/70 border-evergreen-border/70 text-evergreen-text-muted'
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              {step.done ? (
                <CheckCircle2 className="w-4 h-4 text-evergreen-success shrink-0" aria-hidden="true" />
              ) : (
                <Circle className="w-4 h-4 text-evergreen-text-muted shrink-0" aria-hidden="true" />
              )}
              <span className="truncate">{step.label}</span>
            </span>
            {!step.done && step.to && step.actionLabel && (
              <button
                type="button"
                onClick={() => navigate(step.to!)}
                className="text-evergreen-primary dark:text-evergreen-mint font-semibold hover:underline shrink-0"
              >
                {step.actionLabel}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
