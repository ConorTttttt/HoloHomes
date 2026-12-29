import test from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluatePaymentBalance,
  formatExactAmount,
  parseMicros,
  subtractExactAmounts,
  sumExactAmounts,
} from './paymentMath';

test('parseMicros and formatExactAmount handle integers, decimals, negatives, and missing values', () => {
  assert.equal(parseMicros('205'), 205_000_000n);
  assert.equal(parseMicros('12.3456'), 12_345_600n);
  assert.equal(parseMicros('-50.5'), -50_500_000n);
  assert.equal(parseMicros('0'), 0n);
  assert.equal(parseMicros(null), null);
  assert.equal(parseMicros(undefined), null);
  assert.equal(parseMicros('not-a-number'), null);

  assert.equal(formatExactAmount('1250', 'HHT-GBP'), '1,250 HHT-GBP');
  assert.equal(formatExactAmount('0', 'HHT-EUR'), '0 HHT-EUR');
  assert.equal(formatExactAmount('185.2500', 'HHT-USD'), '185.25 HHT-USD');
  assert.equal(formatExactAmount(null, 'HHT-GBP'), 'Unavailable');
  assert.equal(formatExactAmount(undefined, 'HHT-GBP'), 'Unavailable');
});

test('sumExactAmounts and subtractExactAmounts perform exact arithmetic without floating-point drift', () => {
  assert.equal(sumExactAmounts(['0.1', '0.2']), '0.3');
  assert.equal(sumExactAmounts(['150', '50', '5']), '205');
  assert.equal(sumExactAmounts(['10', null]), null);
  assert.equal(subtractExactAmounts('205.5', '50.25'), '155.25');
});

test('evaluatePaymentBalance detects confirmed insufficient balance only when balance is known', () => {
  const sufficient = evaluatePaymentBalance({
    availableBalance: '300',
    creditLimit: '1000',
    totalPayment: '205',
  });
  assert.equal(sufficient.balanceUnavailable, false);
  assert.equal(sufficient.confirmedInsufficient, false);
  assert.equal(sufficient.effectiveSpendingPower, '1300');
  assert.equal(sufficient.remainingLedgerBalance, '95');
  assert.equal(sufficient.remainingSpendingPower, '1095');

  const creditBacked = evaluatePaymentBalance({
    availableBalance: '0',
    creditLimit: '1000',
    totalPayment: '205',
  });
  assert.equal(creditBacked.confirmedInsufficient, false);
  assert.equal(creditBacked.effectiveSpendingPower, '1000');
  assert.equal(creditBacked.remainingLedgerBalance, '-205');
  assert.equal(creditBacked.remainingSpendingPower, '795');

  const insufficient = evaluatePaymentBalance({
    availableBalance: '-900',
    creditLimit: '1000',
    totalPayment: '205',
  });
  assert.equal(insufficient.confirmedInsufficient, true);
  assert.equal(insufficient.effectiveSpendingPower, '100');
  assert.equal(insufficient.balanceUnavailable, false);

  const unavailable = evaluatePaymentBalance({
    availableBalance: null,
    creditLimit: '1000',
    totalPayment: '205',
  });
  assert.equal(unavailable.balanceUnavailable, true);
  assert.equal(unavailable.effectiveSpendingPower, null);
  assert.equal(unavailable.confirmedInsufficient, false);
  assert.equal(unavailable.remainingLedgerBalance, null);
});

test('itemiseStay copies the hh-pricing-v2 breakdown line by line (weekend nights, discount, cleaning excluded)', async () => {
  const { itemiseStay } = await import('./paymentMath');
  const { priceStay } = await import('../../../../unyt/lib/pricing.ts');
  // Thu 2026-06-04 → Thu 2026-06-11: 7 nights, Fri and Sat at 1.5×, weekly 10% off, cleaning 30.
  const day = (d: string) => Date.parse(`${d}T15:00:00Z`) * 1000;
  const b = priceStay(
    { nightly_price: 100, weekend_multiplier: 1.5, cleaning_fee: 30, discounts: { weekly_percent: 10 } },
    { checkInUs: day('2026-06-04'), checkOutUs: day('2026-06-11'), depositNights: 1, serviceFee: '5', lateCancelHostBps: 5000 },
  );
  const lines = itemiseStay(b, { nightlyRate: null, nights: 7, accommodationSubtotal: b.host_accommodation }, a => `${a} HHT-GBP`);
  assert.deepEqual(
    lines.map(l => [l.label, l.amount, !!l.discount]),
    [
      ['100 HHT-GBP × 5 nights', '500', false],
      ['150 HHT-GBP × 2 nights (Fri/Sat)', '300', false],
      ['Accommodation subtotal', '800', false],
      ['Weekly discount (10%)', '80', true],
    ],
  );
  // The card's remaining lines are the breakdown's own amounts; together they make the total.
  assert.equal(b.cleaning_fee, '30');
  assert.equal(b.total, '855', '800 − 80 + 30 cleaning + 100 deposit + 5 fee');
});

test('itemiseStay never derives a nightly rate from a total for legacy terms', async () => {
  const { itemiseStay } = await import('./paymentMath');
  const lines = itemiseStay(null, { nightlyRate: null, nights: 3, accommodationSubtotal: '170' }, a => `${a} HHT-GBP`);
  assert.deepEqual(lines, [{ label: 'Accommodation, 3 nights', amount: '170' }], 'no "56.666666 × 3"');
  const withRate = itemiseStay(null, { nightlyRate: '50', nights: 3, accommodationSubtotal: '150' }, a => `${a} HHT-GBP`);
  assert.equal(withRate[0].label, '50 HHT-GBP × 3 nights');
});
