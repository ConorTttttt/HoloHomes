import type { BusyRange, ListingExtras, ListingMatch, ListingReviews } from '../adapters/HoloHomesAdapter';
import {
  convertAmount,
  formatHfAmount,
  formatMoney,
  toGbp,
  type CurrencyCode,
  type PriceCurrency,
} from './currency';
import {
  CENT_MICROS,
  feeMicros,
  percentOf,
  priceMicros,
  priceStay,
  roundHalfUp,
  stayNights,
  toDisplayNumber,
  weekendRateMicros,
  type PriceBreakdown,
} from '../../../unyt/lib/pricing.ts';
import { toMicros } from '../../../unyt/lib/amounts.ts';
import { fromMicros } from '../../../unyt/lib/amounts.ts';
import {
  addDaysIso,
  countNights,
  formatShortDate,
  isoDateToUnixUs,
  rangesOverlap,
  todayIsoDate,
  unixUsToIsoDate,
} from './dates';

export type FlexDaysOption = 0 | 1 | 3 | 7;
export type FlexLengthOption = 'weekend' | 'week' | 'month';

export type DateSearchConfig = {
  mode: 'exact' | 'flexible';
  checkInUs: number | null;
  checkOutUs: number | null;
  flexDays: FlexDaysOption;
  flexLength: FlexLengthOption;
  /** Selected 'YYYY-MM' month keys; empty array means 'Anytime' (next 6 months). */
  flexMonths: string[];
};

export const DEFAULT_DATE_SEARCH_CONFIG: DateSearchConfig = {
  mode: 'exact',
  checkInUs: null,
  checkOutUs: null,
  flexDays: 0,
  flexLength: 'weekend',
  flexMonths: [],
};

export type SortOption =
  | 'recommended'
  | 'price_asc'
  | 'price_desc'
  | 'rating'
  | 'closest'
  | 'verified';

export const SORT_OPTIONS: { value: SortOption; label: string }[] = [
  { value: 'recommended', label: 'Recommended' },
  { value: 'price_asc', label: 'Price: Low to High' },
  { value: 'price_desc', label: 'Price: High to Low' },
  { value: 'rating', label: 'Top Rated' },
  { value: 'closest', label: 'Closest First' },
  { value: 'verified', label: 'Most Verified' },
];

/** The currency a listing's prices are set in (and that every amount in its quotes is in). */
export const listingCurrency = (extras: ListingExtras | undefined): PriceCurrency => extras?.price_currency ?? 'GBP';

/** Amounts are in `currency`, the listing's own currency. */
export type NightlyDayQuote = {
  currency: PriceCurrency;
  isoDate: string;
  basePrice: number;
  discountedPrice: number;
  isWeekend: boolean;
  isCustom: boolean;
  discountPercent: number;
  discountLabel: string | null;
  /** Base nightly rate in HF when accepts_holofuel is true, else null. */
  nightlyHf: number | null;
  discountedHf: number | null;
  isHfEstimate: boolean;
  /** The night's prices as exact amounts (decimal strings) in `currency`. */
  exact: { basePrice: string; discountedPrice: string };
};

/** Amounts are in `currency`, the listing's own currency; convert only to display them. */
export type DetailedStayPricing = {
  currency: PriceCurrency;
  nights: number;
  nightlyQuotes: NightlyDayQuote[];
  originalSubtotal: number;
  discountPercent: number;
  discountLabel: string | null;
  discountAmount: number;
  discountedSubtotal: number;
  cleaningFee: number;
  p2pFee: number;
  total: number;
  originalTotal: number;
  typicalPlatformFee: number;
  estimatedSavings: number;
  nightlyAvg: number;
  originalNightlyAvg: number;
  hasActiveSpecialOffer: boolean;
  activeSpecialOfferLabel: string | null;
  activeSpecialOfferPercent: number;
  acceptsHolofuel: boolean;
  isHfEstimate: boolean;
  hfRatePerUnit: number;
  totalHf: number | null;
  originalTotalHf: number | null;
  nightlyAvgHf: number | null;
  originalNightlyAvgHf: number | null;
  cleaningFeeHf: number | null;
  p2pFeeHf: number | null;
  discountAmountHf: number | null;
  subtotalHf: number | null;
  /** True when real dates (at least one night) were given; otherwise this is a sample estimate. */
  datesValid: boolean;
  /**
   * The canonical hh-pricing-v2 breakdown of the accommodation (no deposit or escrow fee), the
   * same rules the escrow quote and the host's signed terms use. Null if the listing cannot be priced.
   */
  breakdown: PriceBreakdown | null;
  /**
   * The same amounts as exact decimal strings in `currency` (the number fields above are these,
   * for display). total = discountedSubtotal + cleaningFee + p2pFee exactly.
   */
  exact: {
    originalSubtotal: string;
    discountAmount: string;
    discountedSubtotal: string;
    cleaningFee: string;
    p2pFee: string;
    total: string;
  };
};

export type OpenWindowMatch = {
  checkInUs: number;
  checkOutUs: number;
  nights: number;
};

/** Returns true if an ISO date falls on Friday (5) or Saturday (6) night (UTC). */
export function isWeekendNight(isoDate: string): boolean {
  const day = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return day === 5 || day === 6;
}

/** Checks if a property's special offer applies on a given ISO date (inclusive bounds). */
export function getActiveSpecialOfferForDate(
  extras: ListingExtras | undefined,
  isoDate: string,
): { label: string; percent: number } | null {
  const offer = extras?.discounts?.special_offer;
  if (!offer || offer.percent <= 0) return null;
  if (offer.valid_from && isoDate < offer.valid_from) return null;
  if (offer.valid_to && isoDate > offer.valid_to) return null;
  return { label: offer.label, percent: offer.percent };
}

/** HF per unit of the listing's currency, for a listing that accepts HoloFuel. */
export function getListingHfRatio(extras: ListingExtras | undefined): {
  acceptsHolofuel: boolean;
  isHfEstimate: boolean;
  hfPerUnit: number;
} {
  const acceptsHolofuel = Boolean(extras?.accepts_holofuel);
  const baseNightly = Math.max(1, extras?.nightly_price ?? 110);
  if (!acceptsHolofuel) {
    return { acceptsHolofuel: false, isHfEstimate: true, hfPerUnit: convertAmount(1, listingCurrency(extras), 'HF') };
  }
  if (typeof extras?.nightly_price_hf === 'number' && extras.nightly_price_hf > 0) {
    return {
      acceptsHolofuel: true,
      isHfEstimate: false,
      hfPerUnit: extras.nightly_price_hf / baseNightly,
    };
  }
  return {
    acceptsHolofuel: true,
    isHfEstimate: true,
    hfPerUnit: convertAmount(1, listingCurrency(extras), 'HF'),
  };
}

/** Calculates exact price for a single calendar night (base, weekend multiplier, custom override, special offer). */
export function getNightlyDayQuote(
  isoDate: string,
  extras: ListingExtras | undefined,
): NightlyDayQuote {
  const night = nightlyMicros(isoDate, extras);
  const { acceptsHolofuel, isHfEstimate, hfPerUnit } = getListingHfRatio(extras);
  const basePrice = toDisplayNumber(night.base);
  const discountedPrice = toDisplayNumber(night.discounted);
  return {
    currency: listingCurrency(extras),
    isoDate,
    basePrice,
    discountedPrice,
    isWeekend: night.isWeekend,
    isCustom: night.isCustom,
    discountPercent: night.discountPercent,
    discountLabel: night.discountLabel,
    nightlyHf: acceptsHolofuel ? Math.round(basePrice * hfPerUnit) : null,
    discountedHf: acceptsHolofuel ? Math.round(discountedPrice * hfPerUnit) : null,
    isHfEstimate,
    exact: { basePrice: fromMicros(night.base), discountedPrice: fromMicros(night.discounted) },
  };
}

/**
 * One night's price in exact micro-units, by the hh-pricing-v2 rules (`priceStay`): the day's
 * custom price, else the weekend rate on Friday and Saturday nights, else the nightly price; a
 * special offer is applied per night and rounded half-up to the cent.
 */
function nightlyMicros(isoDate: string, extras: ListingExtras | undefined) {
  const baseNightly = priceMicros(extras?.nightly_price) ?? priceMicros(110)!;
  const custom = priceMicros(extras?.custom_day_prices?.[isoDate]);
  const isCustom = custom !== null;
  const isWeekend = isWeekendNight(isoDate);
  const multiplier = extras?.weekend_multiplier;
  let weekendRate = baseNightly;
  try {
    weekendRate = weekendRateMicros(baseNightly, multiplier);
  } catch {
    // An out-of-range multiplier (refused by validation) prices weekends at the nightly rate.
  }
  const base = isCustom ? custom : isWeekend ? weekendRate : baseNightly;
  const offer = getActiveSpecialOfferForDate(extras, isoDate);
  const discountPercent = offer?.percent ?? 0;
  const off = discountPercent > 0 ? percentOf(base, discountPercent) : 0n;
  const discounted = off >= base ? 0n : base - off;
  return { base, discounted, isWeekend, isCustom, discountPercent, discountLabel: offer?.label ?? null };
}

/**
 * Full stay pricing calculator combining:
 * - Per-day nightly rates (base, Fri/Sat weekend_multiplier, custom_day_prices overrides)
 * - Automatic best discount: Monthly (≥28 nts), Weekly (≥7 nts), or Special Offer
 * - Flat 2% HoloHomes P2P network fee
 * - Exact or indicative HoloFuel (HF) totals when the property accepts HoloFuel
 */
export function calculateDetailedStayPricing(
  extras: ListingExtras | undefined,
  checkInUs: number | null,
  checkOutUs: number | null,
  fallbackNights = 3,
  referenceTodayIso: string = todayIsoDate(),
): DetailedStayPricing {
  const cleaning = extras?.cleaning_fee === undefined ? priceMicros(25)! : feeMicros(extras.cleaning_fee);
  const { acceptsHolofuel, isHfEstimate, hfPerUnit } = getListingHfRatio(extras);

  // Whole nights, rounded down, as the coordinator counts them; under one night is no stay.
  const realNights = checkInUs !== null && checkOutUs !== null ? stayNights(checkInUs, checkOutUs) : null;
  const datesValid = realNights !== null;
  const startIso = datesValid ? unixUsToIsoDate(checkInUs!) : addDaysIso(referenceTodayIso, 2);
  const nights = realNights ?? Math.max(1, fallbackNights);

  const nightlyQuotes: NightlyDayQuote[] = [];
  const nightPrices: ReturnType<typeof nightlyMicros>[] = [];
  for (let i = 0; i < nights; i++) {
    const iso = addDaysIso(startIso, i);
    nightlyQuotes.push(getNightlyDayQuote(iso, extras));
    nightPrices.push(nightlyMicros(iso, extras));
  }

  // The accommodation, discounts and cleaning fee follow the canonical rules (`priceStay`), so the
  // estimate's stay lines equal the escrow quote's for every listing.
  let breakdown: PriceBreakdown | null = null;
  try {
    const startUs = isoDateToUnixUs(startIso);
    breakdown = priceStay(
      {
        nightly_price: extras?.nightly_price && extras.nightly_price > 0 ? extras.nightly_price : 110,
        weekend_multiplier: extras?.weekend_multiplier ?? null,
        custom_day_prices: extras?.custom_day_prices ?? null,
        cleaning_fee: toDisplayNumber(cleaning),
        discounts: extras?.discounts ?? null,
      },
      { checkInUs: startUs, checkOutUs: startUs + nights * 86_400_000_000, depositNights: 0, serviceFee: '0', lateCancelHostBps: 0 },
    );
  } catch {
    breakdown = null;
  }
  const originalSubtotal = breakdown ? toMicros(breakdown.accommodation_subtotal) : nightPrices.reduce((acc, n) => acc + n.base, 0n);
  const firstOfferQuote = nightlyQuotes.find((q) => q.discountPercent > 0);
  const applied = breakdown?.discount ?? null;
  const discountAmount = applied ? toMicros(applied.amount) : 0n;
  const discountPercent = applied?.percent ?? 0;
  const discountLabel = !applied
    ? null
    : applied.kind === 'Monthly'
      ? `Monthly stay discount (${applied.percent}% off)`
      : applied.kind === 'Weekly'
        ? `Weekly stay discount (${applied.percent}% off)`
        : (firstOfferQuote?.discountLabel ?? `Special offer (${applied.percent}% off)`);
  const discountedSubtotal = originalSubtotal - discountAmount;

  // The 2% HoloHomes network fee of the estimate (not the escrow service fee), to the cent.
  const p2pFee = percentOf(discountedSubtotal + cleaning, 2);
  const total = discountedSubtotal + cleaning + p2pFee;

  const originalP2pFee = percentOf(originalSubtotal + cleaning, 2);
  const originalTotal = originalSubtotal + cleaning + originalP2pFee;

  const typicalPlatformFee = percentOf(discountedSubtotal + cleaning, 17);
  const estimatedSavings = typicalPlatformFee > p2pFee ? typicalPlatformFee - p2pFee : 0n;

  const perNight = (amount: bigint) => roundHalfUp(amount, CENT_MICROS * BigInt(nights)) / BigInt(nights);
  const nightlyAvg = toDisplayNumber(perNight(discountedSubtotal));
  const originalNightlyAvg = toDisplayNumber(perNight(originalSubtotal));

  // Check if property has an active special offer (for listing card badge)
  const offerToday =
    firstOfferQuote !== undefined
      ? { label: firstOfferQuote.discountLabel ?? 'Special offer', percent: firstOfferQuote.discountPercent }
      : getActiveSpecialOfferForDate(extras, startIso);

  // HoloFuel figures are indicative conversions for display, never amounts to pay.
  const toHf = (amount: number) => Math.round(amount * hfPerUnit);
  const n = toDisplayNumber;

  return {
    currency: listingCurrency(extras),
    nights,
    nightlyQuotes,
    originalSubtotal: n(originalSubtotal),
    discountPercent,
    discountLabel,
    discountAmount: n(discountAmount),
    discountedSubtotal: n(discountedSubtotal),
    cleaningFee: n(cleaning),
    p2pFee: n(p2pFee),
    total: n(total),
    originalTotal: n(originalTotal),
    typicalPlatformFee: n(typicalPlatformFee),
    estimatedSavings: n(estimatedSavings),
    nightlyAvg,
    originalNightlyAvg,
    hasActiveSpecialOffer: Boolean(offerToday),
    activeSpecialOfferLabel: offerToday?.label ?? null,
    activeSpecialOfferPercent: offerToday?.percent ?? 0,
    acceptsHolofuel,
    isHfEstimate,
    hfRatePerUnit: hfPerUnit,
    totalHf: acceptsHolofuel ? toHf(n(total)) : null,
    originalTotalHf: acceptsHolofuel ? toHf(n(originalTotal)) : null,
    nightlyAvgHf: acceptsHolofuel ? toHf(nightlyAvg) : null,
    originalNightlyAvgHf: acceptsHolofuel ? toHf(originalNightlyAvg) : null,
    cleaningFeeHf: acceptsHolofuel ? toHf(n(cleaning)) : null,
    p2pFeeHf: acceptsHolofuel ? toHf(n(p2pFee)) : null,
    discountAmountHf: acceptsHolofuel ? toHf(n(discountAmount)) : null,
    subtotalHf: acceptsHolofuel ? toHf(n(originalSubtotal)) : null,
    datesValid,
    breakdown,
    exact: {
      originalSubtotal: fromMicros(originalSubtotal),
      discountAmount: fromMicros(discountAmount),
      discountedSubtotal: fromMicros(discountedSubtotal),
      cleaningFee: fromMicros(cleaning),
      p2pFee: fromMicros(p2pFee),
      total: fromMicros(total),
    },
  };
}

/**
 * Formats an amount of a listing's price (in the listing's own currency) for the viewer's chosen
 * currency, respecting HoloFuel opt-in vs the fiat-only fallback.
 */
export function formatListingPrice(
  amount: number,
  currency: CurrencyCode,
  extras: ListingExtras | undefined,
  options?: { compact?: boolean },
): { text: string; isFiatOnlyFallback: boolean; isHfEstimate: boolean } {
  const from = listingCurrency(extras);
  if (currency !== 'HF') {
    return {
      text: formatMoney(amount, from, currency),
      isFiatOnlyFallback: false,
      isHfEstimate: false,
    };
  }
  const { acceptsHolofuel, isHfEstimate, hfPerUnit } = getListingHfRatio(extras);
  if (!acceptsHolofuel) {
    // Fiat-only listing seen in HF mode: show its own currency.
    return {
      text: formatMoney(amount, from, from),
      isFiatOnlyFallback: true,
      isHfEstimate: false,
    };
  }
  return {
    text: formatHfAmount(amount * hfPerUnit, { isEstimate: isHfEstimate, compact: options?.compact }),
    isFiatOnlyFallback: false,
    isHfEstimate,
  };
}

/** Formats a compact calendar cell price label (e.g. "£118", "€139", "1.2k HF" or "950 HF"). */
export function formatCalendarCellPrice(
  quote: NightlyDayQuote,
  currency: CurrencyCode,
): string {
  if (currency === 'HF' && quote.discountedHf !== null) {
    const hf = quote.discountedHf;
    if (hf >= 1000) {
      return `${(hf / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    }
    return `${hf}`;
  }
  const targetCurrency = currency === 'HF' ? quote.currency : currency;
  return formatMoney(quote.discountedPrice, quote.currency, targetCurrency);
}

/** Returns the next N calendar months starting from referenceDate as 'YYYY-MM' + short display labels. */
export function getUpcomingMonths(
  count = 6,
  referenceDate: Date = new Date(),
): { key: string; shortMonth: string; year: number; label: string }[] {
  const startYear = referenceDate.getUTCFullYear();
  const startMonth = referenceDate.getUTCMonth();
  const result: { key: string; shortMonth: string; year: number; label: string }[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(startYear, startMonth + i, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const key = `${y}-${String(m).padStart(2, '0')}`;
    const shortMonth = d.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    result.push({ key, shortMonth, year: y, label: `${shortMonth} ${y}` });
  }
  return result;
}

function isWindowOpen(busyRanges: BusyRange[], checkInUs: number, checkOutUs: number): boolean {
  return !busyRanges.some((b) => rangesOverlap(checkInUs, checkOutUs, b.check_in, b.check_out));
}

function flexLengthNights(length: FlexLengthOption): number {
  if (length === 'weekend') return 3;
  if (length === 'week') return 7;
  return 28;
}

/**
 * Scans a listing's busy_ranges locally to find the earliest open window matching:
 * - Exact mode with flexDays > 0 (tries 0, +1, -1, +2, -2 ... up to ±flexDays, clamping >= today)
 * - Flexible mode (Weekend 3 nts preferring Fri check-in, Week 7 nts, Month 28 nts across selected months or next 6 months)
 */
export function findEarliestOpenWindow(
  busyRanges: BusyRange[],
  config: DateSearchConfig,
  todayIso: string = todayIsoDate(),
): OpenWindowMatch | null {
  if (config.mode === 'exact') {
    if (config.checkInUs === null || config.checkOutUs === null) return null;
    const nights = Math.max(1, countNights(config.checkInUs, config.checkOutUs));
    const baseIso = unixUsToIsoDate(config.checkInUs);

    // Check exact first, then alternating +d / -d up to flexDays
    const offsets: number[] = [0];
    for (let d = 1; d <= config.flexDays; d++) {
      offsets.push(d, -d);
    }

    for (const offset of offsets) {
      const candidateStartIso = addDaysIso(baseIso, offset);
      if (candidateStartIso < todayIso) continue;
      const candidateEndIso = addDaysIso(candidateStartIso, nights);
      const startUs = isoDateToUnixUs(candidateStartIso);
      const endUs = isoDateToUnixUs(candidateEndIso);
      if (isWindowOpen(busyRanges, startUs, endUs)) {
        return { checkInUs: startUs, checkOutUs: endUs, nights };
      }
    }
    return null;
  }

  // Flexible mode
  const targetNights = flexLengthNights(config.flexLength);
  const upcoming = getUpcomingMonths(6, new Date(`${todayIso}T00:00:00Z`));
  const selectedMonths =
    config.flexMonths.length > 0
      ? [...config.flexMonths].sort()
      : upcoming.map((m) => m.key);

  const earliestAllowedIso = addDaysIso(todayIso, 1);

  for (const monthKey of selectedMonths) {
    const [yStr, mStr] = monthKey.split('-');
    const year = Number(yStr);
    const monthIdx = Number(mStr) - 1;
    if (!Number.isFinite(year) || !Number.isFinite(monthIdx)) continue;
    const daysInMonth = new Date(Date.UTC(year, monthIdx + 1, 0)).getUTCDate();

    const candidateStarts: string[] = [];
    for (let day = 1; day <= daysInMonth; day++) {
      const iso = `${year}-${String(monthIdx + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      if (iso < earliestAllowedIso) continue;
      candidateStarts.push(iso);
    }

    // For Weekend stays, prefer Friday check-ins first, then Thursday/Saturday, then any day
    if (config.flexLength === 'weekend') {
      const fridays = candidateStarts.filter((iso) => new Date(`${iso}T00:00:00Z`).getUTCDay() === 5);
      for (const startIso of fridays) {
        const endIso = addDaysIso(startIso, targetNights);
        const startUs = isoDateToUnixUs(startIso);
        const endUs = isoDateToUnixUs(endIso);
        if (isWindowOpen(busyRanges, startUs, endUs)) {
          return { checkInUs: startUs, checkOutUs: endUs, nights: targetNights };
        }
      }
      // Fallback: 2-night Fri–Sun weekend
      for (const startIso of fridays) {
        const endIso = addDaysIso(startIso, 2);
        const startUs = isoDateToUnixUs(startIso);
        const endUs = isoDateToUnixUs(endIso);
        if (isWindowOpen(busyRanges, startUs, endUs)) {
          return { checkInUs: startUs, checkOutUs: endUs, nights: 2 };
        }
      }
    }

    // Standard scan through all candidate start dates in this month
    for (const startIso of candidateStarts) {
      const endIso = addDaysIso(startIso, targetNights);
      const startUs = isoDateToUnixUs(startIso);
      const endUs = isoDateToUnixUs(endIso);
      if (isWindowOpen(busyRanges, startUs, endUs)) {
        return { checkInUs: startUs, checkOutUs: endUs, nights: targetNights };
      }
    }
  }

  return null;
}

/** Formats a matched open window cleanly for listing cards: e.g. "Open 18–21 Dec · 3 nts". */
export function formatOpenWindowBadge(window: OpenWindowMatch): string {
  const startDate = new Date(window.checkInUs / 1000);
  const endDate = new Date(window.checkOutUs / 1000);
  const sameMonth =
    startDate.getUTCMonth() === endDate.getUTCMonth() &&
    startDate.getUTCFullYear() === endDate.getUTCFullYear();
  const rangeStr = sameMonth
    ? `${startDate.getUTCDate()}–${formatShortDate(window.checkOutUs)}`
    : `${formatShortDate(window.checkInUs)}–${formatShortDate(window.checkOutUs)}`;
  return `Open ${rangeStr} · ${window.nights} ${window.nights === 1 ? 'nt' : 'nts'}`;
}

/** Formats the active DateSearchConfig into a concise SearchBar button label. */
export function formatDateSearchSummary(config: DateSearchConfig): string {
  if (config.mode === 'flexible') {
    const lenLabel =
      config.flexLength === 'weekend'
        ? 'Weekend'
        : config.flexLength === 'week'
          ? 'Week'
          : 'Month';
    if (config.flexMonths.length === 0) {
      return `${lenLabel} · Anytime`;
    }
    if (config.flexMonths.length === 1) {
      const [y, m] = config.flexMonths[0].split('-').map(Number);
      const shortM = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-GB', {
        month: 'short',
        timeZone: 'UTC',
      });
      return `${lenLabel} · ${shortM}`;
    }
    return `${lenLabel} · ${config.flexMonths.length} months`;
  }

  if (config.checkInUs && config.checkOutUs) {
    const base = `${formatShortDate(config.checkInUs)} – ${formatShortDate(config.checkOutUs)}`;
    return config.flexDays > 0 ? `${base} (±${config.flexDays}d)` : base;
  }
  return 'Any dates';
}

/** Pure in-memory sorter for Explore matches across all 6 sort modes. */
export function sortMatches(
  matches: ListingMatch[],
  sortBy: SortOption,
  context: {
    reviewsByHash: Record<string, ListingReviews>;
    hostVerifiedMap: Record<string, string | null>;
    checkInUs: number | null;
    checkOutUs: number | null;
    fallbackNights: number;
    matchedWindowByHash?: Record<string, OpenWindowMatch | null>;
  },
): ListingMatch[] {
  const copy = [...matches];
  const priceFor = (m: ListingMatch) => {
    const win = context.matchedWindowByHash?.[m.listing_hash];
    const inUs = win ? win.checkInUs : context.checkInUs;
    const outUs = win ? win.checkOutUs : context.checkOutUs;
    // Listings can be priced in different currencies: compare them in one.
    const pricing = calculateDetailedStayPricing(m.listing.extras, inUs, outUs, context.fallbackNights);
    return toGbp(pricing.total, pricing.currency);
  };
  const verifiedScore = (m: ListingMatch) => {
    const author = m.record.signed_action.hashed.content.author;
    const hostBonus = context.hostVerifiedMap[author] ? 100 : 0;
    const revCount = context.reviewsByHash[m.listing_hash]?.summary.verified_review_count ?? 0;
    return hostBonus + revCount;
  };

  switch (sortBy) {
    case 'price_asc':
      return copy.sort((a, b) => priceFor(a) - priceFor(b) || a.haversine_km - b.haversine_km);
    case 'price_desc':
      return copy.sort((a, b) => priceFor(b) - priceFor(a) || a.haversine_km - b.haversine_km);
    case 'rating':
      return copy.sort((a, b) => {
        const ra = a.rating.average_rating ?? -1;
        const rb = b.rating.average_rating ?? -1;
        if (rb !== ra) return rb - ra;
        return b.rating.review_count - a.rating.review_count;
      });
    case 'closest':
      return copy.sort((a, b) => a.haversine_km - b.haversine_km);
    case 'verified':
      return copy.sort(
        (a, b) =>
          verifiedScore(b) - verifiedScore(a) ||
          (b.rating.average_rating ?? 0) - (a.rating.average_rating ?? 0),
      );
    case 'recommended':
    default: {
      // Blend proximity, rating, verified host bonus, and active special offer slightly
      const score = (m: ListingMatch) => {
        const rating = m.rating.average_rating ?? 4.2;
        const verified = context.hostVerifiedMap[m.record.signed_action.hashed.content.author] ? 0.35 : 0;
        const proximity = Math.max(0, 1.5 - m.haversine_km / 25);
        return rating + verified + proximity;
      };
      return copy.sort((a, b) => score(b) - score(a) || a.haversine_km - b.haversine_km);
    }
  }
}
