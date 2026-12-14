/**
 * The listing estimate follows the pricing contract (docs/PRICING.md): exact amounts from the
 * shared fixture, totals that are exactly their parts, nights counted as the coordinator counts
 * them, and the same stay subtotal as the escrow quote for a listing without extra pricing rules.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { ListingExtras } from '../adapters/HoloHomesAdapter';
import { addAmounts, subAmounts } from '../../../unyt/lib/amounts.ts';
import { escrowQuoteAmounts } from '../../../unyt/lib/pricing.ts';
import { calculateDetailedStayPricing } from './pricing';
import { formatMoney } from './currency';

type Estimate = {
  name: string;
  extras: Partial<ListingExtras>;
  check_in_us: number;
  check_out_us: number;
  expect: Record<'originalSubtotal' | 'discountAmount' | 'discountedSubtotal' | 'cleaningFee' | 'p2pFee' | 'total', string> & { nights: number };
};
const fixture = JSON.parse(readFileSync(new URL('../../../unyt/test/fixtures/pricing-scenarios.json', import.meta.url), 'utf8')) as {
  listing_estimates: Estimate[];
  escrow_quotes: { name: string; nightly_f64: number; listing_currency: string; check_in_us: number; check_out_us: number; deposit_nights: number; service_fee: string; error?: string }[];
};
const extrasOf = (e: Partial<ListingExtras>) => ({ accepts_holofuel: false, ...e }) as ListingExtras;

test('every listing estimate in the shared fixture comes out exactly', () => {
  assert.ok(fixture.listing_estimates.length >= 10);
  for (const s of fixture.listing_estimates) {
    const p = calculateDetailedStayPricing(extrasOf(s.extras), s.check_in_us, s.check_out_us);
    assert.equal(p.datesValid, true, s.name);
    assert.equal(p.nights, s.expect.nights, `${s.name}: nights`);
    const { nights: _nights, ...amounts } = s.expect;
    assert.deepEqual(p.exact, amounts, s.name);
  }
});

test('a displayed total is exactly the sum of its displayed parts', () => {
  for (const s of fixture.listing_estimates) {
    const p = calculateDetailedStayPricing(extrasOf(s.extras), s.check_in_us, s.check_out_us);
    const e = p.exact;
    assert.equal(subAmounts(e.originalSubtotal, e.discountAmount), e.discountedSubtotal, s.name);
    assert.equal(addAmounts(e.discountedSubtotal, e.cleaningFee, e.p2pFee), e.total, s.name);
    const nights = p.nightlyQuotes.reduce((acc, q) => addAmounts(acc, q.exact.basePrice), '0');
    assert.equal(nights, e.originalSubtotal, `${s.name}: the nights add up to the subtotal`);
    // What the guest reads (own currency) shows every amount exactly, so the lines add up on screen.
    const shown = (amount: number) => formatMoney(amount, p.currency, p.currency).replace(/[^0-9.]/g, '').replace(/\.(\d*?)0+$/, '.$1').replace(/\.$/, '');
    assert.equal(shown(p.total), e.total, `${s.name}: total shown exactly`);
    assert.equal(shown(p.p2pFee), e.p2pFee, `${s.name}: fee shown exactly`);
  }
});

test("for a listing without extra pricing rules, the estimate's stay subtotal is the escrow quote's accommodation", () => {
  let compared = 0;
  for (const q of fixture.escrow_quotes) {
    if (q.error) continue;
    const quote = escrowQuoteAmounts({ nightlyPrice: q.nightly_f64, checkInUs: q.check_in_us, checkOutUs: q.check_out_us, depositNights: q.deposit_nights, serviceFee: q.service_fee });
    const p = calculateDetailedStayPricing(
      extrasOf({ price_currency: q.listing_currency as 'GBP', nightly_price: q.nightly_f64, cleaning_fee: 0, weekend_multiplier: 1 }),
      q.check_in_us,
      q.check_out_us,
    );
    assert.equal(p.nights, quote.nights, `${q.name}: same nights`);
    assert.equal(p.exact.originalSubtotal, quote.accommodation, `${q.name}: same accommodation`);
    compared++;
  }
  assert.ok(compared >= 10);
});

test('invalid date ranges never produce a dated estimate', () => {
  for (const q of fixture.escrow_quotes.filter(q => q.error === 'at least one night')) {
    const p = calculateDetailedStayPricing(extrasOf({ nightly_price: q.nightly_f64, cleaning_fee: 0 }), q.check_in_us, q.check_out_us, 3);
    assert.equal(p.datesValid, false, q.name);
    assert.equal(p.nights, 3, `${q.name}: a sample estimate for the fallback length`);
  }
  assert.equal(calculateDetailedStayPricing(extrasOf({ nightly_price: 50 }), null, null, 2).datesValid, false);
});
