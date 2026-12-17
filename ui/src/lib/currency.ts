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
    label: 'HoloFuel (HF · demo estimate)',
    shortLabel: 'HF',
    rateFromGbp: INDICATIVE_HF_PER_GBP,
  },
];

/**
 * The HF rate from the network's pricing oracle, when one is available (dev devnet only today).
 * DEMO PRICING: the devnet oracle publishes the HOT token price from CoinGecko as a stand-in
 * for HoloFuel. TODO(release): replace with actual HoloFuel pricing.
 */
export type LiveHfRate = {
  hfPerGbp: number;
  /** e.g. "0.00022384 GBP per HF" as published. */
  unitPriceGbp: string;
  source: string;
  /** When the oracle published the sheet (Unix microseconds). */
  publishedAt: number;
};

let liveHfRate: LiveHfRate | null = null;
const hfRateListeners = new Set<() => void>();

/** HF per GBP: the oracle rate when one is loaded, else the indicative rate. */
export function getHfPerGbp(): number {
  return liveHfRate?.hfPerGbp ?? INDICATIVE_HF_PER_GBP;
}

export function getLiveHfRate(): LiveHfRate | null {
  return liveHfRate;
}

export function setLiveHfRate(rate: LiveHfRate | null): void {
  if (rate && !(Number.isFinite(rate.hfPerGbp) && rate.hfPerGbp > 0)) return;
  if (rate?.hfPerGbp === liveHfRate?.hfPerGbp && rate?.publishedAt === liveHfRate?.publishedAt) return;
  liveHfRate = rate;
  hfRateListeners.forEach(fn => fn());
}

export function subscribeHfRate(fn: () => void): () => void {
  hfRateListeners.add(fn);
  return () => hfRateListeners.delete(fn);
}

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
  if (currency === 'HF') return { ...OPTION_MAP.HF, rateFromGbp: getHfPerGbp() };
  return OPTION_MAP[currency] ?? OPTION_MAP.GBP;
}

export function convertFromGbp(amountGbp: number, currency: CurrencyCode): number {
  const rate = getCurrencyOption(currency).rateFromGbp;
  return Math.round(amountGbp * rate);
}

/** The currencies a listing's prices are set in. HoloFuel is an extra way to pay, not a pricing currency. */
export type PriceCurrency = 'GBP' | 'EUR' | 'USD';

/** A listing's stored currency as a pricing currency. Unknown values (and HF) fall back to GBP. */
export function toPriceCurrency(value: string | null | undefined): PriceCurrency {
  return value === 'EUR' || value === 'USD' ? value : 'GBP';
}

/** Converts an amount between currencies at the current (indicative) rates. Not rounded. */
export function convertAmount(amount: number, from: CurrencyCode, to: CurrencyCode): number {
  if (from === to) return amount;
  return (amount / getCurrencyOption(from).rateFromGbp) * getCurrencyOption(to).rateFromGbp;
}

/** An amount in GBP, the common base for comparing listings priced in different currencies. */
export const toGbp = (amount: number, from: CurrencyCode): number => convertAmount(amount, from, 'GBP');

/**
 * Formats an amount priced in `from` for a viewer who chose `to`. In the listing's own currency
 * the amount is shown exactly (e.g. "€180"); converted amounts are rounded to whole units.
 */
export function formatMoney(amount: number, from: PriceCurrency, to: CurrencyCode): string {
  if (to === 'HF') return `${Math.round(convertAmount(amount, from, 'HF')).toLocaleString('en-GB')} HF`;
  const symbol = getCurrencyOption(to).symbol;
  if (from === to) {
    // Exact: whole amounts without decimals, others with at least two (£153.50) and up to six.
    const fraction = !Number.isInteger(amount);
    return `${symbol}${amount.toLocaleString('en-GB', { minimumFractionDigits: fraction ? 2 : 0, maximumFractionDigits: 6 })}`;
  }
  return `${symbol}${Math.round(convertAmount(amount, from, to)).toLocaleString('en-GB')}`;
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
