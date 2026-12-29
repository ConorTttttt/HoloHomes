import { useEffect, useState } from 'react';
import { BedDouble, Coins, ShieldCheck, X } from 'lucide-react';
import { formatCurrency, type CurrencyCode } from '../lib/currency';

export const AVAILABLE_AMENITIES = [
  'Fast Wi-Fi',
  'Dedicated Workspace',
  'Full Kitchen',
  'Terrace',
  'River View',
  'Ocean View',
  'Fireplace',
  'Washer',
  'Air Conditioning',
  'Solar Powered',
  'Bicycles Included',
  'Free Parking',
] as const;

const BEDROOM_OPTIONS: { value: number | null; label: string }[] = [
  { value: null, label: 'Any' },
  { value: 1, label: '1+' },
  { value: 2, label: '2+' },
  { value: 3, label: '3+' },
  { value: 4, label: '4+' },
];

export type ExploreFilterState = {
  minPriceGbp: number;
  maxPriceGbp: number;
  minBedrooms: number | null;
  amenities: string[];
  verifiedHostsOnly: boolean;
  acceptsHoloFuelOnly: boolean;
};

type FiltersModalProps = {
  open: boolean;
  filters: ExploreFilterState;
  currency: CurrencyCode;
  getMatchCount: (draft: ExploreFilterState) => number;
  onClose: () => void;
  onApply: (next: ExploreFilterState) => void;
  onReset: () => void;
};

export function FiltersModal({
  open,
  filters,
  currency,
  getMatchCount,
  onClose,
  onApply,
  onReset,
}: FiltersModalProps) {
  const [draft, setDraft] = useState<ExploreFilterState>(filters);

  useEffect(() => {
    if (open) {
      setDraft(filters);
    }
  }, [open, filters]);

  if (!open) return null;

  const liveMatchCount = getMatchCount(draft);

  const toggleAmenity = (amenity: string) => {
    setDraft((prev) => ({
      ...prev,
      amenities: prev.amenities.includes(amenity)
        ? prev.amenities.filter((a) => a !== amenity)
        : [...prev.amenities, amenity],
    }));
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="filters-modal-title"
      className="fixed inset-0 z-[60] flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4 sm:px-6">
          <h2 id="filters-modal-title" className="font-editorial text-lg font-semibold text-[#231D1A]">
            Filters
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-6 overflow-y-auto px-4 py-5 sm:px-6">
          {/* Price Range */}
          <section>
            <h3 className="text-sm font-semibold text-[#231D1A]">
              Nightly rate ({formatCurrency(draft.minPriceGbp, currency)} –{' '}
              {formatCurrency(draft.maxPriceGbp, currency)})
            </h3>
            <p className="mt-0.5 text-xs text-[#6B625C]">
              Hosts' own nightly rates. On the test network stays are paid in HHT test credits, which have no monetary value.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-[#6B625C]">
                Minimum (£)
                <input
                  type="number"
                  min={0}
                  max={500}
                  value={draft.minPriceGbp}
                  onChange={(e) => setDraft({ ...draft, minPriceGbp: Math.max(0, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm font-medium text-[#231D1A] tabular-nums focus:border-[#B86B21] focus:outline-none"
                />
              </label>
              <label className="block text-xs font-medium text-[#6B625C]">
                Maximum (£)
                <input
                  type="number"
                  min={20}
                  max={1000}
                  value={draft.maxPriceGbp}
                  onChange={(e) => setDraft({ ...draft, maxPriceGbp: Math.max(20, Number(e.target.value)) })}
                  className="mt-1 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-sm font-medium text-[#231D1A] tabular-nums focus:border-[#B86B21] focus:outline-none"
                />
              </label>
            </div>
          </section>

          {/* Minimum Bedrooms Pills */}
          <section className="border-t border-[#E8E2D9] pt-5">
            <div className="flex items-center gap-1.5 text-sm font-semibold text-[#231D1A]">
              <BedDouble className="h-4 w-4 text-[#6B625C]" aria-hidden="true" />
              <span>Minimum bedrooms</span>
            </div>
            <p className="mt-0.5 text-xs text-[#6B625C]">
              Choose the smallest number of bedrooms you need
            </p>
            <div
              role="group"
              aria-label="Minimum bedrooms"
              className="mt-3 grid grid-cols-5 gap-2"
            >
              {BEDROOM_OPTIONS.map((opt) => {
                const active = draft.minBedrooms === opt.value;
                return (
                  <button
                    key={opt.label}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setDraft({ ...draft, minBedrooms: opt.value })}
                    className={`rounded-full border py-2 text-xs font-semibold transition-colors cursor-pointer tabular-nums ${
                      active
                        ? 'border-[#2B2320] bg-[#F4EDE4] text-[#231D1A]'
                        : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </section>

          {/* Accepts HoloFuel Payment Filter */}
          <section className="border-t border-[#E8E2D9] pt-5">
            <label className="flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-[#231D1A]">
                  <Coins className="h-4 w-4 text-[#4338CA]" aria-hidden="true" />
                  <span>Shows a HoloFuel estimate</span>
                </div>
                <p className="mt-0.5 text-xs text-[#6B625C]">
                  Show only stays whose host shows an indicative HoloFuel price. It is a demo estimate: HoloFuel payment
                  is not available.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.acceptsHoloFuelOnly}
                onChange={(e) => setDraft({ ...draft, acceptsHoloFuelOnly: e.target.checked })}
                className="mt-1 h-4 w-4 rounded accent-[#4338CA] cursor-pointer"
              />
            </label>
          </section>

          {/* Verified Hosts Filter */}
          <section className="border-t border-[#E8E2D9] pt-5">
            <label className="flex items-start justify-between gap-4 cursor-pointer">
              <div>
                <div className="flex items-center gap-1.5 text-sm font-semibold text-[#231D1A]">
                  <ShieldCheck className="h-4 w-4 text-[#1F6E4A]" aria-hidden="true" />
                  <span>Verified Hosts Only</span>
                </div>
                <p className="mt-0.5 text-xs text-[#6B625C]">
                  Show only hosts with a verified identity badge.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.verifiedHostsOnly}
                onChange={(e) => setDraft({ ...draft, verifiedHostsOnly: e.target.checked })}
                className="mt-1 h-4 w-4 rounded accent-[#1F6E4A] cursor-pointer"
              />
            </label>
          </section>

          {/* Amenities */}
          <section className="border-t border-[#E8E2D9] pt-5">
            <h3 className="text-sm font-semibold text-[#231D1A]">Amenities</h3>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
              {AVAILABLE_AMENITIES.map((amenity) => {
                const checked = draft.amenities.includes(amenity);
                return (
                  <label
                    key={amenity}
                    className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-colors cursor-pointer ${
                      checked
                        ? 'border-[#2B2320] bg-[#F4EDE4] font-semibold text-[#231D1A]'
                        : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAmenity(amenity)}
                      className="sr-only"
                    />
                    <span className="truncate">{amenity}</span>
                  </label>
                );
              })}
            </div>
          </section>
        </div>

        {/* Footer with live matching count */}
        <div className="flex items-center justify-between border-t border-[#E8E2D9] bg-white px-5 py-4 sm:px-6">
          <button
            type="button"
            onClick={() => {
              onReset();
              onClose();
            }}
            className="text-sm font-medium text-[#6B625C] underline underline-offset-2 hover:text-[#231D1A] cursor-pointer"
          >
            Reset all
          </button>
          <button
            type="button"
            data-testid="filters-apply-btn"
            onClick={() => {
              onApply(draft);
              onClose();
            }}
            className="rounded-xl bg-[#2B2320] px-6 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer tabular-nums"
          >
            {liveMatchCount === 0
              ? 'Show 0 stays'
              : `Show ${liveMatchCount} ${liveMatchCount === 1 ? 'stay' : 'stays'}`}
          </button>
        </div>
      </div>
    </div>
  );
}
