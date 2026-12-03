import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  Bot,
  Check,
  CheckCheck,
  Clock,
  FileText,
  RotateCcw,
  Send,
  UserCheck
} from 'lucide-react';
import { Api, ApiError, type ChatMessage, type ConversationItem } from '../lib/api';
import { useAdaptivePollInterval } from '../lib/notifications';
import { useToast } from '../components/Toast';
import { ChannelIcon, channelLabel } from '../components/ChannelIcon';
import { Badge, Button, Dialog, EmptyState, SkeletonRows } from '../components/ui';

const QUICK_SNIPPETS = [
  'Hello! How can we help you today?',
  'Thank you — a team member is checking this for you now.',
  'നമസ്കാരം! ഉടൻ തന്നെ സഹായിക്കാം.'
];

function formatBubbleTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function getCareWindowSummary(expiresAt: string | null): { open: boolean; text: string } {
  if (!expiresAt) {
    return { open: true, text: 'Care window open' };
  }
  const diffMs = Date.parse(expiresAt) - Date.now();
  if (isNaN(diffMs) || diffMs <= 0) {
    return {
      open: false,
      text: '24-hour window closed. Only approved templates (WhatsApp) or Human Agent replies (if enabled) can be sent.'
    };
  }
  const hoursLeft = Math.max(1, Math.ceil(diffMs / 3_600_000));
  return { open: true, text: `Care window open • ${hoursLeft}h left` };
}

export function ConversationView({
  conversation,
  onBack
}: {
  conversation: ConversationItem;
  onBack?: () => void;
}) {
  const queryClient = useQueryClient();
  const { showToast } = useToast();
  const pollMs = useAdaptivePollInterval();

  const [draft, setDraft] = useState('');
  const [olderMessages, setOlderMessages] = useState<ChatMessage[]>([]);
  const [beforeCursor, setBeforeCursor] = useState<string | null>(null);
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [showNewPill, setShowNewPill] = useState(false);

  const [templateOpen, setTemplateOpen] = useState(false);
  const [selectedTemplate, setSelectedTemplate] = useState('');
  const [templateParam, setTemplateParam] = useState('');

  const scrollBoxRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const prevMsgCountRef = useRef<number>(0);

  // Reset thread local pagination state when switching conversations
  useEffect(() => {
    setOlderMessages([]);
    setBeforeCursor(null);
    setHasOlder(false);
    setShowNewPill(false);
    prevMsgCountRef.current = 0;
  }, [conversation.id]);

  // Mark conversation as read when opened
  useEffect(() => {
    if (conversation.unread_count > 0) {
      void Api.markRead(conversation.id)
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['conversations'] });
          void queryClient.invalidateQueries({ queryKey: ['conversations-counts'] });
        })
        .catch(() => undefined);
    }
  }, [conversation.id, conversation.unread_count, queryClient]);

  const { data: msgData, isLoading } = useQuery({
    queryKey: ['messages', conversation.id],
    queryFn: () => Api.listMessages(conversation.id, { limit: 40 }),
    refetchInterval: pollMs
  });

  useEffect(() => {
    if (msgData && olderMessages.length === 0) {
      setHasOlder(msgData.hasMore);
      setBeforeCursor(msgData.nextBefore);
    }
  }, [msgData, olderMessages.length]);

  const allMessages = useMemo(() => {
    const latest = msgData?.messages || [];
    const seen = new Set(olderMessages.map((m) => m.id));
    return [...olderMessages, ...latest.filter((m) => !seen.has(m.id))];
  }, [olderMessages, msgData]);

  // Auto-scroll on initial open or when near bottom; show pill if scrolled up
  useEffect(() => {
    const el = scrollBoxRef.current;
    if (!el || allMessages.length === 0) return;

    const prevCount = prevMsgCountRef.current;
    prevMsgCountRef.current = allMessages.length;

    if (prevCount === 0) {
      el.scrollTop = el.scrollHeight;
      return;
    }

    if (allMessages.length > prevCount) {
      const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distanceFromBottom < 120) {
        el.scrollTop = el.scrollHeight;
        setShowNewPill(false);
      } else {
        setShowNewPill(true);
      }
    }
  }, [allMessages.length]);

  // Auto-grow textarea height
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`;
  }, [draft]);

  const loadOlder = async () => {
    if (!beforeCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await Api.listMessages(conversation.id, { before: beforeCursor, limit: 40 });
      setOlderMessages((prev) => [...page.messages, ...prev]);
      setHasOlder(page.hasMore);
      setBeforeCursor(page.nextBefore);
    } catch (err) {
      showToast('error', err instanceof ApiError ? err.message : 'Could not load earlier messages.');
    } finally {
      setLoadingOlder(false);
    }
  };

  const sendMutation = useMutation({
    mutationFn: (vars: { text: string; clientRequestId: string }) =>
      Api.sendMessage(conversation.id, { text: vars.text, client_request_id: vars.clientRequestId }),
    onSuccess: (res) => {
      setDraft('');
      if (res.message.delivery_status === 'failed' && res.message.error_message) {
        showToast('error', res.message.error_message);
      }
      void queryClient.invalidateQueries({ queryKey: ['messages', conversation.id] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations-counts'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not send your reply.');
    }
  });

  const handoverMutation = useMutation({
    mutationFn: (action: 'assign' | 'resolve') =>
      action === 'assign' ? Api.assignHandover(conversation.id) : Api.resolveHandover(conversation.id),
    onSuccess: (res) => {
      showToast(
        'success',
        res.state === 'human_assigned'
          ? 'You took over this chat. Automatic replies are paused.'
          : 'Handed back to automatic replies.'
      );
      void queryClient.invalidateQueries({ queryKey: ['messages', conversation.id] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
      void queryClient.invalidateQueries({ queryKey: ['conversations-counts'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not update chat owner.');
    }
  });

  // Channels query only when template picker opens on WhatsApp
  const { data: channelsData } = useQuery({
    queryKey: ['channels-for-template'],
    queryFn: () => Api.listChannels({ limit: 50 }),
    enabled: templateOpen && conversation.channel_type === 'whatsapp'
  });

  const matchingChannelId = useMemo(() => {
    const list = channelsData?.channels || [];
    const found = list.find(
      (c) => c.channel_type === 'whatsapp' && c.name === conversation.account_name
    ) || list.find((c) => c.channel_type === 'whatsapp');
    return found?.id || null;
  }, [channelsData, conversation.account_name]);

  const {
    data: templatesData,
    isLoading: templatesLoading,
    error: templatesError
  } = useQuery({
    queryKey: ['whatsapp-templates', matchingChannelId],
    queryFn: () => Api.listTemplates(matchingChannelId!),
    enabled: Boolean(templateOpen && matchingChannelId)
  });

  const sendTemplateMutation = useMutation({
    mutationFn: () => {
      const tpl = (templatesData?.templates || []).find((t) => t.name === selectedTemplate);
      return Api.sendTemplate(conversation.id, {
        template_name: selectedTemplate,
        language_code: tpl?.language || 'en_US',
        params: templateParam.trim() ? [templateParam.trim()] : undefined,
        client_request_id: crypto.randomUUID()
      });
    },
    onSuccess: (res) => {
      setTemplateOpen(false);
      setTemplateParam('');
      if (res.message.delivery_status === 'failed' && res.message.error_message) {
        showToast('error', res.message.error_message);
      } else {
        showToast('success', 'Template message sent.');
      }
      void queryClient.invalidateQueries({ queryKey: ['messages', conversation.id] });
      void queryClient.invalidateQueries({ queryKey: ['conversations'] });
    },
    onError: (err) => {
      showToast('error', err instanceof ApiError ? err.message : 'Could not send template message.');
    }
  });

  const handleSend = (textOverride?: string) => {
    const textToSend = (textOverride ?? draft).trim();
    if (!textToSend || sendMutation.isPending) return;
    sendMutation.mutate({ text: textToSend, clientRequestId: crypto.randomUUID() });
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends on desktop (>= 768px) only; mobile relies on the Send button
    if (e.key === 'Enter' && !e.shiftKey && window.innerWidth >= 768) {
      e.preventDefault();
      handleSend();
    }
  };

  const handoverState = msgData?.handover_state || conversation.handover_state;
  const careWindow = getCareWindowSummary(msgData?.care_window_expires_at ?? conversation.care_window_expires_at);

  return (
    <div className="flex flex-col h-[100dvh] md:h-full bg-evergreen-bg md:bg-evergreen-card md:border md:border-evergreen-border md:rounded-card overflow-hidden">
      {/* Header */}
      <header className="shrink-0 flex items-center justify-between gap-2 px-3 sm:px-4 py-2.5 bg-evergreen-card border-b border-evergreen-border">
        <div className="flex items-center gap-2 min-w-0">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to conversations"
              className="md:hidden min-w-[44px] min-h-[44px] -ml-1 inline-flex items-center justify-center rounded-card text-evergreen-text hover:bg-evergreen-surface"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h2 className="font-bold text-base truncate">
                {conversation.display_name || conversation.phone_number_masked || 'Customer'}
              </h2>
              <Badge variant="neutral">
                <ChannelIcon channel={conversation.channel_type} className="w-3.5 h-3.5" />
                <span>{channelLabel(conversation.channel_type)}</span>
              </Badge>
            </div>
            <p className="text-xs text-evergreen-text-muted truncate">
              {conversation.phone_number_masked || conversation.account_name}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {handoverState !== 'human_assigned' ? (
            <Button
              size="sm"
              variant="secondary"
              loading={handoverMutation.isPending}
              onClick={() => handoverMutation.mutate('assign')}
            >
              <UserCheck className="w-4 h-4" aria-hidden="true" />
              <span>
                Take over<span className="hidden xl:inline"> from bot</span>
              </span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="soft"
              loading={handoverMutation.isPending}
              onClick={() => handoverMutation.mutate('resolve')}
            >
              <Bot className="w-4 h-4" aria-hidden="true" />
              <span>
                Hand back<span className="hidden xl:inline"> to bot</span>
              </span>
            </Button>
          )}
        </div>
      </header>

      {/* Message Thread */}
      <div className="relative flex-1 min-h-0">
        <div
          ref={scrollBoxRef}
          tabIndex={0}
          role="region"
          aria-label="Conversation messages"
          onScroll={() => {
            const el = scrollBoxRef.current;
            if (!el) return;
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 80) {
              setShowNewPill(false);
            }
          }}
          className="h-full overflow-y-auto px-3 sm:px-5 py-4 space-y-3"
        >
          {hasOlder && (
            <div className="flex justify-center pb-2">
              <Button size="sm" variant="soft" loading={loadingOlder} onClick={() => void loadOlder()}>
                Load older messages
              </Button>
            </div>
          )}

          {isLoading ? (
            <SkeletonRows count={5} />
          ) : allMessages.length === 0 ? (
            <EmptyState
              title="No messages yet"
              description="Send a message below to reply to this customer."
            />
          ) : (
            allMessages.map((msg) => {
              const isOutbound = msg.direction === 'outbound';
              return (
                <div
                  key={msg.id}
                  className={`flex flex-col ${isOutbound ? 'items-end' : 'items-start'}`}
                >
                  <div
                    className={`max-w-[85%] sm:max-w-[75%] px-3.5 py-2.5 rounded-bubble border shadow-mist-sm ${
                      isOutbound
                        ? 'bg-evergreen-mint-light text-evergreen-text border-evergreen-border rounded-br-sm'
                        : 'bg-evergreen-card text-evergreen-text border-evergreen-border rounded-bl-sm'
                    }`}
                  >
                    <p className="text-sm sm:text-[15px] whitespace-pre-wrap chat-bubble-text">
                      {msg.body || ''}
                    </p>

                    <div className="mt-1 flex items-center justify-end gap-1.5 text-[11px] text-evergreen-text-muted">
                      {msg.sender_type === 'bot' && <span>Auto-reply</span>}
                      {msg.is_simulated === 1 && <span>• Test mode</span>}
                      <span>{formatBubbleTime(msg.created_at)}</span>

                      {isOutbound && msg.delivery_status === 'sent' && (
                        <Check className="w-3.5 h-3.5" aria-label="Sent" />
                      )}
                      {isOutbound && msg.delivery_status === 'delivered' && (
                        <CheckCheck className="w-3.5 h-3.5" aria-label="Delivered" />
                      )}
                      {isOutbound && msg.delivery_status === 'read' && (
                        <CheckCheck
                          className="w-3.5 h-3.5 text-evergreen-primary dark:text-evergreen-mint"
                          aria-label="Read"
                        />
                      )}
                      {isOutbound && msg.delivery_status === 'failed' && (
                        <span className="inline-flex items-center gap-1 text-evergreen-danger font-semibold">
                          <AlertCircle className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Failed</span>
                        </span>
                      )}
                    </div>

                    {msg.delivery_status === 'failed' && (
                      <div className="mt-2 pt-2 border-t border-evergreen-danger/25 flex items-center justify-between gap-2 text-xs text-evergreen-danger">
                        <span>{msg.error_message || 'Message could not be delivered.'}</span>
                        {msg.body && (
                          <button
                            type="button"
                            onClick={() => handleSend(msg.body!)}
                            className="inline-flex items-center gap-1 font-semibold underline shrink-0"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            Retry
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Floating New Messages Pill (never forces scroll jump) */}
        {showNewPill && (
          <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10" aria-live="polite">
            <button
              type="button"
              onClick={() => {
                const el = scrollBoxRef.current;
                if (el) el.scrollTop = el.scrollHeight;
                setShowNewPill(false);
              }}
              className="min-h-[38px] px-3.5 py-1.5 rounded-badge bg-evergreen-primary text-white text-xs font-semibold shadow-mist-md inline-flex items-center gap-1.5"
            >
              <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
              New messages
            </button>
          </div>
        )}
      </div>

      {/* Care Window Banner + Quick Snippets + Sticky Reply Composer */}
      <div
        className="shrink-0 bg-evergreen-card border-t border-evergreen-border px-3 sm:px-4 pt-2.5 pb-2.5 space-y-2"
        style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom, 0px))' }}
      >
        {/* 24-hour Customer Care Window Indicator */}
        <div
          className={`flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded-lg text-xs font-medium ${
            careWindow.open
              ? 'bg-evergreen-success-bg text-evergreen-success'
              : 'bg-evergreen-urgent-bg text-evergreen-urgent-text border border-evergreen-urgent-border'
          }`}
        >
          <span className="flex items-center gap-1.5">
            <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            <span>{careWindow.text}</span>
          </span>
          {!careWindow.open && conversation.channel_type === 'whatsapp' && (
            <button
              type="button"
              onClick={() => setTemplateOpen(true)}
              className="inline-flex items-center gap-1 font-bold underline"
            >
              <FileText className="w-3.5 h-3.5" aria-hidden="true" />
              Choose approved template
            </button>
          )}
        </div>

        {/* Quick-reply snippets */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {QUICK_SNIPPETS.map((snippet) => (
            <button
              key={snippet}
              type="button"
              onClick={() => setDraft(snippet)}
              className="min-h-[44px] shrink-0 px-3 py-2 rounded-badge bg-evergreen-surface border border-evergreen-border text-xs text-evergreen-text hover:bg-evergreen-mint-light"
            >
              {snippet}
            </button>
          ))}
        </div>

        {/* Composer */}
        <div className="flex items-end gap-2">
          <label htmlFor="reply-composer" className="sr-only">
            Reply to customer
          </label>
          <textarea
            id="reply-composer"
            ref={textareaRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Write a reply…"
            className="flex-1 min-h-[44px] max-h-[140px] px-3.5 py-2.5 rounded-card bg-evergreen-bg border-[1.5px] border-evergreen-border text-sm text-evergreen-text resize-none chat-bubble-text placeholder:text-evergreen-text-muted/70"
          />
          {conversation.channel_type === 'whatsapp' && (
            <Button
              variant="soft"
              onClick={() => setTemplateOpen(true)}
              aria-label="Send approved template"
              title="Send approved WhatsApp template"
              className="px-3"
            >
              <FileText className="w-4 h-4" aria-hidden="true" />
            </Button>
          )}
          <Button
            onClick={() => handleSend()}
            disabled={!draft.trim() || sendMutation.isPending}
            loading={sendMutation.isPending}
            aria-label="Send reply"
          >
            <Send className="w-4 h-4" aria-hidden="true" />
            <span className="hidden sm:inline">Send</span>
          </Button>
        </div>
      </div>

      {/* Approved WhatsApp Template Picker Dialog */}
      <Dialog
        open={templateOpen}
        onClose={() => setTemplateOpen(false)}
        title="Send approved WhatsApp template"
      >
        <div className="space-y-4">
          <p className="text-sm text-evergreen-text-muted">
            Approved templates can be sent even after the 24-hour customer care window has closed.
          </p>

          {templatesLoading ? (
            <SkeletonRows count={3} />
          ) : templatesError ? (
            <div className="p-3 rounded-card bg-evergreen-danger-bg text-evergreen-danger text-sm">
              {templatesError instanceof ApiError
                ? templatesError.message
                : 'Could not load approved templates.'}
            </div>
          ) : (templatesData?.templates || []).length === 0 ? (
            <div className="p-4 rounded-card bg-evergreen-surface text-sm text-evergreen-text-muted">
              {templatesData?.message ||
                'No approved templates found yet. Add and approve a template in Meta Business Manager first.'}
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="tpl-select" className="block text-sm font-semibold mb-1.5">
                  Choose a template
                </label>
                <select
                  id="tpl-select"
                  value={selectedTemplate}
                  onChange={(e) => setSelectedTemplate(e.target.value)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-sm"
                >
                  <option value="">Select an approved template…</option>
                  {(templatesData?.templates || []).map((t) => (
                    <option key={t.id} value={t.name}>
                      {t.name} ({t.language})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="tpl-param" className="block text-sm font-semibold mb-1.5">
                  Message detail <span className="text-evergreen-text-muted font-normal">(optional)</span>
                </label>
                <input
                  id="tpl-param"
                  type="text"
                  value={templateParam}
                  onChange={(e) => setTemplateParam(e.target.value)}
                  placeholder="e.g. Tomorrow at 4:00 PM"
                  className="w-full min-h-[44px] px-3 py-2 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-sm"
                />
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="ghost" onClick={() => setTemplateOpen(false)}>
                  Cancel
                </Button>
                <Button
                  disabled={!selectedTemplate}
                  loading={sendTemplateMutation.isPending}
                  onClick={() => sendTemplateMutation.mutate()}
                >
                  Send template
                </Button>
              </div>
            </>
          )}
        </div>
      </Dialog>
    </div>
  );
}
