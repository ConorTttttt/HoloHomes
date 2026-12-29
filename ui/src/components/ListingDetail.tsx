import { GuestTerms, useGuestTerms } from '../features/booking/GuestTerms';
import { feedback, type Agreements } from '../features/booking/agreements';
import type {RequestBookingV2Output} from '../contracts/bookingAgreementsV2';
import { orders, visibleReviews, type ReviewOrder } from '../lib/reviews';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Calendar,
  CalendarCheck2,
  Compass,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Coins,
  Eye,
  EyeOff,
  Heart,
  MapPin,
  MessageSquare,
  ShieldCheck,
  Star,
  Tag,
  Users,
  X,
} from 'lucide-react';
import {
  countNights,
  formatRangeShort,
  formatUnixUsDate,
  hasBusyConflict,
  isDayBusy,
  isoDateToUnixUs,
  rangesOverlap,
  relativeIsoDate,
  unixUsToIsoDate,
} from '../lib/dates';
import { formatDefaultBookingMessage } from '../lib/notifications';
import { formatHfAmount, formatMoney, type CurrencyCode } from '../lib/currency';
import {
  calculateDetailedStayPricing,
  formatCalendarCellPrice,
  getNightlyDayQuote,
} from '../lib/pricing';
import { buildCancellationTimeline, CANCELLATION_POLICY_TIERS } from '../lib/cancellation';
import { resolveReviewerDisplayName } from '../lib/reviewers';
import { PhotoImg } from './PhotoImg';
import { PropertyGallery } from '../features/media/PropertyGallery';
import { PropertyAreaMap } from './PropertyAreaMap';
import { parseAreaLabel } from '../lib/geocode';
import { approximateArea } from '../lib/approxArea';
import { SettlementNotice, settlementUnit } from '../features/payment/SettlementNotice';
import { EscrowQuoteSummary, useEscrowQuote } from '../unyt/EscrowQuote';
import { rememberShownQuote } from '../lib/quoteMemory';
import { shortKey } from './Header';
import type {
  BookingView,
  BusyRange,
  ListingMatch,
  ListingPhoto,
  ListingReviews,
} from '../adapters/HoloHomesAdapter';

type ListingDetailProps = {
  agreements?: Agreements;
  onRequested: () => Promise<void>;
  match: ListingMatch;
  photos: ListingPhoto[];
  reviews: ListingReviews;
  busyRanges: BusyRange[];
  pendingRequestsForListing?: BookingView[];
  myAgent?: string;
  currency: CurrencyCode;
  hostVerified: boolean;
  hostVaultAgent: string | null;
  isSaved: boolean;
  onToggleSave: (hash: string) => void;
  initialCheckInUs: number | null;
  initialCheckOutUs: number | null;
  initialGuests: number;
  onBack: () => void;
  onRequestBooking: (payload: {
    listing_hash: string;
    check_in: number;
    check_out: number;
    guests: number;
    message: string;
  }) => Promise<string | void>;
  onGoToTrips: (hash?: string) => void;
  /** Opens this guest's private enquiry with the host. Absent: no Contact Host button. */
  onContactHost?: () => void;
  previewMode?: boolean;
};

const WEEKDAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

function buildMonthGrid(year: number, monthIndex: number): (string | null)[] {
  const firstDay = new Date(Date.UTC(year, monthIndex, 1));
  const startDow = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
  const cells: (string | null)[] = [];
  for (let i = 0; i < startDow; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(
      `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    );
  }
  return cells;
}

export function ListingDetail({
  agreements, onRequested,
  match,
  photos,
  reviews,
  busyRanges,
  pendingRequestsForListing = [],
  myAgent,
  currency,
  hostVerified,
  hostVaultAgent,
  isSaved,
  onToggleSave,
  onContactHost,
  initialCheckInUs,
  initialCheckOutUs,
  initialGuests,
  onBack,
  onRequestBooking,
  onGoToTrips,
  previewMode = false,
}: ListingDetailProps) {
  const todayIso = useMemo(() => relativeIsoDate(0), []);
  const [checkInUs, setCheckInUs] = useState<number | null>(initialCheckInUs);
  const [checkOutUs, setCheckOutUs] = useState<number | null>(initialCheckOutUs);
  const [guests, setGuests] = useState<number>(
    Math.min(Math.max(1, initialGuests), match.listing.max_guests),
  );
  const terms = useGuestTerms(agreements, {listing_hash:match.listing_hash,check_in:checkInUs,check_out:checkOutUs,guests});
  const [outcome,setOutcome] = useState<RequestBookingV2Output>();
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewOrder, setReviewOrder] = useState<ReviewOrder>('Newest');
  const [rating, setRating] = useState(0);
  const [search, setSearch] = useState('');
  const results = visibleReviews(reviews.reviews, reviewOrder, rating, search);
  const [submittedHash, setSubmittedHash] = useState<string>();
  const [bookingSubmitted, setBookingSubmitted] = useState(false);

  const [calMonth, setCalMonth] = useState(() => {
    const base = initialCheckInUs ? new Date(Math.floor(initialCheckInUs / 1000)) : new Date();
    return { year: base.getUTCFullYear(), month: base.getUTCMonth() };
  });

  const [policyModalOpen, setPolicyModalOpen] = useState(false);
  const [breakdownExpanded, setBreakdownExpanded] = useState(false);

  // Once the photos have scrolled away, the phone's floating buttons become a title bar.
  const [pastPhotos, setPastPhotos] = useState(false);
  useEffect(() => {
    const update = () => setPastPhotos(window.scrollY > 260);
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  // The phone's booking bar leads to the booking card, and leaves once the card is on screen.
  const bookingRef = useRef<HTMLElement>(null);
  const [bookingInView, setBookingInView] = useState(false);
  useEffect(() => {
    if (!bookingRef.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setBookingInView(entry.isIntersecting), {
      rootMargin: '0px 0px -80px 0px',
    });
    observer.observe(bookingRef.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setCheckInUs(initialCheckInUs);
    setCheckOutUs(initialCheckOutUs);
    if (initialCheckInUs) {
      const base = new Date(Math.floor(initialCheckInUs / 1000));
      setCalMonth({ year: base.getUTCFullYear(), month: base.getUTCMonth() });
    }
  }, [match.listing_hash, initialCheckInUs, initialCheckOutUs]);

  const extras = match.listing.extras;
  const cancellationPolicy = extras?.cancellation_policy ?? 'Flexible';
  const cancellationTimeline = useMemo(
    () => buildCancellationTimeline(cancellationPolicy, checkInUs),
    [cancellationPolicy, checkInUs],
  );
  const nights = checkInUs && checkOutUs ? Math.max(1, countNights(checkInUs, checkOutUs)) : 3;
  const pricing = useMemo(
    () => calculateDetailedStayPricing(extras, checkInUs, checkOutUs, nights),
    [extras, checkInUs, checkOutUs, nights],
  );

  // The authoritative escrow price for the selected stay (devnet only), refetched on any change.
  const escrowQuote = useEscrowQuote(match.listing_hash, pricing.currency, agreements ? null : checkInUs, checkOutUs, guests);

  const isHfMode = currency === 'HF';
  const showHfPrices = isHfMode && pricing.acceptsHolofuel && pricing.totalHf !== null;
  const isFiatOnlyInHfMode = isHfMode && !pricing.acceptsHolofuel;
  const effectiveFiatCurrency: CurrencyCode = isFiatOnlyInHfMode ? pricing.currency : currency;

  /** `amount` is in the listing's currency; shown in the viewer's. */
  const converted = (amount: number, hf: number | null, compact = false) => {
    if (showHfPrices && hf !== null) {
      return formatHfAmount(hf, { isEstimate: pricing.isHfEstimate, compact });
    }
    return formatMoney(amount, pricing.currency, effectiveFiatCurrency);
  };

  const fmtAmount = (amount: number) =>
    formatMoney(amount, pricing.currency, pricing.currency);
  const checkInIso = checkInUs ? unixUsToIsoDate(checkInUs) : null;
  const checkOutIso = checkOutUs ? unixUsToIsoDate(checkOutUs) : null;

  const selectionHasConflict = useMemo(() => {
    if (!checkInUs || !checkOutUs) return false;
    return hasBusyConflict(checkInUs, checkOutUs, busyRanges);
  }, [checkInUs, checkOutUs, busyRanges]);

  const overlappingPendingRequest = useMemo(() => {
    if (!checkInUs || !checkOutUs || pendingRequestsForListing.length === 0) return null;
    return (
      pendingRequestsForListing.find((req) =>
        rangesOverlap(checkInUs, checkOutUs, req.request.check_in, req.request.check_out),
      ) ?? null
    );
  }, [checkInUs, checkOutUs, pendingRequestsForListing]);

  const hasSelectedDates = Boolean(checkInUs && checkOutUs);
  const showFullBreakdown = hasSelectedDates || breakdownExpanded;

  const handleDayClick = (iso: string) => {
    if (iso < todayIso || isDayBusy(iso, busyRanges)) return;
    setError(null);
    setBookingSubmitted(false);
    const clickedUs = isoDateToUnixUs(iso);

    if (checkInUs === null || (checkInUs !== null && checkOutUs !== null)) {
      setCheckInUs(clickedUs);
      setCheckOutUs(null);
      return;
    }

    if (clickedUs <= checkInUs) {
      setCheckInUs(clickedUs);
      setCheckOutUs(null);
      return;
    }

    if (hasBusyConflict(checkInUs, clickedUs, busyRanges)) {
      setError('That date range crosses an already accepted stay. Please select consecutive open dates.');
      return;
    }

    setCheckOutUs(clickedUs);
  };

  const isListingHidden = match.listing.status === 'Archived';
  const bookingDisabledReason = previewMode
    ? 'Booking requests are disabled while previewing as a guest.'
    : isListingHidden
      ? 'This property is currently hidden by the host and is not accepting new booking requests.'
      : null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (bookingDisabledReason) {
      setError(bookingDisabledReason);
      return;
    }
    if (!checkInUs || !checkOutUs) {
      setError('Please pick check-in and check-out dates on the calendar.');
      return;
    }
    if (selectionHasConflict) {
      setError('Selected dates overlap an existing accepted booking.');
      return;
    }
    if (submitting || terms.blocked) return;
    setSubmitting(true);
    try {
      const shown = escrowQuote.state.kind === 'ready' ? escrowQuote.state.quote : null;
      const payload = {
        listing_hash: match.listing_hash,
        check_in: checkInUs,
        check_out: checkOutUs,
        guests,
        message: message.trim() || formatDefaultBookingMessage(nights, guests),
      };
      let requestHash: string | void;
      if (agreements && terms.quote && terms.quote.money) {
        const result = await agreements.request_booking_v2({...payload,
          policy_revision:terms.quote.policy?.revision ?? null, max_guest_total:terms.quote.money.guest_total,offer:terms.offer});
        requestHash = result.request_hash;
        setOutcome(result);
        void onRequested();
      } else requestHash = await onRequestBooking(payload);
      // Remember the escrow price shown, so payment can point out any change in the signed terms.
      if (shown && requestHash && escrowQuote.me) rememberShownQuote(escrowQuote.me, requestHash, shown);
      setSubmittedHash(requestHash || undefined);
      setBookingSubmitted(true);
      setMessage('');
    } catch (err) {
      setError(agreements ? feedback(err) : err instanceof Error ? err.message : 'Unable to submit booking request');
    } finally {
      setSubmitting(false);
    }
  };

  const monthTitle = new Date(Date.UTC(calMonth.year, calMonth.month, 1)).toLocaleDateString(
    'en-GB',
    { month: 'long', year: 'numeric', timeZone: 'UTC' },
  );
  const monthCells = buildMonthGrid(calMonth.year, calMonth.month);
  const baseNightlyPrice = extras?.nightly_price ?? 110;

  return (
    <div
      className={`mx-auto flex max-w-[1240px] flex-col px-4 pb-28 sm:px-6 md:block md:py-6 md:pb-24 lg:px-8 ${
        previewMode || isListingHidden ? 'pt-[calc(var(--safe-top)+72px)]' : ''
      }`}
    >
      {/* Host Preview as Guest Banner */}
      {previewMode && (
        <div
          role="status"
          data-testid="guest-preview-banner"
          className="order-first mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#B86B21]/45 bg-[#F4EDE4] px-4 py-3.5 text-xs text-[#231D1A]"
        >
          <div className="flex items-start gap-2.5">
            <Eye className="mt-0.5 h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[#231D1A]">Preview as guest</span>
                {isListingHidden && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#F59E0B]/60 bg-[#FFFBEB] px-2 py-0.5 text-[11px] font-semibold text-[#92400E]">
                    <EyeOff className="h-3 w-3" aria-hidden="true" />
                    Hidden from marketplace
                  </span>
                )}
              </div>
              <p className="text-[#6B625C] leading-snug">
                {isListingHidden
                  ? 'You are previewing a hidden property privately. Prospective guests cannot see it in search or on the map, and booking is disabled.'
                  : 'This is how prospective guests see your public listing. Private addresses, directions, and access codes are never exposed here, and booking is disabled.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="exit-guest-preview-btn"
            onClick={onBack}
            className="shrink-0 rounded-xl bg-[#2B2320] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
          >
            Back to Host Dashboard
          </button>
        </div>
      )}

      {/* Hidden-listing unavailability banner for non-preview visitors (e.g. from Saved lists) */}
      {!previewMode && isListingHidden && (
        <div
          role="status"
          data-testid="listing-unavailable-banner"
          className="order-first mb-5 flex items-start gap-2.5 rounded-2xl border border-[#F59E0B]/60 bg-[#FFFBEB] px-4 py-3 text-xs text-[#78350F]"
        >
          <EyeOff className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
          <span>
            This property is currently hidden by the host and is not accepting new booking
            requests. Existing reservations remain unaffected.
          </span>
        </div>
      )}

      {/* Top breadcrumb / back bar */}
      <div
        className={`pointer-events-none fixed inset-x-0 top-0 z-30 flex items-center justify-between gap-3 px-4 pb-2 pt-[calc(var(--safe-top)+8px)] transition-colors md:pointer-events-auto md:static md:mb-5 md:flex-wrap md:border-0 md:bg-transparent md:p-0 ${
          pastPhotos ? 'border-b border-[#E8E2D9] bg-[#FAF9F6] max-md:[&>button]:shadow-none' : ''
        }`}
      >
        <button
          type="button"
          onClick={onBack}
          className="pointer-events-auto inline-flex h-11 w-11 items-center justify-center gap-2 rounded-full border shadow-md md:h-auto md:w-auto md:rounded-xl md:shadow-none border-[#E8E2D9] bg-white text-sm font-medium text-[#231D1A] transition-colors hover:bg-[#F4EDE4] md:px-3.5 md:py-2 cursor-pointer"
        >
          <ArrowLeft className="h-5 w-5 md:h-4 md:w-4" aria-hidden="true" />
          <span className="sr-only md:not-sr-only">{previewMode ? 'Back to Host Dashboard' : 'Back to Explore'}</span>
        </button>

        {pastPhotos && (
          <span aria-hidden="true" className="min-w-0 flex-1 truncate text-center text-sm font-semibold text-[#231D1A] md:hidden">
            {match.listing.title}
          </span>
        )}

        <button
          type="button"
          onClick={() => onToggleSave(match.listing_hash)}
          aria-pressed={isSaved}
          className={`pointer-events-auto inline-flex h-11 w-11 items-center justify-center gap-1.5 rounded-full border text-xs font-semibold shadow-md transition-colors md:h-auto md:w-auto md:rounded-xl md:px-3.5 md:py-2 md:shadow-none cursor-pointer ${
            isSaved
              ? 'border-[#B86B21]/35 bg-white md:bg-[#F4EDE4] text-[#B86B21]'
              : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
          }`}
        >
          <Heart
            className={`h-5 w-5 md:h-4 md:w-4 ${isSaved ? 'fill-[#B86B21] text-[#B86B21]' : ''}`}
            aria-hidden="true"
          />
          <span className="sr-only md:not-sr-only">{isSaved ? 'Saved to trip list' : 'Save to list'}</span>
        </button>
      </div>

      {/* Title & Summary Metadata (under the photos on a phone) */}
      <div className="order-2 mb-6 md:mb-5">
        <h1 className="font-editorial text-2xl font-semibold tracking-tight text-[#231D1A] sm:text-3xl">
          {match.listing.title}
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-sm text-[#6B625C]">
          <span className="inline-flex items-center gap-1 font-semibold text-[#231D1A] tabular-nums">
            <Star className="h-4 w-4 fill-[#D97706] text-[#D97706]" aria-hidden="true" />
            {reviews.summary.average_rating !== null
              ? reviews.summary.average_rating.toFixed(2)
              : 'New'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">
            {reviews.summary.review_count}{' '}
            {reviews.summary.review_count === 1 ? 'review' : 'reviews'}
          </span>
          <span aria-hidden="true">·</span>
          <span className="inline-flex items-center gap-1">
            <MapPin className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            {extras?.neighborhood || 'Area not named by the host'}
          </span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            onClick={() => setPolicyModalOpen(true)}
            className="underline decoration-[#D4CBC0] underline-offset-2 hover:text-[#231D1A] cursor-pointer"
          >
            {cancellationPolicy} cancellation
          </button>

          {isHfMode && pricing.acceptsHolofuel && (
            <span className="inline-flex items-center gap-1 rounded-md border border-[#C7D2FE] bg-[#EEF2FF] px-2 py-0.5 text-xs font-semibold text-[#4338CA]">
              <Coins className="h-3.5 w-3.5" aria-hidden="true" />
              <span>HoloFuel demo estimate</span>
            </span>
          )}

          {pricing.hasActiveSpecialOffer && pricing.activeSpecialOfferLabel && (
            <span className="inline-flex items-center gap-1 rounded-md bg-[#B86B21] px-2 py-0.5 text-xs font-semibold text-white">
              <Tag className="h-3 w-3" aria-hidden="true" />
              <span>{pricing.activeSpecialOfferLabel}</span>
            </span>
          )}
        </div>
      </div>

      {/* Responsive Property Gallery & Fullscreen Viewer */}
      <div className="order-1">
        <PropertyGallery photos={photos} listingTitle={match.listing.title} />
      </div>

      {/* Main 2-Column Content + Sticky Booking Card */}
      <div className="isolate order-3 grid grid-cols-1 items-start gap-10 lg:grid-cols-[minmax(0,1fr)_410px]">
        {/* Left column */}
        <div className="space-y-8">
          {/* Host & Property Specs */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[#E8E2D9] pb-6">
            <div>
              <h2 className="font-editorial text-xl font-semibold text-[#231D1A]">
                {extras?.property_type ?? 'Entire place'} hosted by{' '}
                {extras?.host_name ?? shortKey(match.record.signed_action.hashed.content.author)}
              </h2>
              <p className="mt-1 text-sm text-[#6B625C]">
                Up to {match.listing.max_guests} guests · {extras?.bedrooms ?? 1}{' '}
                {(extras?.bedrooms ?? 1) === 1 ? 'bedroom' : 'bedrooms'} · {extras?.bathrooms ?? 1}{' '}
                {(extras?.bathrooms ?? 1) === 1 ? 'bath' : 'baths'} · {extras?.category ?? 'Unique'}
              </p>
            </div>
            {onContactHost && myAgent !== match.record.signed_action.hashed.content.author && (
              <button
                type="button"
                onClick={onContactHost}
                data-testid="contact-host"
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Contact host</span>
              </button>
            )}
          </div>

          {/* Host Discounts & Stay Perks */}
          {(extras?.discounts?.weekly_percent ||
            extras?.discounts?.monthly_percent ||
            extras?.discounts?.special_offer) && (
            <section className="rounded-2xl border border-[#B86B21]/25 bg-[#F4EDE4]/70 p-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#B86B21]">
                <Tag className="h-4 w-4" aria-hidden="true" />
                <span>Available host discounts</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-xs text-[#231D1A]">
                {extras.discounts.special_offer && (
                  <span className="rounded-lg bg-white px-2.5 py-1 font-semibold text-[#B86B21] shadow-2xs">
                    {extras.discounts.special_offer.label}
                  </span>
                )}
                {extras.discounts.weekly_percent ? (
                  <span className="rounded-lg bg-white px-2.5 py-1 font-medium text-[#231D1A] shadow-2xs">
                    {extras.discounts.weekly_percent}% off 7+ nights
                  </span>
                ) : null}
                {extras.discounts.monthly_percent ? (
                  <span className="rounded-lg bg-white px-2.5 py-1 font-medium text-[#231D1A] shadow-2xs">
                    {extras.discounts.monthly_percent}% off 28+ nights
                  </span>
                ) : null}
              </div>
            </section>
          )}

          {/* Host Trust & Verification Strip */}
          <section
            aria-label="Host verification summary"
            className="rounded-2xl border border-[#E8E2D9] bg-[#F4EDE4]/55 p-5"
          >
            <div className="flex items-start gap-3.5">
              <div
                className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                  hostVerified
                    ? 'border border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                    : 'bg-white text-[#6B625C]'
                }`}
              >
                <ShieldCheck className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-semibold text-[#231D1A]">
                    {hostVerified ? 'Verified Host' : 'Direct Peer-to-Peer Host'}
                  </h3>
                  {hostVerified && hostVaultAgent && (
                    <span className="inline-flex items-center rounded-full border border-[#C5E5D4] bg-[#E7F4ED] px-2 py-0.5 text-[11px] font-semibold text-[#1F6E4A]">
                      Verified via Flowsta
                    </span>
                  )}
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
                  {reviews.summary.review_count > 0 ? (
                    <>
                      <strong className="font-semibold text-[#231D1A] tabular-nums">
                        {reviews.summary.verified_review_count} of {reviews.summary.review_count}
                      </strong>{' '}
                      guest {reviews.summary.review_count === 1 ? 'review' : 'reviews'} verified
                      via Flowsta. Bookings are confirmed directly between guest and host.
                    </>
                  ) : (
                    'Be the first guest to leave a verified review after staying here.'
                  )}
                </p>
              </div>
            </div>
          </section>

          {/* Visual Cancellation Policy Section */}
          <section
            aria-label="Cancellation policy"
            data-testid="detail-cancellation-section"
            className="rounded-2xl border border-[#E8E2D9] bg-white p-5"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarCheck2 className="h-4 w-4 text-[#1F6E4A]" aria-hidden="true" />
                <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
                  Cancellation policy · {cancellationPolicy}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPolicyModalOpen(true)}
                className="text-xs font-semibold text-[#B86B21] underline underline-offset-2 hover:text-[#9A5718] cursor-pointer"
              >
                Full policy
              </button>
            </div>

            <p className="mt-2 text-sm font-medium text-[#231D1A]">
              {cancellationTimeline.headline}
            </p>
            <p className="mt-0.5 text-xs leading-relaxed text-[#6B625C]">
              {cancellationTimeline.subline}
            </p>

            {/* Compact 3-Stage Visual Refund Bar */}
            <div className="mt-4 grid grid-cols-3 gap-1.5">
              {cancellationTimeline.stages.map((stage) => {
                const barColor =
                  stage.tone === 'full'
                    ? 'bg-[#1F6E4A]'
                    : stage.tone === 'partial'
                      ? 'bg-[#B86B21]'
                      : 'bg-[#D4CBC0]';
                const textColor =
                  stage.tone === 'full'
                    ? 'text-[#1F6E4A]'
                    : stage.tone === 'partial'
                      ? 'text-[#9A5718]'
                      : 'text-[#6B625C]';
                return (
                  <div key={stage.label} className="min-w-0">
                    <div className={`h-2 w-full rounded-full ${barColor}`} />
                    <div className={`mt-1.5 text-[11px] font-semibold ${textColor} truncate`}>
                      {stage.refundLabel}
                    </div>
                    <div className="text-[11px] font-medium text-[#231D1A] truncate">
                      {stage.dateLabel}
                    </div>
                    <div className="text-[10px] text-[#6B625C] truncate">{stage.label}</div>
                  </div>
                );
              })}
            </div>
          </section>

          {/* Description */}
          <section className="border-b border-[#E8E2D9] pb-8">
            <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">About this stay</h2>
            <p className="mt-3 max-w-[68ch] whitespace-pre-wrap text-[15px] leading-relaxed text-[#231D1A]/85">
              {match.listing.description}
            </p>
          </section>

          {/* Amenities */}
          {extras && extras.amenities.length > 0 && (
            <section className="border-b border-[#E8E2D9] pb-8">
              <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
                What this place offers
              </h2>
              <ul className="mt-4 grid grid-cols-2 gap-y-3 gap-x-6 sm:grid-cols-3">
                {extras.amenities.map((amenity) => (
                  <li key={amenity} className="flex items-center gap-2.5 text-sm text-[#231D1A]">
                    <Check className="h-4 w-4 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                    <span>{amenity}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <WhereYoullBe location={match.listing.location} publicCell={match.listing.h3_cell} label={extras?.neighborhood} />

          {/* Reviews Section */}
          <section aria-label="Guest reviews">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-editorial text-lg font-semibold text-[#231D1A]">
                Guest Reviews
              </h2>
              <div className="text-xs text-[#6B625C] tabular-nums">
                {reviews.summary.verified_review_count} verified via Flowsta ·{' '}
                {reviews.summary.review_count} total
              </div>
            </div>

            {reviews.reviews.length === 0 ? (
              <p className="mt-4 rounded-2xl border border-[#E8E2D9] bg-white p-6 text-sm text-[#6B625C]">
                No reviews yet. Eligible guests can review after checkout.
              </p>
            ) : (
              <div className="mt-5 divide-y divide-[#E8E2D9]">
                <div className="grid gap-4 pb-4 sm:grid-cols-2">
                  <div aria-label="Rating distribution" role="group">
                    {[5,4,3,2,1].map(n => {
                      const count = reviews.reviews.filter(r => r.review.rating === n).length;
                      return <button key={n} type="button" aria-pressed={rating === n}
                        aria-label={n + ' stars, ' + count + ' reviews'} onClick={() => setRating(rating === n ? 0 : n)}
                        className="flex min-h-8 w-full items-center gap-2 rounded-lg px-2 text-sm hover:bg-[#FAF9F6] aria-pressed:bg-[#F4EDE4]">
                        {n} ★ <span className="h-2 flex-1 overflow-hidden rounded-full bg-[#E8E2D9]">
                          <span className="block h-full bg-[#B86B21]" style={{width: (100 * count / reviews.reviews.length) + '%'}} />
                        </span>{count}
                      </button>;
                    })}
                  </div>
                  <div className="flex flex-col gap-2 text-sm">
                    <input type="search" aria-label="Search reviews" placeholder="Search reviews" className="rounded-xl border border-[#D4CBC0] p-2.5" value={search} onChange={e => setSearch(e.target.value)} />
                    <select aria-label="Sort reviews" className="rounded-xl border border-[#D4CBC0] p-2.5" value={reviewOrder} onChange={e => setReviewOrder(e.target.value as ReviewOrder)}>
                      {orders.map(item => <option key={item}>{item}</option>)}
                    </select>
                    <p role="status">{results.length ? results.length + ' of ' + reviews.reviews.length + ' reviews' : 'No matching reviews. Try another rating or search.'}</p>
                    {(search || rating > 0) && <button className="text-left underline" onClick={() => { setRating(0); setSearch(''); }}>Clear review filters</button>}
                  </div>
                </div>
                {results.map((rev) => (
                  <article key={rev.review_hash} className="py-5 first:pt-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          title={`Verified agent ID: ${shortKey(rev.reviewer)}`}
                          data-reviewer-key={shortKey(rev.reviewer)}
                          className="text-sm font-semibold text-[#231D1A]"
                        >
                          {resolveReviewerDisplayName(rev.reviewer, myAgent)}
                        </span>
                        <span aria-hidden="true" className="text-[#D4CBC0]">·</span>
                        <span className="text-xs text-[#6B625C]">
                          {formatUnixUsDate(rev.created_at)}
                        </span>
                        {rev.flowsta_identity && (
                          <>
                            <span aria-hidden="true" className="text-[#D4CBC0]">·</span>
                            <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1F6E4A]">
                              ✓ Verified via Flowsta
                            </span>
                          </>
                        )}
                      </div>

                      <div
                        className="flex items-center gap-0.5 text-xs font-semibold text-[#231D1A] tabular-nums"
                        aria-label={`${rev.review.rating} out of 5 stars`}
                      >
                        <Star className="h-3.5 w-3.5 fill-[#D97706] text-[#D97706]" aria-hidden="true" />
                        <span>{rev.review.rating}.0</span>
                      </div>
                    </div>
                    <p className="mt-2.5 text-sm leading-relaxed text-[#231D1A]/85">
                      {rev.review.text}
                    </p>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* Sticky Booking Card */}
        <aside ref={bookingRef} id="booking" className="scroll-mt-20 lg:sticky lg:top-24">
          <div className="rounded-2xl border border-[#E8E2D9] bg-white p-5 shadow-[0_8px_28px_rgba(35,29,26,0.07)]">
            <div className="flex items-baseline justify-between gap-2 border-b border-[#E8E2D9] pb-4">
              <div className="flex flex-wrap items-baseline gap-1.5 tabular-nums">
                {pricing.discountAmount > 0 && (
                  <span className="text-sm font-medium text-[#6B625C] line-through">
                    {fmtAmount(pricing.originalNightlyAvg)}
                  </span>
                )}
                <span className="text-2xl font-bold text-[#231D1A]">
                  {fmtAmount(pricing.nightlyAvg)}
                </span>
                <span className="text-sm text-[#6B625C]">/ night avg</span>
              </div>
              <span className="text-xs font-semibold text-[#6B625C]" data-testid="listing-price-currency">
                {terms.quote?.money && !terms.quote.money.currency ? pricing.currency : settlementUnit(pricing.currency) + ' escrow'}
              </span>
            </div>

            {isHfMode && (
              <div data-testid="hf-estimate-note" className="mt-3 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF]/60 px-3 py-2 text-xs text-[#3730A3]">
                {showHfPrices ? (
                  <>
                    <strong className="font-semibold">HoloFuel amounts are demo estimates</strong> for comparison only. HoloFuel
                    payment is not available: this stay is paid in {settlementUnit(pricing.currency)} test credits.
                  </>
                ) : (
                  <>This host shows no HoloFuel estimate, so prices are shown in {pricing.currency}.</>
                )}
              </div>
            )}

            {bookingSubmitted ? null : overlappingPendingRequest ? (
              <div
                role="status"
                data-testid="pending-overlap-warning"
                className="mt-3 flex items-start gap-2.5 rounded-xl border border-[#B86B21]/35 bg-[#F4EDE4]/90 px-3.5 py-2.5 text-xs text-[#6B4212]"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="leading-snug">
                    <strong className="font-semibold text-[#231D1A]">
                      Pending request overlap:
                    </strong>{' '}
                    You already have a pending booking request for{' '}
                    <span className="font-semibold text-[#231D1A]">
                      {formatRangeShort(
                        overlappingPendingRequest.request.check_in,
                        overlappingPendingRequest.request.check_out,
                      )}
                    </span>{' '}
                    on this stay.
                  </p>
                  <button
                    type="button"
                    onClick={() => onGoToTrips(overlappingPendingRequest.request_hash)}
                    className="font-semibold text-[#B86B21] underline underline-offset-2 hover:text-[#9A5718] cursor-pointer"
                  >
                    Manage or withdraw in My Trips
                  </button>
                </div>
              </div>
            ) : pendingRequestsForListing.length > 0 ? (
              <div
                data-testid="pending-existing-notice"
                className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-[#B86B21]/30 bg-[#F4EDE4]/75 px-3 py-2 text-xs text-[#6B4212]"
              >
                <span className="min-w-0 truncate">
                  Active pending request:{' '}
                  <strong className="font-semibold text-[#231D1A]">
                    {formatRangeShort(
                      pendingRequestsForListing[0].request.check_in,
                      pendingRequestsForListing[0].request.check_out,
                    )}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={() => onGoToTrips(pendingRequestsForListing[0].request_hash)}
                  className="shrink-0 font-semibold text-[#B86B21] underline underline-offset-2 hover:text-[#9A5718] cursor-pointer"
                >
                  View trip
                </button>
              </div>
            ) : null}

            {bookingSubmitted ? (
              <div className="mt-5 space-y-4 rounded-xl border border-[#C5E5D4] bg-[#E7F4ED] p-4">
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                  <div>
                    <h3 className="text-sm font-semibold text-[#231D1A]">
                      {outcome?.auto_accept === 'Accepted' ? 'Request accepted' : 'Booking request sent to host'}
                    </h3>
                    <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
                      {outcome?.auto_accept_reason || (outcome?.auto_accept === 'Accepted'
                        ? 'Check your trip for payment and arrival details.'
                        : outcome?.auto_accept === 'HostOffline' ? 'Your host is offline. Check Trips for updates.' : 'Waiting for a decision from your host.')}
                    </p>
                    {agreements && outcome?.auto_accept === 'PendingHost' && (
                      <button
                        type="button"
                        className="mt-1.5 text-xs font-semibold text-[#1F6E4A] underline cursor-pointer"
                        onClick={async () => {
                          try {
                            const next = await agreements.retry_auto_accept(outcome.request_hash);
                            setOutcome(next);
                            void onRequested();
                          } catch (err) {
                            setError(feedback(err));
                          }
                        }}
                      >
                        Retry automatic acceptance
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => onGoToTrips(submittedHash)}
                    className="flex-1 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                  >
                    View in My Trips
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="mt-4 space-y-4">
                {/* Interactive Monthly Availability Calendar with Per-Night Pricing inside every open cell */}
                <div>
                  <div className="mb-2 flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#231D1A]">
                      <Calendar className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                      Select available dates
                    </span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          setCalMonth((prev) =>
                            prev.month === 0
                              ? { year: prev.year - 1, month: 11 }
                              : { year: prev.year, month: prev.month - 1 },
                          )
                        }
                        aria-label="Previous availability month"
                        className="rounded-lg border border-[#E8E2D9] p-1 text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="min-w-[112px] text-center text-xs font-semibold text-[#231D1A]">
                        {monthTitle}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setCalMonth((prev) =>
                            prev.month === 11
                              ? { year: prev.year + 1, month: 0 }
                              : { year: prev.year, month: prev.month + 1 },
                          )
                        }
                        aria-label="Next availability month"
                        className="rounded-lg border border-[#E8E2D9] p-1 text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>

                  <div
                    data-testid="property-availability-calendar"
                    className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-2.5"
                  >
                    <div className="grid grid-cols-7 gap-1 text-center text-[11px] font-medium text-[#6B625C]">
                      {WEEKDAYS.map((d) => (
                        <div key={d} className="py-1">
                          {d}
                        </div>
                      ))}
                    </div>
                    <div className="mt-1 grid grid-cols-7 gap-1">
                      {monthCells.map((iso, idx) => {
                        if (!iso) return <div key={`blank-${idx}`} />;
                        const past = iso < todayIso;
                        const busy = isDayBusy(iso, busyRanges);
                        const disabled = past || busy;
                        const isStart = iso === checkInIso;
                        const isEnd = iso === checkOutIso;
                        const inRange =
                          checkInIso !== null &&
                          checkOutIso !== null &&
                          iso > checkInIso &&
                          iso < checkOutIso;

                        const dayQuote = !disabled ? getNightlyDayQuote(iso, extras) : null;
                        const isDiscountedDay =
                          dayQuote !== null &&
                          (dayQuote.discountPercent > 0 || dayQuote.discountedPrice < baseNightlyPrice);
                        const cellPriceLabel = dayQuote
                          ? formatCalendarCellPrice(dayQuote, showHfPrices ? 'HF' : effectiveFiatCurrency)
                          : null;

                        return (
                          <button
                            key={iso}
                            type="button"
                            disabled={disabled}
                            onClick={() => handleDayClick(iso)}
                            title={
                              busy
                                ? 'Booked (confirmed busy range)'
                                : dayQuote
                                  ? `${iso} · ${cellPriceLabel}/night${dayQuote.isWeekend ? ' (weekend)' : ''}${dayQuote.discountLabel ? ` · ${dayQuote.discountLabel}` : ''}`
                                  : iso
                            }
                            aria-label={`${iso}${busy ? ' unavailable' : cellPriceLabel ? ` ${cellPriceLabel}` : ''}`}
                            className={`flex h-11 w-full flex-col items-center justify-center rounded-lg px-0.5 leading-tight tabular-nums transition-colors ${
                              busy
                                ? 'cursor-not-allowed bg-[#E8E2D9] text-[#9A9387] line-through'
                                : past
                                  ? 'cursor-not-allowed text-[#D4CBC0] line-through'
                                  : isStart || isEnd
                                    ? 'bg-[#2B2320] text-white cursor-pointer'
                                    : inRange
                                      ? 'bg-[#F4EDE4] text-[#231D1A] cursor-pointer'
                                      : isDiscountedDay
                                        ? 'bg-[#F4EDE4]/65 text-[#231D1A] hover:border hover:border-[#B86B21] cursor-pointer'
                                        : 'bg-white text-[#231D1A] hover:border hover:border-[#B86B21] cursor-pointer'
                            }`}
                          >
                            <span className="text-[11px] font-semibold">{Number(iso.slice(8))}</span>
                            {!disabled && cellPriceLabel && (
                              <span
                                className={`mt-0.5 text-[9px] font-medium tracking-tight ${
                                  isStart || isEnd
                                    ? 'text-white/90'
                                    : isDiscountedDay
                                      ? 'text-[#B86B21] font-semibold'
                                      : 'text-[#6B625C]'
                                }`}
                              >
                                {cellPriceLabel}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6B625C]">
                      <span>
                        {checkInUs && checkOutUs
                          ? `${formatRangeShort(checkInUs, checkOutUs)} (${nights} nts)`
                          : checkInUs
                            ? `Check-in: ${unixUsToIsoDate(checkInUs)}`
                            : 'Choose check-in and check-out'}
                      </span>
                      <div className="flex items-center gap-2.5">
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-xs bg-[#F4EDE4] border border-[#B86B21]/40" />
                          Deal
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="h-2.5 w-2.5 rounded-xs bg-[#E8E2D9]" />
                          Booked
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Guest selector */}
                <label className="block">
                  <span className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-[#231D1A]">
                    <Users className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
                    Guests (max {match.listing.max_guests})
                  </span>
                  <select
                    value={guests}
                    onChange={(e) => setGuests(Number(e.target.value))}
                    className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2.5 text-sm font-medium text-[#231D1A] cursor-pointer"
                  >
                    {Array.from({ length: match.listing.max_guests }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n} {n === 1 ? 'guest' : 'guests'}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Message to host */}
                <label className="block">
                  <span className="mb-1 block text-xs font-semibold text-[#231D1A]">
                    Message to host <span className="font-normal text-[#6B625C]">· private, end-to-end encrypted</span>
                  </span>
                  <textarea
                    rows={2}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    placeholder="Introduce yourself and share your arrival plans..."
                    className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm text-[#231D1A] placeholder:text-[#9A9387] focus:border-[#B86B21] focus:outline-none"
                  />
                </label>

                {/* Compact Estimate Summary (before dates chosen) OR Full Itemised Breakdown */}
                <GuestTerms enabled={!!agreements} terms={terms} />
                {!agreements && <>
                {escrowQuote.state.kind === 'ready' ? null : !showFullBreakdown ? (
                  <div
                    data-testid="compact-price-summary"
                    className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-xs tabular-nums"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-[#231D1A]">
                          Estimated {pricing.nights}-night stay
                        </div>
                        <div className="text-[11px] text-[#6B625C]">
                          Nights and cleaning · select dates for a dated estimate
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="text-sm font-bold text-[#231D1A]">
                          {fmtAmount(pricing.total)}
                        </span>
                        <button
                          type="button"
                          onClick={() => setBreakdownExpanded(true)}
                          aria-expanded={false}
                          aria-label="Show price breakdown details"
                          className="inline-flex items-center gap-0.5 rounded-lg border border-[#E8E2D9] bg-white px-2 py-1 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                        >
                          <span>Details</span>
                          <ChevronDown className="h-3 w-3" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div
                    data-testid="full-price-breakdown"
                    className="space-y-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 text-xs tabular-nums"
                  >
                    {hasSelectedDates && (
                      <div
                        data-testid="estimate-label"
                        className="border-b border-[#E8E2D9] pb-1.5 text-[11px] font-semibold text-[#6B625C]"
                      >
                        Estimate for these dates · the host's accepted terms are final
                      </div>
                    )}
                    {!hasSelectedDates && (
                      <div className="flex items-center justify-between border-b border-[#E8E2D9] pb-1.5 text-[11px] text-[#6B625C]">
                        <span>Estimated {pricing.nights}-night stay · select dates for a dated estimate</span>
                        <button
                          type="button"
                          onClick={() => setBreakdownExpanded(false)}
                          className="font-semibold text-[#231D1A] underline underline-offset-2 cursor-pointer"
                        >
                          Hide
                        </button>
                      </div>
                    )}
                    <div className="flex justify-between text-[#231D1A]">
                      <span>
                        {pricing.nights} {pricing.nights === 1 ? 'night' : 'nights'} (per-day rates)
                      </span>
                      <span>{fmtAmount(pricing.originalSubtotal)}</span>
                    </div>

                    {pricing.discountAmount > 0 && pricing.discountLabel && (
                      <div className="flex justify-between font-semibold text-[#B86B21]">
                        <span>{pricing.discountLabel}</span>
                        <span>−{fmtAmount(pricing.discountAmount)}</span>
                      </div>
                    )}

                    <div className="flex justify-between text-[#231D1A]">
                      <span>Cleaning fee</span>
                      <span>{fmtAmount(pricing.cleaningFee)}</span>
                    </div>

                    <div
                      data-testid="estimate-stay-price"
                      className="flex items-baseline justify-between border-t border-[#E8E2D9] pt-2 text-sm font-bold text-[#231D1A]"
                    >
                      <span>Stay price ({pricing.currency})</span>
                      <div className="flex items-baseline gap-1.5">
                        {pricing.discountAmount > 0 && (
                          <span className="text-xs font-medium text-[#6B625C] line-through">
                            {fmtAmount(pricing.originalTotal)}
                          </span>
                        )}
                        <span>{fmtAmount(pricing.total)}</span>
                      </div>
                    </div>

                    {(showHfPrices || effectiveFiatCurrency !== pricing.currency) && (
                      <p data-testid="charged-in-listing-currency" className="text-[11px] text-[#6B625C]">
                        Indicative estimate ≈ {converted(pricing.total, pricing.totalHf)}. Priced in {pricing.currency}.
                      </p>
                    )}

                    <p className="pt-1 text-[11px] leading-snug text-[#6B625C]">
                      {escrowQuote.me !== null
                        ? 'Escrow adds its service fee and a refundable deposit: see the escrow price below for the exact amount you pay.'
                        : 'This is the price of the stay. On the test network, escrow adds its service fee and a refundable deposit when you pay.'}
                    </p>
                  </div>
                )}

                {escrowQuote.state.kind !== 'ready' && <SettlementNotice currency={pricing.currency} escrowAvailable={escrowQuote.me !== null} compact />}

                <EscrowQuoteSummary state={escrowQuote.state} />

                {escrowQuote.state.kind !== 'ready' && (
                <div
                  data-testid="checkout-cancellation-summary"
                  className="rounded-xl border border-[#E8E2D9] bg-white p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-[#231D1A] leading-snug">
                      {cancellationTimeline.headline}
                    </span>
                    <button
                      type="button"
                      onClick={() => setPolicyModalOpen(true)}
                      className="shrink-0 font-semibold text-[#B86B21] underline underline-offset-2 hover:text-[#9A5718] cursor-pointer"
                    >
                      Full policy
                    </button>
                  </div>
                  <div className="mt-2.5 grid grid-cols-3 gap-1">
                    {cancellationTimeline.stages.map((stage) => {
                      const barColor =
                        stage.tone === 'full'
                          ? 'bg-[#1F6E4A]'
                          : stage.tone === 'partial'
                            ? 'bg-[#B86B21]'
                            : 'bg-[#D4CBC0]';
                      return (
                        <div key={`chk-${stage.label}`} className="min-w-0">
                          <div className={`h-1.5 w-full rounded-full ${barColor}`} />
                          <div className="mt-1 truncate text-[10px] font-medium text-[#6B625C]">
                            {stage.dateLabel}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                )}
                </>}
                {error && (
                  <p role="alert" className="text-xs font-semibold text-[#C83E37]">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  data-testid="request-booking-submit-btn"
                  disabled={
                    terms.blocked || Boolean(bookingDisabledReason) ||
                    submitting ||
                    !checkInUs ||
                    !checkOutUs ||
                    selectionHasConflict
                  }
                  className="w-full rounded-xl bg-[#2B2320] px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer"
                >
                  {previewMode
                    ? 'Booking disabled in guest preview'
                    : isListingHidden
                      ? 'Currently unavailable'
                      : submitting
                        ? 'Sending booking request…'
                        : 'Request Booking'}
                </button>

                <p className="text-center text-[11px] leading-relaxed text-[#6B625C]">
                  {bookingDisabledReason ?? 'Check Trips for confirmation before travelling.'}
                </p>
              </form>
            )}
          </div>
        </aside>
      </div>

      {/* Expandable Full Cancellation Policy Modal */}
      {!previewMode && !isListingHidden && myAgent !== match.record.signed_action.hashed.content.author && !bookingSubmitted && !bookingInView && (
        <div
          data-testid="mobile-booking-bar"
          className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-4 border-t border-[#E8E2D9] bg-white px-4 pb-[calc(var(--safe-bottom)+12px)] pt-3 lg:hidden"
        >
          <div className="min-w-0 tabular-nums">
            <p className="truncate text-base font-bold text-[#231D1A]">
              {fmtAmount(pricing.nightlyAvg)}
              <span className="text-sm font-normal text-[#6B625C]"> / night</span>
            </p>
            <p className="truncate text-xs text-[#6B625C]">
              {checkInUs && checkOutUs ? formatRangeShort(checkInUs, checkOutUs) : 'Add dates for the total'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => bookingRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
            className="h-12 shrink-0 rounded-xl bg-[#B86B21] px-6 text-sm font-semibold text-white active:bg-[#9A5718] cursor-pointer"
          >
            {checkInUs && checkOutUs ? 'Review stay' : 'Choose dates'}
          </button>
        </div>
      )}

      {policyModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="full-cancellation-policy-title"
            className="fixed inset-0 z-[60] flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setPolicyModalOpen(false);
            }}
          >
            <div className="flex max-h-[88dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:rounded-2xl">
              <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4">
                <div>
                  <h2
                    id="full-cancellation-policy-title"
                    className="font-editorial text-xl font-semibold text-[#231D1A]"
                  >
                    {cancellationPolicy} cancellation policy
                  </h2>
                  <p className="mt-0.5 text-xs text-[#6B625C]">
                    {checkInUs
                      ? `Calculated for check-in on ${formatUnixUsDate(checkInUs)}`
                      : 'Select check-in dates on the calendar to see exact cutoff dates.'}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setPolicyModalOpen(false)}
                  aria-label="Close cancellation policy"
                  className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
                >
                  <X className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto px-5 py-5">
                {/* 3-stage visual timeline */}
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4">
                  <div className="text-sm font-semibold text-[#231D1A]">
                    {cancellationTimeline.headline}
                  </div>
                  <div className="mt-3.5 grid grid-cols-3 gap-2">
                    {cancellationTimeline.stages.map((stage) => {
                      const barColor =
                        stage.tone === 'full'
                          ? 'bg-[#1F6E4A]'
                          : stage.tone === 'partial'
                            ? 'bg-[#B86B21]'
                            : 'bg-[#D4CBC0]';
                      return (
                        <div key={`mod-${stage.label}`}>
                          <div className={`h-2 w-full rounded-full ${barColor}`} />
                          <div className="mt-1.5 text-xs font-semibold text-[#231D1A]">
                            {stage.refundLabel}
                          </div>
                          <div className="text-[11px] font-medium text-[#231D1A]">
                            {stage.dateLabel}
                          </div>
                          <div className="text-[10px] text-[#6B625C]">{stage.label}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Detailed rules */}
                <div className="space-y-2.5">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B625C]">
                    What’s covered
                  </h3>
                  <ul className="space-y-2 text-sm leading-relaxed text-[#231D1A]">
                    {cancellationTimeline.bullets.map((bullet, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <Check
                          className="mt-0.5 h-4 w-4 shrink-0 text-[#1F6E4A]"
                          aria-hidden="true"
                        />
                        <span>{bullet}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                {/* Plain summary of this tier */}
                <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 text-xs leading-relaxed text-[#6B625C]">
                  <strong className="font-semibold text-[#231D1A]">{cancellationPolicy}: </strong>
                  {CANCELLATION_POLICY_TIERS[cancellationPolicy].summary}
                </div>
              </div>

              <div className="border-t border-[#E8E2D9] px-5 py-3.5 flex justify-end">
                <button
                  type="button"
                  onClick={() => setPolicyModalOpen(false)}
                  className="rounded-xl bg-[#2B2320] px-5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                >
                  Got it
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

/**
 * "Where you'll be": the property's approximate public area (never its pin), with the
 * neighbourhood, town and country from the listing's area label.
 */
function WhereYoullBe({
  location,
  publicCell,
  label,
}: {
  location: { lat: number; lng: number };
  publicCell: string;
  label: string | undefined;
}) {
  const parts = parseAreaLabel(label);
  const area = approximateArea(location, publicCell);
  const across = (area.radiusKm * 2).toFixed(1);
  const rows: [string, string | undefined, string][] = [
    ['Neighbourhood', parts.neighbourhood, 'where-neighbourhood'],
    ['Town or city', parts.city, 'where-city'],
    ['Country', parts.country, 'where-country'],
  ];
  return (
    <section aria-labelledby="where-youll-be-heading" data-testid="where-youll-be" className="border-b border-[#E8E2D9] pb-8">
      <h2 id="where-youll-be-heading" className="font-editorial text-lg font-semibold text-[#231D1A]">
        Where you’ll be
      </h2>
      {label && <p className="mt-1 text-sm text-[#231D1A]/85">{label}</p>}
      <div className="mt-4 overflow-hidden rounded-2xl border border-[#E8E2D9] bg-[#EFECE5]">
        <PropertyAreaMap
          location={location}
          publicCell={publicCell}
          mode="approximate"
          className="h-64 w-full sm:h-80"
          testId="where-youll-be-map"
        />
      </div>
      <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-3">
        {rows.map(([name, value, testid]) => (
          <div key={name} className="rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2.5">
            <dt className="text-[11px] font-semibold uppercase tracking-wide text-[#6B625C]">{name}</dt>
            <dd data-testid={testid} className="mt-0.5 font-medium text-[#231D1A]">
              {value ?? '—'}
            </dd>
          </div>
        ))}
      </dl>
      <p data-testid="approximate-location-note" className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-[#6B625C]">
        <Compass className="mt-0.5 h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
        <span>
          Approximate location: the shaded circle (about {across} km across) shows the general area of the home, not its
          address. Your exact address, directions and access codes appear privately in your Arrival Guide once your stay
          is confirmed.
        </span>
      </p>
    </section>
  );
}
