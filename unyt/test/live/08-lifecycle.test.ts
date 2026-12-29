/**
 * The canonical booking lifecycle (docs/BOOKING_LIFECYCLE.md) against the real Unyt escrow: what
 * guest and host see while the executor is offline, after it locks and settles, and while an
 * escrow cancellation waits for its refund. Each agent reads `get_booking` on its own conductor
 * cell, so this also checks that both sides converge.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, sendEscrowSignal, type BookingLifecycleSummary } from '../../lib/escrow.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { createCottage, ctx, executeUntil, liveStack, paymentView, requestAndAccept, retry, until } from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('lifecycle');
});
after(async () => {
  await stack?.stop();
});

/** `who`'s lifecycle for the booking, once `ready` holds. */
function lifecycle(who: Participant, request: ActionHash, ready: (lc: BookingLifecycleSummary) => boolean = () => true) {
  return until(`lifecycle for ${who.name}`, async () => {
    const view = await who.hh.getBooking(request);
    return view?.lifecycle && ready(view.lifecycle) ? view.lifecycle : null;
  });
}

test('escrow booking: awaiting payment, processing while the executor is offline, confirmed, settled', async () => {
  const listing = await createCottage(stack.host, { title: 'Lifecycle cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 15 });

  // Accepted with escrow is not confirmed: payment is required.
  const g0 = await lifecycle(stack.guest, request, lc => lc.status === 'AwaitingPayment');
  assert.equal(g0.payment_status, 'Unpaid');
  assert.ok(g0.actions.can_pay && g0.actions.can_cancel && !g0.actions.can_escrow_cancel);
  assert.ok(g0.holds_dates && !g0.stay_confirmed);
  const h0 = await lifecycle(stack.host, request, lc => lc.status === 'AwaitingPayment');
  assert.ok(!h0.actions.can_pay, 'only the guest pays');

  // Paid but not locked, with no executor running: still not confirmed, awaiting the executor.
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  const g1 = await lifecycle(stack.guest, request, lc => lc.payment_status === 'AuthorisationPending');
  assert.equal(g1.status, 'AwaitingPayment');
  assert.ok(g1.awaiting_executor && !g1.stay_confirmed && !g1.actions.can_pay && !g1.actions.can_cancel);
  assert.ok(g1.actions.can_escrow_cancel, 'a parked payment is cancelled through the escrow');

  // The executor comes back: locked, confirmed on both sides.
  await executeUntil(stack, request, 'locked');
  for (const who of [stack.guest, stack.host]) {
    const lc = await lifecycle(who, request, l => l.status === 'Confirmed');
    assert.equal(lc.payment_status, 'FundsLocked');
    assert.ok(lc.stay_confirmed && !lc.awaiting_executor && lc.actions.can_escrow_cancel && !lc.actions.can_cancel);
  }
  await assert.rejects(
    stack.guest.hh.call('cancel_booking', { booking_request_hash: request, reason: null }),
    /escrow/i,
    'no ordinary cancellation once money is locked',
  );

  // Checkout, settlement pending until the executor runs, then completed.
  await sendEscrowSignal(ctx(stack.guest), await paymentView(stack.guest, request, v => !!v.state.unyt_agreement), 'checkout');
  const pending = await lifecycle(stack.guest, request, lc => lc.status === 'SettlementPending');
  assert.ok(pending.awaiting_executor);
  await executeUntil(stack, request, 'settled');
  for (const who of [stack.guest, stack.host]) {
    const lc = await lifecycle(who, request, l => l.status === 'Completed');
    assert.equal(lc.payment_status, 'Settled');
    assert.ok(lc.stay_completed);
  }
  // The stay's dates are in the future, so a review is still refused, with the reason.
  const g = await lifecycle(stack.guest, request);
  assert.ok(!g.review.eligible);
  await assert.rejects(
    stack.guest.hh.call('create_review', { booking_request_hash: request, rating: 5, text: 'early' }),
    /checked out/i,
  );
});

test('escrow cancellation: pending until the executor refunds, then cancelled and released', async () => {
  const listing = await createCottage(stack.host, { title: 'Lifecycle cancel cottage' });
  const { request, checkIn } = await requestAndAccept(stack, listing, { startInDays: 25 });
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  const locked = await executeUntil(stack, request, 'locked');

  // The guest cancels through the escrow; the HoloHomes mirror makes it visible at once.
  const { mirrored } = await sendEscrowSignal(ctx(stack.guest), locked, 'cancel', 'plans changed');
  assert.equal(mirrored, true);
  for (const who of [stack.guest, stack.host]) {
    const lc = await lifecycle(who, request, l => l.status === 'CancellationPending');
    assert.equal(lc.payment_status, 'FundsLocked', 'nothing is refunded yet');
    assert.equal(lc.cancelled_by, 'Guest');
    assert.ok(lc.holds_dates && lc.awaiting_executor);
  }
  assert.ok((await lifecycle(stack.guest, request)).actions.can_escrow_cancel, 'the canceller may re-send');
  assert.ok(!(await lifecycle(stack.host, request)).actions.can_escrow_cancel);
  // Re-sending the record is idempotent.
  await retry('re-record', () => stack.guest.hh.recordEscrowCancellation(request, 'again'));

  await executeUntil(stack, request, 'guest_cancelled_full_refund');
  for (const who of [stack.guest, stack.host]) {
    const lc = await lifecycle(who, request, l => l.status === 'Cancelled');
    assert.equal(lc.payment_status, 'Refunded');
    assert.ok(!lc.holds_dates && !lc.awaiting_executor && !lc.stay_completed);
  }
  const busy = (await stack.host.hh.call('get_booking_busy_ranges_for_listing', listing)) as { check_in: number }[];
  assert.ok(!busy.some(r => r.check_in === checkIn), 'the refunded booking no longer holds its dates');
  await assert.rejects(
    stack.guest.hh.call('create_review', { booking_request_hash: request, rating: 4, text: 'never went' }),
    /cancelled|checked out/i,
  );
});
