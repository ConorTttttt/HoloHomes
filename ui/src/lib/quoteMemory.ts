/**
 * The escrow quote a guest saw when requesting a stay, remembered per identity and request, so
 * the payment step can show what changed if the terms the host signed differ (a different escrow
 * service, fee or nightly price at acceptance). The signed terms are what is paid; this is only a
 * record of what was shown.
 */
import { amountEq } from '../../../unyt/lib/amounts.ts';
import type { PriceBreakdown } from '../../../unyt/lib/pricing.ts';

type QuoteStorage = Pick<Storage, 'getItem' | 'setItem'>;
const defaultStorage = (): QuoteStorage | null => (typeof localStorage === 'undefined' ? null : localStorage);

export type ShownQuote = {
  currency: string;
  accommodation: string;
  deposit: string;
  service_fee: string;
  total: string;
  /** The itemised price shown (hh-pricing-v2), when the coordinator gave one. */
  breakdown?: PriceBreakdown;
  /** When it was shown (Unix ms). */
  shownAt: number;
};

/** The parts of signed terms a quote is compared with. */
export type QuotedParts = Pick<ShownQuote, 'currency' | 'accommodation' | 'deposit' | 'service_fee' | 'total'>;

const MAX_REMEMBERED = 50;
export const quoteMemoryKey = (agent: string) => `holohomes.shown-quotes.v1:${agent}`;

function load(agent: string, storage: QuoteStorage | null): Record<string, ShownQuote> {
  try {
    const raw = storage?.getItem(quoteMemoryKey(agent));
    return raw ? (JSON.parse(raw) as Record<string, ShownQuote>) : {};
  } catch {
    return {};
  }
}

export function rememberShownQuote(
  agent: string,
  requestHash: string,
  quote: QuotedParts & { breakdown?: PriceBreakdown },
  storage: QuoteStorage | null = defaultStorage(),
  now = Date.now(),
) {
  if (!storage) return;
  const all = load(agent, storage);
  all[requestHash] = {
    currency: quote.currency,
    accommodation: quote.accommodation,
    deposit: quote.deposit,
    service_fee: quote.service_fee,
    total: quote.total,
    ...(quote.breakdown ? { breakdown: quote.breakdown } : {}),
    shownAt: now,
  };
  const kept = Object.entries(all)
    .sort(([, a], [, b]) => b.shownAt - a.shownAt)
    .slice(0, MAX_REMEMBERED);
  storage.setItem(quoteMemoryKey(agent), JSON.stringify(Object.fromEntries(kept)));
}

export function shownQuote(agent: string, requestHash: string, storage: QuoteStorage | null = defaultStorage()): ShownQuote | null {
  return load(agent, storage)[requestHash] ?? null;
}

export type QuoteChange = { part: keyof QuotedParts; was: string; now: string };

/** What differs between the quote shown and the signed terms, compared exactly. */
export function quoteChanges(shown: QuotedParts, terms: QuotedParts): QuoteChange[] {
  const changes: QuoteChange[] = [];
  if (shown.currency !== terms.currency) changes.push({ part: 'currency', was: shown.currency, now: terms.currency });
  for (const part of ['accommodation', 'deposit', 'service_fee', 'total'] as const) {
    if (!amountEq(shown[part], terms[part])) changes.push({ part, was: shown[part], now: terms[part] });
  }
  return changes;
}

export type BreakdownChange = { line: string; was: string; now: string };

/**
 * Which itemised lines differ between the breakdown shown when requesting and the one the host's
 * terms were written from, compared exactly. Empty when either side has no breakdown.
 */
export function breakdownChanges(shown: PriceBreakdown | undefined, agreed: PriceBreakdown | null | undefined): BreakdownChange[] {
  if (!shown || !agreed) return [];
  const discount = (b: PriceBreakdown) => (b.discount ? `${b.discount.kind} ${b.discount.percent}% (−${b.discount.amount})` : 'none');
  const lines: [string, string, string, boolean][] = [
    ['Nightly rate', shown.base_rate, agreed.base_rate, true],
    ['Weekend rate', shown.weekend_rate, agreed.weekend_rate, true],
    ['Accommodation before discounts', shown.accommodation_subtotal, agreed.accommodation_subtotal, true],
    ['Discount', discount(shown), discount(agreed), false],
    ['Cleaning fee', shown.cleaning_fee, agreed.cleaning_fee, true],
  ];
  return lines
    .filter(([, was, now, amount]) => (amount ? !amountEq(was, now) : was !== now))
    .map(([line, was, now]) => ({ line, was, now }));
}
