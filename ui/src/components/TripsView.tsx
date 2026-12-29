import { navigateTabs } from '../lib/tabNavigation';
import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  MapPin,
  MessageSquare,
  ShieldCheck,
  Star,
  X,
  XCircle,
} from 'lucide-react';
import { countNights, formatUnixUsDate } from '../lib/dates';
import { type CurrencyCode } from '../lib/currency';
import { calculateDetailedStayPricing, formatListingPrice } from '../lib/pricing';
import {
  lifecycleOf,
  statusExplanation,
  staySection,
  type StaySection,
} from '../lib/bookingLifecycle';
import { PhotoImg } from './PhotoImg';
import { LifecycleBadge } from './LifecycleBadge';
import { CancelBookingDialog } from './CancelBookingDialog';
import { EscrowPanel } from '../unyt/EscrowPanel';
import { GuestArrivalGuideModal } from '../features/privateArrival/GuestArrivalGuideModal';
import type {
  ActionHash,
  BookingView,
  HoloHomesAdapter,
  IdentityLink,
  Listing,
  ListingPhoto,
} from '../adapters/HoloHomesAdapter';

const TRIP_GROUPS: StaySection[] = ['Requests', 'Active', 'Upcoming', 'Past', 'Cancelled'];
const TAB_LABEL: Record<StaySection, string> = {
  Active: 'Active',
  Upcoming: 'Upcoming',
  Requests: 'Requests',
  Past: 'Past',
  Cancelled: 'Cancelled & expired',
};
const EMPTY_TEXT: Record<StaySection, string> = {
  Active: 'Current stays and settlements in progress appear here.',
  Upcoming: 'Accepted future stays and payments due appear here.',
  Requests: 'When you request a stay, it appears here while the host decides.',
  Past: 'Completed stays move here after check-out so you can leave a review.',
  Cancelled: 'Declined, withdrawn, cancelled and expired bookings are listed here.',
};

type TripsViewProps = {
  target?: string;
  adapter: HoloHomesAdapter;
  bookings: BookingView[];
  listingsByHash: Record<ActionHash, Listing>;
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  reviewedBookingHashes: Set<ActionHash>;
  identityLinks: IdentityLink[];
  currency: CurrencyCode;
  /** Unread private messages per booking (request hash). */
  unreadMessagesByThread?: Record<ActionHash, number>;
  /** Opens the booking's private conversation (App's shared drawer). */
  onOpenConversation: (booking: BookingView) => void;
  onOpenListing: (listingHash: ActionHash) => void;
  onOpenIdentity: () => void;
  onReviewSubmitted: () => Promise<void>;
  onToast: (message: string, isError?: boolean) => void;
};

export function TripsView({
  adapter,
  target,
  bookings,
  listingsByHash,
  photosByHash,
  reviewedBookingHashes,
  identityLinks,
  currency,
  unreadMessagesByThread = {},
  onOpenConversation,
  onOpenListing,
  onOpenIdentity,
  onReviewSubmitted,
  onToast,
}: TripsViewProps) {
  const [selected, select] = useState<StaySection>();
  const [following, setFollowing] = useState(target);
  const [reviewTarget, setReviewTarget] = useState<BookingView | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewText, setReviewText] = useState('');
  const [submittingReview, setSubmittingReview] = useState(false);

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

  const grouped: Record<StaySection, BookingView[]> = {
    Active: [],
    Upcoming: [],
    Requests: [],
    Past: [],
    Cancelled: [],
  };

  for (const booking of bookings) {
    grouped[staySection(lifecycleOf(booking))].push(booking);
  }
  // The open cancellation & arrival dialogs follow the latest view of their booking.
  const cancelBooking = cancelTarget
    ? (bookings.find((b) => b.request_hash === cancelTarget.request_hash) ?? cancelTarget)
    : null;
  const arrivalBooking = arrivalTarget
    ? (bookings.find((b) => b.request_hash === arrivalTarget.request_hash) ?? arrivalTarget)
    : null;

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

  const focused = bookings.find(b => b.request_hash === following);
  const activeTab = focused ? staySection(lifecycleOf(focused)) : selected ??
    (bookings.some(b => lifecycleOf(b).actions.can_pay) ? 'Upcoming' :
    (['Active', 'Upcoming', 'Requests', 'Past', 'Cancelled'] as const).find(tab => grouped[tab].length) ?? 'Requests');
  const visibleBookings = grouped[activeTab].sort((a,b) =>
    Number(lifecycleOf(b).actions.can_pay) - Number(lifecycleOf(a).actions.can_pay));
  useEffect(() => {
    if (!following) return;
    const card = document.getElementById('trip-' + following);
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: 'start' });
  }, [following, activeTab, !!focused]);

  return (
    <div className="mx-auto max-w-[1100px] px-4 pb-8 pt-3 md:py-8 md:pb-24 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4 md:border-b md:border-[#E8E2D9] md:pb-5">
        <div className="sr-only md:not-sr-only">
          <h1 className="font-editorial text-2xl font-semibold text-[#231D1A] sm:text-3xl">
            My Trips
          </h1>
        </div>

        <div
          role="tablist" onKeyDown={navigateTabs}
          aria-label="Booking status tabs"
          className="no-scrollbar -mx-4 flex w-screen max-w-none gap-2 overflow-x-auto px-4 md:mx-0 md:inline-flex md:w-auto md:gap-1 md:rounded-xl md:border md:border-[#E8E2D9] md:bg-[#F4EDE4] md:p-1"
        >
          {TRIP_GROUPS.map((tab) => (
            <button
              key={tab}
              type="button"
              role="tab"
              aria-selected={activeTab === tab}
              onClick={() => { setFollowing(undefined); select(tab); }}
              className={`shrink-0 rounded-full border px-4 py-2.5 text-center text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer tabular-nums md:rounded-lg md:border-0 md:px-3.5 md:py-2 ${
                activeTab === tab
                  ? 'border-[#2B2320] bg-[#2B2320] text-white md:bg-white md:text-[#231D1A] md:shadow-xs'
                  : 'border-[#E8E2D9] bg-white text-[#6B625C] hover:text-[#231D1A] md:bg-transparent'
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
        <div className="mt-4 space-y-5 md:mt-6 md:space-y-4">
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
              !!booking.review_hash || lc.review.already_reviewed || reviewedBookingHashes.has(booking.request_hash);
            // Why a review is not open yet, for stays that will (or may) become reviewable.
            const reviewNote =
              !alreadyReviewed && !lc.actions.can_review && lc.stay_confirmed && lc.review.reason
                ? lc.review.reason
                : null;

            return (
              <article id={'trip-' + booking.request_hash} tabIndex={-1} style={{scrollMarginTop: 100}}
                key={booking.request_hash}
                className="overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-[0_2px_8px_rgba(35,29,26,0.04)] sm:grid sm:grid-cols-[240px_1fr]"
              >
                <div className="aspect-[2/1] overflow-hidden bg-[#EFECE5] sm:aspect-auto sm:h-full">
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

                <div className="min-w-0 p-4">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <LifecycleBadge lifecycle={lc} viewer="guest" />
                      <span className="text-xs font-semibold text-[#231D1A] tabular-nums">
                        {formatUnixUsDate(booking.request.check_in)} – {formatUnixUsDate(booking.request.check_out)}
                      </span>
                    </div>

                    <h2 className="mt-1.5 font-editorial text-lg font-semibold text-[#231D1A]">
                      <button
                        type="button"
                        onClick={() => onOpenListing(booking.request.listing_hash)}
                        className="text-left transition-colors hover:text-[#B86B21] cursor-pointer"
                      >
                        {listing?.title ?? 'Your stay'}
                      </button>
                    </h2>

                    <p className="mt-1 text-xs text-[#6B625C] tabular-nums">
                      {nights}{' '}
                      {nights === 1 ? 'night' : 'nights'} · {booking.request.guests}{' '}
                      {booking.request.guests === 1 ? 'guest' : 'guests'} ·{' '}
                      {booking.projection?.money ? (
                        <span>Total {booking.projection.money.guest_total} {booking.projection.money.currency ?? booking.projection.money.listing_currency}</span>
                      ) : signedTerms && lc.actions.can_pay ? (
                        <span>{signedTerms.currency} escrow</span>
                      ) : signedTerms ? (
                        <span data-testid="trip-signed-total">
                          Total {signedTerms.total} {signedTerms.currency} (signed terms)
                        </span>
                      ) : isAccepted ? (
                        <span data-testid="trip-estimated-price">
                          Current estimate {formattedTotal.text}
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

                    {activeTab !== 'Past' && correctionByHash[booking.request_hash] && (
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

                  <div className="mt-4 flex flex-wrap items-center gap-2.5 max-sm:[&>button]:min-h-11 max-sm:[&>button]:flex-1 max-sm:[&>button]:justify-center max-sm:[&>button]:whitespace-nowrap border-t border-[#F0EAE1] pt-4">
                    <button
                      type="button"
                      data-testid={`open-arrival-guide-${booking.request_hash}`}
                      onClick={() => setArrivalTarget(booking)}
                      className={`inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                        booking.request.check_out <= Date.now() * 1000
                          ? 'order-last text-[#6B625C] underline'
                          : lc.status === 'Confirmed' || lc.status === 'CheckedIn' || lc.status === 'AcceptedNoEscrow'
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
                      onClick={() => onOpenConversation(booking)}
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
                      onChanged={async () => { setFollowing(booking.request_hash); await onReviewSubmitted(); }}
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
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#2B2320]/45 sm:p-4 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-lg rounded-t-3xl border border-[#E8E2D9] bg-white p-6 sm:rounded-2xl shadow-2xl">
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
            onOpenConversation(target);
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
