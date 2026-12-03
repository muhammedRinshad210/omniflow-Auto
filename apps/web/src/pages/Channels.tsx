import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Link2, RefreshCw, Unplug } from 'lucide-react';
import { Api, ApiError, type ChannelConnection, type ChannelType } from '../lib/api';
import { useAuth } from '../lib/auth';
import { ChannelIcon, channelLabel } from '../components/ChannelIcon';
import { Badge, Button, SkeletonRows } from '../components/ui';
import { useToast } from '../components/Toast';

const ALL_CHANNELS: Array<{ type: ChannelType; summary: string }> = [
  {
    type: 'whatsapp',
    summary: 'Receive and reply to customer messages from your WhatsApp Business number.'
  },
  {
    type: 'instagram',
    summary: 'Reply to direct messages sent to your business Instagram profile.'
  },
  {
    type: 'messenger',
    summary: 'Handle customer messages sent to your business Facebook Page.'
  }
];

function formatDateTime(iso: string | null): string {
  if (!iso) return 'No messages received yet';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Recently';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function getStatusMeta(conn: ChannelConnection | undefined): {
  label: 'Connected' | 'Needs attention' | 'Not connected';
  variant: 'success' | 'urgent' | 'neutral';
} {
  if (!conn) return { label: 'Not connected', variant: 'neutral' };
  if (conn.status === 'active' && !conn.last_error_plain) {
    return { label: 'Connected', variant: 'success' };
  }
  if (conn.status === 'expired' || conn.last_error_plain) {
    return { label: 'Needs attention', variant: 'urgent' };
  }
  return { label: 'Not connected', variant: 'neutral' };
}

export default function ChannelsPage() {
  const { user } = useAuth();
  const isOwner = user?.role === 'owner';
  const { showToast } = useToast();
  const queryClient = useQueryClient();
  const [testingId, setTestingId] = useState<string | null>(null);

  const channelsQuery = useQuery({
    queryKey: ['channels'],
    queryFn: () => Api.listChannels({ limit: 50, offset: 0 })
  });

  const testMutation = useMutation({
    mutationFn: async (channelId: string) => {
      setTestingId(channelId);
      return Api.testChannel(channelId);
    },
    onSuccess: (res) => {
      queryClient.invalidateQueries({ queryKey: ['channels'] });
      queryClient.invalidateQueries({ queryKey: ['setup-status'] });
      if (res.status === 'active') {
        showToast('success', 'Connection check passed. Everything looks healthy.');
      } else {
        showToast('error', res.last_error_plain || 'This channel needs attention.');
      }
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not run connection test.');
    },
    onSettled: () => setTestingId(null)
  });

  const connections = channelsQuery.data?.channels || [];

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-5 max-w-5xl mx-auto space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-evergreen-text">Channels</h1>
          <p className="text-sm text-evergreen-text-muted mt-1">
            See which messaging accounts are linked to your inbox and check that they are healthy.
          </p>
        </div>
        {isOwner && (
          <Link to="/channels/connect">
            <Button>
              <Link2 className="w-4 h-4" />
              Connect or manage setup
            </Button>
          </Link>
        )}
      </div>

      {channelsQuery.isLoading && <SkeletonRows count={3} />}

      {!channelsQuery.isLoading && (
        <div className="grid grid-cols-1 gap-4">
          {ALL_CHANNELS.map(({ type, summary }) => {
            const matched = connections.filter((c) => c.channel_type === type);
            const primary = matched[0];
            const status = getStatusMeta(primary);

            return (
              <section
                key={type}
                className="bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="flex items-start gap-3.5 min-w-0">
                    <div className="w-11 h-11 rounded-card bg-evergreen-surface border border-evergreen-border flex items-center justify-center shrink-0">
                      <ChannelIcon channel={type} className="w-6 h-6" />
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-lg font-bold text-evergreen-text">
                          {channelLabel(type)}
                        </h2>
                        <Badge variant={status.variant}>
                          {status.label === 'Connected' && <CheckCircle2 className="w-3.5 h-3.5" />}
                          {status.label === 'Needs attention' && (
                            <AlertCircle className="w-3.5 h-3.5" />
                          )}
                          {status.label === 'Not connected' && <Unplug className="w-3.5 h-3.5" />}
                          {status.label}
                        </Badge>
                      </div>
                      <p className="text-sm text-evergreen-text-muted mt-1">{summary}</p>
                    </div>
                  </div>

                  {isOwner && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {primary && (
                        <Button
                          variant="soft"
                          size="sm"
                          loading={testingId === primary.id}
                          onClick={() => testMutation.mutate(primary.id)}
                        >
                          <RefreshCw className="w-4 h-4" />
                          Test connection
                        </Button>
                      )}
                      <Link to={`/channels/connect?channel=${type}`}>
                        <Button variant={primary ? 'secondary' : 'primary'} size="sm">
                          {primary ? 'Reconnect' : 'Connect'}
                        </Button>
                      </Link>
                    </div>
                  )}
                </div>

                {matched.length > 0 && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-evergreen-border">
                    {matched.map((conn) => (
                      <div
                        key={conn.id}
                        className="rounded-card bg-evergreen-surface border border-evergreen-border p-3.5 space-y-1.5 text-sm"
                      >
                        <div className="font-bold text-evergreen-text truncate">
                          {conn.display_name || conn.name}
                        </div>
                        {conn.display_phone_number && (
                          <div className="text-xs text-evergreen-text-muted">
                            Number: {conn.display_phone_number}
                          </div>
                        )}
                        <div className="text-xs text-evergreen-text-muted">
                          Last message received: {formatDateTime(conn.webhook_last_received_at)}
                        </div>
                        {conn.last_error_plain && (
                          <div className="text-xs font-medium text-evergreen-danger bg-evergreen-danger-bg rounded-[8px] px-2.5 py-1.5 mt-1">
                            {conn.last_error_plain}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}

      {!isOwner && (
        <p className="text-xs text-evergreen-text-muted">
          Ask your workspace owner if a channel needs to be connected or updated.
        </p>
      )}
    </div>
  );
}
