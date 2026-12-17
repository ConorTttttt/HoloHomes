import { Check, Coins, Minus, ShieldCheck, Star, X } from 'lucide-react';
import { formatHfAmount, formatMoney, type CurrencyCode } from '../lib/currency';
import { calculateDetailedStayPricing } from '../lib/pricing';
import { PhotoImg } from './PhotoImg';
import type {
  ActionHash,
  ListingMatch,
  ListingPhoto,
  ListingReviews,
} from '../adapters/HoloHomesAdapter';

type CompareModalProps = {
  open: boolean;
  items: ListingMatch[];
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  reviewsByHash: Record<ActionHash, ListingReviews>;
  hostVerifiedMap: Record<string, string | null>;
  nights: number;
  currency: CurrencyCode;
  onRemove: (hash: ActionHash) => void;
  onOpenListing: (hash: ActionHash) => void;
  onClose: () => void;
};

export function CompareModal({
  open,
  items,
  photosByHash,
  reviewsByHash,
  hostVerifiedMap,
  nights,
  currency,
  onRemove,
  onOpenListing,
  onClose,
}: CompareModalProps) {
  if (!open || items.length === 0) return null;

  const allAmenities = Array.from(
    new Set(items.flatMap((item) => item.listing.extras?.amenities ?? [])),
  ).sort();

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="compare-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#2B2320]/45 p-3 sm:p-5 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-4 py-4 sm:px-6">
          <div>
            <h2
              id="compare-modal-title"
              className="font-editorial text-lg font-semibold text-[#231D1A] sm:text-xl"
            >
              Compare Stays Side by Side
            </h2>
            <p className="mt-0.5 text-xs text-[#6B625C] tabular-nums">
              {nights} {nights === 1 ? 'night' : 'nights'} · stay price (nights and cleaning) in {currency}; escrow
              adds its fee and a refundable deposit when you pay
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close comparison modal"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Scrollable comparison table */}
        <div className="flex-1 overflow-auto p-4 sm:p-6">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[#E8E2D9] align-top">
                  <th className="w-36 pb-4 pr-3 text-xs font-semibold text-[#6B625C]">
                    Property
                  </th>
                  {items.map((item) => {
                    const cover = photosByHash[item.listing_hash]?.[0];
                    return (
                      <th
                        key={item.listing_hash}
                        className="min-w-[165px] pb-4 px-2.5 font-normal"
                      >
                        <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-[#EFECE5]">
                          <PhotoImg
                            storageUrl={cover?.storage_url ?? ''}
                            alt={item.listing.title}
                            className="h-full w-full object-cover"
                          />
                          <button
                            type="button"
                            onClick={() => onRemove(item.listing_hash)}
                            aria-label={`Remove ${item.listing.title} from comparison`}
                            className="absolute right-2 top-2 rounded-full bg-white/90 p-1 text-[#231D1A] shadow-xs hover:bg-white cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                        <div className="mt-2.5 text-[11px] text-[#6B625C]">
                          {item.listing.extras?.neighborhood ?? 'Holochain Stay'}
                        </div>
                        <div className="mt-0.5 font-editorial text-sm font-semibold text-[#231D1A]">
                          {item.listing.title}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onClose();
                            onOpenListing(item.listing_hash);
                          }}
                          className="mt-2 inline-flex rounded-lg bg-[#2B2320] px-3 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                        >
                          View stay
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>

              <tbody className="divide-y divide-[#F0EAE1]">
                {/* Stay price: nights after discount, plus cleaning */}
                <tr>
                  <td className="py-3.5 pr-3 font-semibold text-[#231D1A]">
                    Stay price ({nights} {nights === 1 ? 'night' : 'nights'})
                  </td>
                  {items.map((item) => {
                    const pricing = calculateDetailedStayPricing(item.listing.extras, null, null, nights);
                    const isHf = currency === 'HF' && pricing.acceptsHolofuel && pricing.totalHf !== null;
                    const isFiatOnly = currency === 'HF' && !pricing.acceptsHolofuel;
                    const effCurr = isFiatOnly ? pricing.currency : currency;
                    return (
                      <td key={item.listing_hash} className="px-2.5 py-3.5 tabular-nums">
                        <div className="text-base font-bold text-[#231D1A]">
                          {isHf
                            ? formatHfAmount(pricing.totalHf!, { isEstimate: pricing.isHfEstimate })
                            : formatMoney(pricing.total, pricing.currency, effCurr)}
                        </div>
                        {isHf && (
                          <div
                            data-testid="compare-hf-fiat-equiv"
                            className="text-[11px] font-medium text-[#6B625C]"
                          >
                            ~{formatMoney(pricing.total, pricing.currency, pricing.currency)} est.
                          </div>
                        )}
                        <div className="text-[11px] text-[#6B625C]">
                          {isHf && pricing.nightlyAvgHf !== null
                            ? `${formatHfAmount(pricing.nightlyAvgHf, { compact: true })}/nt`
                            : `${formatMoney(pricing.nightlyAvg, pricing.currency, effCurr)}/nt`}
                        </div>
                        {pricing.discountLabel && (
                          <div className="mt-0.5 text-[11px] font-semibold text-[#B86B21]">
                            {pricing.discountLabel}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>

                {/* Payment Options */}
                <tr>
                  <td className="py-3.5 pr-3 font-semibold text-[#231D1A]">Payment</td>
                  {items.map((item) => (
                    <td key={item.listing_hash} className="px-2.5 py-3.5">
                      <span className="text-[11px] text-[#231D1A]">
                        HHT-{item.listing.extras?.price_currency ?? 'GBP'} test credits
                      </span>
                      {item.listing.extras?.accepts_holofuel && (
                        <span className="mt-1 flex items-center gap-1 text-[10px] font-medium text-[#4338CA]">
                          <Coins className="h-3 w-3" aria-hidden="true" />
                          HoloFuel demo estimate shown
                        </span>
                      )}
                    </td>
                  ))}
                </tr>

                {/* Rating & Flowsta Verified Reviews */}
                <tr>
                  <td className="py-3.5 pr-3 font-semibold text-[#231D1A]">Rating & Trust</td>
                  {items.map((item) => {
                    const revSummary = reviewsByHash[item.listing_hash]?.summary;
                    const hostVerified = Boolean(
                      hostVerifiedMap[item.record.signed_action.hashed.content.author],
                    );
                    return (
                      <td key={item.listing_hash} className="px-2.5 py-3.5 tabular-nums">
                        <div className="inline-flex items-center gap-1 font-semibold text-[#231D1A]">
                          <Star
                            className="h-3.5 w-3.5 fill-[#D97706] text-[#D97706]"
                            aria-hidden="true"
                          />
                          <span>
                            {item.rating.average_rating !== null
                              ? item.rating.average_rating.toFixed(1)
                              : 'New'}
                          </span>
                          <span className="font-normal text-[#6B625C]">
                            ({item.rating.review_count})
                          </span>
                        </div>
                        <div className="mt-1 text-[11px] text-[#1F6E4A]">
                          {revSummary?.verified_review_count ?? 0} verified{' '}
                          {(revSummary?.verified_review_count ?? 0) === 1 ? 'review' : 'reviews'}
                        </div>
                        <div className="mt-0.5 flex items-center gap-1 text-[11px] text-[#6B625C]">
                          {hostVerified ? (
                            <>
                              <ShieldCheck className="h-3 w-3 text-[#1F6E4A]" aria-hidden="true" />
                              <span className="text-[#1F6E4A] font-medium">Verified host</span>
                            </>
                          ) : (
                            <span>Standard host</span>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>

                {/* Guest Capacity & Rooms */}
                <tr>
                  <td className="py-3.5 pr-3 font-semibold text-[#231D1A]">Capacity</td>
                  {items.map((item) => {
                    const ex = item.listing.extras;
                    return (
                      <td key={item.listing_hash} className="px-2.5 py-3.5 text-[#231D1A] tabular-nums">
                        <div className="font-medium">Up to {item.listing.max_guests} guests</div>
                        <div className="text-[11px] text-[#6B625C]">
                          {ex ? `${ex.bedrooms} bedrooms · ${ex.bathrooms} baths` : 'Entire stay'}
                        </div>
                      </td>
                    );
                  })}
                </tr>

                {/* Cancellation Policy */}
                <tr>
                  <td className="py-3.5 pr-3 font-semibold text-[#231D1A]">Cancellation</td>
                  {items.map((item) => (
                    <td key={item.listing_hash} className="px-2.5 py-3.5 font-medium text-[#231D1A]">
                      {item.listing.extras?.cancellation_policy ?? 'Flexible'}
                    </td>
                  ))}
                </tr>

                {/* Amenities Matrix */}
                {allAmenities.map((amenity) => (
                  <tr key={amenity}>
                    <td className="py-2.5 pr-3 text-[#6B625C]">{amenity}</td>
                    {items.map((item) => {
                      const has = (item.listing.extras?.amenities ?? []).includes(amenity);
                      return (
                        <td key={item.listing_hash} className="px-2.5 py-2.5">
                          {has ? (
                            <span className="inline-flex items-center gap-1 font-medium text-[#1F6E4A]">
                              <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              Included
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 text-[#D4CBC0]">
                              <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                              <span className="sr-only">Not included</span>
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
