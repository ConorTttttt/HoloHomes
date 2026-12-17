/**
 * Failure paths and duplicates on real Unyt (scenarios: insufficient funds, failed execution,
 * duplicate requests, duplicate settlement, payment-deadline expiry, deposit return).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authorisePayment, escrowHistory, runExecutorPass, sendEscrowSignal, type BookingPaymentView } from '../../lib/escrow.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { b64, raw } from '../../lib/transactor.ts';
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
  until,
} from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('failures');
});
after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown) => (r as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash;

test('insufficient funds: Unyt refuses a payment beyond the 1000 HHT credit limit', async () => {
  const start = await balances(stack);
  const record = await stack.host.hh.call('create_listing', {
    title: 'Expensive villa',
    description: 'Costs more than a test guest can spend.',
    location: { lat: 51.5, lng: -0.12 },
    max_guests: 2,
    nightly_price: 400,
    currency: 'GBP',
    cancellation_policy: 'Flexible',
  });
  const { request } = await requestAndAccept(stack, hashOf(record), { startInDays: 60 });
  const view = await paymentView(stack.guest, request);
  assert.equal(Number(view.terms.total), 1605); // 3 × 400 + 400 deposit + 5 fee
  await assert.rejects(authorisePayment(ctx(stack.guest), view, stack.service), /credit|limit|insufficient|balance/i);
  const after = await paymentView(stack.guest, request);
  assert.equal(after.state.payment_status, 'Unpaid', 'no PaymentAuthorised is recorded for a refused payment');
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

test('failed execution: an under-payment is refused and reported; a top-up then locks and refunds the excess', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Under-paid cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 70 });
  const view = await paymentView(stack.guest, request);
  // A guest client that parks too little (bypassing authorisePayment's amount).
  const agreement = await stack.guest.unyt.createSmartAgreement((await import('../../lib/escrow.ts')).buildEscrowAgreement(view, stack.codeTemplate));
  const spend = await stack.guest.unyt.createParkedSpend({ ea_id: agreement, ct_role_id: 'guest_spender', amount: { '0': '100' }, executor: view.terms.executor });
  await stack.guest.hh.recordEvent(request, { PaymentAuthorised: { unyt_agreement: agreement, unyt_spend: b64(spend) } });

  const failed = await until('ExecutionFailed recorded', async () => {
    await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
    const v = await stack.guest.hh.getBookingPayment(request);
    return v?.state.payment_status === 'PaymentFailed' ? v : null;
  });
  const reason = failed.events.map(e => e.event.kind).find(k => typeof k === 'object' && 'ExecutionFailed' in k) as { ExecutionFailed: { reason: string } };
  assert.match(reason.ExecutionFailed.reason, /does not cover the total 205/);
  assert.equal((await escrowHistory(stack.guest.unyt, failed)).length, 0, 'no RAVE was written');

  // Top up with the full amount through the normal path: 305 parked in all, 205 locked, 100 back.
  await authorisePayment(ctx(stack.guest), failed, stack.service);
  const locked = await executeUntil(stack, request, 'locked');
  const lockRave = (await escrowHistory(stack.ops.unyt, locked)).at(-1)!;
  assert.equal(Number(lockRave.locked), 205);
  assert.equal(Number(lockRave.paid_guest), 100);
  await collectAll([stack.guest]);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: -205, 'holohomes-ops': 0 });
});

test('duplicates: a second authorisation is refused, a second parked payment is returned, repeated events are idempotent', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Duplicate cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 80 });
  const view = await paymentView(stack.guest, request);
  const first = await authorisePayment(ctx(stack.guest), view, stack.service);
  const pending = await paymentView(stack.guest, request, v => v.state.payment_status === 'AuthorisationPending');
  await assert.rejects(authorisePayment(ctx(stack.guest), pending, stack.service), /already AuthorisationPending/);

  const locked = await executeUntil(stack, request, 'locked');
  // The same booking accepted twice is refused; repeated host accept is not a second terms entry.
  await assert.rejects(stack.host.hh.acceptWithEscrow({ request_hash: request, escrow_service_hash: raw(stack.serviceHash) }));

  // A buggy client parks the total again after the lock: the escrow returns it at once.
  await stack.guest.unyt.createParkedSpend({ ea_id: first.agreement, ct_role_id: 'guest_spender', amount: { '0': '205' }, executor: view.terms.executor });
  const held = await executeUntil(stack, request, 'held');
  assert.equal(held.state.payment_status, 'FundsLocked', 'a returned duplicate leaves the booking confirmed');
  await collectAll([stack.guest]);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: -205, 'holohomes-ops': 0 });

  // Recording the same executor outcome twice yields one event.
  const before = locked.events.length;
  const { reconcile } = await import('../../lib/escrow.ts');
  await reconcile(ctx(stack.ops), await paymentView(stack.ops, request));
  await reconcile(ctx(stack.ops), await paymentView(stack.ops, request));
  const events = (await paymentView(stack.ops, request)).events;
  const executed = events.filter(e => typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind);
  assert.equal(executed.length, 2, `one EscrowExecuted per RAVE (lock, held), had ${before} events before`);
});

test('duplicate settlement: guest and host both check out, the escrow pays out exactly once (deposit returned)', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Double-checkout cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 90 });
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  await executeUntil(stack, request, 'locked');
  const locked = await paymentView(stack.host, request, v => v.state.booking_status === 'Confirmed');

  // The host's early checkout alone does not release money before check_out + 24 h.
  await sendEscrowSignal(ctx(stack.host), locked, 'checkout');
  await executeUntil(stack, request, 'held');
  await sendEscrowSignal(ctx(stack.guest), locked, 'checkout');
  await sendEscrowSignal(ctx(stack.guest), locked, 'checkout');
  const settled = await executeUntil(stack, request, 'settled');
  for (let i = 0; i < 2; i++) await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
  const history = await escrowHistory(stack.ops.unyt, settled);
  assert.deepEqual(history.map(h => h.outcome), ['locked', 'held', 'settled']);
  await collectAll([stack.guest, stack.host, stack.ops]);
  assert.deepEqual(await delta(stack, start), { host: 150, guest: -155, 'holohomes-ops': 5 });
});

test('payment deadline: an unpaid reservation expires by itself, and a late payment is returned in full', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Expired cottage' });
  // Check-in already passed, so payment_deadline = min(accepted + 48 h, check_in) is behind us.
  const { request } = await requestAndAccept(stack, listing, { startAt: Math.floor(nowMicros() / DAY - 1) * DAY, nights: 3 });
  const view: BookingPaymentView = await paymentView(stack.guest, request);
  assert.equal(view.state.booking_status, 'Expired');
  assert.equal(view.state.releases_dates, true);
  await assert.rejects(authorisePayment(ctx(stack.guest), view, stack.service), /deadline/);

  // A client that pays anyway gets everything back from the escrow itself.
  const { buildEscrowAgreement } = await import('../../lib/escrow.ts');
  const agreement = await stack.guest.unyt.createSmartAgreement(buildEscrowAgreement(view, stack.codeTemplate));
  const spend = await stack.guest.unyt.createParkedSpend({ ea_id: agreement, ct_role_id: 'guest_spender', amount: { '0': '205' }, executor: view.terms.executor });
  await retry('record late payment', () => stack.guest.hh.recordEvent(request, { PaymentAuthorised: { unyt_agreement: agreement, unyt_spend: b64(spend) } }));
  const expired = await executeUntil(stack, request, 'expired');
  assert.equal(expired.state.payment_status, 'Refunded');
  await collectAll([stack.guest]);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

export type { Participant };
