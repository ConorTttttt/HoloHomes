/**
 * Exact decimal arithmetic for money (never floating point). Amounts are decimal strings with at
 * most 6 decimals (HHT is a Unyt MonetaryUnit with precision 6), computed as integer micro-units.
 *
 * No dependencies, so the browser UI and the Node tooling share one implementation. The
 * coordinator's equivalents are `parse_amount`/`format_amount` (i128) in the integrity zome; both
 * are checked against the shared fixture `test/fixtures/financial-scenarios.json`.
 */

export const SCALE = 6; // HHT is a MonetaryUnit with precision 6

/** Parses an amount string into integer micro-units. Throws on anything that isn't a plain decimal. */
export function toMicros(amount: string): bigint {
  const match = /^(-)?(\d+)(?:\.(\d{1,6}))?$/.exec(amount.trim());
  if (!match) throw new Error(`not an exact amount with at most ${SCALE} decimals: ${JSON.stringify(amount)}`);
  const [, sign, whole, frac = ''] = match;
  const micros = BigInt(whole) * 10n ** BigInt(SCALE) + BigInt(frac.padEnd(SCALE, '0'));
  return sign ? -micros : micros;
}

export function fromMicros(micros: bigint): string {
  const sign = micros < 0n ? '-' : '';
  const abs = micros < 0n ? -micros : micros;
  const whole = abs / 10n ** BigInt(SCALE);
  const frac = (abs % 10n ** BigInt(SCALE)).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${sign}${whole}${frac ? `.${frac}` : ''}`;
}

export const addAmounts = (...xs: string[]): string => fromMicros(xs.reduce((acc, x) => acc + toMicros(x), 0n));
export const subAmounts = (a: string, b: string): string => fromMicros(toMicros(a) - toMicros(b));
export const amountEq = (a: string | undefined | null, b: string | undefined | null): boolean =>
  toMicros(a ?? '0') === toMicros(b ?? '0');

