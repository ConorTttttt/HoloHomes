import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCancellationTimeline, CANCELLATION_POLICY_TIERS } from './cancellation';
import { isoDateToUnixUs } from './dates';

test('CANCELLATION_POLICY_TIERS exposes Flexible, Moderate, and Strict definitions', () => {
  assert.match(CANCELLATION_POLICY_TIERS.Flexible.summary, /24 hours before check-in/i);
  assert.match(CANCELLATION_POLICY_TIERS.Moderate.summary, /5 days before check-in/i);
  assert.match(CANCELLATION_POLICY_TIERS.Strict.summary, /48 hours of booking/i);
  assert.match(CANCELLATION_POLICY_TIERS.Strict.summary, /7 days before check-in/i);
});

test('buildCancellationTimeline calculates exact dates for Flexible, Moderate, and Strict', () => {
  const nowUs = isoDateToUnixUs('2026-12-05');
  const checkInUs = isoDateToUnixUs('2027-01-12'); // 38 days away

  const flexible = buildCancellationTimeline('Flexible', checkInUs, nowUs);
  assert.equal(flexible.hasExactDates, true);
  assert.match(flexible.headline, /Free cancellation before 11 Jan/);
  assert.equal(flexible.stages.length, 3);
  assert.equal(flexible.stages[0].tone, 'full');

  const moderate = buildCancellationTimeline('Moderate', checkInUs, nowUs);
  assert.match(moderate.headline, /Free cancellation before 7 Jan/);
  assert.match(moderate.subline, /48-hour grace period until 7 Dec/);
  assert.equal(moderate.stages[0].dateLabel, 'Before 7 Jan');

  const strictFar = buildCancellationTimeline('Strict', checkInUs, nowUs);
  assert.match(strictFar.headline, /Free cancellation until 7 Dec/);
  assert.match(strictFar.headline, /50% refund before 5 Jan/);
  assert.equal(strictFar.stages[0].tone, 'full');
  assert.equal(strictFar.stages[1].tone, 'partial');

  // Strict within 10 days (no 48h grace, 50% still open until 7 days before)
  const strictMid = buildCancellationTimeline('Strict', isoDateToUnixUs('2026-12-15'), nowUs);
  assert.match(strictMid.headline, /50% refund before 8 Dec/);
  assert.equal(strictMid.stages[0].tone, 'none');
  assert.equal(strictMid.stages[1].tone, 'partial');

  // Strict within 5 days (non-refundable)
  const strictNear = buildCancellationTimeline('Strict', isoDateToUnixUs('2026-12-10'), nowUs);
  assert.match(strictNear.headline, /Non-refundable/i);
  assert.equal(strictNear.stages[1].tone, 'none');
});

test('buildCancellationTimeline provides clean generic summary when no dates are selected yet', () => {
  const noDates = buildCancellationTimeline('Moderate', null);
  assert.equal(noDates.hasExactDates, false);
  assert.match(noDates.headline, /5 days before check-in/i);
  assert.equal(noDates.stages.length, 3);
});
