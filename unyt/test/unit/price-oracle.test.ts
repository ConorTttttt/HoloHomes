/**
 * Unit tests for the DEMO price oracle's maths and checks (fixtures, no network).
 * DEMO: HOT is a stand-in for HoloFuel; TODO(release): actual HoloFuel pricing.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildConversionTable,
  checkHotPrices,
  convertTotal,
  decimalFromNumber,
  parsePrice,
  priceInputFor,
} from '../../lib/price-oracle.ts';

const NOW = Date.UTC(2026, 11, 13, 12) as number;
const fresh = { usd: 0.00028926, gbp: 0.00022377, eur: 0.00026813, last_updated_at: NOW / 1000 - 60 };

test('prices become exact decimal strings, never exponents', () => {
  assert.equal(decimalFromNumber(0.00028926), '0.00028926');
  assert.equal(decimalFromNumber(2.5e-7), '0.00000025');
  assert.equal(decimalFromNumber(1234.5), '1234.5');
  assert.equal(decimalFromNumber(3), '3');
  assert.throws(() => decimalFromNumber(0));
  assert.throws(() => decimalFromNumber(Number.NaN));
  assert.equal(parsePrice('0.00022377'), 223_770_000_000_000n);
});

test('conversion matches the zome exactly: 205 GBP at 0.00022377 GBP/HOT', () => {
  assert.equal(convertTotal('205', '0.00022377'), '916119.229566'); // same figure as the Rust unit test
  assert.equal(convertTotal('0', '0.5'), '0');
});

test('stale, future-dated or inconsistent quotes are refused', () => {
  const ok = checkHotPrices({ holotoken: fresh }, { now: () => NOW });
  assert.deepEqual(ok.prices, { USD: '0.00028926', GBP: '0.00022377', EUR: '0.00026813' });
  assert.equal(ok.source, 'coingecko:holotoken');
  assert.throws(() => checkHotPrices({ holotoken: { ...fresh, last_updated_at: NOW / 1000 - 7200 } }, { now: () => NOW }), /stale/);
  assert.throws(() => checkHotPrices({ holotoken: { ...fresh, last_updated_at: NOW / 1000 + 3600 } }, { now: () => NOW }), /future/);
  assert.throws(() => checkHotPrices({ holotoken: { ...fresh, gbp: 0.0009 } }, { now: () => NOW }), /implausible/);
  assert.throws(() => checkHotPrices({}, { now: () => NOW }), /no holotoken/);
});

test('the sheet carries the exact quote, the demo label, and 6-place forex rates', () => {
  const prices = checkHotPrices({ holotoken: fresh }, { now: () => NOW });
  const gd = 'uhCkk' + 'A'.repeat(48);
  const table = buildConversionTable(prices, gd, NOW);
  assert.deepEqual(table.reference_unit, { symbol: 'USD', name: 'US Dollar' });
  assert.deepEqual(table.data, {});
  assert.deepEqual(table.forex_rates.map(r => [r.symbol, r.rate]), [['GBP', '0.773594'], ['EUR', '0.926951']]);
  const extra = JSON.parse(new TextDecoder().decode(table.additional_data));
  assert.equal(extra.standInFor, 'HoloFuel');
  assert.match(extra.note, /stand-in for HoloFuel.*replaced with actual HoloFuel pricing before release/);

  const sheet = { sheet: 'uhCkk' + 'B'.repeat(48), publishedAt: NOW * 1000, data: extra };
  assert.deepEqual(priceInputFor(sheet, 'GBP'), {
    conversion_sheet: sheet.sheet,
    source: 'coingecko:holotoken',
    asset: 'HOT (stand-in for HoloFuel)',
    display_currency: 'GBP',
    unit_price: '0.00022377',
    priced_at: fresh.last_updated_at * 1_000_000,
  });
  assert.equal(priceInputFor(sheet, 'HF'), null, 'a listing priced in HF needs no oracle');
});
