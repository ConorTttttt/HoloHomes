import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Lock,
  MapPin,
  MessageSquare,
  Send,
  ShieldCheck,
  Star,
  X,
  XCircle,
} from 'lucide-react';
import { countNights, formatRangeShort, formatUnixUsDate } from '../lib/dates';
import { type CurrencyCode } from '../lib/currency';
import { calculateDetailedStayPricing, formatListingPrice } from '../lib/pricing';
import {
  TRIP_GROUPS,
  lifecycleOf,
  statusExplanation,
  tripGroup,
  type TripGroup,
} from '../lib/bookingLifecycle';
import { PhotoImg } from './PhotoImg';
import { LifecycleBadge } from './LifecycleBadge';
import { CancelBookingDialog } from './CancelBookingDialog';
import { EscrowPanel } from '../unyt/EscrowPanel';
import { GuestArrivalGuideModal } from '../features/privateArrival/GuestArrivalGuideModal';
import type {
  ActionHash,
  BookingMessage,
  BookingView,
  HoloHomesAdapter,
  IdentityLink,
  Listing,
  ListingPhoto,
} from '../adapters/HoloHomesAdapter';

const TAB_LABEL: Record<TripGroup, string> = {
  Upcoming: 'Upcoming & active',
  Requests: 'Requests',
  Past: 'Past',
  Cancelled: 'Cancelled & expired',
};
const EMPTY_TEXT: Record<TripGroup, string> = {
  Upcoming: 'Accepted stays, and anything still being paid, settled or refunded, appear here.',
  Requests: 'When you request a stay, it appears here while the host decides.',
  Past: 'Completed stays move here after check-out so you can leave a review.',
  Cancelled: 'Declined, withdrawn, cancelled and expired bookings are listed here.',
};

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
  const [activeTab, setActiveTab] = useState<TripGroup>(() => {
    const groups = new Set(bookings.map((b) => tripGroup(lifecycleOf(b))));
    return (['Upcoming', 'Requests', 'Past'] as TripGroup[]).find((g) => groups.has(g)) ?? 'Upcoming';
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
  const [arrivalTarget, setArrivalTarget] = useState<BookingView | null>(null);
  const [correctionByHash, setCorrectionByHash] = useState<Record<ActionHash, boolean>>({});

  // Clear open Arrival Guide modal only when identity or adapter changes (never on background polls)
  useEffect(() => {
    setArrivalTarget(null);
    setCorrectionByHash({});
  }, [adapter, adapter.myAgent]);

  // Refresh unacknowledged correction badges when bookings update
  useEffect(() => {
    if (!adapter.getArrivalInfo) return;
    let active = true;
    const confirmedBookings = bookings.filter((b) => {
      const s = lifecycleOf(b).status;
      return s === 'Confirmed' || s === 'CheckedIn' || s === 'AcceptedNoEscrow';
    });
    if (confirmedBookings.length === 0) {
      setCorrectionByHash({});
      return;
    }

    Promise.all(
      confirmedBookings.map(async (b) => {
        try {
          const info = await adapter.getArrivalInfo!(b.request_hash);
          return [
            b.request_hash,
            info.address.state === 'Delivered' && info.address.needs_acknowledgement,
          ] as const;
        } catch {
          return [b.request_hash, false] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      const next: Record<ActionHash, boolean> = {};
      for (const [h, needsAck] of entries) {
        if (needsAck) next[h] = true;
      }
      setCorrectionByHash(next);
    });

    return () => {
      active = false;
    };
  }, [adapter, adapter.myAgent, bookings]);

  const isFlowstaVerified = identityLinks.length > 0;

  const grouped: Record<TripGroup, BookingView[]> = {
    Upcoming: [],
    Requests: [],
    Past: [],
    Cancelled: [],
  };

  for (const booking of bookings) {
    grouped[tripGroup(lifecycleOf(booking))].push(booking);
  }
  // The open cancellation & arrival dialogs follow the latest view of their booking.
  const cancelBooking = cancelTarget
    ? (bookings.find((b) => b.request_hash === cancelTarget.request_hash) ?? cancelTarget)
    : null;
  const arrivalBooking = arrivalTarget
    ? (bookings.find((b) => b.request_hash === arrivalTarget.request_hash) ?? arrivalTarget)
    : null;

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

        {/* 2x2 grid on phones so tab labels never clip or cause horizontal overflow */}
        <div
          role="tablist"
          aria-label="Booking status tabs"
          className="grid w-full grid-cols-2 gap-1 rounded-xl border border-[#E8E2D9] bg-[#F4EDE4] p-1 sm:inline-flex sm:w-auto"
        >
          {TRIP_GROUPS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              onClick={() => setActiveTab(tab)}
              className={`rounded-lg px-2 py-2 text-center text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer tabular-nums sm:px-3.5 sm:text-xs ${
                activeTab === tab
                  ? 'bg-white text-[#231D1A] shadow-xs'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              {TAB_LABEL[tab]} ({grouped[tab].length})
            </button>
          ))}
        </div>
      </div>

      {/* Bookings List */}
      {visibleBookings.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-[#E8E2D9] bg-white p-10 text-center">
          <p className="font-editorial text-lg font-medium text-[#231D1A]">
            No {TAB_LABEL[activeTab].toLowerCase()} trips right now
          </p>
          <p className="mt-1 text-sm text-[#6B625C]">{EMPTY_TEXT[activeTab]}</p>
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          {visibleBookings.map((booking) => {
            const listing = listingsByHash[booking.request.listing_hash];
            const cover = photosByHash[booking.request.listing_hash]?.[0];
            const lc = lifecycleOf(booking);
            const isAccepted = lc.accepted_response_hash !== null || lc.stay_confirmed;
            const nights = countNights(booking.request.check_in, booking.request.check_out);
            const pricing = calculateDetailedStayPricing(
              listing?.extras,
              booking.request.check_in,
              booking.request.check_out,
            );
            const formattedTotal = formatListingPrice(pricing.total, currency, listing?.extras);
            // Once the host has signed terms, their total is the price: never today's listing prices.
            const signedTerms = booking.payment?.terms ?? null;
            const alreadyReviewed =
              lc.review.already_reviewed || reviewedBookingHashes.has(booking.request_hash);
            // Why a review is not open yet, for stays that will (or may) become reviewable.
            const reviewNote =
              !alreadyReviewed && !lc.actions.can_review && lc.stay_confirmed && lc.review.reason
                ? lc.review.reason
                : null;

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
                      <LifecycleBadge lifecycle={lc} viewer="guest" />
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
                      {booking.request.guests === 1 ? 'guest' : 'guests'} ·{' '}
                      {signedTerms ? (
                        <span data-testid="trip-signed-total">
                          Total {signedTerms.total} {signedTerms.currency} (signed terms)
                        </span>
                      ) : isAccepted ? (
                        <span data-testid="trip-estimated-price">
                          Stay price {formattedTotal.text} at the listing's current prices · accepted without escrow, no
                          payment taken
                        </span>
                      ) : (
                        <span data-testid="trip-estimated-price">
                          Estimated stay price {formattedTotal.text} (final when the host accepts)
                        </span>
                      )}
                    </p>

                    <p className="mt-2 text-xs text-[#4A423D]" data-testid="lifecycle-explanation">
                      {statusExplanation(lc, 'guest')}
                    </p>

                    {correctionByHash[booking.request_hash] && (
                      <div
                        data-testid={`trip-correction-alert-${booking.request_hash}`}
                        className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-[#F59E0B]/50 bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]"
                      >
                        <span className="flex items-center gap-1.5 font-semibold">
                          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#D97706]" aria-hidden="true" />
                          Address updated by host — please review and acknowledge
                        </span>
                        <button
                          type="button"
                          onClick={() => setArrivalTarget(booking)}
                          className="shrink-0 font-bold underline underline-offset-2 cursor-pointer"
                        >
                          Review
                        </button>
                      </div>
                    )}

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
                    <button
                      type="button"
                      data-testid={`open-arrival-guide-${booking.request_hash}`}
                      onClick={() => setArrivalTarget(booking)}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                        lc.status === 'Confirmed' || lc.status === 'CheckedIn' || lc.status === 'AcceptedNoEscrow'
                          ? 'bg-[#1F6E4A] text-white shadow-xs hover:bg-[#18583B]'
                          : 'border border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:bg-[#F4EDE4]'
                      }`}
                    >
                      <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Arrival Guide</span>
                    </button>

                    {lc.actions.can_review && !alreadyReviewed && (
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

                    {reviewNote && (
                      <span
                        data-testid="review-locked-note"
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs text-[#6B625C]"
                      >
                        <Clock className="h-3.5 w-3.5 shrink-0 text-[#8A7F78]" aria-hidden="true" />
                        <span>
                          {lc.status === 'Confirmed' || lc.status === 'AcceptedNoEscrow'
                            ? `Reviews open after check-out on ${formatUnixUsDate(booking.request.check_out)}`
                            : reviewNote}
                        </span>
                      </span>
                    )}

                    {/* Ordinary cancellation only; a paid escrow booking is cancelled from its payment panel. */}
                    {lc.actions.can_cancel && (
                      <button
                        type="button"
                        data-testid="cancel-booking-btn"
                        onClick={() => setCancelTarget(booking)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-[#C83E37]/30 bg-white px-3.5 py-2 text-xs font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
                      >
                        <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Cancel booking</span>
                      </button>
                    )}

                    {lc.actions.can_withdraw &&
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
                  {lc.escrow === 'Escrow' && (
                    <EscrowPanel
                      requestHash={booking.request_hash}
                      viewer="guest"
                      lifecycle={lc}
                      onChanged={onReviewSubmitted}
                      onCancel={lc.actions.can_escrow_cancel ? () => setCancelTarget(booking) : undefined}
                    />
                  )}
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
      {/* Shared cancellation dialog (ordinary or escrow route, from the lifecycle) */}
      {cancelBooking && (
        <CancelBookingDialog
          adapter={adapter}
          booking={cancelBooking}
          listing={listingsByHash[cancelBooking.request.listing_hash]}
          viewer="guest"
          onClose={() => setCancelTarget(null)}
          onDone={async (message) => {
            await onReviewSubmitted();
            onToast(message);
          }}
          onError={(message) => onToast(message, true)}
        />
      )}

      {arrivalBooking && (
        <GuestArrivalGuideModal
          key={`${adapter.myAgent}:${arrivalBooking.request_hash}`}
          adapter={adapter}
          booking={arrivalBooking}
          listing={listingsByHash[arrivalBooking.request.listing_hash]}
          coverPhoto={photosByHash[arrivalBooking.request.listing_hash]?.[0]}
          onClose={() => setArrivalTarget(null)}
          onContactHost={() => {
            const target = arrivalBooking;
            setArrivalTarget(null);
            setMessageBooking(target);
          }}
          onChanged={async () => {
            await onReviewSubmitted();
          }}
          onToast={onToast}
        />
      )}
    </div>
  );
}
