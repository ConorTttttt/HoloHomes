/**
 * Exact BigInt micro-unit arithmetic (SCALE = 6) for HoloHomes payment breakdowns.
 * Avoids floating-point rounding drift and never substitutes missing/unavailable amounts with 0.
 */

import { SCALE, fromMicros, toMicros } from '../../../../unyt/lib/amounts.ts';
import type { PriceBreakdown } from '../../../../unyt/lib/pricing.ts';

// One implementation of exact amounts for the whole app (unyt/lib/amounts.ts, checked against the
// coordinator's i128 arithmetic); these wrappers only add the UI's "unavailable, not 0" handling.
export const MICRO_SCALE = SCALE;
const SCALE_FACTOR = 10n ** BigInt(SCALE);

/**
 * Parses an exact decimal string (up to 6 decimal places) into signed integer micro-units.
 * Returns null if the input is null, undefined, empty, or malformed.
 */
export function parseMicros(amount: string | null | undefined): bigint | null {
  if (typeof amount !== 'string' || !amount.trim()) return null;
  try {
    return toMicros(amount);
  } catch {
    return null;
  }
}

/**
 * Formats integer micro-units into an exact decimal string without trailing zeros
 * (unless minFractionDigits is set).
 */
export function microsToDecimalString(micros: bigint, minFractionDigits = 0): string {
  const plain = fromMicros(micros);
  if (minFractionDigits <= 0) return plain;
  const [whole, frac = ''] = plain.split('.');
  return frac.length >= minFractionDigits ? plain : `${whole}.${frac.padEnd(minFractionDigits, '0')}`;
}

/**
 * Formats integer micro-units with thousands separators for display.
 * Preserves up to 6 decimal places; if whole or requested, formats cleanly.
 */
export function formatMicrosDisplay(
  micros: bigint,
  opts?: { minFractionDigits?: number },
): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / SCALE_FACTOR;
  const rawFrac = (abs % SCALE_FACTOR).toString().padStart(MICRO_SCALE, '0');
  const trimmedFrac = rawFrac.replace(/0+$/, '');
  const minFrac = opts?.minFractionDigits ?? 0;
  const frac =
    minFrac > 0 && trimmedFrac.length < minFrac
      ? trimmedFrac.padEnd(minFrac, '0')
      : trimmedFrac;
  const wholeFormatted = whole.toLocaleString('en-GB');
  return `${sign}${wholeFormatted}${frac ? `.${frac}` : ''}`;
}

/**
 * Formats an exact decimal amount string with its currency symbol.
 * Returns "Unavailable" when the value is missing or invalid — never substitutes "0".
 */
export function formatExactAmount(
  amount: string | null | undefined,
  currencySymbol: string,
  opts?: { minFractionDigits?: number; unavailableLabel?: string },
): string {
  const micros = parseMicros(amount);
  if (micros === null) return opts?.unavailableLabel ?? 'Unavailable';
  return `${formatMicrosDisplay(micros, opts)} ${currencySymbol}`;
}

/**
 * Sums valid decimal strings in BigInt micro-units. Returns null if any required value is invalid.
 */
export function sumExactAmounts(amounts: Array<string | null | undefined>): string | null {
  let total = 0n;
  for (const item of amounts) {
    const micros = parseMicros(item);
    if (micros === null) return null;
    total += micros;
  }
  return microsToDecimalString(total);
}

/**
 * Subtracts b from a in BigInt micro-units. Returns null if either is invalid.
 */
export function subtractExactAmounts(
  a: string | null | undefined,
  b: string | null | undefined,
): string | null {
  const ma = parseMicros(a);
  const mb = parseMicros(b);
  if (ma === null || mb === null) return null;
  return microsToDecimalString(ma - mb);
}

export interface RemainingBalanceEvaluation {
  /** Authoritative ledgerBalance + creditLimit when creditLimit is known, else ledgerBalance. */
  effectiveSpendingPower: string | null;
  /** Ledger balance minus totalPayment, or null if balance or payment is unavailable. */
  remainingLedgerBalance: string | null;
  /** Effective spending power (ledger + creditLimit when available) minus totalPayment, or null. */
  remainingSpendingPower: string | null;
  /** True ONLY when authoritative ledger/spending power is known and strictly less than totalPayment. */
  confirmedInsufficient: boolean;
  /** True when availableBalance is missing/null so affordability cannot be determined. */
  balanceUnavailable: boolean;
}

/**
 * Evaluates post-payment remaining balance and whether funds are confirmed insufficient.
 * Never reports insufficient funds when ledger balance is unavailable.
 */
export function evaluatePaymentBalance(params: {
  availableBalance: string | null | undefined;
  creditLimit?: string | null | undefined;
  totalPayment: string | null | undefined;
}): RemainingBalanceEvaluation {
  const balanceMicros = parseMicros(params.availableBalance);
  const paymentMicros = parseMicros(params.totalPayment);

  if (balanceMicros === null || paymentMicros === null) {
    return {
      effectiveSpendingPower: null,
      remainingLedgerBalance: null,
      remainingSpendingPower: null,
      confirmedInsufficient: false,
      balanceUnavailable: balanceMicros === null,
    };
  }

  const creditMicros = parseMicros(params.creditLimit);
  const remainingLedger = balanceMicros - paymentMicros;
  const effectiveSpendingPower = creditMicros !== null ? balanceMicros + creditMicros : balanceMicros;
  const remainingPower = effectiveSpendingPower - paymentMicros;

  return {
    effectiveSpendingPower: microsToDecimalString(effectiveSpendingPower),
    remainingLedgerBalance: microsToDecimalString(remainingLedger),
    remainingSpendingPower: creditMicros !== null ? microsToDecimalString(remainingPower) : null,
    confirmedInsufficient: remainingPower < 0n,
    balanceUnavailable: false,
  };
}

export interface StayLine {
  label: string;
  amount: string;
  testid?: string;
  /** A deduction, shown as "−amount". */
  discount?: boolean;
}

const DISCOUNT_LABEL: Record<string, string> = {
  Weekly: 'Weekly discount',
  Monthly: 'Monthly discount',
  Promotion: 'Promotional discount',
};

const nightsLabel = (n: number) => `${n} ${n === 1 ? 'night' : 'nights'}`;

/**
 * The stay's lines for a payment breakdown. With the coordinator's hh-pricing-v2 breakdown, one
 * line per kind of night (standard, Fri/Sat, the host's date prices), the subtotal and the
 * discount, all copied from it. Without one (legacy terms), one accommodation line: a nightly rate
 * is shown only when the caller has one, never derived by dividing a total. The cleaning fee,
 * deposit, fee and total are the card's own lines.
 */
export function itemiseStay(
  breakdown: PriceBreakdown | null,
  legacy: { nightlyRate: string | null; nights: number; accommodationSubtotal: string; discounts?: { label: string; amount: string }[] },
  rate: (amount: string) => string,
): StayLine[] {
  const lines: StayLine[] = [];
  if (!breakdown) {
    lines.push({
      label: legacy.nightlyRate ? `${rate(legacy.nightlyRate)} × ${nightsLabel(legacy.nights)}` : `Accommodation, ${nightsLabel(legacy.nights)}`,
      amount: legacy.accommodationSubtotal,
    });
    for (const d of legacy.discounts ?? []) lines.push({ label: d.label, amount: d.amount, discount: true });
    return lines;
  }
  const b = breakdown;
  if (b.standard_nights > 0) lines.push({ label: `${rate(b.base_rate)} × ${nightsLabel(b.standard_nights)}`, amount: b.standard_amount });
  if (b.weekend_nights > 0) lines.push({ label: `${rate(b.weekend_rate)} × ${nightsLabel(b.weekend_nights)} (Fri/Sat)`, amount: b.weekend_amount });
  if (b.custom_nights > 0) lines.push({ label: `${nightsLabel(b.custom_nights)} at the host's date prices`, amount: b.custom_amount });
  const kinds = [b.standard_nights, b.weekend_nights, b.custom_nights].filter(n => n > 0).length;
  if (b.discount || kinds > 1) lines.push({ label: 'Accommodation subtotal', amount: b.accommodation_subtotal, testid: 'breakdown-subtotal' });
  if (b.discount) {
    lines.push({
      label: `${DISCOUNT_LABEL[b.discount.kind] ?? 'Discount'} (${b.discount.percent}%)`,
      amount: b.discount.amount,
      testid: 'breakdown-discount',
      discount: true,
    });
  }
  return lines;
}
