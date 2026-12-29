/**
 * Rejection, cancellation and refunds on real Unyt (scenarios: reject, cancel before payment,
 * full refund, partial refund).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authorisePayment, sendEscrowSignal } from '../../lib/escrow.ts';
import type { Stack } from '../../lib/stack.ts';
import { raw } from '../../lib/transactor.ts';
import {
  balances,
  collectAll,
  createCottage,
  ctx,
  DAY,
  delta,
  executeUntil,
  liveStack,
  nowMicros,
  paymentView,
  requestAndAccept,
  retry,
} from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('cancel');
});
after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown) => (r as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash;

test('host declines: no terms, nothing can be paid, no money moves', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Declined cottage' });
  const checkIn = Math.floor(nowMicros() / DAY + 20) * DAY;
  const request = hashOf(
    await retry('request', () =>
      stack.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 1, message: '' }),
    ),
  );
  await retry('decline', () => stack.host.hh.call('respond_to_booking', { request_hash: request, decision: 'Declined', note: 'sorry' }));
  assert.equal(await stack.guest.hh.getBookingPayment(request), null, 'a declined booking has no payment terms');
  await assert.rejects(
    stack.host.hh.acceptWithEscrow({ request_hash: request, escrow_service_hash: raw(stack.serviceHash) }),
    /already|declined|responded/i,
  );
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

test('cancel after acceptance but before payment: dates released, no money moves, no escrow', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Unpaid cottage' });
  const { request, checkIn } = await requestAndAccept(stack, listing, { startInDays: 30 });
  await paymentView(stack.guest, request);
  await retry('guest cancels', () => stack.guest.hh.call('cancel_booking', { booking_request_hash: request, reason: 'changed plans' }));
  const view = await paymentView(stack.host, request, v => v.state.booking_status === 'Cancelled');
  assert.equal(view.state.payment_status, 'Unpaid');
  assert.equal(view.state.releases_dates, true);
  const busy = (await stack.host.hh.call('get_booking_busy_ranges_for_listing', listing)) as { check_in: number }[];
  assert.ok(!busy.some(r => r.check_in === checkIn), 'the cancelled reservation no longer blocks its dates');
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

test('host cancels a paid booking: full 205 HHT refund to the guest', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Host-cancelled cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 40 });
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  const locked = await executeUntil(stack, request, 'locked');
  assert.deepEqual(await delta(stack, start), { host: 0, guest: -205, 'holohomes-ops': 0 }, 'the 205 HHT left the guest when it was locked');

  // An ordinary cancellation is refused once money is in escrow.
  await assert.rejects(
    stack.host.hh.call('cancel_booking', { booking_request_hash: request, reason: 'no' }),
    /escrow/i,
  );
  await sendEscrowSignal(ctx(stack.host), locked, 'cancel');
  const done = await executeUntil(stack, request, 'host_cancelled_full_refund');
  assert.equal(done.state.booking_status, 'Cancelled');
  assert.equal(done.state.payment_status, 'Refunded');
  assert.equal(done.state.releases_dates, true);
  await collectAll([stack.guest]);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

test('guest cancels before the policy deadline: full refund', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Early-cancel cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 50 });
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  const locked = await executeUntil(stack, request, 'locked');
  await sendEscrowSignal(ctx(stack.guest), locked, 'cancel');
  const done = await executeUntil(stack, request, 'guest_cancelled_full_refund');
  assert.equal(done.state.payment_status, 'Refunded');
  await collectAll([stack.guest]);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

test('guest cancels after the flexible_v1 deadline: host 75, fee 5, guest refunded 125', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Late-cancel cottage' });
  // Check-in in 12 hours: flexible_v1's deadline (24 h before check-in) has already passed.
  const { request } = await requestAndAccept(stack, listing, { startAt: nowMicros() + DAY / 2 });
  const view = await paymentView(stack.guest, request);
  assert.equal(view.terms.policy, 'flexible_v1');
  assert.equal(Number(view.terms.late_cancel_host_amount), 75);
  await authorisePayment(ctx(stack.guest), view, stack.service);
  const locked = await executeUntil(stack, request, 'locked');
  await sendEscrowSignal(ctx(stack.guest), locked, 'cancel');
  const done = await executeUntil(stack, request, 'guest_cancelled_late');
  assert.equal(done.state.payment_status, 'PartiallyRefunded');
  assert.equal(done.state.booking_status, 'Cancelled');
  await collectAll([stack.guest, stack.host, stack.ops]);
  assert.deepEqual(await delta(stack, start), { host: 75, guest: -80, 'holohomes-ops': 5 });
});
