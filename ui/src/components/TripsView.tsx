import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Lock,
  MessageSquare,
  Send,
  ShieldCheck,
  Star,
  X,
  XCircle,
} from 'lucide-react';
import {
  classifyTripTab,
  countNights,
  formatRangeShort,
  formatUnixUsDate,
  type TripTab,
} from '../lib/dates';
import { type CurrencyCode } from '../lib/currency';
import { buildCancellationTimeline } from '../lib/cancellation';
import { calculateDetailedStayPricing, formatListingPrice } from '../lib/pricing';
import { PhotoImg } from './PhotoImg';
import { EscrowPanel } from '../unyt/EscrowPanel';
import type {
  ActionHash,
  BookingMessage,
  BookingView,
  HoloHomesAdapter,
  IdentityLink,
  Listing,
  ListingPhoto,
} from '../adapters/HoloHomesAdapter';

const TRIP_TABS: TripTab[] = ['Upcoming', 'Pending', 'Past', 'Declined'];

type TripsViewProps = {
  adapter: HoloHomesAdapter;
  bookings: BookingView[];
  listingsByHash: Record<ActionHash, Listing>;
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  reviewedBookingHashes: Set<ActionHash>;
  identityLinks: IdentityLink[];
  currency: CurrencyCode;
  unreadMessagesByThread?: Record<ActionHash, number>;
  messagesVersion?: number;
  onMarkThreadRead?: (threadHash: ActionHash, upToTsUs?: number) => void;
  onOpenListing: (listingHash: ActionHash) => void;
  onOpenIdentity: () => void;
  onReviewSubmitted: () => Promise<void>;
  onToast: (message: string, isError?: boolean) => void;
};

export function TripsView({
  adapter,
  bookings,
  listingsByHash,
  photosByHash,
  reviewedBookingHashes,
  identityLinks,
  currency,
  unreadMessagesByThread = {},
  messagesVersion = 0,
  onMarkThreadRead,
  onOpenListing,
  onOpenIdentity,
  onReviewSubmitted,
  onToast,
}: TripsViewProps) {
  const [activeTab, setActiveTab] = useState<TripTab>(() => {
    const nowUs = Date.now() * 1000;
    const hasUpcoming = bookings.some(
      (b) => classifyTripTab(b.response?.decision, b.request.check_out, nowUs) === 'Upcoming',
    );
    if (hasUpcoming) return 'Upcoming';
    const hasPast = bookings.some(
      (b) => classifyTripTab(b.response?.decision, b.request.check_out, nowUs) === 'Past',
    );
    return hasPast ? 'Past' : 'Upcoming';
  });
  const [reviewTarget, setReviewTarget] = useState<BookingView | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewText, setReviewText] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

  const [messageBooking, setMessageBooking] = useState<BookingView | null>(null);
  const [messages, setMessages] = useState<BookingMessage[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draftMessage, setDraftMessage] = useState('');
  const [sendingMessage, setSendingMessage] = useState(false);
  const [confirmWithdrawHash, setConfirmWithdrawHash] = useState<ActionHash | null>(null);
  const [withdrawingHash, setWithdrawingHash] = useState<ActionHash | null>(null);
  const [cancelTarget, setCancelTarget] = useState<BookingView | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancellingBooking, setCancellingBooking] = useState(false);

  const isFlowstaVerified = identityLinks.length > 0;
  const nowUs = Date.now() * 1000;

  const grouped: Record<TripTab, BookingView[]> = {
    Upcoming: [],
    Pending: [],
    Past: [],
    Declined: [],
  };

  for (const booking of bookings) {
    const tab = classifyTripTab(booking.response?.decision, booking.request.check_out, nowUs);
    grouped[tab].push(booking);
  }

  useEffect(() => {
    if (!messageBooking) return;
    let active = true;
    setLoadingMessages(true);
    adapter
      .getBookingMessages(messageBooking.request_hash)
      .then((list) => {
        if (!active) return;
        setMessages(list);
        const latestTs = list.reduce((max, m) => Math.max(max, m.sent_at), 0);
        onMarkThreadRead?.(messageBooking.request_hash, Math.max(latestTs, Date.now() * 1000));
      })
      .finally(() => {
        if (active) setLoadingMessages(false);
      });
    return () => {
      active = false;
    };
  }, [adapter, messageBooking, messagesVersion, onMarkThreadRead]);

  const handleReviewSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    if (!reviewText.trim()) {
      onToast('Please share a short note about your stay.', true);
      return;
    }
    setSubmittingReview(true);
    try {
      await adapter.createReview({
        booking_request_hash: reviewTarget.request_hash,
        rating: reviewRating,
        text: reviewText.trim(),
      });
      await onReviewSubmitted();
      onToast(
        isFlowstaVerified
          ? 'Review published with verified identity badge.'
          : 'Review published.',
      );
      setReviewTarget(null);
      setReviewText('');
      setReviewRating(5);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to publish review', true);
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!messageBooking || !draftMessage.trim()) return;
    setSendingMessage(true);
    try {
      const sent = await adapter.sendBookingMessage(messageBooking.request_hash, draftMessage);
      setMessages((prev) => [...prev, sent]);
      setDraftMessage('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to send message', true);
    } finally {
      setSendingMessage(false);
    }
  };

  const handleWithdrawRequest = async (requestHash: ActionHash) => {
    setWithdrawingHash(requestHash);
    try {
      await adapter.withdrawBookingRequest(requestHash);
      await onReviewSubmitted();
      setConfirmWithdrawHash(null);
      onToast('Booking request withdrawn.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to withdraw request', true);
    } finally {
      setWithdrawingHash(null);
    }
  };

  const handleCancelBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget) return;
    setCancellingBooking(true);
    try {
      await adapter.cancelBooking(cancelTarget.request_hash, cancelReason.trim() || undefined);
      await onReviewSubmitted();
      setCancelTarget(null);
      setCancelReason('');
      onToast('Booking cancelled and dates released.');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed to cancel booking', true);
    } finally {
      setCancellingBooking(false);
    }
  };

  const visibleBookings = grouped[activeTab];

  return (
    <div className="mx-auto max-w-[1100px] px-4 py-8 pb-24 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#E8E2D9] pb-5">
        <div>
          <h1 className="font-editorial text-2xl font-semibold text-[#231D1A] sm:text-3xl">
            My Trips
          </h1>
          <p className="mt-1 text-sm text-[#6B625C]">
            Direct stays confirmed by your host — no 15–20% platform markups.
          </p>
        </div>

        {/* Equal-width 4-column Status Tabs on mobile so Declined never clips */}
        <div
          role="tablist"
          aria-label="Booking status tabs"
          className="grid w-full grid-cols-4 gap-1 rounded-xl border border-[#E8E2D9] bg-[#F4EDE4] p-1 sm:inline-flex sm:w-auto"
        >
          {TRIP_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              onClick={() => setActiveTab(tab)}
              className={`rounded-lg px-1 py-2 text-center text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer tabular-nums sm:px-3.5 sm:text-xs ${
                activeTab === tab
                  ? 'bg-white text-[#231D1A] shadow-xs'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              {tab} ({grouped[tab].length})
            </button>
          ))}
        </div>
      </div>

      {/* Bookings List */}
      {visibleBookings.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-[#E8E2D9] bg-white p-10 text-center">
          <p className="font-editorial text-lg font-medium text-[#231D1A]">
            No {activeTab.toLowerCase()} trips right now
          </p>
          <p className="mt-1 text-sm text-[#6B625C]">
            {activeTab === 'Upcoming'
              ? 'Confirmed future stays accepted by your host will appear here.'
              : activeTab === 'Pending'
                ? 'When you request a stay, it appears here while waiting for the host to confirm.'
                : activeTab === 'Past'
                  ? 'Completed stays move here automatically after check-out so you can leave a review.'
                  : 'Declined booking requests and host notes will be listed here.'}
          </p>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          {visibleBookings.map((booking) => {
            const listing = listingsByHash[booking.request.listing_hash];
            const cover = photosByHash[booking.request.listing_hash]?.[0];
            const tripTab = classifyTripTab(
              booking.response?.decision,
              booking.request.check_out,
              nowUs,
            );
            const isAccepted = tripTab === 'Upcoming' || tripTab === 'Past';
            const nights = countNights(booking.request.check_in, booking.request.check_out);
            const pricing = calculateDetailedStayPricing(
              listing?.extras,
              booking.request.check_in,
              booking.request.check_out,
            );
            const formattedTotal = formatListingPrice(pricing.total, currency, listing?.extras);
            const alreadyReviewed = reviewedBookingHashes.has(booking.request_hash);

            return (
              <article
                key={booking.request_hash}
                className="overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-[0_2px_8px_rgba(35,29,26,0.04)] sm:grid sm:grid-cols-[240px_1fr]"
              >
                <div className="aspect-[4/3] overflow-hidden bg-[#EFECE5] sm:aspect-auto sm:h-full">
                  <button
                    type="button"
                    onClick={() => onOpenListing(booking.request.listing_hash)}
                    aria-label={`View ${listing?.title ?? 'booked stay'}`}
                    className="group block h-full w-full cursor-pointer text-left"
                  >
                    <PhotoImg
                      storageUrl={cover?.storage_url ?? ''}
                      alt={listing?.title ?? 'Booked stay'}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                  </button>
                </div>

                <div className="flex flex-col justify-between p-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold">
                        {tripTab === 'Upcoming' && (
                          <span className="inline-flex items-center gap-1 text-[#1F6E4A]">
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            Confirmed by host
                          </span>
                        )}
                        {tripTab === 'Past' && (
                          <span className="inline-flex items-center gap-1 text-[#1F6E4A]">
                            <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                            Completed stay
                          </span>
                        )}
                        {tripTab === 'Pending' && (
                          <span className="inline-flex items-center gap-1 text-[#B86B21]">
                            <Clock className="h-4 w-4" aria-hidden="true" />
                            Awaiting host confirmation
                          </span>
                        )}
                        {tripTab === 'Declined' && booking.response?.decision === 'Cancelled' && (
                          <span className="inline-flex items-center gap-1 text-[#C83E37]">
                            <XCircle className="h-4 w-4" aria-hidden="true" />
                            Cancelled
                          </span>
                        )}
                        {tripTab === 'Declined' && booking.response?.decision !== 'Cancelled' && (
                          <span className="inline-flex items-center gap-1 text-[#C83E37]">
                            <XCircle className="h-4 w-4" aria-hidden="true" />
                            Declined
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-xs text-[#6B625C]">
                        {formatRangeShort(booking.request.check_in, booking.request.check_out)}
                      </span>
                    </div>

                    <h2 className="mt-1.5 font-editorial text-lg font-semibold text-[#231D1A]">
                      <button
                        type="button"
                        onClick={() => onOpenListing(booking.request.listing_hash)}
                        className="text-left transition-colors hover:text-[#B86B21] cursor-pointer"
                      >
                        {listing?.title ?? 'Holochain Stay'}
                      </button>
                    </h2>

                    <p className="mt-1 text-xs text-[#6B625C] tabular-nums">
                      {formatUnixUsDate(booking.request.check_in)} →{' '}
                      {formatUnixUsDate(booking.request.check_out)} · {nights}{' '}
                      {nights === 1 ? 'night' : 'nights'} · {booking.request.guests}{' '}
                      {booking.request.guests === 1 ? 'guest' : 'guests'} · Total{' '}
                      {formattedTotal.text}
                      {formattedTotal.isFiatOnlyFallback ? ' (Fiat only)' : ''} (incl. 2% fee)
                    </p>

                    {booking.response?.note && (
                      <div className="mt-3 rounded-xl bg-[#FAF9F6] px-3.5 py-2.5 text-xs text-[#231D1A]">
                        <span className="font-semibold text-[#6B625C]">
                          {booking.response.decision === 'Cancelled'
                            ? 'Cancellation note: '
                            : 'Host note: '}
                        </span>
                        {booking.response.note}
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-[#F0EAE1] pt-4">
                    {tripTab === 'Past' && !alreadyReviewed && (
                      <button
                        type="button"
                        onClick={() => setReviewTarget(booking)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                      >
                        <Star className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Leave a review</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => setMessageBooking(booking)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                    >
                      <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>
                        Messages
                        {(unreadMessagesByThread[booking.request_hash] ?? 0) > 0
                          ? ` (${unreadMessagesByThread[booking.request_hash]})`
                          : ''}
                      </span>
                      {(unreadMessagesByThread[booking.request_hash] ?? 0) > 0 && (
                        <span className="h-2 w-2 rounded-full bg-[#C83E37]" aria-hidden="true" />
                      )}
                    </button>

                    {tripTab === 'Upcoming' && !alreadyReviewed && (
                      <span
                        data-testid="review-locked-note"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs text-[#6B625C]"
                      >
                        <Clock className="h-3.5 w-3.5 shrink-0 text-[#8A7F78]" aria-hidden="true" />
                        <span>
                          Reviews open after check-out on {formatUnixUsDate(booking.request.check_out)}
                        </span>
                      </span>
                    )}

                    {tripTab === 'Upcoming' && (
                      <button
                        type="button"
                        data-testid="cancel-booking-btn"
                        onClick={() => {
                          setCancelTarget(booking);
                          setCancelReason('');
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#C83E37]/30 bg-white px-3.5 py-2 text-xs font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancel booking</span>
                      </button>
                    )}

                    {tripTab === 'Pending' &&
                      (confirmWithdrawHash === booking.request_hash ? (
                        <div
                          data-testid="withdraw-confirm-bar"
                          className="flex flex-wrap items-center gap-2 rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] px-3 py-1.5 text-xs"
                        >
                          <span className="font-medium text-[#231D1A]">Withdraw this request?</span>
                          <button
                            type="button"
                            data-testid="confirm-withdraw-btn"
                            disabled={withdrawingHash === booking.request_hash}
                            onClick={() => handleWithdrawRequest(booking.request_hash)}
                            className="rounded-lg bg-[#C83E37] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#A8302A] disabled:opacity-50 cursor-pointer"
                          >
                            {withdrawingHash === booking.request_hash
                              ? 'Withdrawing…'
                              : 'Confirm withdraw'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmWithdrawHash(null)}
                            className="rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          data-testid="withdraw-request-btn"
                          onClick={() => setConfirmWithdrawHash(booking.request_hash)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-[#C83E37]/30 bg-white px-3.5 py-2 text-xs font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
                        >
                          <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Withdraw request</span>
                        </button>
                      ))}

                    {isAccepted && alreadyReviewed && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[#1F6E4A]">
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                        Review published
                      </span>
                    )}
                  </div>
                  {isAccepted && <EscrowPanel requestHash={booking.request_hash} viewer="guest" />}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Leave a Review Modal */}
      {reviewTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="leave-review-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B2320]/45 p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-lg rounded-2xl border border-[#E8E2D9] bg-white p-6 shadow-2xl">
            <div className="flex items-center justify-between">
              <h2 id="leave-review-title" className="font-editorial text-xl font-semibold text-[#231D1A]">
                Review your stay
              </h2>
              <button
                type="button"
                onClick={() => setReviewTarget(null)}
                aria-label="Close review dialog"
                className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            <p className="mt-1 text-sm text-[#6B625C]">
              {listingsByHash[reviewTarget.request.listing_hash]?.title}
            </p>

            {/* Flowsta Verification status indicator */}
            <div
              className={`mt-4 flex items-start justify-between gap-3 rounded-xl border p-3.5 text-xs ${
                isFlowstaVerified
                  ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                  : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
              }`}
            >
              <div className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <span>
                  {isFlowstaVerified
                    ? 'Your identity is verified — this review will display a ✓ Verified via Flowsta badge.'
                    : 'Verify your identity in Account settings to add a trusted badge to your reviews.'}
                </span>
              </div>
              {!isFlowstaVerified && (
                <button
                  type="button"
                  onClick={onOpenIdentity}
                  className="shrink-0 font-semibold text-[#231D1A] underline underline-offset-2 cursor-pointer"
                >
                  Verify now
                </button>
              )}
            </div>

            <form onSubmit={handleReviewSubmit} className="mt-5 space-y-4">
              <div>
                <span className="block text-xs font-semibold text-[#231D1A]">Rating</span>
                <div className="mt-2 flex items-center gap-1.5">
                  {[1, 2, 3, 4, 5].map((star) => (
                    <button
                      key={star}
                      type="button"
                      onClick={() => setReviewRating(star)}
                      aria-label={`Rate ${star} out of 5 stars`}
                      className="rounded-lg p-1 hover:bg-[#F4EDE4] cursor-pointer"
                    >
                      <Star
                        className={`h-6 w-6 ${
                          star <= reviewRating
                            ? 'fill-[#D97706] text-[#D97706]'
                            : 'text-[#D4CBC0]'
                        }`}
                        aria-hidden="true"
                      />
                    </button>
                  ))}
                  <span className="ml-2 text-sm font-semibold text-[#231D1A] tabular-nums">
                    {reviewRating}.0 / 5
                  </span>
                </div>
              </div>

              <label className="block">
                <span className="mb-1.5 block text-xs font-semibold text-[#231D1A]">
                  Your review
                </span>
                <textarea
                  rows={4}
                  value={reviewText}
                  onChange={(e) => setReviewText(e.target.value)}
                  placeholder="Share what stood out about the space, location, and host..."
                  required
                  className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                />
              </label>

              <div className="flex justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setReviewTarget(null)}
                  className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2.5 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingReview}
                  className="rounded-xl bg-[#2B2320] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-50 cursor-pointer"
                >
                  {submittingReview ? 'Publishing…' : 'Publish Review'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Messages Drawer Prototype (v2 Encrypted P2P Messaging Preview) */}
      {messageBooking && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="messages-drawer-title"
          className="fixed inset-0 z-50 flex justify-end bg-[#2B2320]/40 backdrop-blur-[2px]"
        >
          <div className="flex h-full w-full max-w-md flex-col border-l border-[#E8E2D9] bg-white shadow-2xl">
            <div className="border-b border-[#E8E2D9] px-5 py-4">
              <div className="flex items-center justify-between">
                <h2 id="messages-drawer-title" className="font-editorial text-lg font-semibold text-[#231D1A]">
                  Host Messages
                </h2>
                <button
                  type="button"
                  onClick={() => setMessageBooking(null)}
                  aria-label="Close messages drawer"
                  className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
              <p className="mt-1 text-xs text-[#6B625C]">
                {listingsByHash[messageBooking.request.listing_hash]?.title}
              </p>
              <div className="mt-2.5 flex items-center gap-1.5 rounded-lg bg-[#F4EDE4] px-2.5 py-1.5 text-[11px] font-medium text-[#6B625C]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                <span>Direct P2P Holochain thread · Synced across host &amp; guest</span>
              </div>
            </div>

            <div className="flex-1 space-y-3 overflow-y-auto bg-[#FAF9F6] p-5">
              {loadingMessages ? (
                <p className="text-center text-xs text-[#6B625C]">Loading thread…</p>
              ) : messages.length === 0 ? (
                <p className="text-center text-xs text-[#6B625C]">
                  No messages yet. Say hello to coordinate check-in details directly with your host.
                </p>
              ) : (
                messages.map((msg) => {
                  const mine = msg.sender === adapter.myAgent;
                  return (
                    <div
                      key={msg.id}
                      className={`flex flex-col ${mine ? 'items-end' : 'items-start'}`}
                    >
                      <span className="mb-1 text-[11px] text-[#6B625C]">{msg.sender_label}</span>
                      <div
                        className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                          mine
                            ? 'bg-[#2B2320] text-white'
                            : 'border border-[#E8E2D9] bg-white text-[#231D1A]'
                        }`}
                      >
                        {msg.body}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <form
              onSubmit={handleSendMessage}
              className="flex items-center gap-2 border-t border-[#E8E2D9] bg-white p-4"
            >
              <input
                type="text"
                value={draftMessage}
                onChange={(e) => setDraftMessage(e.target.value)}
                placeholder="Write an encrypted P2P note…"
                aria-label="Message text"
                className="flex-1 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
              />
              <button
                type="submit"
                disabled={sendingMessage || !draftMessage.trim()}
                aria-label="Send message"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-[#2B2320] text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-50 cursor-pointer"
              >
                <Send className="h-4 w-4" aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      )}
      {/* Cancel Upcoming Booking Confirmation Modal */}
      {cancelTarget && (() => {
        const listing = listingsByHash[cancelTarget.request.listing_hash];
        const policy = listing?.extras?.cancellation_policy ?? 'Flexible';
        const timeline = buildCancellationTimeline(policy, cancelTarget.request.check_in);
        return (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="cancel-booking-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B2320]/45 p-4 backdrop-blur-[2px]"
          >
            <div className="w-full max-w-lg rounded-2xl border border-[#E8E2D9] bg-white p-6 shadow-2xl">
              <div className="flex items-center justify-between">
                <h2
                  id="cancel-booking-title"
                  className="font-editorial text-xl font-semibold text-[#231D1A]"
                >
                  Cancel upcoming booking
                </h2>
                <button
                  type="button"
                  onClick={() => setCancelTarget(null)}
                  aria-label="Close cancellation dialog"
                  className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <p className="mt-1 text-sm text-[#6B625C]">
                {listing?.title ?? 'Holochain Stay'} ·{' '}
                {formatRangeShort(cancelTarget.request.check_in, cancelTarget.request.check_out)}
              </p>

              <div className="mt-4 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[#6B625C]">
                    Cancellation policy
                  </span>
                  <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-semibold text-[#231D1A] border border-[#E8E2D9]">
                    {policy}
                  </span>
                </div>
                <p className="mt-2 text-sm font-semibold text-[#231D1A]">{timeline.headline}</p>
                <p className="mt-1 text-xs text-[#6B625C]">{timeline.subline}</p>
              </div>

              <form onSubmit={handleCancelBooking} className="mt-4 space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-semibold text-[#231D1A]">
                    Optional note to host
                  </span>
                  <textarea
                    rows={3}
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="Let your host know why your plans changed…"
                    className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                  />
                </label>

                <div className="flex justify-end gap-2.5 pt-2">
                  <button
                    type="button"
                    onClick={() => setCancelTarget(null)}
                    className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2.5 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                  >
                    Keep booking
                  </button>
                  <button
                    type="submit"
                    data-testid="confirm-cancel-booking-btn"
                    disabled={cancellingBooking}
                    className="rounded-xl bg-[#C83E37] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#A8302A] disabled:opacity-50 cursor-pointer"
                  >
                    {cancellingBooking ? 'Cancelling…' : 'Confirm cancellation'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
