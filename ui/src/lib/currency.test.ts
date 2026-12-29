import test from 'node:test';
import assert from 'node:assert/strict';
import { convertAmount, convertFromGbp, formatCurrency, formatHfAmount, formatMoney, isValidCurrencyCode, toGbp, toPriceCurrency } from './currency';

test('convertFromGbp converts accurately to GBP, EUR, USD, and HF', () => {
  assert.equal(convertFromGbp(100, 'GBP'), 100);
  assert.equal(convertFromGbp(100, 'EUR'), 118);
  assert.equal(convertFromGbp(100, 'USD'), 127);
  assert.equal(convertFromGbp(100, 'HF'), 1000);
});

test('formatCurrency formats GBP, EUR, USD, and HF cleanly', () => {
  assert.equal(formatCurrency(120, 'GBP'), '£120');
  assert.equal(formatCurrency(120, 'EUR'), '€142');
  assert.equal(formatCurrency(120, 'USD'), '$152');
  assert.equal(formatCurrency(120, 'HF'), '1,200 HF');
});

test('formatHfAmount marks estimated rates cleanly and validates currency codes', () => {
  assert.equal(formatHfAmount(1120), '1,120 HF');
  assert.equal(formatHfAmount(1260, { isEstimate: true }), 'est. 1,260 HF');
  assert.equal(formatHfAmount(1260, { isEstimate: true, compact: true }), '~1,260 HF');
  assert.equal(isValidCurrencyCode('HF'), true);
  assert.equal(isValidCurrencyCode('BTC'), false);
});

test('formatMoney shows a listing currency exactly and converts other currencies', () => {
  assert.equal(formatMoney(180, 'EUR', 'EUR'), '€180');
  assert.equal(formatMoney(153.5, 'GBP', 'GBP'), '£153.50');
  assert.equal(formatMoney(123.456789, 'USD', 'USD'), '$123.456789', 'micro-unit prices are shown exactly');
  assert.equal(formatMoney(180, 'EUR', 'GBP'), '£153');
  assert.equal(formatMoney(100, 'GBP', 'USD'), '$127');
  assert.equal(formatMoney(100, 'GBP', 'HF'), '1,000 HF');
  assert.ok(Math.abs(toGbp(118, 'EUR') - 100) < 1e-9);
  assert.ok(Math.abs(convertAmount(127, 'USD', 'EUR') - 118) < 1e-9);
  assert.equal(toPriceCurrency('EUR'), 'EUR');
  assert.equal(toPriceCurrency('HF'), 'GBP');
  assert.equal(toPriceCurrency(undefined), 'GBP');
});
