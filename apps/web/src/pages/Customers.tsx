import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, MessageSquare, Search, Users } from 'lucide-react';
import { Api, type ChannelType, type CustomerItem } from '../lib/api';
import { ChannelIcon, channelLabel } from '../components/ChannelIcon';
import { Badge, Button, Dialog, EmptyState, SkeletonRows } from '../components/ui';

function formatRelative(iso: string | null): string {
  if (!iso) return 'No recent activity';
  const diffMs = Date.now() - new Date(iso).getTime();
  if (Number.isNaN(diffMs)) return 'Recently';
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}

export default function CustomersPage() {
  const navigate = useNavigate();
  const [searchText, setSearchText] = useState('');
  const [channelFilter, setChannelFilter] = useState<'' | ChannelType>('');
  const [selected, setSelected] = useState<CustomerItem | null>(null);

  const query = useInfiniteQuery({
    queryKey: ['customers', searchText.trim(), channelFilter],
    initialPageParam: 0,
    queryFn: ({ pageParam }) =>
      Api.listCustomers({
        q: searchText.trim() || undefined,
        channel: channelFilter || undefined,
        limit: 25,
        offset: pageParam
      }),
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.length * 25 : undefined
  });

  const customers = useMemo(
    () => query.data?.pages.flatMap((p) => p.customers) || [],
    [query.data]
  );

  async function openInInbox(customer: CustomerItem) {
    try {
      const page = await Api.listConversations({
        filter: 'all',
        channel: customer.channel_type,
        limit: 30
      });
      const match = page.conversations.find(
        (c) =>
          (customer.display_name && c.display_name === customer.display_name) ||
          (customer.phone_number_masked && c.phone_number_masked === customer.phone_number_masked)
      );
      if (match) {
        navigate(`/inbox/${encodeURIComponent(match.id)}`);
        return;
      }
    } catch {
      /* fallback to channel inbox */
    }
    navigate('/inbox');
  }

  return (
    <div className="h-full overflow-y-auto px-4 md:px-6 py-5 max-w-6xl mx-auto">
      <div className="mb-5">
        <h1 className="text-2xl font-bold text-evergreen-text">Customers</h1>
        <p className="text-sm text-evergreen-text-muted mt-1">
          Everyone who has contacted your business. Sensitive details stay masked for privacy.
        </p>
      </div>

      {/* Search + Channel Filter */}
      <div className="flex flex-col sm:flex-row gap-3 mb-5">
        <div className="relative flex-1 min-w-0">
          <Search
            className="w-4 h-4 text-evergreen-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search by customer name"
            aria-label="Search customers by name"
            className="w-full min-h-[44px] pl-10 pr-3.5 py-2 rounded-card border border-evergreen-border bg-evergreen-card text-sm text-evergreen-text placeholder:text-evergreen-text-muted focus:outline-none focus:border-evergreen-primary"
          />
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
          {(
            [
              { id: '', label: 'All' },
              { id: 'whatsapp', label: 'WhatsApp' },
              { id: 'instagram', label: 'Instagram' },
              { id: 'messenger', label: 'Messenger' }
            ] as const
          ).map((ch) => (
            <button
              key={ch.id || 'all'}
              type="button"
              onClick={() => setChannelFilter(ch.id)}
              className={`min-h-[44px] px-3.5 py-2 rounded-full text-xs font-semibold border whitespace-nowrap inline-flex items-center gap-1.5 transition-colors ${
                channelFilter === ch.id
                  ? 'bg-evergreen-primary text-white border-evergreen-primary'
                  : 'bg-evergreen-card text-evergreen-text-muted border-evergreen-border hover:bg-evergreen-surface'
              }`}
            >
              {ch.id && <ChannelIcon channel={ch.id} className="w-3.5 h-3.5" />}
              {ch.label}
            </button>
          ))}
        </div>
      </div>

      {/* Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-7 space-y-2.5 min-w-0">
          {query.isLoading && <SkeletonRows count={5} />}

          {query.isError && (
            <div className="bg-evergreen-danger-bg text-evergreen-danger border border-evergreen-danger/30 rounded-card p-4 text-sm">
              Could not load customers right now. Please try refreshing the page.
            </div>
          )}

          {!query.isLoading && !query.isError && customers.length === 0 && (
            <EmptyState
              icon={<Users className="w-6 h-6" />}
              title="No customers match your search"
              description={
                searchText || channelFilter
                  ? 'Try clearing your search or selecting another channel.'
                  : 'Once someone sends a message on a connected channel, they appear here automatically.'
              }
            />
          )}

          {customers.map((customer) => {
            const isSelected = selected?.id === customer.id;
            return (
              <button
                key={customer.id}
                type="button"
                onClick={() => setSelected(customer)}
                className={`w-full text-left p-4 rounded-card border transition-colors min-h-[68px] flex items-center justify-between gap-3 ${
                  isSelected
                    ? 'bg-evergreen-mint-light border-evergreen-primary shadow-mist-sm'
                    : 'bg-evergreen-card border-evergreen-border hover:bg-evergreen-surface'
                }`}
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-full bg-evergreen-surface border border-evergreen-border flex items-center justify-center shrink-0">
                    <ChannelIcon channel={customer.channel_type} className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-evergreen-text truncate">
                      {customer.display_name || 'Guest customer'}
                    </div>
                    <div className="text-xs text-evergreen-text-muted flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-0.5">
                      <span>{channelLabel(customer.channel_type)}</span>
                      {customer.phone_number_masked && (
                        <span>• {customer.phone_number_masked}</span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <div className="text-xs font-semibold text-evergreen-text">
                    {customer.conversation_count}{' '}
                    {customer.conversation_count === 1 ? 'chat' : 'chats'}
                  </div>
                  <div className="text-xs text-evergreen-text-muted mt-0.5">
                    {formatRelative(customer.last_message_at)}
                  </div>
                </div>
              </button>
            );
          })}

          {query.hasNextPage && (
            <div className="pt-2 flex justify-center">
              <Button
                variant="secondary"
                onClick={() => query.fetchNextPage()}
                loading={query.isFetchingNextPage}
              >
                Load more customers
              </Button>
            </div>
          )}
        </div>

        {/* Desktop Side Detail Card */}
        <aside className="hidden lg:block lg:col-span-5 sticky top-4">
          {selected ? (
            <CustomerDetailCard
              customer={selected}
              onOpenInbox={() => void openInInbox(selected)}
            />
          ) : (
            <div className="bg-evergreen-card border border-evergreen-border rounded-card p-6 text-center text-sm text-evergreen-text-muted">
              Select a customer on the left to inspect their details and jump to their chat.
            </div>
          )}
        </aside>
      </div>

      {/* Mobile Detail Dialog */}
      <div className="lg:hidden">
        <Dialog
          open={Boolean(selected)}
          onClose={() => setSelected(null)}
          title={selected?.display_name || 'Customer details'}
        >
          {selected && (
            <CustomerDetailCard
              customer={selected}
              onOpenInbox={() => void openInInbox(selected)}
              embedded
            />
          )}
        </Dialog>
      </div>
    </div>
  );
}

function CustomerDetailCard({
  customer,
  onOpenInbox,
  embedded = false
}: {
  customer: CustomerItem;
  onOpenInbox: () => void;
  embedded?: boolean;
}) {
  return (
    <div
      className={
        embedded
          ? 'space-y-4'
          : 'bg-evergreen-card border border-evergreen-border rounded-card p-5 shadow-mist-sm space-y-4'
      }
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-full bg-evergreen-surface border border-evergreen-border flex items-center justify-center shrink-0">
            <ChannelIcon channel={customer.channel_type} className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-evergreen-text truncate">
              {customer.display_name || 'Guest customer'}
            </h2>
            <p className="text-xs text-evergreen-text-muted">
              {channelLabel(customer.channel_type)}
            </p>
          </div>
        </div>
        <Badge variant="neutral">
          {customer.conversation_count} {customer.conversation_count === 1 ? 'chat' : 'chats'}
        </Badge>
      </div>

      <dl className="grid grid-cols-1 gap-3 text-sm bg-evergreen-surface rounded-card p-3.5 border border-evergreen-border">
        <div className="flex items-center justify-between gap-2">
          <dt className="text-evergreen-text-muted">Contact detail</dt>
          <dd className="font-semibold text-evergreen-text">
            {customer.phone_number_masked || 'Protected account ID'}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-evergreen-text-muted">Last message</dt>
          <dd className="font-semibold text-evergreen-text">
            {formatRelative(customer.last_message_at)}
          </dd>
        </div>
        <div className="flex items-center justify-between gap-2">
          <dt className="text-evergreen-text-muted">First contacted</dt>
          <dd className="font-semibold text-evergreen-text">
            {new Date(customer.created_at).toLocaleDateString()}
          </dd>
        </div>
      </dl>

      <Button onClick={onOpenInbox} className="w-full">
        <MessageSquare className="w-4 h-4" />
        Open in Inbox
        <ArrowRight className="w-4 h-4" />
      </Button>
    </div>
  );
}
