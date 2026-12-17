/**
 * Exact BigInt micro-unit arithmetic (SCALE = 6) for HoloHomes payment breakdowns.
 * Avoids floating-point rounding drift and never substitutes missing/unavailable amounts with 0.
 */

export const MICRO_SCALE = 6;
const SCALE_FACTOR = 1_000_000n;

/**
 * Parses an exact decimal string (up to 6 decimal places) into signed integer micro-units.
 * Returns null if the input is null, undefined, empty, or malformed.
 */
export function parseMicros(amount: string | null | undefined): bigint | null {
  if (typeof amount !== 'string') return null;
  const trimmed = amount.trim();
  if (!trimmed) return null;
  const match = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(trimmed);
  if (!match) return null;
  const [, sign, whole, frac = ''] = match;
  const micros = BigInt(whole) * SCALE_FACTOR + BigInt(frac.padEnd(MICRO_SCALE, '0'));
  if (micros === 0n) return 0n;
  return sign ? -micros : micros;
}

/**
 * Formats integer micro-units into an exact decimal string without trailing zeros
 * (unless minFractionDigits is set).
 */
export function microsToDecimalString(micros: bigint, minFractionDigits = 0): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / SCALE_FACTOR;
  const rawFrac = (abs % SCALE_FACTOR).toString().padStart(MICRO_SCALE, '0');
  const trimmedFrac = rawFrac.replace(/0+$/, '');
  const frac =
    minFractionDigits > 0 && trimmedFrac.length < minFractionDigits
      ? trimmedFrac.padEnd(minFractionDigits, '0')
      : trimmedFrac;
  return `${sign}${whole.toString()}${frac ? `.${frac}` : ''}`;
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
