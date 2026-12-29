import { useRef, useState } from 'react';
import {
  Calendar,
  Check,
  ChevronLeft,
  ChevronRight,
  Coins,
  Heart,
  Scale,
  ShieldCheck,
  Star,
  Tag,
} from 'lucide-react';
import { formatHfAmount, formatMoney, type CurrencyCode } from '../lib/currency';
import {
  calculateDetailedStayPricing,
  formatOpenWindowBadge,
  type OpenWindowMatch,
} from '../lib/pricing';
import { formatApproximateDistance } from '../features/privateArrival/publicPrivacy';
import { PhotoImg } from './PhotoImg';
import type { ListingMatch, ListingPhoto } from '../adapters/HoloHomesAdapter';

type ListingCardProps = {
  match: ListingMatch;
  photos: ListingPhoto[];
  nights: number;
  checkInUs?: number | null;
  checkOutUs?: number | null;
  matchedWindow?: OpenWindowMatch | null;
  currency: CurrencyCode;
  hostVerified: boolean;
  verifiedReviewCount: number;
  isHovered: boolean;
  isSaved: boolean;
  isCompared: boolean;
  onToggleSave: (hash: string) => void;
  onToggleCompare: (hash: string) => void;
  onHover: (hash: string | null) => void;
  onOpen: (hash: string, prefillWindow?: OpenWindowMatch | null) => void;
  hideDistance?: boolean;
};

export function ListingCard({
  match,
  photos,
  nights,
  checkInUs = null,
  checkOutUs = null,
  matchedWindow = null,
  currency,
  hostVerified,
  verifiedReviewCount,
  isHovered,
  isSaved,
  isCompared,
  onToggleSave,
  onToggleCompare,
  onHover,
  onOpen,
  hideDistance = false,
}: ListingCardProps) {
  const [slideIdx, setSlideIdx] = useState(0);
  const touchStartX = useRef<number | null>(null);

  const extras = match.listing.extras;
  const effectiveInUs = matchedWindow ? matchedWindow.checkInUs : checkInUs;
  const effectiveOutUs = matchedWindow ? matchedWindow.checkOutUs : checkOutUs;
  const effectiveNights = matchedWindow ? matchedWindow.nights : nights;

  const pricing = calculateDetailedStayPricing(
    extras,
    effectiveInUs,
    effectiveOutUs,
    effectiveNights,
  );
  const safePhotos = photos.length > 0 ? photos : [];
  const activePhoto = safePhotos[slideIdx % Math.max(1, safePhotos.length)];

  const isHfMode = currency === 'HF';
  const showHfPrices = isHfMode && pricing.acceptsHolofuel && pricing.totalHf !== null;
  const isFiatOnlyInHfMode = isHfMode && !pricing.acceptsHolofuel;

  const displayTotal = showHfPrices
    ? formatHfAmount(pricing.totalHf!, { isEstimate: pricing.isHfEstimate })
    : formatMoney(pricing.total, pricing.currency, isFiatOnlyInHfMode ? pricing.currency : currency);

  const displayOriginalTotal =
    pricing.discountAmount > 0
      ? showHfPrices && pricing.originalTotalHf !== null
        ? formatHfAmount(pricing.originalTotalHf, { compact: true })
        : formatMoney(pricing.originalTotal, pricing.currency, isFiatOnlyInHfMode ? pricing.currency : currency)
      : null;

  const displayNightly = showHfPrices && pricing.nightlyAvgHf !== null
    ? formatHfAmount(pricing.nightlyAvgHf, { compact: true, isEstimate: pricing.isHfEstimate })
    : formatMoney(pricing.nightlyAvg, pricing.currency, isFiatOnlyInHfMode ? pricing.currency : currency);

  const stepPhoto = (delta: number, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (safePhotos.length <= 1) return;
    setSlideIdx((prev) => (prev + delta + safePhotos.length) % safePhotos.length);
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
    const diff = touchStartX.current - endX;
    touchStartX.current = null;
    if (Math.abs(diff) > 35) {
      stepPhoto(diff > 0 ? 1 : -1);
    }
  };

  return (
    <article
      data-listing-card={match.listing_hash}
      onMouseEnter={() => onHover(match.listing_hash)}
      onMouseLeave={() => onHover(null)}
      className={`group flex flex-col overflow-hidden transition-all duration-150 max-sm:border-0 max-sm:shadow-none sm:rounded-2xl sm:border sm:bg-white ${
        isHovered
          ? 'border-[#2B2320]/45 shadow-[0_8px_24px_rgba(35,29,26,0.1)] sm:-translate-y-0.5'
          : 'border-[#E8E2D9] shadow-[0_2px_8px_rgba(35,29,26,0.04)] hover:border-[#D4CBC0]'
      }`}
    >
      {/* Swipeable Photo Carousel */}
      <div
        className="relative aspect-[6/5] w-full overflow-hidden rounded-2xl bg-[#EFECE5] sm:aspect-[4/3] sm:rounded-none"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <button
          type="button"
          onClick={() => onOpen(match.listing_hash, matchedWindow)}
          aria-label={`View ${match.listing.title}`}
          className="block h-full w-full cursor-pointer text-left focus-visible:outline-2 focus-visible:outline-[#B86B21]"
        >
          {activePhoto ? (
            <PhotoImg
              storageUrl={activePhoto.storage_url}
              alt={activePhoto.caption || match.listing.title}
              variant="card"
              loading="lazy"
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
            />
          ) : (
            <PhotoImg
              storageUrl=""
              alt={match.listing.title}
              variant="card"
              className="h-full w-full object-cover"
            />
          )}
        </button>

        {/* Top-left compact Deal overlay badge */}
        <div className="pointer-events-none absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
          {pricing.hasActiveSpecialOffer && pricing.activeSpecialOfferPercent > 0 && (
            <span className="inline-flex items-center gap-1 rounded-full bg-[#B86B21] px-2.5 py-1 text-[11px] font-semibold text-white shadow-sm">
              <Tag className="h-3 w-3" aria-hidden="true" />
              <span>{pricing.activeSpecialOfferPercent}% off</span>
            </span>
          )}
        </div>

        {/* Wishlist Heart Toggle (opens Save to trip list modal) */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSave(match.listing_hash);
          }}
          aria-pressed={isSaved}
          aria-label={
            isSaved
              ? `Manage trip lists for ${match.listing.title}`
              : `Save ${match.listing.title} to a trip list`
          }
          className={`absolute right-2.5 top-2.5 flex h-11 w-11 sm:right-3 sm:top-3 sm:h-9 sm:w-9 items-center justify-center rounded-full shadow-md backdrop-blur-xs transition-transform active:scale-95 cursor-pointer ${
            isSaved
              ? 'bg-white text-[#B86B21]'
              : 'bg-[#231D1A]/35 text-white hover:bg-[#231D1A]/55'
          }`}
        >
          <Heart
            className={`h-5 w-5 transition-colors sm:h-4 sm:w-4 ${isSaved ? 'fill-[#B86B21] text-[#B86B21]' : ''}`}
            aria-hidden="true"
          />
        </button>

        {safePhotos.length > 1 && (
          <>
            <button
              type="button"
              onClick={(e) => stepPhoto(-1, e)}
              aria-label={`Previous photo of ${match.listing.title}`}
              className="absolute left-2.5 top-1/2 hidden h-8 w-8 -translate-y-1/2 sm:flex items-center justify-center rounded-full bg-white/92 text-[#231D1A] opacity-90 shadow-md transition-opacity hover:bg-white sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={(e) => stepPhoto(1, e)}
              aria-label={`Next photo of ${match.listing.title}`}
              className="absolute right-2.5 top-1/2 hidden h-8 w-8 -translate-y-1/2 sm:flex items-center justify-center rounded-full bg-white/92 text-[#231D1A] opacity-90 shadow-md transition-opacity hover:bg-white sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>

            {/* Slide dots + accessible position counter */}
            <div className="pointer-events-none absolute bottom-2.5 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full px-2.5 py-1 sm:bg-black/40 sm:backdrop-blur-[2px]">
              {safePhotos.slice(0, 5).map((_, idx) => (
                <span
                  key={idx}
                  className={`h-1.5 rounded-full transition-all max-sm:shadow-[0_0_3px_rgba(0,0,0,0.45)] ${
                    idx === slideIdx % safePhotos.length
                      ? 'w-3.5 bg-white'
                      : 'w-1.5 bg-white/55'
                  }`}
                />
              ))}
              <span
                data-testid={`card-photo-position-${match.listing_hash}`}
                className="sr-only ml-1 text-[10px] font-semibold text-white/95 tabular-nums sm:not-sr-only"
              >
                {(slideIdx % safePhotos.length) + 1}/{safePhotos.length}
              </span>
            </div>
          </>
        )}
      </div>

      {/* Card Body */}
      <div className="flex flex-1 flex-col px-0.5 pb-1 pt-3 sm:p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-xs text-[#6B625C]">
              <span className="truncate font-medium text-[#231D1A]/80">
                {extras?.neighborhood ?? 'Approximate area'}
              </span>
              {!hideDistance && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="tabular-nums shrink-0">{formatApproximateDistance(match.haversine_km)}</span>
                </>
              )}
            </div>
            <h3 className="mt-0.5 text-base font-semibold leading-snug sm:mt-1 sm:text-[15px] text-[#231D1A]">
              <button
                type="button"
                onClick={() => onOpen(match.listing_hash, matchedWindow)}
                className="text-left hover:text-[#B86B21] transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-[#B86B21]"
              >
                {match.listing.title}
              </button>
            </h3>
          </div>

          {/* Rating & review count */}
          <div className="flex shrink-0 items-center gap-1 pt-0.5 text-xs font-semibold text-[#231D1A] tabular-nums">
            <Star className="h-3.5 w-3.5 fill-[#D97706] text-[#D97706]" aria-hidden="true" />
            {match.rating.average_rating !== null ? (
              <span>{match.rating.average_rating.toFixed(1)}</span>
            ) : (
              <span className="text-[#6B625C]">New</span>
            )}
            {match.rating.review_count > 0 && (
              <span className="font-normal text-[#6B625C]">({match.rating.review_count})</span>
            )}
          </div>
        </div>

        {/* Unboxed metadata row */}
        <p className="mt-0.5 text-xs text-[#6B625C] sm:mt-1.5">
          {extras?.property_type ?? 'Entire stay'} · Up to {match.listing.max_guests} guests
          {extras ? ` · ${extras.bedrooms} bd · ${extras.bathrooms} ba` : ''}
        </p>

        {/* Quiet trust, HoloFuel, and matched flexible window row */}
        <div
          className={`mt-1 flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:mt-2 sm:flex ${
            matchedWindow || hostVerified ? 'flex' : 'hidden'
          }`}
        >
          {matchedWindow ? (
            <span className="inline-flex items-center gap-1 font-semibold text-[#1F6E4A] tabular-nums">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              {formatOpenWindowBadge(matchedWindow)}
            </span>
          ) : (
            <span className="hidden font-medium text-[#1F6E4A] sm:inline">Available</span>
          )}

          {hostVerified && (
            <>
              <span aria-hidden="true" className={`text-[#D4CBC0] ${matchedWindow ? '' : 'hidden sm:inline'}`}>·</span>
              <span className="inline-flex items-center gap-1 font-medium text-[#1F6E4A]">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                Verified host
              </span>
            </>
          )}

          {verifiedReviewCount > 0 && !matchedWindow && (
            <>
              <span aria-hidden="true" className="hidden text-[#D4CBC0] sm:inline">·</span>
              <span className="hidden text-[#6B625C] tabular-nums sm:inline">
                {verifiedReviewCount} verified {verifiedReviewCount === 1 ? 'review' : 'reviews'}
              </span>
            </>
          )}
        </div>

        {/* In HoloFuel view: whether this price is a demo HoloFuel estimate or the listing's own currency */}
        {isHfMode && (
          <div className="mt-2 flex items-center gap-1.5">
            {pricing.acceptsHolofuel ? (
              <span className="inline-flex items-center gap-1 rounded-md border border-[#C7D2FE] bg-[#EEF2FF] px-2 py-0.5 text-[11px] font-semibold text-[#4338CA]">
                <Coins className="h-3 w-3" aria-hidden="true" />
                <span>HoloFuel demo estimate</span>
              </span>
            ) : (
              <span className="inline-flex items-center rounded-md border border-[#E8E2D9] bg-[#FAF9F6] px-2 py-0.5 text-[11px] font-medium text-[#6B625C]">
                No HF estimate · in {pricing.currency}
              </span>
            )}
          </div>
        )}

        {/* Upfront total stay price + Compare toggle */}
        <div className="mt-auto flex items-center justify-between gap-2 pt-2 sm:border-t sm:border-[#F0EAE1] sm:pt-3.5">
          <div className="min-w-0 tabular-nums">
            <div className="flex flex-wrap items-baseline gap-1.5">
              {displayOriginalTotal && (
                <span className="text-xs font-medium text-[#6B625C] line-through">
                  {displayOriginalTotal}
                </span>
              )}
              <span className="text-base font-bold text-[#231D1A]">{displayTotal}</span>
              <span className="text-xs text-[#6B625C]">
                total ({pricing.nights} {pricing.nights === 1 ? 'night' : 'nights'})
              </span>
            </div>
            <div className="text-[11px] font-medium text-[#6B625C]">
              {displayNightly}/nt · stay price
            </div>
          </div>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleCompare(match.listing_hash);
            }}
            aria-pressed={isCompared}
            aria-label={
              isCompared
                ? `Remove ${match.listing.title} from comparison`
                : `Compare ${match.listing.title}`
            }
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-2 text-xs font-semibold sm:gap-1 sm:rounded-xl sm:px-2.5 sm:py-1.5 transition-colors cursor-pointer ${
              isCompared
                ? 'border-[#2B2320] bg-[#2B2320] text-white'
                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
            }`}
          >
            {isCompared ? (
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Scale className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
            )}
            <span>{isCompared ? 'Comparing' : 'Compare'}</span>
          </button>
        </div>
      </div>
    </article>
  );
}
