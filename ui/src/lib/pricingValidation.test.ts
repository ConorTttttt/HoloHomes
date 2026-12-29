import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPricingConfig, toCents } from './pricingValidation';

const ok = { currency: 'GBP', nightly_price: 100 };

test('valid pricing passes', () => {
  assert.deepEqual(
    checkPricingConfig({ ...ok, cleaning_fee: 40, weekend_multiplier: 1.2, discounts: { weekly_percent: 10, monthly_percent: 20 } }),
    { errors: [], warnings: [] },
  );
});

test('negative, zero, oversized and sub-cent amounts are refused', () => {
  assert.match(checkPricingConfig({ ...ok, nightly_price: -1 }).errors.join(), /negative/);
  assert.match(checkPricingConfig({ ...ok, nightly_price: 0 }).errors.join(), /above zero/);
  assert.match(checkPricingConfig({ ...ok, cleaning_fee: -5 }).errors.join(), /negative/);
  assert.match(checkPricingConfig({ ...ok, nightly_price: 1_000_000_001 }).errors.join(), /at most/);
  assert.match(checkPricingConfig({ ...ok, nightly_price: 10.005 }).errors.join(), /two decimal/);
  assert.match(checkPricingConfig({ ...ok, custom_day_prices: { '2027-01-08': -3 } }).errors.join(), /negative/);
  assert.equal(toCents(89.994), 89.99);
});

test('invalid percentages and multipliers are refused', () => {
  assert.match(checkPricingConfig({ ...ok, discounts: { weekly_percent: 95 } }).errors.join(), /between 0% and 90%/);
  assert.match(checkPricingConfig({ ...ok, discounts: { monthly_percent: 12.5 } }).errors.join(), /whole percentage/);
  assert.match(checkPricingConfig({ ...ok, weekend_multiplier: 6 }).errors.join(), /weekend rate/);
});

test('unsupported currencies and invalid date ranges are refused', () => {
  assert.match(checkPricingConfig({ ...ok, currency: 'JPY' }).errors.join(), /not a supported currency/);
  assert.match(checkPricingConfig({ ...ok, custom_day_prices: { '2027-02-30x': 50 } }).errors.join(), /not a valid date/);
  const offer = { label: 'Spring', percent: 10, valid_from: '2027-05-01', valid_to: '2027-04-01' };
  assert.match(checkPricingConfig({ ...ok, discounts: { special_offer: offer } }).errors.join(), /before its start/);
  assert.match(checkPricingConfig({ ...ok, discounts: { special_offer: { ...offer, label: ' ', valid_to: null } } }).errors.join(), /name/);
});

test('conflicting configurations warn about what the guest actually gets', () => {
  const w = checkPricingConfig({ ...ok, discounts: { weekly_percent: 15, monthly_percent: 10, special_offer: { label: 'X', percent: 5 } } });
  assert.deepEqual(w.errors, []);
  assert.match(w.warnings.join(), /smaller than the weekly/);
  assert.match(w.warnings.join(), /do not stack/);
});
