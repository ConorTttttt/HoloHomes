export type CurrencyCode = 'GBP' | 'EUR' | 'USD' | 'HF';

export type CurrencyOption = {
  code: CurrencyCode;
  symbol: string;
  label: string;
  shortLabel: string;
  /** Conversion rate relative to 1 GBP (base storage currency). */
  rateFromGbp: number;
};

/** Indicative conversion rate: 1 GBP ≈ 10 HoloFuel (HF) when a property opts in without a custom HF rate. */
export const INDICATIVE_HF_PER_GBP = 10;

export const CURRENCY_OPTIONS: CurrencyOption[] = [
  { code: 'GBP', symbol: '£', label: 'British Pound (GBP £)', shortLabel: 'GBP £', rateFromGbp: 1 },
  { code: 'EUR', symbol: '€', label: 'Euro (EUR €)', shortLabel: 'EUR €', rateFromGbp: 1.18 },
  { code: 'USD', symbol: '$', label: 'US Dollar (USD $)', shortLabel: 'USD $', rateFromGbp: 1.27 },
  {
    code: 'HF',
    symbol: 'HF',
    label: 'HoloFuel (HF · Direct Unyt)',
    shortLabel: 'HF',
    rateFromGbp: INDICATIVE_HF_PER_GBP,
  },
];

const OPTION_MAP: Record<CurrencyCode, CurrencyOption> = {
  GBP: CURRENCY_OPTIONS[0],
  EUR: CURRENCY_OPTIONS[1],
  USD: CURRENCY_OPTIONS[2],
  HF: CURRENCY_OPTIONS[3],
};

export function isValidCurrencyCode(value: string): value is CurrencyCode {
  return value === 'GBP' || value === 'EUR' || value === 'USD' || value === 'HF';
}

export function getCurrencyOption(currency: CurrencyCode): CurrencyOption {
  return OPTION_MAP[currency] ?? OPTION_MAP.GBP;
}

export function convertFromGbp(amountGbp: number, currency: CurrencyCode): number {
  const rate = getCurrencyOption(currency).rateFromGbp;
  return Math.round(amountGbp * rate);
}

/** Format a HoloFuel amount cleanly (e.g., "1,180 HF" or "est. 1,180 HF"). */
export function formatHfAmount(
  amountHf: number,
  options?: { isEstimate?: boolean; compact?: boolean },
): string {
  const rounded = Math.round(amountHf);
  const formatted = rounded.toLocaleString('en-GB');
  if (options?.compact) {
    return options.isEstimate ? `~${formatted} HF` : `${formatted} HF`;
  }
  return options?.isEstimate ? `est. ${formatted} HF` : `${formatted} HF`;
}

export function formatCurrency(amountGbp: number, currency: CurrencyCode): string {
  const opt = getCurrencyOption(currency);
  const converted = convertFromGbp(amountGbp, currency);
  if (currency === 'HF') {
    return `${converted.toLocaleString('en-GB')} HF`;
  }
  return `${opt.symbol}${converted.toLocaleString('en-GB')}`;
}
