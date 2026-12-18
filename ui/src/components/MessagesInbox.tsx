import { Lock, MessageSquare } from 'lucide-react';
import type { ActionHash, BookingView, Listing } from '../adapters/HoloHomesAdapter';
import type { ConversationSummary } from '../adapters/privateMessaging';
import { formatRangeShort } from '../lib/dates';

/**
 * Recent private conversations, newest first. Shows context only (listing, role, unread count,
 * time); message text is never loaded for the list, so nothing is decrypted just to show it.
 */
export function MessagesInbox({
  conversations,
  loading,
  error,
  listingsByHash,
  bookingsByHash,
  onOpen,
}: {
  conversations: ConversationSummary[];
  loading: boolean;
  error: string | null;
  listingsByHash: Record<ActionHash, Listing>;
  bookingsByHash: Record<ActionHash, BookingView>;
  onOpen: (summary: ConversationSummary) => void;
}) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <h1 className="font-editorial text-2xl font-semibold text-[#231D1A]">Messages</h1>
      <p className="mt-1 flex items-center gap-1.5 text-xs text-[#6B625C]">
        <Lock className="h-3.5 w-3.5 text-[#1F6E4A]" aria-hidden="true" />
        Private conversations with hosts and guests, end-to-end encrypted between the two of you.
      </p>

      <div className="mt-6 space-y-2" data-testid="messages-inbox">
        {loading && conversations.length === 0 ? (
          <p className="text-sm text-[#6B625C]">Synchronising conversations…</p>
        ) : error && conversations.length === 0 ? (
          <p className="text-sm text-[#6B625C]" role="alert">
            Your conversations are unavailable right now. They will appear once your node reaches the network.
          </p>
        ) : conversations.length === 0 ? (
          <p className="text-sm text-[#6B625C]">
            No conversations yet. Use “Contact host” on a listing to ask a question before booking.
          </p>
        ) : (
          conversations.map((c) => {
            const booking = c.context.type === 'Booking' ? bookingsByHash[c.context.request_hash] : undefined;
            const listingHash = c.listing_hash ?? booking?.request.listing_hash ?? (c.context.type === 'Enquiry' ? c.context.listing_hash : null);
            const title = (listingHash && listingsByHash[listingHash]?.title) || 'A listing';
            const kind =
              c.context.type === 'Enquiry'
                ? 'Enquiry'
                : booking
                  ? `Booking · ${formatRangeShort(booking.request.check_in, booking.request.check_out)}`
                  : 'Booking';
            const who = c.my_role === 'Host' ? 'with your guest' : c.my_role === 'Guest' ? 'with your host' : '';
            return (
              <button
                key={c.conversation_id}
                type="button"
                onClick={() => onOpen(c)}
                data-testid="conversation-row"
                className="flex w-full items-center gap-3 rounded-2xl border border-[#E8E2D9] bg-white px-4 py-3 text-left hover:bg-[#FAF9F6] cursor-pointer"
              >
                <MessageSquare className="h-4 w-4 shrink-0 text-[#6B625C]" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold text-[#231D1A]">{title}</p>
                  <p className="truncate text-xs text-[#6B625C]">
                    {kind} {who} · {c.message_count} {c.message_count === 1 ? 'message' : 'messages'} ·{' '}
                    {new Date(c.last_activity / 1000).toLocaleDateString(undefined, { dateStyle: 'medium' })}
                  </p>
                </div>
                {c.unread_count > 0 && (
                  <span
                    aria-label={`${c.unread_count} unread`}
                    className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#C83E37] px-1.5 text-[11px] font-bold text-white tabular-nums"
                  >
                    {c.unread_count}
                  </span>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
