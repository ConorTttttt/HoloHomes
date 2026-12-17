/**
 * The pricing contract (docs/PRICING.md): the TypeScript escrow quote reproduces the
 * coordinator's `quote_amounts` exactly (the Rust test reads the same fixture), and the rounding
 * helpers round once, half-up, at full precision.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { addAmounts, toMicros } from '../../lib/amounts.ts';
import { CENT_MICROS, escrowQuoteAmounts, multiply, percentOf, priceMicros, roundHalfUp, stayNights, US_PER_DAY } from '../../lib/pricing.ts';

type Quote = {
  name: string;
  nightly_f64: number;
  check_in_us: number;
  check_out_us: number;
  deposit_nights: number;
  service_fee: string;
  expect?: { nights: number; nightly: string; accommodation: string; deposit: string; service_fee: string; total: string };
  error?: string;
};
const fixture = JSON.parse(readFileSync(new URL('../fixtures/pricing-scenarios.json', import.meta.url), 'utf8')) as { escrow_quotes: Quote[] };
const financial = JSON.parse(readFileSync(new URL('../fixtures/financial-scenarios.json', import.meta.url), 'utf8')) as {
  scenarios: { name: string; nightly_f64: number; nightly: string; nights: number; deposit_nights: number; service_fee: string; quote: Record<string, string> }[];
};

test('the TypeScript escrow quote matches the shared pricing fixture (the coordinator is tested against the same file)', () => {
  assert.ok(fixture.escrow_quotes.length >= 10);
  for (const q of fixture.escrow_quotes) {
    const input = { nightlyPrice: q.nightly_f64, checkInUs: q.check_in_us, checkOutUs: q.check_out_us, depositNights: q.deposit_nights, serviceFee: q.service_fee };
    if (q.error) {
      assert.throws(() => escrowQuoteAmounts(input), new RegExp(q.error), q.name);
      continue;
    }
    const got = escrowQuoteAmounts(input);
    assert.deepEqual(got, q.expect, q.name);
    assert.equal(addAmounts(got.accommodation, got.deposit, got.service_fee), got.total, `${q.name}: the total is its parts`);
  }
});

test('the TypeScript escrow quote matches every financial scenario the escrow suite settles', () => {
  for (const s of financial.scenarios) {
    const q = escrowQuoteAmounts({ nightlyPrice: s.nightly_f64, checkInUs: 0, checkOutUs: s.nights * US_PER_DAY, depositNights: s.deposit_nights, serviceFee: s.service_fee });
    assert.equal(q.nightly, s.nightly, s.name);
    for (const k of ['accommodation', 'deposit', 'service_fee', 'total'] as const) assert.equal(q[k], s.quote[k], `${s.name}: ${k}`);
  }
});

test('listing prices are read once with the coordinator rule, and nights round down', () => {
  assert.equal(priceMicros(89.99), 89_990_000n);
  assert.equal(priceMicros(123.456789), 123_456_789n);
  assert.equal(priceMicros(0.1 + 0.2), 300_000n, 'float noise below a micro-unit disappears');
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, null, undefined]) assert.equal(priceMicros(bad as number), null);
  assert.equal(stayNights(0, US_PER_DAY), 1);
  assert.equal(stayNights(0, US_PER_DAY * 1.5), 1);
  assert.equal(stayNights(0, US_PER_DAY - 1), null);
  assert.equal(stayNights(US_PER_DAY, 0), null);
});

test('percentages and multipliers round once, half-up, to the cent', () => {
  assert.equal(percentOf(toMicros('269.97'), 2), toMicros('5.4'), '5.3994 → 5.40');
  assert.equal(percentOf(toMicros('544.39'), 12.5), toMicros('68.05'), '68.04875 → 68.05');
  assert.equal(percentOf(toMicros('0.25'), 2), toMicros('0.01'), '0.005 → 0.01 (half-up)');
  assert.equal(percentOf(toMicros('0.24'), 2), 0n, '0.0048 → 0');
  assert.equal(percentOf(toMicros('100'), 100 / 3), toMicros('33.33'));
  assert.equal(multiply(toMicros('89.99'), 1.15), toMicros('103.49'), '103.4885 → 103.49');
  assert.equal(roundHalfUp(5_000n), CENT_MICROS);
  assert.equal(roundHalfUp(4_999n), 0n);
  assert.equal(percentOf(toMicros('999999999.99'), 17), toMicros('170000000'), 'large amounts stay exact');
});
