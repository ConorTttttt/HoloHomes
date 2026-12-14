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
