import { useEffect, useMemo, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Inbox as InboxIcon, Search } from 'lucide-react';
import { Api, type ChannelType, type ConversationItem } from '../lib/api';
import { useAdaptivePollInterval } from '../lib/notifications';
import { SetupChecklistBanner } from '../components/SetupChecklistBanner';
import { ChannelIcon, channelLabel } from '../components/ChannelIcon';
import { Badge, Button, EmptyState, SkeletonRows } from '../components/ui';
import { ConversationView } from './ConversationView';

function formatRelativeTime(iso: string): string {
  const diffMin = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
  if (isNaN(diffMin) || diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m`;
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export default function Inbox() {
  const { conversationId } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const pollMs = useAdaptivePollInterval();

  const initialFilter = searchParams.get('filter') === 'needs_human' ? 'needs_human' : 'all';
  const [filter, setFilter] = useState<'all' | 'needs_human'>(initialFilter);
  const [channel, setChannel] = useState<ChannelType | ''>('');
  const [search, setSearch] = useState('');

  useEffect(() => {
    const paramFilter = searchParams.get('filter');
    if (paramFilter === 'needs_human') setFilter('needs_human');
  }, [searchParams]);

  const {
    data,
    isLoading,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage
  } = useInfiniteQuery({
    queryKey: ['conversations', filter, channel],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      Api.listConversations({
        filter,
        channel,
        cursor: pageParam,
        limit: 25
      }),
    getNextPageParam: (lastPage) => (lastPage.hasMore ? lastPage.nextCursor : undefined),
    refetchInterval: pollMs
  });

  const conversations = useMemo(() => {
    const all = data?.pages.flatMap((p) => p.conversations) || [];
    // Sort human_requested to the top as specified in DESIGN_SYSTEM.md §5
    const sorted = [...all].sort((a, b) => {
      const aUrgent = a.handover_state === 'human_requested' ? 1 : 0;
      const bUrgent = b.handover_state === 'human_requested' ? 1 : 0;
      if (aUrgent !== bUrgent) return bUrgent - aUrgent;
      return b.updated_at.localeCompare(a.updated_at);
    });
    if (!search.trim()) return sorted;
    const q = search.trim().toLowerCase();
    return sorted.filter(
      (c) =>
        (c.display_name || '').toLowerCase().includes(q) ||
        (c.phone_number_masked || '').toLowerCase().includes(q) ||
        (c.last_message_preview || '').toLowerCase().includes(q)
    );
  }, [data, search]);

  const needsHumanCount = data?.pages[0]?.counts?.needs_human ?? 0;

  const activeConversation: ConversationItem | null = useMemo(() => {
    if (conversationId) {
      return conversations.find((c) => c.id === conversationId) || null;
    }
    return conversations[0] || null;
  }, [conversationId, conversations]);

  const selectConversation = (id: string) => {
    navigate(`/inbox/${id}`);
  };

  // On mobile (< 768px), if :conversationId is selected, render full-screen thread
  const showMobileThread = Boolean(conversationId && activeConversation);

  return (
    <div className="max-w-7xl mx-auto px-3 sm:px-6 pt-3 sm:pt-4 md:pb-4 md:h-full md:flex md:flex-col">
      {!showMobileThread && <SetupChecklistBanner />}

      <div className="flex flex-col md:flex-row md:gap-4 items-stretch md:flex-1 md:min-h-0">
        {/* Conversation List Pane (hidden on mobile when viewing a thread) */}
        <section
          aria-label="Conversations list"
          className={`${
            showMobileThread ? 'hidden md:flex' : 'flex'
          } flex-col w-full md:w-[236px] lg:w-[340px] xl:w-[390px] shrink-0 md:h-full md:min-h-0`}
        >
          <div className="mb-3 space-y-2.5">
            {/* Primary Handover Filter Pills (DESIGN_SYSTEM.md §5) */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  setFilter('all');
                  setSearchParams({});
                }}
                className={`min-h-[44px] px-4 py-2 rounded-badge text-sm font-semibold border transition-colors ${filter === 'all'
                  ? 'bg-evergreen-primary text-white border-evergreen-primary'
                  : 'bg-evergreen-card text-evergreen-text border-evergreen-border hover:bg-evergreen-surface'
                  }`}
              >
                All chats
              </button>

              <button
                type="button"
                onClick={() => {
                  setFilter('needs_human');
                  setSearchParams({ filter: 'needs_human' });
                }}
                className={`min-h-[44px] px-4 py-2 rounded-badge text-sm font-semibold border transition-colors inline-flex items-center gap-2 ${filter === 'needs_human'
                  ? 'bg-evergreen-primary text-white border-evergreen-primary'
                  : 'bg-evergreen-card text-evergreen-text border-evergreen-border hover:bg-evergreen-surface'
                  }`}
              >
                <span>Needs human</span>
                <span className="px-2 py-0.5 rounded-badge text-xs font-bold bg-evergreen-urgent-bg text-evergreen-urgent-text border border-evergreen-urgent-border">
                  {needsHumanCount}
                </span>
              </button>
            </div>

            {/* Channel filter chips with icons */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              {(['', 'whatsapp', 'instagram', 'messenger'] as const).map((ch) => (
                <button
                  key={ch || 'all'}
                  type="button"
                  onClick={() => setChannel(ch)}
                  className={`min-h-[44px] shrink-0 px-3 py-2 rounded-badge text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors ${
                    channel === ch
                      ? 'bg-evergreen-mint-light text-evergreen-text border-evergreen-primary'
                      : 'bg-evergreen-card text-evergreen-text-muted border-evergreen-border hover:text-evergreen-text'
                  }`}
                >
                  <ChannelIcon channel={ch || 'all'} className="w-3.5 h-3.5" />
                  <span>{ch ? channelLabel(ch) : 'All channels'}</span>
                </button>
              ))}
            </div>

            {/* Search */}
            <div className="relative">
              <Search
                className="w-4 h-4 text-evergreen-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <label htmlFor="inbox-search" className="sr-only">
                Search conversations
              </label>
              <input
                id="inbox-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search conversations…"
                className="w-full min-h-[44px] pl-10 pr-3.5 py-2 rounded-card bg-evergreen-card border-[1.5px] border-evergreen-border text-sm text-evergreen-text placeholder:text-evergreen-text-muted/70"
              />
            </div>
          </div>

          {/* List */}
          <div className="flex-1 overflow-y-auto space-y-2 pb-4">
            {isLoading ? (
              <SkeletonRows count={5} />
            ) : conversations.length === 0 ? (
              <EmptyState
                icon={<InboxIcon className="w-6 h-6" />}
                title={filter === 'needs_human' ? 'No chats waiting for a person' : 'Your inbox is quiet'}
                description={
                  filter === 'needs_human'
                    ? 'When a customer asks for human help, their chat will appear here right away.'
                    : 'Customer messages from WhatsApp, Instagram, and Messenger will show up here.'
                }
              />
            ) : (
              <>
                {conversations.map((conv) => {
                  const isActive = activeConversation?.id === conv.id;
                  const needsHuman = conv.handover_state === 'human_requested';
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => selectConversation(conv.id)}
                      className={`w-full text-left p-3.5 rounded-card border transition-colors flex items-start gap-3 ${isActive
                        ? 'bg-evergreen-mint-light/60 border-evergreen-primary shadow-mist-sm'
                        : 'bg-evergreen-card border-evergreen-border hover:bg-evergreen-surface/60'
                        }`}
                    >
                      <div className="relative shrink-0 mt-0.5">
                        <div className="w-10 h-10 rounded-full bg-evergreen-surface border border-evergreen-border flex items-center justify-center font-bold text-sm text-evergreen-primary dark:text-evergreen-mint">
                          {(conv.display_name || conv.phone_number_masked || 'C').slice(0, 1).toUpperCase()}
                        </div>
                        <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-evergreen-card border border-evergreen-border flex items-center justify-center">
                          <ChannelIcon channel={conv.channel_type} className="w-3 h-3" />
                        </span>
                      </div>

                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-sm truncate flex items-center gap-1.5">
                            {needsHuman && (
                              <span
                                className="w-2.5 h-2.5 rounded-full bg-[#E08A3C] animate-pulse shrink-0"
                                title="Needs human help"
                              />
                            )}
                            <span className="truncate">
                              {conv.display_name || conv.phone_number_masked || 'Customer'}
                            </span>
                          </span>
                          <span className="text-xs text-evergreen-text-muted shrink-0">
                            {formatRelativeTime(conv.updated_at)}
                          </span>
                        </div>

                        <p className="text-xs text-evergreen-text-muted truncate mt-0.5 chat-bubble-text">
                          {conv.last_message_preview || 'New conversation'}
                        </p>

                        <div className="mt-1.5 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            {needsHuman && <Badge variant="urgent">Needs human</Badge>}
                            {conv.handover_state === 'human_assigned' && (
                              <Badge variant="primary">With staff</Badge>
                            )}
                          </div>
                          {conv.unread_count > 0 && (
                            <span
                              aria-label={`${conv.unread_count} unread messages`}
                              className="min-w-[20px] h-5 px-1.5 rounded-badge bg-evergreen-primary text-white text-[11px] font-bold inline-flex items-center justify-center"
                            >
                              {conv.unread_count}
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}

                {hasNextPage && (
                  <div className="pt-2 flex justify-center">
                    <Button
                      size="sm"
                      variant="soft"
                      loading={isFetchingNextPage}
                      onClick={() => void fetchNextPage()}
                    >
                      Load more chats
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        {/* Right / Full-Screen Conversation Pane */}
        <section
          aria-label="Active conversation"
          className={`${showMobileThread ? 'block fixed inset-0 z-40 bg-evergreen-bg' : 'hidden md:block flex-1 min-w-0 md:h-full'}`}
        >
          {activeConversation ? (
            <ConversationView
              conversation={activeConversation}
              onBack={() => navigate('/inbox')}
            />
          ) : (
            <div className="h-full flex items-center justify-center">
              <EmptyState
                icon={<InboxIcon className="w-6 h-6" />}
                title="Select a chat"
                description="Choose any conversation on the left to read messages and reply."
              />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
