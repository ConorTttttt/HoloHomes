import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Calendar,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Loader2,
  MapPin,
  Minus,
  Plus,
  Search,
  SlidersHorizontal,
  Users,
  X,
} from 'lucide-react';
import { searchPlaces, type Place } from '../lib/geocode';
import {
  buildCalendarGrid,
  formatMonthTitle,
  isoDateToUnixUs,
  todayIsoDate,
  unixUsToIsoDate,
} from '../lib/dates';
import {
  DEFAULT_DATE_SEARCH_CONFIG,
  formatDateSearchSummary,
  getUpcomingMonths,
  type DateSearchConfig,
  type FlexDaysOption,
  type FlexLengthOption,
} from '../lib/pricing';
import type { GeoPoint } from '../adapters/HomesDemoAdapter';

const QUICK_DESTINATIONS: Place[] = [
  { label: 'Lisbon, Portugal', lat: 38.7075, lng: -9.1364 },
  { label: 'London, United Kingdom', lat: 51.5245, lng: -0.0754 },
  { label: 'Edinburgh, Scotland', lat: 55.9533, lng: -3.1883 },
  { label: 'Cornwall, United Kingdom', lat: 50.2146, lng: -5.4832 },
  { label: 'Barcelona, Spain', lat: 41.3924, lng: 2.1649 },
  { label: 'Amsterdam, Netherlands', lat: 52.3748, lng: 4.8832 },
];

export const RADIUS_OPTIONS = [
  { value: 15, label: '15 km', detail: 'City & close neighbourhoods' },
  { value: 50, label: '50 km', detail: 'Metro area & nearby coast' },
  { value: 150, label: '150 km', detail: 'Day-trip region' },
  { value: 500, label: '500 km', detail: 'Regional' },
];

const FLEX_DAYS_OPTIONS: { value: FlexDaysOption; label: string }[] = [
  { value: 0, label: 'Exact dates' },
  { value: 1, label: '± 1 day' },
  { value: 3, label: '± 3 days' },
  { value: 7, label: '± 7 days' },
];

const FLEX_LENGTH_OPTIONS: { value: FlexLengthOption; title: string; subtitle: string }[] = [
  { value: 'weekend', title: 'Weekend', subtitle: '2–3 nights' },
  { value: 'week', title: 'Week', subtitle: '7 nights' },
  { value: 'month', title: 'Month', subtitle: '28 nights' },
];

type SearchBarProps = {
  destinationLabel: string;
  center: GeoPoint;
  radiusKm: number;
  dateConfig: DateSearchConfig;
  minGuests: number;
  onSelectDestination: (place: Place) => void;
  onChangeRadius: (radiusKm: number) => void;
  onChangeDateConfig: (next: DateSearchConfig) => void;
  onChangeMinGuests: (guests: number) => void;
  activeFilterCount: number;
  onOpenFilters: () => void;
};

export function SearchBar({
  destinationLabel,
  radiusKm,
  dateConfig,
  minGuests,
  onSelectDestination,
  onChangeRadius,
  onChangeDateConfig,
  onChangeMinGuests,
  activeFilterCount,
  onOpenFilters,
}: SearchBarProps) {
  const [query, setQuery] = useState(destinationLabel);
  const [destOpen, setDestOpen] = useState(false);
  const [radiusOpen, setRadiusOpen] = useState(false);
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [places, setPlaces] = useState<Place[]>([]);
  const [geocodeError, setGeocodeError] = useState<string | null>(null);

  const [datesOpen, setDatesOpen] = useState(false);
  const [draftDates, setDraftDates] = useState<DateSearchConfig>(dateConfig);
  const [guestsOpen, setGuestsOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const now = new Date();
  const [baseMonthYear, setBaseMonthYear] = useState(() => ({
    year: now.getUTCFullYear(),
    month: now.getUTCMonth(),
  }));

  const barRef = useRef<HTMLDivElement>(null);
  const todayIso = todayIsoDate();
  const upcomingMonths = useMemo(() => getUpcomingMonths(6), []);

  useEffect(() => {
    setQuery(destinationLabel);
  }, [destinationLabel]);

  useEffect(() => {
    if (datesOpen) {
      setDraftDates(dateConfig);
    }
  }, [datesOpen, dateConfig]);

  // Close popovers on outside click / Escape
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setDestOpen(false);
        setRadiusOpen(false);
        setGuestsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDestOpen(false);
        setRadiusOpen(false);
        setGuestsOpen(false);
        setDatesOpen(false);
        setMobileSearchOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    document.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleClick);
      document.removeEventListener('keydown', handleKey);
    };
  }, []);

  // Debounced place autocomplete (works for desktop dropdown AND mobile search modal)
  useEffect(() => {
    if (!destOpen && !mobileSearchOpen) return;
    const trimmed = query.trim();
    if (trimmed.length < 2 || trimmed === destinationLabel) {
      setPlaces([]);
      setSearchingPlaces(false);
      setGeocodeError(null);
      return;
    }

    const controller = new AbortController();
    setSearchingPlaces(true);
    setGeocodeError(null);

    const timer = setTimeout(async () => {
      try {
        const res = await searchPlaces(trimmed, 6, controller.signal);
        setPlaces(res);
      } catch (err) {
        if ((err as Error).name !== 'AbortError') {
          setGeocodeError('Place search unavailable offline — select a European city below.');
          setPlaces([]);
        }
      } finally {
        setSearchingPlaces(false);
      }
    }, 300);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, destOpen, mobileSearchOpen, destinationLabel]);

  const draftCheckInIso = draftDates.checkInUs ? unixUsToIsoDate(draftDates.checkInUs) : null;
  const draftCheckOutIso = draftDates.checkOutUs ? unixUsToIsoDate(draftDates.checkOutUs) : null;

  const handleDayClick = (iso: string) => {
    if (iso < todayIso) return;
    const clickedUs = isoDateToUnixUs(iso);
    if (!draftDates.checkInUs || (draftDates.checkInUs && draftDates.checkOutUs)) {
      setDraftDates((prev) => ({
        ...prev,
        mode: 'exact',
        checkInUs: clickedUs,
        checkOutUs: null,
      }));
      return;
    }
    if (clickedUs <= draftDates.checkInUs) {
      setDraftDates((prev) => ({
        ...prev,
        mode: 'exact',
        checkInUs: clickedUs,
        checkOutUs: null,
      }));
      return;
    }
    setDraftDates((prev) => ({
      ...prev,
      mode: 'exact',
      checkOutUs: clickedUs,
    }));
  };

  const toggleFlexMonth = (monthKey: string) => {
    setDraftDates((prev) => {
      const exists = prev.flexMonths.includes(monthKey);
      return {
        ...prev,
        mode: 'flexible',
        flexMonths: exists
          ? prev.flexMonths.filter((m) => m !== monthKey)
          : [...prev.flexMonths, monthKey].sort(),
      };
    });
  };

  const applyDraftDates = () => {
    if (draftDates.mode === 'exact' && draftDates.checkInUs && !draftDates.checkOutUs) {
      // Single date tapped: default to 2-night stay
      const twoNightsLater = draftDates.checkInUs + 2 * 86_400_000 * 1000;
      onChangeDateConfig({ ...draftDates, checkOutUs: twoNightsLater });
    } else {
      onChangeDateConfig(draftDates);
    }
    setDatesOpen(false);
  };

  const clearDraftDates = () => {
    setDraftDates(DEFAULT_DATE_SEARCH_CONFIG);
    onChangeDateConfig(DEFAULT_DATE_SEARCH_CONFIG);
    setDatesOpen(false);
  };

  const secondMonth = {
    year: baseMonthYear.month === 11 ? baseMonthYear.year + 1 : baseMonthYear.year,
    month: (baseMonthYear.month + 1) % 12,
  };

  const shiftMonths = (delta: number) => {
    const d = new Date(Date.UTC(baseMonthYear.year, baseMonthYear.month + delta, 1));
    setBaseMonthYear({ year: d.getUTCFullYear(), month: d.getUTCMonth() });
  };

  const dateSummary = formatDateSearchSummary(dateConfig);
  const hasDateSelection =
    dateConfig.mode === 'flexible' || Boolean(dateConfig.checkInUs && dateConfig.checkOutUs);

  const activeRadiusLabel =
    RADIUS_OPTIONS.find((r) => r.value === radiusKm)?.label ?? `${radiusKm.toLocaleString('en-GB')} km`;

  const shortCity = destinationLabel.split(',')[0] || 'Anywhere';

  return (
    <div ref={barRef} className="relative z-30 md:border-b md:border-[#E8E2D9] md:bg-white">
      <div className="mx-auto max-w-[1600px] px-4 pb-1 pt-2.5 sm:px-6 md:py-3 lg:px-8">
        {/* Compact Mobile Search Pill (< md) */}
        <div className="flex items-center gap-2.5 md:hidden">
          <button
            type="button"
            data-testid="mobile-search-pill"
            aria-label="Open search"
            onClick={() => setMobileSearchOpen(true)}
            className="flex h-14 min-w-0 flex-1 items-center gap-3 rounded-full border border-[#E8E2D9] bg-white px-5 text-left shadow-[0_3px_14px_rgba(35,29,26,0.08)] transition-colors hover:border-[#D4CBC0] cursor-pointer"
          >
            <Search className="h-5 w-5 shrink-0 text-[#231D1A]" strokeWidth={2.2} aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-[#231D1A]">
                {shortCity}
              </span>
              <span className="block truncate text-[11px] text-[#6B625C] tabular-nums">
                {dateSummary} · {minGuests} {minGuests === 1 ? 'guest' : 'guests'} · {activeRadiusLabel}
              </span>
            </span>
          </button>
          <button
            type="button"
            onClick={onOpenFilters}
            aria-label={activeFilterCount > 0 ? `Filters (${activeFilterCount} active)` : 'Filters'}
            className="relative flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[#E8E2D9] bg-white text-[#231D1A] active:bg-[#F4EDE4] cursor-pointer"
          >
            <SlidersHorizontal className="h-[18px] w-[18px]" aria-hidden="true" />
            {activeFilterCount > 0 && (
              <span className="absolute -right-0.5 -top-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-white bg-[#B86B21] px-1 text-[10px] font-bold text-white tabular-nums">
                {activeFilterCount}
              </span>
            )}
          </button>
        </div>

        {/* Desktop Unified Search Bar (>= md) */}
        <div className="hidden md:flex flex-col gap-2.5 lg:flex-row lg:items-center">
          <div className="flex flex-1 flex-col divide-y divide-[#E8E2D9] rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] shadow-[0_2px_10px_rgba(35,29,26,0.04)] sm:flex-row sm:divide-x sm:divide-y-0">
            {/* Destination Field */}
            <div className="relative flex-1 min-w-0">
              <div className="flex items-center gap-2.5 px-4 py-2.5">
                <MapPin className="h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <label
                    htmlFor="search-destination"
                    className="block text-[10px] font-semibold uppercase tracking-wider text-[#6B625C]"
                  >
                    Where
                  </label>
                  <input
                    id="search-destination"
                    type="text"
                    value={query}
                    onFocus={() => {
                      setDestOpen(true);
                      setRadiusOpen(false);
                      setDatesOpen(false);
                      setGuestsOpen(false);
                    }}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setDestOpen(true);
                    }}
                    placeholder="Search city or neighbourhood…"
                    className="w-full bg-transparent text-sm font-medium text-[#231D1A] placeholder:text-[#6B625C]/70 focus:outline-none"
                  />
                </div>
                {query && (
                  <button
                    type="button"
                    aria-label="Clear destination"
                    onClick={() => {
                      setQuery('');
                      setDestOpen(true);
                    }}
                    className="rounded-full p-1 text-[#6B625C] hover:bg-[#EAE5DB] hover:text-[#231D1A] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* Clean Destination Dropdown */}
              {destOpen && (
                <div className="absolute left-0 right-0 top-full z-40 mt-2 overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-[0_12px_32px_rgba(35,29,26,0.12)] sm:min-w-[340px]">
                  {searchingPlaces && (
                    <div className="flex items-center gap-2 px-4 py-3 text-xs text-[#6B625C]">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      <span>Searching destinations…</span>
                    </div>
                  )}

                  {!searchingPlaces && places.length > 0 && (
                    <ul className="divide-y divide-[#F0EAE1] py-1">
                      {places.map((p, idx) => (
                        <li key={`${p.lat}-${p.lng}-${idx}`}>
                          <button
                            type="button"
                            onClick={() => {
                              setQuery(p.label);
                              setDestOpen(false);
                              onSelectDestination(p);
                            }}
                            className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left text-sm text-[#231D1A] hover:bg-[#FAF9F6] cursor-pointer"
                          >
                            <MapPin className="h-4 w-4 shrink-0 text-[#6B625C]" aria-hidden="true" />
                            <span className="truncate">{p.label}</span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}

                  {geocodeError && (
                    <div className="px-4 py-2.5 text-xs text-[#6B625C]">{geocodeError}</div>
                  )}

                  <div className="border-t border-[#F0EAE1] bg-[#FAF9F6]/70 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
                    Featured European hubs
                  </div>
                  <div className="grid grid-cols-2 gap-1 p-2">
                    {QUICK_DESTINATIONS.map((hub) => (
                      <button
                        key={hub.label}
                        type="button"
                        onClick={() => {
                          setQuery(hub.label);
                          setDestOpen(false);
                          onSelectDestination(hub);
                        }}
                        className="flex items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        <Compass className="h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                        <span className="truncate">{hub.label.split(',')[0]}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Radius Styled Popover */}
            <div className="relative sm:w-36">
              <button
                type="button"
                aria-label="Search radius"
                aria-haspopup="listbox"
                aria-expanded={radiusOpen}
                onClick={() => {
                  setRadiusOpen((o) => !o);
                  setDestOpen(false);
                  setDatesOpen(false);
                  setGuestsOpen(false);
                }}
                className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left hover:bg-[#F4EDE4]/60 cursor-pointer"
              >
                <div className="min-w-0">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#6B625C]">
                    Radius
                  </span>
                  <span className="block truncate text-sm font-medium text-[#231D1A] tabular-nums">
                    {activeRadiusLabel}
                  </span>
                </div>
                <ChevronDown
                  className={`h-4 w-4 shrink-0 text-[#6B625C] transition-transform ${
                    radiusOpen ? 'rotate-180' : ''
                  }`}
                  aria-hidden="true"
                />
              </button>

              {radiusOpen && (
                <div
                  role="listbox"
                  aria-label="Select search radius"
                  className="absolute left-0 top-full z-40 mt-2 w-60 overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white p-1.5 shadow-[0_14px_34px_rgba(35,29,26,0.14)]"
                >
                  {RADIUS_OPTIONS.map((opt) => {
                    const active = radiusKm === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="option"
                        aria-selected={active}
                        onClick={() => {
                          onChangeRadius(opt.value);
                          setRadiusOpen(false);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#F4EDE4] text-[#231D1A]'
                            : 'text-[#6B625C] hover:bg-[#FAF9F6] hover:text-[#231D1A]'
                        }`}
                      >
                        <div>
                          <div className="text-xs font-semibold text-[#231D1A] tabular-nums">
                            {opt.label}
                          </div>
                          <div className="text-[11px] text-[#6B625C]">{opt.detail}</div>
                        </div>
                        {active && <Check className="h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Dates Trigger (opens z-50 Exact + Flexible modal) */}
            <div className="relative sm:w-56">
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={datesOpen}
                onClick={() => {
                  setDatesOpen((o) => !o);
                  setDestOpen(false);
                  setRadiusOpen(false);
                  setGuestsOpen(false);
                }}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left hover:bg-[#F4EDE4]/60 cursor-pointer"
              >
                <Calendar className="h-4 w-4 shrink-0 text-[#6B625C]" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#6B625C]">
                    Dates
                  </span>
                  <span
                    className={`block truncate text-sm font-medium tabular-nums ${
                      hasDateSelection ? 'text-[#231D1A]' : 'text-[#6B625C]'
                    }`}
                  >
                    {dateSummary}
                  </span>
                </div>
              </button>
            </div>

            {/* Guests Stepper Trigger */}
            <div className="relative sm:w-44">
              <button
                type="button"
                onClick={() => {
                  setGuestsOpen((o) => !o);
                  setDestOpen(false);
                  setRadiusOpen(false);
                  setDatesOpen(false);
                }}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left hover:bg-[#F4EDE4]/60 cursor-pointer"
              >
                <Users className="h-4 w-4 shrink-0 text-[#6B625C]" aria-hidden="true" />
                <div className="min-w-0 flex-1">
                  <span className="block text-[10px] font-semibold uppercase tracking-wider text-[#6B625C]">
                    Guests
                  </span>
                  <span className="block truncate text-sm font-medium text-[#231D1A] tabular-nums">
                    {minGuests} {minGuests === 1 ? 'guest' : 'guests'}
                  </span>
                </div>
              </button>

              {guestsOpen && (
                <div className="absolute right-0 top-full z-40 mt-2 w-64 rounded-2xl border border-[#E8E2D9] bg-white p-4 shadow-[0_14px_34px_rgba(35,29,26,0.14)]">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-sm font-semibold text-[#231D1A]">Guests</div>
                      <div className="text-xs text-[#6B625C]">Minimum sleeping capacity</div>
                    </div>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        aria-label="Decrease guests"
                        disabled={minGuests <= 1}
                        onClick={() => onChangeMinGuests(Math.max(1, minGuests - 1))}
                        className="flex h-8 w-8 items-center justify-center rounded-full border border-[#E8E2D9] text-[#231D1A] hover:border-[#2B2320] disabled:opacity-35 cursor-pointer"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="w-5 text-center text-sm font-semibold tabular-nums">
                        {minGuests}
                      </span>
                      <button
                        type="button"
                        aria-label="Increase guests"
                        disabled={minGuests >= 12}
                        onClick={() => onChangeMinGuests(Math.min(12, minGuests + 1))}
                        className="flex h-8 w-8 items-center justify-center rounded-full border border-[#E8E2D9] text-[#231D1A] hover:border-[#2B2320] disabled:opacity-35 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Primary Search Action */}
            <div className="flex items-center justify-end px-2.5 py-2">
              <button
                type="button"
                onClick={() => {
                  setDestOpen(false);
                  setRadiusOpen(false);
                  setDatesOpen(false);
                  setGuestsOpen(false);
                  const matched = QUICK_DESTINATIONS.find((d) =>
                    d.label.toLowerCase().includes(query.trim().toLowerCase()),
                  );
                  if (matched && query.trim() !== destinationLabel) {
                    onSelectDestination(matched);
                  }
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#2B2320] px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] sm:w-auto cursor-pointer"
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                <span>Search</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Z-60 Portaled Full-Screen Mobile Search Modal */}
      {mobileSearchOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Search stays"
            data-testid="mobile-search-modal"
            className="fixed inset-0 z-[60] flex flex-col bg-[#FAF9F6] pt-[var(--safe-top)]"
          >
            <div className="flex items-center justify-between border-b border-[#E8E2D9] bg-white px-4 py-3.5">
              <span className="font-editorial text-lg font-semibold text-[#231D1A]">
                Search stays
              </span>
              <button
                type="button"
                onClick={() => setMobileSearchOpen(false)}
                aria-label="Close search"
                className="rounded-full border border-[#E8E2D9] p-1.5 text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
              {/* Where */}
              <div className="rounded-2xl border border-[#E8E2D9] bg-white p-4 shadow-2xs">
                <label
                  htmlFor="mobile-search-destination"
                  className="block text-xs font-semibold text-[#231D1A]"
                >
                  Where to?
                </label>
                <div className="mt-2 flex items-center gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2.5">
                  <MapPin className="h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
                  <input
                    id="mobile-search-destination"
                    type="text"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder="Search city or neighbourhood…"
                    className="w-full bg-transparent text-sm font-medium text-[#231D1A] placeholder:text-[#6B625C]/70 focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      aria-label="Clear mobile destination"
                      onClick={() => setQuery('')}
                      className="rounded-full p-1 text-[#6B625C] hover:bg-[#EAE5DB] cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {searchingPlaces && (
                  <div className="mt-2.5 flex items-center gap-2 text-xs text-[#6B625C]">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    <span>Searching destinations…</span>
                  </div>
                )}

                {!searchingPlaces && places.length > 0 && (
                  <ul className="mt-2 divide-y divide-[#F0EAE1] rounded-xl border border-[#E8E2D9] bg-white">
                    {places.map((p, idx) => (
                      <li key={`mob-${p.lat}-${p.lng}-${idx}`}>
                        <button
                          type="button"
                          onClick={() => {
                            setQuery(p.label);
                            onSelectDestination(p);
                          }}
                          className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium text-[#231D1A] hover:bg-[#FAF9F6] cursor-pointer"
                        >
                          <MapPin className="h-3.5 w-3.5 shrink-0 text-[#6B625C]" aria-hidden="true" />
                          <span className="truncate">{p.label}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                {geocodeError && (
                  <p className="mt-2 text-xs text-[#6B625C]">{geocodeError}</p>
                )}

                <div className="mt-3 flex flex-wrap gap-1.5">
                  {QUICK_DESTINATIONS.map((hub) => {
                    const active = destinationLabel === hub.label;
                    return (
                      <button
                        key={`mob-hub-${hub.label}`}
                        type="button"
                        onClick={() => {
                          setQuery(hub.label);
                          onSelectDestination(hub);
                        }}
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                          active
                            ? 'border-[#2B2320] bg-[#2B2320] text-white'
                            : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A]'
                        }`}
                      >
                        <Compass className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>{hub.label.split(',')[0]}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Search Radius */}
              <div className="rounded-2xl border border-[#E8E2D9] bg-white p-4 shadow-2xs">
                <div className="text-xs font-semibold text-[#231D1A]">Search radius</div>
                <div className="mt-2.5 grid grid-cols-2 gap-2">
                  {RADIUS_OPTIONS.map((opt) => {
                    const active = radiusKm === opt.value;
                    return (
                      <button
                        key={`mob-rad-${opt.value}`}
                        type="button"
                        onClick={() => onChangeRadius(opt.value)}
                        className={`rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                          active
                            ? 'border-[#2B2320] bg-[#2B2320] text-white'
                            : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A]'
                        }`}
                      >
                        <div className="text-xs font-semibold tabular-nums">{opt.label}</div>
                        <div
                          className={`text-[10px] ${active ? 'text-white/80' : 'text-[#6B625C]'}`}
                        >
                          {opt.detail}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Dates */}
              <button
                type="button"
                onClick={() => setDatesOpen(true)}
                className="flex w-full items-center justify-between rounded-2xl border border-[#E8E2D9] bg-white p-4 text-left shadow-2xs cursor-pointer"
              >
                <div className="flex items-center gap-3">
                  <Calendar className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                  <div>
                    <div className="text-xs font-semibold text-[#231D1A]">When</div>
                    <div className="text-sm font-medium text-[#6B625C] tabular-nums">
                      {dateSummary}
                    </div>
                  </div>
                </div>
                <span className="text-xs font-semibold text-[#B86B21] underline underline-offset-2">
                  {hasDateSelection ? 'Change' : 'Add dates'}
                </span>
              </button>

              {/* Guests */}
              <div className="flex items-center justify-between rounded-2xl border border-[#E8E2D9] bg-white p-4 shadow-2xs">
                <div>
                  <div className="text-xs font-semibold text-[#231D1A]">Guests</div>
                  <div className="text-xs text-[#6B625C]">Minimum sleeping capacity</div>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    aria-label="Decrease guests"
                    disabled={minGuests <= 1}
                    onClick={() => onChangeMinGuests(Math.max(1, minGuests - 1))}
                    className="flex h-8 w-8 items-center justify-center rounded-full border border-[#E8E2D9] text-[#231D1A] disabled:opacity-35 cursor-pointer"
                  >
                    <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <span className="w-6 text-center text-sm font-semibold tabular-nums">
                    {minGuests}
                  </span>
                  <button
                    type="button"
                    aria-label="Increase guests"
                    disabled={minGuests >= 12}
                    onClick={() => onChangeMinGuests(Math.min(12, minGuests + 1))}
                    className="flex h-8 w-8 items-center justify-center rounded-full border border-[#E8E2D9] text-[#231D1A] disabled:opacity-35 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            {/* Sticky Footer */}
            <div className="flex items-center justify-between border-t border-[#E8E2D9] bg-white px-4 py-3.5">
              <button
                type="button"
                onClick={() => {
                  onChangeDateConfig(DEFAULT_DATE_SEARCH_CONFIG);
                  onChangeMinGuests(1);
                  onChangeRadius(15);
                }}
                className="text-xs font-semibold text-[#6B625C] underline underline-offset-2 cursor-pointer"
              >
                Clear all
              </button>
              <button
                type="button"
                onClick={() => {
                  const matched = QUICK_DESTINATIONS.find((d) =>
                    d.label.toLowerCase().includes(query.trim().toLowerCase()),
                  );
                  if (matched && query.trim() !== destinationLabel) {
                    onSelectDestination(matched);
                  }
                  setMobileSearchOpen(false);
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-6 py-2.5 text-sm font-semibold text-white hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
              >
                <Search className="h-4 w-4" aria-hidden="true" />
                <span>Search</span>
              </button>
            </div>
          </div>,
          document.body,
        )}

      {/* Z-70 Portaled Date Picker Modal (Exact Dates + Flexible Mode) — layers cleanly over mobile search & nav */}
      {datesOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Select travel dates"
            data-testid="date-picker-modal"
            className="fixed inset-0 z-[70] flex items-end justify-center bg-[#231D1A]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
            onClick={(e) => {
              if (e.target === e.currentTarget) setDatesOpen(false);
            }}
          >
            <div className="flex max-h-[90dvh] w-full max-w-[660px] flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:max-h-[90vh] sm:rounded-2xl">
              {/* Modal Header + Mode Switcher Tabs */}
              <div className="flex items-center justify-between border-b border-[#E8E2D9] px-4 py-3.5 sm:px-6">
                <div
                  role="tablist"
                  aria-label="Date selection mode"
                  className="inline-flex rounded-full border border-[#E8E2D9] bg-[#FAF9F6] p-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draftDates.mode === 'exact'}
                    onClick={() => setDraftDates((prev) => ({ ...prev, mode: 'exact' }))}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      draftDates.mode === 'exact'
                        ? 'bg-[#2B2320] text-white shadow-xs'
                        : 'text-[#6B625C] hover:text-[#231D1A]'
                    }`}
                  >
                    Exact dates
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={draftDates.mode === 'flexible'}
                    onClick={() => setDraftDates((prev) => ({ ...prev, mode: 'flexible' }))}
                    className={`rounded-full px-4 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                      draftDates.mode === 'flexible'
                        ? 'bg-[#2B2320] text-white shadow-xs'
                        : 'text-[#6B625C] hover:text-[#231D1A]'
                    }`}
                  >
                    Flexible
                  </button>
                </div>

              <button
                type="button"
                onClick={() => setDatesOpen(false)}
                aria-label="Close date picker"
                className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>

            {/* Scrollable Body */}
            <div className="flex-1 overflow-y-auto px-4 py-4 sm:px-6 sm:py-5">
              {draftDates.mode === 'exact' ? (
                <div>
                  <div className="mb-3 flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => shiftMonths(-1)}
                      aria-label="Previous month"
                      className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] cursor-pointer"
                    >
                      <ChevronLeft className="h-4 w-4" aria-hidden="true" />
                    </button>
                    <span className="text-xs font-medium text-[#6B625C]">
                      Only showing homes available for your dates
                    </span>
                    <button
                      type="button"
                      onClick={() => shiftMonths(1)}
                      aria-label="Next month"
                      className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] cursor-pointer"
                    >
                      <ChevronRight className="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
                    {[baseMonthYear, secondMonth].map(({ year, month }) => {
                      const cells = buildCalendarGrid(year, month);
                      return (
                        <div key={`${year}-${month}`}>
                          <div className="mb-2.5 text-center text-sm font-semibold text-[#231D1A]">
                            {formatMonthTitle(year, month)}
                          </div>
                          <div className="grid grid-cols-7 gap-0.5 text-center text-[10px] font-semibold uppercase text-[#6B625C]">
                            {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => (
                              <span key={i} className="py-1">
                                {d}
                              </span>
                            ))}
                          </div>
                          <div className="grid grid-cols-7 gap-0.5 text-center text-xs tabular-nums">
                            {cells.map((cell) => {
                              if (!cell.isoDate) {
                                return <span key={cell.key} className="h-8" />;
                              }
                              const isPast = cell.isoDate < todayIso;
                              const isStart = draftCheckInIso === cell.isoDate;
                              const isEnd = draftCheckOutIso === cell.isoDate;
                              const isBetween =
                                draftCheckInIso &&
                                draftCheckOutIso &&
                                cell.isoDate > draftCheckInIso &&
                                cell.isoDate < draftCheckOutIso;

                              return (
                                <button
                                  key={cell.key}
                                  type="button"
                                  disabled={isPast}
                                  onClick={() => handleDayClick(cell.isoDate!)}
                                  className={`h-8 rounded-lg font-medium transition-colors ${
                                    isPast
                                      ? 'cursor-not-allowed text-[#C7BEB5]'
                                      : isStart || isEnd
                                        ? 'bg-[#2B2320] text-white cursor-pointer'
                                        : isBetween
                                          ? 'bg-[#F4EDE4] text-[#231D1A] cursor-pointer'
                                          : 'text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer'
                                  }`}
                                >
                                  {cell.day}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Quick Flexibility Pills beneath Exact calendar */}
                  <div className="mt-5 border-t border-[#F0EAE1] pt-4">
                    <div className="text-[11px] font-semibold text-[#6B625C]">Date flexibility</div>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {FLEX_DAYS_OPTIONS.map((opt) => {
                        const active = draftDates.flexDays === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setDraftDates((prev) => ({
                                ...prev,
                                mode: 'exact',
                                flexDays: opt.value,
                              }))
                            }
                            className={`rounded-full border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                              active
                                ? 'border-[#2B2320] bg-[#2B2320] text-white'
                                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                /* Flexible Mode */
                <div className="space-y-6">
                  <div>
                    <h3 className="text-sm font-semibold text-[#231D1A]">How long would you like to stay?</h3>
                    <p className="mt-0.5 text-xs text-[#6B625C]">
                      We scan every home’s calendar locally and surface the earliest open window.
                    </p>
                    <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      {FLEX_LENGTH_OPTIONS.map((opt) => {
                        const active = draftDates.flexLength === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setDraftDates((prev) => ({
                                ...prev,
                                mode: 'flexible',
                                flexLength: opt.value,
                              }))
                            }
                            className={`rounded-2xl border p-3.5 text-left transition-colors cursor-pointer ${
                              active
                                ? 'border-[#2B2320] bg-[#2B2320] text-white'
                                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                            }`}
                          >
                            <div className="text-sm font-semibold">{opt.title}</div>
                            <div
                              className={`mt-0.5 text-xs ${
                                active ? 'text-white/75' : 'text-[#6B625C]'
                              }`}
                            >
                              {opt.subtitle}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="border-t border-[#F0EAE1] pt-5">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-[#231D1A]">When do you want to go?</h3>
                      <button
                        type="button"
                        onClick={() =>
                          setDraftDates((prev) => ({ ...prev, mode: 'flexible', flexMonths: [] }))
                        }
                        className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                          draftDates.flexMonths.length === 0
                            ? 'border-[#2B2320] bg-[#2B2320] text-white'
                            : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                        }`}
                      >
                        Anytime
                      </button>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                      {upcomingMonths.map((m) => {
                        const active = draftDates.flexMonths.includes(m.key);
                        return (
                          <button
                            key={m.key}
                            type="button"
                            onClick={() => toggleFlexMonth(m.key)}
                            className={`flex flex-col items-center justify-center rounded-2xl border px-3 py-3 text-center transition-colors cursor-pointer ${
                              active
                                ? 'border-[#B86B21] bg-[#F4EDE4] text-[#231D1A]'
                                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                            }`}
                          >
                            <Calendar
                              className={`h-4 w-4 ${active ? 'text-[#B86B21]' : 'opacity-70'}`}
                              aria-hidden="true"
                            />
                            <span className="mt-1.5 text-sm font-semibold">{m.shortMonth}</span>
                            <span className="text-[11px] text-[#6B625C] tabular-nums">{m.year}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Sticky Modal Footer — always visible on mobile and desktop */}
            <div className="sticky bottom-0 flex items-center justify-between border-t border-[#E8E2D9] bg-white px-4 py-3.5 sm:px-6">
              <button
                type="button"
                onClick={clearDraftDates}
                className="text-xs font-semibold text-[#6B625C] underline underline-offset-2 hover:text-[#231D1A] cursor-pointer"
              >
                Clear dates
              </button>
              <button
                type="button"
                onClick={applyDraftDates}
                className="rounded-xl bg-[#2B2320] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
              >
                Apply dates
              </button>
            </div>
          </div>
        </div>,
          document.body,
        )}
    </div>
  );
}
