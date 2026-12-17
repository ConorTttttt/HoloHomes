/**
 * The HoloHomes pricing contract, in exact integer micro-units (see amounts.ts). Shared by the UI
 * (listing estimates) and the tests that compare it with the coordinator's escrow quote.
 *
 * - A listing's prices are stored as f64 in the integrity schema. They are read once, with the
 *   coordinator's rule (`nightly_micros` in payment.rs): round(price × 10⁶) micro-units. Every
 *   later step is integer arithmetic.
 * - A stay's nights are whole days between check-in and check-out, rounded down (the
 *   coordinator's rule); less than one night is not a stay.
 * - The escrow quote (`quote_booking_payment`, and the terms the host signs) is authoritative for
 *   payment: accommodation = nightly × nights, deposit = nightly × deposit nights, plus the escrow
 *   service's fee. `escrowQuoteAmounts` reproduces its amounts so tests can prove the two agree.
 * - A listing estimate (no escrow) may apply the listing's own pricing rules; amounts derived
 *   from percentages or multipliers are rounded half-up to the currency's minor unit (a cent for
 *   GBP, EUR and USD). Listed prices are never rounded.
 */
import { fromMicros, toMicros } from './amounts.ts';

export const US_PER_DAY = 86_400_000_000;
export const MICROS = 1_000_000n;
/** A cent (0.01) in micro-units: the minor unit of GBP, EUR and USD. */
export const CENT_MICROS = 10_000n;

/** A listing price (f64) as micro-units, with the coordinator's rule; null for no valid price. */
export function priceMicros(price: number | null | undefined): bigint | null {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;
  return BigInt(Math.round(price * 1_000_000));
}

/** A non-negative fee (f64) as micro-units; 0 for anything missing or invalid. */
export function feeMicros(fee: number | null | undefined): bigint {
  if (typeof fee !== 'number' || !Number.isFinite(fee) || fee <= 0) return 0n;
  return BigInt(Math.round(fee * 1_000_000));
}

/** Whole nights from check-in to check-out (µs timestamps), rounded down; null if under one night. */
export function stayNights(checkInUs: number, checkOutUs: number): number | null {
  if (!Number.isFinite(checkInUs) || !Number.isFinite(checkOutUs)) return null;
  const nights = Math.floor((checkOutUs - checkInUs) / US_PER_DAY);
  return nights >= 1 ? nights : null;
}

/** `micros` rounded half-up to a multiple of `step` (amounts here are never negative). */
export function roundHalfUp(micros: bigint, step: bigint = CENT_MICROS): bigint {
  if (micros < 0n) return -roundHalfUp(-micros, step);
  return ((micros + step / 2n) / step) * step;
}

/** A rate (percent or multiplier, f64) as millionths, so it can scale an amount exactly. */
function rateMillionths(rate: number): bigint {
  if (!Number.isFinite(rate)) throw new Error(`not a finite rate: ${rate}`);
  return BigInt(Math.round(rate * 1_000_000));
}

/** `percent` % of `micros`, rounded half-up to `step` (a cent by default), with one rounding. */
export function percentOf(micros: bigint, percent: number, step: bigint = CENT_MICROS): bigint {
  const scale = 100n * MICROS; // percent is carried in millionths
  return roundHalfUp(micros * rateMillionths(percent), step * scale) / scale;
}

/** `micros` × `multiplier`, rounded half-up to `step` (a cent by default), with one rounding. */
export function multiply(micros: bigint, multiplier: number, step: bigint = CENT_MICROS): bigint {
  return roundHalfUp(micros * rateMillionths(multiplier), step * MICROS) / MICROS;
}

export type EscrowQuoteInput = {
  /** The listing's nightly price as stored (f64). */
  nightlyPrice: number;
  checkInUs: number;
  checkOutUs: number;
  /** The escrow service's `deposit_nights` and `service_fee` (an exact amount string). */
  depositNights: number;
  serviceFee: string;
};

export type EscrowQuoteAmounts = {
  nights: number;
  nightly: string;
  accommodation: string;
  deposit: string;
  service_fee: string;
  total: string;
};

/**
 * The amounts of the coordinator's escrow quote (`quote_for` in payment.rs), reproduced exactly.
 * Throws where the coordinator refuses (no price, less than one night). Payment always uses the
 * coordinator's own quote and signed terms; this exists so tests and displays can prove they agree.
 */
export function escrowQuoteAmounts(input: EscrowQuoteInput): EscrowQuoteAmounts {
  const nights = stayNights(input.checkInUs, input.checkOutUs);
  if (nights === null) throw new Error('A stay must be at least one night');
  const nightly = priceMicros(input.nightlyPrice);
  if (nightly === null) throw new Error('This listing has no nightly price');
  const accommodation = nightly * BigInt(nights);
  const deposit = nightly * BigInt(input.depositNights);
  const fee = toMicros(input.serviceFee);
  return {
    nights,
    nightly: fromMicros(nightly),
    accommodation: fromMicros(accommodation),
    deposit: fromMicros(deposit),
    service_fee: fromMicros(fee),
    total: fromMicros(accommodation + deposit + fee),
  };
}

/** Micro-units as a JS number in major units, for display only (exact for every amount below 2⁵³ µ). */
export const toDisplayNumber = (micros: bigint): number => Number(micros) / 1_000_000;

// ── The canonical stay price (hh-pricing-v2) ──────────────────────────────────────────────────
//
// The TypeScript twin of the coordinator's `price_stay` (dnas/.../src/pricing.rs). The coordinator's
// quote and the host's signed terms are authoritative for payment; this exists so the listing page
// can show the same itemised price for any listing and so tests can prove the two agree exactly
// (unyt/test/fixtures/pricing-scenarios.json `stay_quotes`). Rules: docs/PRICING.md.

export const PRICING_VERSION = 'hh-pricing-v2';
export const MAX_STAY_NIGHTS = 3660;
export const MAX_LISTED_PRICE = 1_000_000_000;
export const WEEKLY_MIN_NIGHTS = 7;
export const MONTHLY_MIN_NIGHTS = 28;

export type DiscountKind = 'Weekly' | 'Monthly' | 'Promotion';

export interface AppliedDiscount {
  kind: DiscountKind;
  percent: number;
  eligible_nights: number;
  amount: string;
}

/** The itemised price of a stay; the shape of the coordinator's `PriceBreakdown`. */
export interface PriceBreakdown {
  pricing_version: string;
  nights: number;
  standard_nights: number;
  weekend_nights: number;
  custom_nights: number;
  base_rate: string;
  weekend_rate: string;
  standard_amount: string;
  weekend_amount: string;
  custom_amount: string;
  accommodation_subtotal: string;
  discount: AppliedDiscount | null;
  discounted_accommodation: string;
  cleaning_fee: string;
  host_accommodation: string;
  deposit: string;
  service_fee: string;
  total: string;
  fee_receiver_payout: string;
  late_cancel_host_payout: string;
}

export interface StayPriceRules {
  nightly_price: number;
  weekend_multiplier?: number | null;
  custom_day_prices?: Record<string, number> | null;
  cleaning_fee?: number | null;
  discounts?: {
    weekly_percent?: number | null;
    monthly_percent?: number | null;
    special_offer?: { label?: string; percent: number; valid_from?: string | null; valid_to?: string | null } | null;
  } | null;
}

export interface StayPriceInput {
  checkInUs: number;
  checkOutUs: number;
  /** The escrow service's deposit nights and flat fee; 0 and "0" for a price without escrow. */
  depositNights: number;
  serviceFee: string;
  /** The cancellation policy's late-cancellation host share, in basis points. */
  lateCancelHostBps: number;
}

/** A listed price (f64) as micro-units, with the coordinator's rule; null for none; throws above the maximum. */
export function listedMicros(price: number | null | undefined, what: string): bigint | null {
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return null;
  if (price > MAX_LISTED_PRICE) throw new Error(`The ${what} is larger than the supported maximum`);
  return BigInt(Math.round(price * 1_000_000));
}

/**
 * `percent` % of `micros`, half-up to the cent. Listings store whole percentages (u8), for which
 * this is exactly the coordinator's `percent_of`; a fractional percentage (possible only in
 * unsaved or mock data) is applied exactly too.
 */
const percentOfWhole = (micros: bigint, percent: number): bigint => percentOf(micros, percent);

/** The weekend rate: base × multiplier (read to millionths), half-up to the cent once. */
export function weekendRateMicros(base: bigint, multiplier: number | null | undefined): bigint {
  if (multiplier === null || multiplier === undefined) return base;
  if (!Number.isFinite(multiplier) || multiplier < 0.5 || multiplier > 5) throw new Error('The weekend multiplier must be between 0.5 and 5');
  return multiply(base, multiplier);
}

/** The calendar date of a day number (days since 1970-01-01, UTC). */
export const isoDateOfDay = (day: number): string => new Date(day * 86_400_000).toISOString().slice(0, 10);
/** Friday or Saturday night. */
export const isWeekendDay = (day: number): boolean => {
  const wd = (((day + 4) % 7) + 7) % 7;
  return wd === 5 || wd === 6;
};

/** Whole nights of a stay; throws below one night or above the maximum. */
export function stayNightsChecked(checkInUs: number, checkOutUs: number): number {
  const nights = stayNights(checkInUs, checkOutUs);
  if (nights === null) throw new Error('A stay must be at least one night');
  if (nights > MAX_STAY_NIGHTS) throw new Error(`A stay can be at most ${MAX_STAY_NIGHTS} nights`);
  return nights;
}

/**
 * The canonical price of a stay, exactly as the coordinator's `price_stay`. Throws with the
 * coordinator's reasons where it refuses.
 */
export function priceStay(rules: StayPriceRules, input: StayPriceInput): PriceBreakdown {
  const nights = stayNightsChecked(input.checkInUs, input.checkOutUs);
  const base = listedMicros(rules.nightly_price, 'nightly price');
  if (base === null) throw new Error('This listing has no nightly price');
  const weekend = weekendRateMicros(base, rules.weekend_multiplier);
  const cleaning = listedMicros(rules.cleaning_fee, 'cleaning fee') ?? 0n;
  const fee = toMicros(input.serviceFee);
  // The first night's calendar day (div_euclid in the coordinator).
  const firstDay = Math.floor(input.checkInUs / US_PER_DAY);

  const offer = rules.discounts?.special_offer && rules.discounts.special_offer.percent > 0 ? rules.discounts.special_offer : null;
  const count = { standard: 0, weekend: 0, custom: 0 };
  const sum = { standard: 0n, weekend: 0n, custom: 0n };
  let promo = 0n;
  let promoNights = 0;
  for (let i = 0; i < nights; i++) {
    const day = firstDay + i;
    const date = isoDateOfDay(day);
    const custom = listedMicros(rules.custom_day_prices?.[date], 'custom nightly price');
    let kind: keyof typeof count;
    let rate: bigint;
    if (custom !== null) [kind, rate] = ['custom', custom];
    else if (isWeekendDay(day) && weekend !== base) [kind, rate] = ['weekend', weekend];
    else [kind, rate] = ['standard', base];
    count[kind] += 1;
    sum[kind] += rate;
    if (offer && (!offer.valid_from || date >= offer.valid_from) && (!offer.valid_to || date <= offer.valid_to)) {
      promoNights += 1;
      const off = percentOfWhole(rate, offer.percent);
      promo += off < rate ? off : rate;
    }
  }
  const subtotal = sum.standard + sum.weekend + sum.custom;

  // The single most beneficial discount; ties go to monthly, then weekly, then the promotion.
  const candidates: { d: AppliedDiscount; amount: bigint }[] = [];
  const d = rules.discounts;
  const monthly = d?.monthly_percent ?? 0;
  const weekly = d?.weekly_percent ?? 0;
  if (monthly > 0 && nights >= MONTHLY_MIN_NIGHTS) {
    const amount = percentOfWhole(subtotal, monthly);
    candidates.push({ d: { kind: 'Monthly', percent: monthly, eligible_nights: nights, amount: fromMicros(amount) }, amount });
  }
  if (weekly > 0 && nights >= WEEKLY_MIN_NIGHTS) {
    const amount = percentOfWhole(subtotal, weekly);
    candidates.push({ d: { kind: 'Weekly', percent: weekly, eligible_nights: nights, amount: fromMicros(amount) }, amount });
  }
  if (offer && promo > 0n) {
    candidates.push({ d: { kind: 'Promotion', percent: offer.percent, eligible_nights: promoNights, amount: fromMicros(promo) }, amount: promo });
  }
  let best: (typeof candidates)[number] | null = null;
  for (const c of candidates) if (c.amount > 0n && (!best || c.amount > best.amount)) best = c;
  const discountAmount = best ? (best.amount < subtotal ? best.amount : subtotal) : 0n;
  const discounted = subtotal - discountAmount;
  if (discounted <= 0n) throw new Error("This stay's discounted price must be positive");

  const hostAccommodation = discounted + cleaning;
  const deposit = base * BigInt(input.depositNights);
  const total = hostAccommodation + deposit + fee;
  const late = (discounted * BigInt(input.lateCancelHostBps)) / 10_000n;
  return {
    pricing_version: PRICING_VERSION,
    nights,
    standard_nights: count.standard,
    weekend_nights: count.weekend,
    custom_nights: count.custom,
    base_rate: fromMicros(base),
    weekend_rate: fromMicros(weekend),
    standard_amount: fromMicros(sum.standard),
    weekend_amount: fromMicros(sum.weekend),
    custom_amount: fromMicros(sum.custom),
    accommodation_subtotal: fromMicros(subtotal),
    discount: best ? best.d : null,
    discounted_accommodation: fromMicros(discounted),
    cleaning_fee: fromMicros(cleaning),
    host_accommodation: fromMicros(hostAccommodation),
    deposit: fromMicros(deposit),
    service_fee: fromMicros(fee),
    total: fromMicros(total),
    fee_receiver_payout: fromMicros(fee),
    late_cancel_host_payout: fromMicros(late),
  };
}

/** The late-cancellation host share of each demo policy, in basis points (integrity `ESCROW_POLICIES`). */
export const POLICY_LATE_CANCEL_BPS: Record<string, number> = { flexible_v1: 5_000, moderate_v1: 5_000, strict_v1: 10_000 };
