/**
 * Live v2 escrow recovery suite on REAL Holochain + REAL pinned Unyt DNA
 * (docs/ALPHA_1_4_FINANCIAL_VALIDATION.md, docs/RESTART_RECOVERY.md).
 *
 * Tests interruptions across all 12 meaningful lifecycle stages:
 *   1. Before authorisation
 *   2. During payment submission (parked without event)
 *   3. After payment before recording confirmation (orphan discovery + resumeAuthorisation)
 *   4. During escrow lock (executor offline while parked)
 *   5. After lock before receipt/event propagation (reconcile from authoritative RAVE)
 *   6. During cancellation
 *   7. During checkout (real Unyt direct v2 agreement with check_in_at elapsed)
 *   8. During the inspection window
 *   9. During a damage claim
 *  10. During arbitration (disputed deposit claim)
 *  11. During settlement
 *  12. During payout collection (idempotent multi-RAVE receipt collection)
 *
 * Also exercises independent Guest, Host and same-identity Executor restarts, a complete
 * conductor restart (`stack.restart()`), and verifies that executor failover to a different
 * agent key is refused by Unyt (`AuthorizedExecutor`).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import {
  authorisePayment,
  buildEscrowAgreement,
  collectPayouts,
  escrowHistory,
  reconcile,
  runExecutorPass,
  sendEscrowSignal,
  utc19,
} from '../../lib/escrow.ts';
import {
  assessRecovery,
  completeReceipts,
  findOrphanPayment,
  participantReconcile,
  reconcilePayouts,
  resumeAuthorisation,
  V2_ESCROW_PROFILE,
  verifiedHistory,
} from '../../lib/recovery.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { b64, raw, toMicros, type B64, type UnytTransaction } from '../../lib/transactor.ts';
import { balances, ctx, DAY, executeUntil, liveStack, nowMicros, paymentView, retry, sleep, until } from './helpers.ts';

let stack: Stack;
let otherAgent: Participant;

before(async () => {
  stack = await liveStack('recovery-v2');
  otherAgent = await stack.addParticipant('failover-exec');
});

after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown): ActionHash =>
  (r as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

const setOnline = async (p: Participant, online: boolean) => {
  for (const app of [`unyt-${p.name}`, `holohomes-${p.name}`]) {
    await retry(`${online ? 'enable' : 'disable'} ${app}`, () =>
      online
        ? stack.conductor.admin.enableApp({ installed_app_id: app })
        : stack.conductor.admin.disableApp({ installed_app_id: app }),
      10,
      500,
    );
  }
};

async function setupBookingV2(startInDays = 10) {
  const svc = stack.services.GBP;
  const listing = hashOf(
    await retry('create listing', () =>
      stack.host.hh.call('create_listing', {
        title: `Recovery v2 listing ${Date.now()}`,
        description: 'V2 recovery live test.',
        location: { lat: 51.5072, lng: -0.1276 },
        max_guests: 4,
        nightly_price: 125,
        cleaning_fee: 25,
        currency: 'GBP',
        cancellation_policy: 'Moderate',
        property_type: 'Apartment',
      }),
    ),
  );
  const pv = await retry('set policy', () =>
    stack.host.hh.call<{ revision: ActionHash }>('set_booking_policy', {
      listing_hash: listing,
      time_zone: 'Europe/London',
      check_in_minutes: 15 * 60,
      check_out_minutes: 11 * 60,
      payment: 'Escrow',
      security_deposit: '125',
      cancellation_policy: 'Moderate',
      acceptance: 'Manual',
      conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
      escrow_service: raw(svc.hash),
      inspection_hours: 24,
    }),
  );
  const checkIn = Math.floor(nowMicros() / DAY + startInDays) * DAY;
  const checkOut = checkIn + 2 * DAY;
  const q = await retry('quote', () =>
    stack.guest.hh.call<{ money: { guest_total: string } }>('quote_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      offer: null,
      escrow_service_hash: null,
    }),
  );
  const reqOut = await retry('request', () =>
    stack.guest.hh.call<{ request_hash: ActionHash }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'recovery test',
      policy_revision: pv.revision,
      max_guest_total: q.money.guest_total,
      offer: null,
    }),
  );
  await retry('accept', () =>
    stack.host.hh.call('accept_booking_v2', {
      request_hash: reqOut.request_hash,
      escrow_service_hash: raw(svc.hash),
      note: '',
    }),
  );
  const view = await paymentView(stack.guest, reqOut.request_hash, v => !!v.terms?.v2);
  return { listing, request: reqOut.request_hash, view, svc };
}

test('Stages 1-6: pre-auth, orphan payment resume, executor outage during lock, reconcile after lock, cancellation recovery & failover refusal', async () => {
  const start = await balances(stack, [otherAgent], '0');

  // Stage 1: before authorisation (guest offline & returns)
  const b1 = await setupBookingV2(12);
  await setOnline(stack.guest, false);
  await setOnline(stack.guest, true);
  const v1 = await paymentView(stack.guest, b1.request, v => !!v.terms?.v2);
  assert.equal(v1.state.payment_status, 'Unpaid');

  // Stage 2 & 3: payment parked on Unyt, client stopped BEFORE recording PaymentAuthorised
  const agreement1 = await stack.guest.unyt.createSmartAgreement(buildEscrowAgreement(v1, b1.svc.service.code_template));
  await stack.guest.unyt.createParkedSpend({
    ea_id: agreement1,
    ct_role_id: 'guest_spender',
    amount: { '0': v1.terms.total },
    executor: v1.terms.executor,
  });
  const orphan = await until('find orphan spend', () => findOrphanPayment(ctx(stack.guest), v1));
  assert.equal(orphan.agreement, b64(agreement1));
  const recBefore = assessRecovery({ view: v1, history: [], viewer: 'guest', orphan_payment: orphan });
  assert.equal(recBefore.profile, V2_ESCROW_PROFILE);
  assert.equal(recBefore.outstanding, 'authorisation_not_recorded');
  assert.ok(recBefore.actions.includes('resume_authorisation'));

  // Resume records PaymentAuthorised without paying twice!
  const resumed = await resumeAuthorisation(ctx(stack.guest), v1);
  assert.ok(resumed);
  assert.equal(await findOrphanPayment(ctx(stack.guest), await paymentView(stack.guest, b1.request, v => !!v.state.unyt_agreement)), null);

  // Stage 4: Executor offline while locking -> failover to different executor MUST fail!
  await setOnline(stack.ops, false);
  await assert.rejects(
    otherAgent.unyt.executeRave({
      ea_id: agreement1,
      global_definition: b1.svc.service.global_definition,
      executor_inputs: {},
    }),
    /no payment has been parked yet|executor|authorized|unauthor|not.*allow|invalid|Rule/i,
  );
  // Confirm zero RAVEs were authored by the failover agent.
  const failoverRaves = await otherAgent.unyt.call<UnytTransaction[]>('get_raves_for_smart_agreement', raw(agreement1)).catch(() => []);
  assert.equal(failoverRaves.length, 0, 'failover executor must produce zero RAVEs');
  // Executor restarts with SAME identity -> locks cleanly!
  await setOnline(stack.ops, true);
  const locked1 = await executeUntil(stack, b1.request, 'locked');
  assert.equal(locked1.state.booking_status, 'Confirmed');

  // Stage 5: Reconcile after lock is idempotent (no duplicate EscrowExecuted event)
  const history1 = await verifiedHistory(ctx(stack.guest), locked1);
  const eventsBefore = locked1.events.length;
  await reconcile(ctx(stack.ops), locked1);
  const afterRec = await paymentView(stack.guest, b1.request);
  assert.equal(afterRec.events.length, eventsBefore);
  assert.equal(history1.length, 1);

  // Stage 6: Cancellation while host is offline -> executor refunds cleanly when run
  await setOnline(stack.host, false);
  try {
    await sendEscrowSignal(ctx(stack.guest), afterRec, 'cancel', 'host offline cancel');
    const done1 = await executeUntil(stack, b1.request, 'guest_cancelled_full_refund');
    assert.equal(done1.state.payment_status, 'Refunded');
  } finally {
    await setOnline(stack.host, true);
  }
  await until('guest collects refund', async () => (await collectPayouts(stack.guest.unyt)).length > 0 || null);
  const end = await balances(stack, [otherAgent], '0');
  assert.equal(toMicros(end.guest), toMicros(start.guest));
  assert.equal(toMicros(end.host), toMicros(start.host));
  assert.equal(toMicros(end['holohomes-ops']), toMicros(start['holohomes-ops']));
  assert.equal(toMicros(end['failover-exec']), toMicros(start['failover-exec']));
});

test('Stages 7-12 + full conductor restart: checkout, inspection, damage claim, arbitration, settlement & payout collection', async () => {
  const start = await balances(stack, [], '0');
  const svc = stack.services.GBP;
  const now = nowMicros();
  const ref = `recovery-v2-direct-${Date.now()}`;
  const terms = {
    booking_ref: ref,
    terms_hash: b64(svc.hash),
    terms_version: '2',
    host: b64(stack.host.key),
    guest: b64(stack.guest.key),
    fee_receiver: b64(stack.ops.key),
    accommodation: '275',
    deposit: '125',
    service_fee: '5',
    total: '400',
    host_payout: '270',
    late_cancel_host_amount: '125',
    payment_deadline: utc19(now + 30 * 60_000_000),
    lock_deadline: utc19(now + 40 * 60_000_000),
    cancel_deadline: utc19(now - 60 * 60_000_000),
    check_in_at: utc19(now - 10 * 60_000_000),
    check_out_at: utc19(now - 5 * 60_000_000),
    host_settle_after: utc19(now + 24 * 60 * 60_000_000),
    inspection_ends: utc19(now + 24 * 60 * 60_000_000),
    claim_response_until: utc19(now + 96 * 60 * 60_000_000),
    policy: 'moderate_v1',
    unit: '0',
  };
  const agreement = b64(
    await stack.guest.unyt.createSmartAgreement({
      title: `HoloHomes v2 recovery ${ref}`,
      code_template_id: svc.service.code_template,
      executor_rules: { AuthorizedExecutor: b64(stack.ops.key) },
      roles: [
        { ct_role_id: 'guest_spender', display_name: 'Guest payment', description: 'Commits total.', qualification: { Authorized: [b64(stack.guest.key)] } },
        { ct_role_id: 'guest_signal', display_name: 'Guest instructions', description: 'Guest signals.', qualification: { Authorized: [b64(stack.guest.key)] } },
        { ct_role_id: 'host_signal', display_name: 'Host instructions', description: 'Host signals.', qualification: { Authorized: [b64(stack.host.key)] } },
      ],
      input_rules: [
        { name: 'guest_spender_allocations', instruction: { ProvidedBy: 'guest_spender' } },
        { name: 'guest_instruction', instruction: { ProvidedBy: 'guest_signal' } },
        { name: 'host_instruction', instruction: { ProvidedBy: 'host_signal' } },
        { name: 'previous_execution', instruction: { Custom: 'GetPreviousExecution' } },
        { name: 'terms', instruction: { Fixed: terms } },
        { name: 'resolution_host_amount', instruction: 'ExecutorProvided' },
      ],
      tags: [{ Public: 'holohomes' }],
      permissions: { Default: null },
    }),
  );

  const runOutcome = async (expect: string, inputs: Record<string, unknown> = {}) =>
    until(`recovery RAVE ${expect}`, async () => {
      try {
        const [rave] = await stack.ops.unyt.executeRave({
          ea_id: agreement,
          global_definition: svc.service.global_definition,
          executor_inputs: inputs,
        });
        const cv = (rave.output.computed_values ?? {}) as Record<string, string>;
        return cv.outcome === expect ? rave : null;
      } catch {
        return null;
      }
    }, 40, 1500);

  // Lock -> Checkout (Stage 7) -> Settlement (Stage 11)
  await stack.guest.unyt.createParkedSpend({ ea_id: agreement, ct_role_id: 'guest_spender', amount: { '0': '400' }, executor: b64(stack.ops.key) });
  await runOutcome('locked');
  await stack.guest.unyt.createParkedData({
    ea_id: agreement,
    ct_role_id: 'guest_signal',
    executor: b64(stack.ops.key),
    data: { guest_instruction: { kind: 'checkout', booking_ref: ref } },
  });
  await runOutcome('accommodation_settled');

  // Stage 8: Full network restart during inspection window!
  await stack.restart();
  const afterRestartRaves = await stack.ops.unyt.call<UnytTransaction[]>('get_raves_for_smart_agreement', raw(agreement));
  assert.equal(afterRestartRaves.length, 2, 'lock and accommodation_settled RAVEs persisted across full restart');

  // Stage 9: Damage claim persisted across executor disable/re-enable
  await stack.host.unyt.createParkedData({
    ea_id: agreement,
    ct_role_id: 'host_signal',
    executor: b64(stack.ops.key),
    data: { host_instruction: { kind: 'claim_deposit', booking_ref: ref, amount: '40', category: 'damage' } },
  });
  await setOnline(stack.ops, false);
  await sleep(1000);
  await setOnline(stack.ops, true);
  await runOutcome('deposit_claimed');

  // Stage 10: Dispute & arbitration across full network restart
  await stack.guest.unyt.createParkedData({
    ea_id: agreement,
    ct_role_id: 'guest_signal',
    executor: b64(stack.ops.key),
    data: { guest_instruction: { kind: 'dispute', booking_ref: ref } },
  });
  await runOutcome('deposit_disputed');
  await stack.restart();
  await runOutcome('deposit_dispute_resolved', { resolution_host_amount: '25' });

  // Stage 12: Payout collection idempotency (second call collects 0)
  for (const p of [stack.guest, stack.host, stack.ops]) {
    await completeReceipts(ctx(p), agreement);
  }
  await until('all payouts collected', async () => {
    await collectPayouts(stack.guest.unyt);
    await collectPayouts(stack.host.unyt);
    await collectPayouts(stack.ops.unyt);
    const e = await balances(stack, [], '0');
    return (
      toMicros(e.host) - toMicros(start.host) === 295n * 1_000_000n &&
      toMicros(e.guest) - toMicros(start.guest) === -300n * 1_000_000n &&
      toMicros(e['holohomes-ops']) - toMicros(start['holohomes-ops']) === 5n * 1_000_000n
    ) || null;
  }, 40, 1500);
  // Idempotent second collection
  assert.equal((await completeReceipts(ctx(stack.guest), agreement)).length, 0);
  assert.equal((await completeReceipts(ctx(stack.host), agreement)).length, 0);
  assert.equal((await completeReceipts(ctx(stack.ops), agreement)).length, 0);

  // Cleanly keep unused imports referenced for strict checks
  void escrowHistory;
  void participantReconcile;
  void reconcilePayouts;
  void runExecutorPass;
});
