/**
 * Who may do what, enforced by Unyt and HoloHomes validation, plus concurrent booking requests
 * (scenarios: unauthorised settlement, unauthorised term changes, concurrent booking).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { authorisePayment, buildEscrowAgreement, escrowHistory, runExecutorPass, type BookingPaymentView } from '../../lib/escrow.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { b64, raw } from '../../lib/transactor.ts';
import { balances, createCottage, ctx, DAY, delta, executeUntil, liveStack, nowMicros, paymentView, requestAndAccept, retry, until } from './helpers.ts';

let stack: Stack;
let intruder: Participant;
before(async () => {
  stack = await liveStack('auth');
  intruder = await stack.addParticipant('intruder');
});
after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown) => (r as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash;

test('unauthorised settlement: only the named executor can run the escrow or report its outcome', async () => {
  const start = await balances(stack, [intruder]);
  const listing = await createCottage(stack.host, { title: 'Guarded cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 15 });
  const { agreement } = await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  const locked = await executeUntil(stack, request, 'locked');

  // Unyt: the agreement's AuthorizedExecutor rule.
  for (const who of [intruder, stack.host, stack.guest]) {
    await assert.rejects(
      who.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} }),
      `${who.name} must not be able to execute the escrow`,
    );
  }
  // Unyt: the instruction roles are limited to the booking's guest and host.
  await assert.rejects(
    intruder.unyt.createParkedData({ ea_id: agreement, ct_role_id: 'guest_signal', data: { guest_instruction: { kind: 'checkout', booking_ref: b64(request) } } }),
  );
  await assert.rejects(
    stack.host.unyt.createParkedData({ ea_id: agreement, ct_role_id: 'guest_signal', data: { guest_instruction: { kind: 'checkout', booking_ref: b64(request) } } }),
  );
  // HoloHomes: only the executor can record an escrow outcome.
  const fake = { EscrowExecuted: { unyt_rave: b64(agreement), outcome: 'settled', paid_host: '150', paid_guest: '50', paid_fee: '5', locked: '0' } };
  for (const who of [intruder, stack.host, stack.guest]) {
    await assert.rejects(who.hh.recordEvent(request, fake as never), /executor/i);
  }
  const still = await paymentView(stack.guest, request);
  assert.equal(still.state.payment_status, 'FundsLocked');
  assert.equal((await escrowHistory(stack.guest.unyt, locked)).length, 1);
  assert.deepEqual(await delta(stack, start, [intruder]), { host: 0, guest: -205, 'holohomes-ops': 0, intruder: 0 });
});

test('unauthorised term changes: terms are host-only, immutable, and a tampered agreement is never executed', async () => {
  const listing = await createCottage(stack.host, { title: 'Tamper-proof cottage' });
  const { request, accepted } = await requestAndAccept(stack, listing, { startInDays: 25 });

  // Writing terms again (by anyone) returns the existing, host-signed ones unchanged.
  const guestTry = (await stack.guest.hh.call('set_payment_terms', { request_hash: request, escrow_service_hash: raw(stack.serviceHash) })) as {
    terms_hash: Uint8Array;
  };
  assert.equal(b64(guestTry.terms_hash), b64(accepted.terms_hash));
  // On a booking accepted without terms, only the host may add them.
  const plainListing = await createCottage(stack.host, { title: 'Plain cottage' });
  const checkIn = Math.floor(nowMicros() / DAY + 45) * DAY;
  const plain = hashOf(
    await retry('plain request', () =>
      stack.guest.hh.call('request_booking', { listing_hash: plainListing, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 1, message: '' }),
    ),
  );
  await retry('plain accept', () => stack.host.hh.call('respond_to_booking', { request_hash: plain, decision: 'Accepted', note: '' }));
  await retry('guest sees the acceptance', async () => {
    const err = await stack.guest.hh
      .call('set_payment_terms', { request_hash: plain, escrow_service_hash: raw(stack.serviceHash) })
      .then(() => null, (e: Error) => e);
    assert.ok(err, 'the guest must not be able to write payment terms');
    assert.doesNotMatch(String(err.message), /not found|No accepted/i);
  });
  const again = (await stack.host.hh.call('set_payment_terms', { request_hash: request, escrow_service_hash: raw(stack.serviceHash) })) as {
    terms_hash: Uint8Array;
  };
  assert.equal(b64(again.terms_hash), b64(accepted.terms_hash));

  // The guest builds an agreement that pays the "host" share to themself and pays into it.
  const view = await paymentView(stack.guest, request);
  const tampered: BookingPaymentView = { ...view, host: stack.guest.key };
  const agreement = await stack.guest.unyt.createSmartAgreement(buildEscrowAgreement(tampered, stack.codeTemplate));
  const spend = await stack.guest.unyt.createParkedSpend({ ea_id: agreement, ct_role_id: 'guest_spender', amount: { '0': '205' }, executor: view.terms.executor });
  await stack.guest.hh.recordEvent(request, { PaymentAuthorised: { unyt_agreement: agreement, unyt_spend: b64(spend) } });

  const failed = await until('executor refuses the tampered agreement', async () => {
    await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
    const v = await stack.guest.hh.getBookingPayment(request);
    return v?.state.payment_status === 'PaymentFailed' ? v : null;
  });
  const reason = failed.events.map(e => e.event.kind).find(k => typeof k === 'object' && 'ExecutionFailed' in k) as { ExecutionFailed: { reason: string } };
  assert.match(reason.ExecutionFailed.reason, /input rule terms differs|role host_signal/);
  assert.equal((await escrowHistory(stack.ops.unyt, failed)).length, 0, 'the executor wrote no RAVE');
});

test('concurrent booking: two guests ask for the same nights; one is held, the other waits until it is released', async () => {
  const guest2 = await stack.addParticipant('guest2');
  const listing = await createCottage(stack.host, { title: 'Popular cottage' });
  const checkIn = Math.floor(nowMicros() / DAY + 35) * DAY;
  const ask = (g: Participant) =>
    retry('request', () =>
      g.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, guests: 2, message: g.name }),
    );
  const [r1, r2] = (await Promise.all([ask(stack.guest), ask(guest2)])).map(hashOf);

  await retry('accept first', () => stack.host.hh.acceptWithEscrow({ request_hash: r1, escrow_service_hash: raw(stack.serviceHash) }));
  await assert.rejects(
    stack.host.hh.acceptWithEscrow({ request_hash: r2, escrow_service_hash: raw(stack.serviceHash) }),
    /overlap|already/i,
    'the provisional hold blocks a second acceptance',
  );

  // The first guest lets the hold lapse by cancelling before paying; the dates are free again.
  await retry('guest cancels', () => stack.guest.hh.call('cancel_booking', { booking_request_hash: r1, reason: null }));
  await paymentView(stack.host, r1, v => v.state.releases_dates);
  await retry('accept second', () => stack.host.hh.acceptWithEscrow({ request_hash: r2, escrow_service_hash: raw(stack.serviceHash) }));
  const v2 = await paymentView(guest2, r2);
  assert.equal(v2.state.booking_status, 'AwaitingPayment');
});
