import test from 'node:test';
import assert from 'node:assert/strict';
import { convertFromGbp, formatCurrency, formatHfAmount, isValidCurrencyCode } from './currency';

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
