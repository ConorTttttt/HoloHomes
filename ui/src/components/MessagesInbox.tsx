import { Lock, MessageSquare, RefreshCw } from 'lucide-react';
import type { ActionHash, BookingView, Listing, ListingPhoto } from '../adapters/HoloHomesAdapter';
import type { ConversationSummary } from '../adapters/privateMessaging';
import { formatRangeShort } from '../lib/dates';
import { PhotoImg } from './PhotoImg';

/** Like a phone's inbox: a time today, then "Yesterday", then a date. */
function formatActivity(timestampUs: number, now: number): string {
  const at = new Date(timestampUs / 1000);
  const today = new Date(now);
  if (at.toDateString() === today.toDateString()) return at.toLocaleTimeString(undefined, { timeStyle: 'short' });
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return at.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...(at.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }),
  });
}

/** A page that has not completed a sync for this long says it may still be catching up. */
const STALE_AFTER_MS = 60_000;

/**
 * Recent private conversations, newest first. Shows context only (listing, role, unread count,
 * time); message text is never loaded for the list, so nothing is decrypted just to show it.
 */
export function MessagesInbox({
  conversations,
  loading,
  error,
  listingsByHash,
  photosByHash,
  bookingsByHash,
  onOpen,
  syncedAt = null,
  checking = false,
  onCheckNow,
  now = Date.now(),
}: {
  conversations: ConversationSummary[];
  loading: boolean;
  error: string | null;
  listingsByHash: Record<ActionHash, Listing>;
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  bookingsByHash: Record<ActionHash, BookingView>;
  onOpen: (summary: ConversationSummary) => void;
  /** When this page last completed a sync with the node; null before the first. */
  syncedAt?: number | null;
  checking?: boolean;
  /** A user-triggered sync (one at a time). Absent: no button. */
  onCheckNow?: () => void;
  now?: number;
}) {
  const stale = syncedAt === null || now - syncedAt > STALE_AFTER_MS;
  return (
    <div className="mx-auto max-w-3xl px-4 pb-8 pt-1 sm:px-6 md:py-8">
      <h1 className="sr-only font-editorial text-2xl font-semibold text-[#231D1A] md:not-sr-only">Messages</h1>
      <p className="mt-1 flex items-center gap-1.5 text-xs text-[#6B625C]">
        <Lock className="h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
        Only you and the person you are writing to can read these.
      </p>

      <div className="mt-1 flex items-center justify-between gap-2 text-xs text-[#6B625C] md:mt-3 md:justify-start" data-testid="messages-sync-status">
        <span>
          {syncedAt === null
            ? 'Not checked for new messages yet.'
            : `Checked for new messages at ${new Date(syncedAt).toLocaleTimeString(undefined, { timeStyle: 'short' })}.`}
        </span>
        {onCheckNow && (
          <button
            type="button"
            onClick={onCheckNow}
            disabled={checking}
            className="inline-flex items-center gap-1 rounded-full border border-[#E8E2D9] bg-white shrink-0 px-3.5 py-2 font-medium text-[#231D1A] md:px-2.5 md:py-1 hover:bg-[#FAF9F6] disabled:opacity-60 cursor-pointer"
          >
            <RefreshCw className={`h-3 w-3 ${checking ? 'animate-spin' : ''}`} aria-hidden="true" />
            {checking ? 'Checking…' : 'Check now'}
          </button>
        )}
      </div>
      {stale && (
        <p className="mt-2 rounded-xl bg-[#F4F1EC] px-3 py-2 text-xs text-[#4A423D]" role="status" data-testid="messages-catching-up">
          You may still be catching up with the network. Messages sent to you while you were offline can take a few
          minutes to arrive after you reconnect; nothing is lost while they do.
        </p>
      )}

      <div className="mt-3 md:mt-6 md:space-y-2" data-testid="messages-inbox">
        {loading && conversations.length === 0 ? (
          <p className="text-sm text-[#6B625C]">Loading conversations…</p>
        ) : error && conversations.length === 0 ? (
          <p className="text-sm text-[#6B625C]" role="alert">
            Your conversations are unavailable right now. They will appear once you are back online.
          </p>
        ) : conversations.length === 0 ? (
          <div className="py-14 text-center">
            <MessageSquare className="mx-auto h-9 w-9 text-[#B8AFA6]" strokeWidth={1.5} aria-hidden="true" />
            <p className="mx-auto mt-3 max-w-xs text-sm text-[#6B625C]">
              No conversations yet. Use “Contact host” on a listing to ask a question before booking.
            </p>
          </div>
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
            const cover = listingHash ? photosByHash[listingHash]?.[0] : undefined;
            const unread = c.unread_count > 0;
            return (
              <button
                key={c.conversation_id}
                type="button"
                onClick={() => onOpen(c)}
                data-testid="conversation-row"
                className="flex w-full items-center gap-3.5 border-b border-[#E8E2D9] py-3.5 text-left active:bg-[#F4EDE4] md:rounded-2xl md:border md:bg-white md:px-4 md:hover:bg-[#FAF9F6] cursor-pointer"
              >
                <PhotoImg
                  storageUrl={cover?.storage_url ?? ''}
                  alt=""
                  className="h-14 w-14 shrink-0 rounded-xl bg-[#EFECE5] object-cover"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className={`truncate text-sm text-[#231D1A] ${unread ? 'font-bold' : 'font-semibold'}`}>{title}</p>
                    <span className={`shrink-0 text-[11px] ${unread ? 'font-semibold text-[#B86B21]' : 'text-[#6B625C]'}`}>
                      {formatActivity(c.last_activity, now)}
                    </span>
                  </div>
                  <p className="mt-0.5 truncate text-xs text-[#6B625C]">
                    {kind} {who}
                  </p>
                  <p className="truncate text-xs text-[#6B625C]">
                    {c.message_count} {c.message_count === 1 ? 'message' : 'messages'}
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
