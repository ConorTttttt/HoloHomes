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
