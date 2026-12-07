import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateStayPricing,
  classifyTripTab,
  countNights,
  hasBusyConflict,
  isoDateToUnixUs,
  mergeBusyRanges,
  rangesOverlap,
  subtractBusyRange,
  unixUsToIsoDate,
} from './dates';

test('ISO date converts to Unix microseconds and back cleanly', () => {
  const us = isoDateToUnixUs('2026-12-20');
  assert.equal(us, Date.parse('2026-12-20T00:00:00.000Z') * 1000);
  assert.equal(unixUsToIsoDate(us), '2026-12-20');
});

test('countNights and half-open overlap checks handle adjacent bookings properly', () => {
  const d1 = isoDateToUnixUs('2026-12-10');
  const d2 = isoDateToUnixUs('2026-12-14');
  const d3 = isoDateToUnixUs('2026-12-18');
  assert.equal(countNights(d1, d2), 4);
  // Adjacent check-out == check-in should NOT overlap
  assert.equal(rangesOverlap(d1, d2, d2, d3), false);
  assert.equal(hasBusyConflict(d1, d2, [{ check_in: d2, check_out: d3 }]), false);
  // Overlapping stay MUST conflict
  const overlapStart = isoDateToUnixUs('2026-12-13');
  assert.equal(hasBusyConflict(overlapStart, d3, [{ check_in: d1, check_out: d2 }]), true);
});

test('calculateStayPricing computes 2% P2P fee and savings vs 17% typical platform fee', () => {
  const pricing = calculateStayPricing(120, 30, 3);
  assert.equal(pricing.accommodationSubtotalGbp, 360);
  assert.equal(pricing.p2pFeeGbp, Math.round(390 * 0.02));
  assert.equal(pricing.totalGbp, 390 + pricing.p2pFeeGbp);
  assert.ok(pricing.estimatedSavingsGbp > 50);
});

test('mergeBusyRanges and subtractBusyRange cleanly merge and split host-blocked intervals', () => {
  const d10 = isoDateToUnixUs('2026-12-10');
  const d12 = isoDateToUnixUs('2026-12-12');
  const d15 = isoDateToUnixUs('2026-12-15');
  const d13 = isoDateToUnixUs('2026-12-13');
  const d14 = isoDateToUnixUs('2026-12-14');

  const merged = mergeBusyRanges([
    { check_in: d12, check_out: d15 },
    { check_in: d10, check_out: d12 },
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].check_in, d10);
  assert.equal(merged[0].check_out, d15);

  const split = subtractBusyRange(merged, { check_in: d13, check_out: d14 });
  assert.equal(split.length, 2);
  assert.deepEqual(split[0], { check_in: d10, check_out: d13 });
  assert.deepEqual(split[1], { check_in: d14, check_out: d15 });
});

test('classifyTripTab routes Accepted stays to Past or Upcoming using check_out microseconds', () => {
  const nowUs = isoDateToUnixUs('2026-12-05');
  const lateNovOut = isoDateToUnixUs('2026-11-29');
  const midDecOut = isoDateToUnixUs('2026-12-18');

  assert.equal(classifyTripTab('Accepted', lateNovOut, nowUs), 'Past');
  assert.equal(classifyTripTab('Accepted', nowUs, nowUs), 'Upcoming');
  assert.equal(classifyTripTab('Accepted', midDecOut, nowUs), 'Upcoming');
  assert.equal(classifyTripTab(null, midDecOut, nowUs), 'Pending');
  assert.equal(classifyTripTab('Declined', midDecOut, nowUs), 'Declined');
});
