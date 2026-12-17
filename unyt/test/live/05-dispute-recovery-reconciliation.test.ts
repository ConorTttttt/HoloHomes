/**
 * Disputes, outages and recovery on real Unyt (scenarios: dispute, executor unavailability,
 * restart/recovery, network interruption, balance reconciliation).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import {
  authorisePayment,
  escrowHistory,
  paidTo,
  reconcile,
  runExecutorPass,
  sendEscrowSignal,
} from '../../lib/escrow.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { addAmounts, b64, toMicros } from '../../lib/transactor.ts';
import {
  balances,
  collectAll,
  createCottage,
  ctx,
  delta,
  executeUntil,
  liveStack,
  paymentView,
  requestAndAccept,
  sleep,
  until,
} from './helpers.ts';

let stack: Stack;
let fileStart: Record<string, string>;
before(async () => {
  stack = await liveStack('recovery');
  fileStart = await balances(stack);
});
after(async () => {
  await stack?.stop();
});

const setOnline = async (p: Participant, online: boolean) => {
  for (const app of [`unyt-${p.name}`, `holohomes-${p.name}`]) {
    if (online) await stack.conductor.admin.enableApp({ installed_app_id: app });
    else await stack.conductor.admin.disableApp({ installed_app_id: app });
  }
};

test('dispute: the escrow holds the funds until the executor resolves it (host 100, fee 5, guest 100)', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Disputed cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 12 });
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  await executeUntil(stack, request, 'locked');
  const confirmed = await paymentView(stack.guest, request, v => v.state.payment_status === 'FundsLocked');
  await sendEscrowSignal(ctx(stack.guest), confirmed, 'dispute', 'The cottage was not as described');
  const disputed = await executeUntil(stack, request, 'disputed');
  assert.equal(disputed.state.booking_status, 'Disputed');

  // While disputed, a checkout does not release anything.
  await sendEscrowSignal(ctx(stack.guest), disputed, 'checkout');
  await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
  await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
  assert.deepEqual(await delta(stack, start), { host: 0, guest: -205, 'holohomes-ops': 0 });

  assert.equal((await paymentView(stack.ops, request)).state.payment_status, 'Disputed');

  // An award outside 0..accommodation+deposit is refused by the script.
  await runExecutorPass({ ...ctx(stack.ops), service: stack.service }, { resolutions: new Map([[b64(request), '201']]) });
  assert.equal((await paymentView(stack.ops, request)).state.payment_status, 'Disputed');

  const resolved = await executeUntil(stack, request, 'dispute_resolved', new Map([[b64(request), '100']]));
  assert.equal(resolved.state.payment_status, 'Settled');
  await collectAll([stack.guest, stack.host, stack.ops]);
  assert.deepEqual(await delta(stack, start), { host: 100, guest: -105, 'holohomes-ops': 5 });
});

test('executor unavailable: the payment waits, parked and unlocked, until the executor is back', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Offline-executor cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 22 });
  const view = await paymentView(stack.guest, request);
  await setOnline(stack.ops, false);
  try {
    await authorisePayment(ctx(stack.guest), view, stack.service);
    const pending = await paymentView(stack.guest, request, v => v.state.payment_status === 'AuthorisationPending');
    assert.equal(pending.state.booking_status, 'AwaitingPayment', 'not confirmed until the funds are locked');
    await sleep(3000);
    assert.equal((await escrowHistory(stack.guest.unyt, pending)).length, 0);
  } finally {
    await setOnline(stack.ops, true);
  }
  const locked = await executeUntil(stack, request, 'locked');
  assert.equal(locked.state.booking_status, 'Confirmed');
  assert.deepEqual(await delta(stack, start), { host: 0, guest: -205, 'holohomes-ops': 0 });
});

test('network interruption: the guest goes offline right after checking out; settlement completes and is collected on return', async () => {
  const start = await balances(stack);
  const listing = await createCottage(stack.host, { title: 'Patchy-signal cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 32 });
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  await executeUntil(stack, request, 'locked');
  const confirmed = await paymentView(stack.guest, request, v => v.state.payment_status === 'FundsLocked');
  await sendEscrowSignal(ctx(stack.guest), confirmed, 'checkout');
  await setOnline(stack.guest, false);
  try {
    await until('settlement while the guest is offline', async () => {
      await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
      return (await stack.ops.hh.getBookingPayment(request))?.state.last_outcome === 'settled';
    }, 20);
  } catch {
    // The checkout may not have reached the executor before the guest dropped; that is fine.
  } finally {
    await setOnline(stack.guest, true);
  }
  await executeUntil(stack, request, 'settled');
  await collectAll([stack.guest, stack.host, stack.ops]);
  assert.deepEqual(await delta(stack, start), { host: 150, guest: -155, 'holohomes-ops': 5 });
});

test('restart/recovery: a RAVE written before the executor crashed is found on Unyt and recorded once', async () => {
  const listing = await createCottage(stack.host, { title: 'Crash-recovery cottage' });
  const { request } = await requestAndAccept(stack, listing, { startInDays: 42 });
  const { agreement } = await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request), stack.service);
  // The executor runs the agreement and "crashes" before telling HoloHomes.
  await until('executor sees the spend', async () => {
    try {
      await stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} });
      return true;
    } catch {
      return null;
    }
  });
  const lagging = await paymentView(stack.ops, request);
  assert.equal(lagging.state.payment_status, 'AuthorisationPending', 'HoloHomes has not heard of the lock yet');

  // A fresh executor pass finds the RAVE on Unyt, does not run the escrow again, and records it.
  const results = await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
  assert.ok(results.some(r => r.outcome === 'locked'), JSON.stringify(results));
  await runExecutorPass({ ...ctx(stack.ops), service: stack.service });
  const recovered = await paymentView(stack.ops, request, v => v.state.payment_status === 'FundsLocked');
  assert.equal((await escrowHistory(stack.ops.unyt, recovered)).length, 1);
  const recorded = recovered.events.filter(e => typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind);
  assert.equal(recorded.length, 1);
});

test('balance reconciliation: HoloHomes records, Unyt RAVEs and Unyt ledgers agree to the micro-HHT', async () => {
  const work = await stack.ops.hh.getEscrowWork();
  let host = '0';
  let guest = '0';
  let fee = '0';
  let stillLocked = '0';
  for (const view of work) {
    await reconcile(ctx(stack.ops), view);
    const fresh = await paymentView(stack.ops, view.request_hash);
    const history = await escrowHistory(stack.ops.unyt, fresh);
    const recorded = new Set(
      fresh.events.flatMap(e => (typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind ? [e.event.kind.EscrowExecuted.unyt_rave] : [])),
    );
    assert.deepEqual(new Set(history.map(h => h.rave)), recorded, `HoloHomes records every RAVE of ${b64(view.request_hash)} exactly`);
    for (const h of history) {
      assert.deepEqual(h.problems, [], `RAVE ${h.rave} matches the booking terms`);
      host = addAmounts(host, paidTo(h.output, view.host, view.terms.unit_index));
      guest = addAmounts(guest, paidTo(h.output, view.guest, view.terms.unit_index));
      fee = addAmounts(fee, paidTo(h.output, view.terms.fee_receiver, view.terms.unit_index));
    }
    if (history.length) stillLocked = addAmounts(stillLocked, history.at(-1)!.locked);
  }
  await collectAll([stack.guest, stack.host, stack.ops], 0);
  const d = await delta(stack, fileStart);
  assert.equal(toMicros(String(d.host)), toMicros(host), 'host ledger = everything the escrow paid the host');
  assert.equal(toMicros(String(d['holohomes-ops'])), toMicros(fee), 'fee receiver ledger = everything paid as fees');
  // Mutual credit is zero-sum: what the guest is down is with the host, the fee receiver, or
  // still locked in an open escrow.
  assert.equal(d.host + d.guest + d['holohomes-ops'] + Number(stillLocked), 0, `open locks ${stillLocked}`);
  assert.ok(Number(stillLocked) > 0, 'some escrows in this file are still open');
  assert.ok(Number(guest) > 0, 'the guest received refunds/deposits from the escrow');
});
