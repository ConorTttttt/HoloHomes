/**
 * Host pricing validation, before a listing is saved. Mirrors the coordinator's
 * `listing_pricing_problem` (which refuses the same errors on create and update) and adds the
 * checks only a form can make (two decimals for money, whole-number percentages, conflicting
 * settings). Errors block saving; warnings are shown but allowed.
 */
import { MAX_LISTED_PRICE, MONTHLY_MIN_NIGHTS, WEEKLY_MIN_NIGHTS } from '../../../unyt/lib/pricing.ts';
import type { ListingDiscounts } from '../api';

export const MAX_DISCOUNT_PERCENT = 90;
export const SUPPORTED_CURRENCIES = ['GBP', 'EUR', 'USD', 'HF'] as const;
const ISO_DATE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

export type PricingConfig = {
  currency: string;
  nightly_price: number;
  cleaning_fee?: number | null;
  weekend_multiplier?: number | null;
  custom_day_prices?: Record<string, number> | null;
  discounts?: ListingDiscounts | null;
};

export type PricingCheck = { errors: string[]; warnings: string[] };

/** A money amount rounded to the cent (hosts set prices in GBP, EUR or USD cents). */
export const toCents = (x: number): number => Math.round(x * 100) / 100;

const hasMoreThanCents = (x: number) => Math.abs(x * 100 - Math.round(x * 100)) > 1e-6;

export function checkPricingConfig(c: PricingConfig): PricingCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  const money = (x: number | null | undefined, what: string, required = false) => {
    if (x === null || x === undefined) {
      if (required) errors.push(`Enter a ${what}.`);
      return;
    }
    if (!Number.isFinite(x)) errors.push(`The ${what} must be a number.`);
    else if (x < 0) errors.push(`The ${what} cannot be negative.`);
    else if (required && x === 0 && c.currency !== 'HF') errors.push(`The ${what} must be above zero.`);
    else if (x > MAX_LISTED_PRICE) errors.push(`The ${what} can be at most ${MAX_LISTED_PRICE.toLocaleString('en-GB')}.`);
    else if (hasMoreThanCents(x)) errors.push(`The ${what} can have at most two decimal places.`);
  };
  const percent = (p: number | null | undefined, what: string) => {
    if (p === null || p === undefined || p === 0) return;
    if (!Number.isInteger(p)) errors.push(`The ${what} must be a whole percentage.`);
    else if (p < 0 || p > MAX_DISCOUNT_PERCENT) errors.push(`The ${what} must be between 0% and ${MAX_DISCOUNT_PERCENT}%.`);
  };

  if (!(SUPPORTED_CURRENCIES as readonly string[]).includes(c.currency)) errors.push(`${c.currency} is not a supported currency.`);
  else if (c.currency === 'HF') warnings.push('Escrow payments are not available for listings priced in HF.');
  money(c.nightly_price, 'nightly price', true);
  money(c.cleaning_fee, 'cleaning fee');
  const m = c.weekend_multiplier;
  if (m !== null && m !== undefined && (!Number.isFinite(m) || m < 0.5 || m > 5)) {
    errors.push('The weekend rate must be between half and five times the nightly price.');
  }
  for (const [date, price] of Object.entries(c.custom_day_prices ?? {})) {
    if (!ISO_DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) errors.push(`${date} is not a valid date.`);
    money(price, `price for ${date}`);
  }
  const d = c.discounts;
  percent(d?.weekly_percent, 'weekly discount');
  percent(d?.monthly_percent, 'monthly discount');
  const offer = d?.special_offer;
  if (offer) {
    percent(offer.percent, 'promotional discount');
    if (offer.percent > 0 && !offer.label?.trim()) errors.push('Give the promotion a name.');
    for (const [v, what] of [[offer.valid_from, 'start'], [offer.valid_to, 'end']] as const) {
      if (v && !ISO_DATE.test(v)) errors.push(`The promotion's ${what} date is not a valid date.`);
    }
    if (offer.valid_from && offer.valid_to && offer.valid_from > offer.valid_to) errors.push("The promotion's end date is before its start date.");
  }
  // Conflicting settings: allowed, but say what the guest will actually get.
  const weekly = d?.weekly_percent ?? 0;
  const monthly = d?.monthly_percent ?? 0;
  if (weekly > 0 && monthly > 0 && monthly < weekly) {
    warnings.push(
      `The monthly discount (${monthly}%) is smaller than the weekly one (${weekly}%): stays of ${MONTHLY_MIN_NIGHTS}+ nights get the weekly discount, the larger of the two.`,
    );
  }
  if (offer && offer.percent > 0 && (weekly > 0 || monthly > 0)) {
    warnings.push(
      `Discounts do not stack: each stay gets the single largest of the promotion and any weekly (${WEEKLY_MIN_NIGHTS}+ nights) or monthly (${MONTHLY_MIN_NIGHTS}+ nights) discount.`,
    );
  }
  return { errors, warnings };
}
