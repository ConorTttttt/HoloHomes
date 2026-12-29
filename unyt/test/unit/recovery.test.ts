/**
 * Unit tests for escrow recovery: error classification, bounded backoff, verification of RAVEs,
 * conservation of value, and the derived recovery status. Hand-written fixtures, NO network:
 * they check the logic, not the Unyt integration (test/live/09-recovery.test.ts does that).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BookingPaymentView, BookingViewWithLifecycle } from '../../lib/escrow.ts';
import {
  accountEscrow,
  assessRecovery,
  backoffDelay,
  classifyError,
  consumedPayments,
  LEGACY_ESCROW_PROFILE,
  recoveryMessage,
  recoveryProfileFor,
  RetryTracker,
  V2_ESCROW_PROFILE,
  verifyTransactions,
} from '../../lib/recovery.ts';
import type { UnytTransaction } from '../../lib/transactor.ts';

const fake = (prefix: string, n: number) => prefix + String(n).padStart(48, 'A');
const HOST = fake('uhCAk', 1);
const GUEST = fake('uhCAk', 2);
const OPS = fake('uhCAk', 3);
const OTHER = fake('uhCAk', 8);
const AGREEMENT = fake('uhCkk', 20);
const raw = (s: string) => s as unknown as Uint8Array;
const DAY = 86_400_000_000;
const CHECK_IN = Date.UTC(2027, 0, 10) * 1000;

function view(over: Partial<BookingPaymentView['state']> = {}, unit = 1, currency = 'HHT-EUR'): BookingPaymentView {
  return {
    request_hash: raw(fake('uhCkk', 4)),
    guest: raw(GUEST),
    host: raw(HOST),
    check_in: CHECK_IN,
    check_out: CHECK_IN + 3 * DAY,
    terms_hash: raw(fake('uhCkk', 5)),
    terms: {
      request_hash: raw(fake('uhCkk', 4)),
      accepted_response_hash: raw(fake('uhCkk', 6)),
      escrow_service_hash: raw(fake('uhCkk', 7)),
      executor: raw(OPS),
      fee_receiver: raw(OPS),
      currency,
      unit_index: unit,
      accommodation: '150',
      deposit: '50',
      service_fee: '5',
      total: '205',
      policy: 'flexible_v1',
      late_cancel_host_amount: '75',
      payment_deadline: CHECK_IN - 5 * DAY,
      cancel_deadline: CHECK_IN - DAY,
      host_settle_after: CHECK_IN + 4 * DAY,
    },
    events: [],
    state: {
      booking_status: 'Confirmed',
      payment_status: 'FundsLocked',
      last_outcome: 'locked',
      unyt_agreement: AGREEMENT,
      guest_checked_in: false,
      host_checked_in: false,
      guest_checked_out: false,
      host_checked_out: false,
      releases_dates: false,
      ...over,
    },
  };
}

/** A RAVE transaction as get_raves_for_smart_agreement returns it. */
function rave(
  n: number,
  outcome: string,
  pays: [string, string][],
  opts: { locked?: string; paidIn?: string; unit?: string; author?: string; reported?: Partial<Record<'paid_host' | 'paid_guest' | 'paid_fee', string>> } = {},
): UnytTransaction {
  const unit = opts.unit ?? '1';
  const sum = (who: string) => pays.filter(([w]) => w === who).reduce((s, [, a]) => s + Number(a), 0);
  return {
    id: fake('uhCkk', 100 + n),
    creator: opts.author ?? OPS,
    timestamp: 1_000 + n,
    details: {
      RAVE: {
        smart_agreement: AGREEMENT,
        required_inputs: {
          consumed_inputs: opts.paidIn ? { guest_spender_allocations: [{ data: { amount: { [unit]: opts.paidIn }, source: 'x' }, link_hash: fake('uhCkk', 50 + n) }] } : {},
        },
        output: {
          unyt_allocation: pays.map(([receiver, amount]) => ({ receiver, amounts: { [unit]: amount }, sources: [] })),
          locked: opts.locked ? { [unit]: opts.locked } : null,
          computed_values: {
            outcome,
            phase: opts.locked ? 'locked' : 'closed',
            paid_host: opts.reported?.paid_host ?? String(sum(HOST)),
            paid_guest: opts.reported?.paid_guest ?? String(sum(GUEST)),
            paid_fee: opts.reported?.paid_fee ?? String(sum(OPS)),
            locked: opts.locked ?? '0',
          },
        },
      },
    },
  };
}

const LOCK = rave(1, 'locked', [], { locked: '205', paidIn: '205' });
const SETTLE = rave(2, 'settled', [[HOST, '150'], [GUEST, '50'], [OPS, '5']]);
const executedEvent = (r: UnytTransaction, outcome: string) => ({
  event_hash: raw(fake('uhCkk', 200)),
  author: raw(OPS),
  timestamp: 2_000,
  event: { request_hash: raw(''), terms_hash: raw(''), kind: { EscrowExecuted: { unyt_rave: r.id, outcome, paid_host: '0', paid_guest: '0', paid_fee: '0', locked: '0' } } as never, note: '' },
});
const lifecycle = (over: Record<string, unknown> = {}) =>
  ({ status: 'Confirmed', awaiting_executor: false, executor_delayed: false, actions: {}, ...over }) as unknown as BookingViewWithLifecycle['lifecycle'];

// ── Classification and backoff ──────────────────────────────────────────────────────────────

test('errors are classified so that only transient failures are retried', () => {
  assert.equal(classifyError(new Error('Rhai ... escrow: nothing to execute in phase locked')), 'idle');
  assert.equal(classifyError(new Error('escrow: no payment has been parked yet')), 'idle');
  assert.equal(classifyError(new Error('escrow: parked payment 100 does not cover the total 205')), 'script_refusal');
  assert.equal(classifyError(new Error('Refusing to pay into a mismatched agreement: x')), 'terminal');
  assert.equal(classifyError(new Error('RAVE uhCkk does not match the terms: y')), 'terminal');
  assert.equal(classifyError(new Error('Source chain error: the source chain head has moved since the bundle began')), 'retryable');
  assert.equal(classifyError(new Error('Websocket closed')), 'retryable');
  assert.equal(classifyError(new Error('connect ECONNREFUSED 127.0.0.1:47202')), 'retryable');
  assert.equal(classifyError(new Error('something unexpected')), 'retryable', 'unknown → bounded retry, never a fact about money');
});

test('backoff is exponential, capped and jittered within bounds', () => {
  const policy = { baseMs: 1000, maxMs: 30_000, maxAttempts: 5, jitter: 0.5 };
  assert.equal(backoffDelay(1, policy, () => 0), 500);
  assert.equal(backoffDelay(1, policy, () => 1), 1000);
  assert.equal(backoffDelay(3, policy, () => 1), 4000);
  assert.equal(backoffDelay(20, policy, () => 1), 30_000, 'capped');
  for (let i = 0; i < 100; i++) {
    const d = backoffDelay(4, policy);
    assert.ok(d >= 4000 && d <= 8000, String(d));
  }
});

test('retry tracker: bounded attempts, scheduled retries, success clears', () => {
  let now = 0;
  const t = new RetryTracker({ baseMs: 100, maxMs: 1000, maxAttempts: 3, jitter: 0 }, () => now, () => 0);
  assert.ok(t.due('b'));
  assert.deepEqual(
    (({ attempts, exhausted, class: c }) => ({ attempts, exhausted, c }))(t.failed('b', new Error('Websocket closed'))),
    { attempts: 1, exhausted: false, c: 'retryable' },
  );
  assert.ok(!t.due('b'));
  now = 100;
  assert.ok(t.due('b'));
  t.failed('b', new Error('timeout'));
  assert.equal(t.failed('b', new Error('timeout')).exhausted, true);
  t.succeeded('b');
  assert.ok(t.due('b') && t.get('b') === null);
});

// ── Verification and conservation ───────────────────────────────────────────────────────────

test('RAVEs are verified independently: author, receivers, reported vs allocated amounts', () => {
  const v = view();
  assert.deepEqual(verifyTransactions(v, [LOCK, SETTLE]).flatMap(h => h.problems), []);
  const forged = verifyTransactions(v, [rave(3, 'settled', [[HOST, '150'], [GUEST, '50'], [OPS, '5']], { author: OTHER })]);
  assert.match(forged[0].problems.join(), /not the booking's executor/);
  const stranger = verifyTransactions(v, [rave(4, 'settled', [[OTHER, '150'], [GUEST, '50'], [OPS, '5']])]);
  assert.match(stranger[0].problems.join(), /someone other than/);
  const misreported = verifyTransactions(v, [rave(5, 'guest_cancelled_full_refund', [[GUEST, '205']], { reported: { paid_guest: '100' } })]);
  assert.match(misreported[0].problems.join(), /pays the guest 205, reports 100/);
});

test('conservation: every unit paid in is paid out once or still locked', () => {
  const v = view();
  const locked = accountEscrow(v, verifyTransactions(v, [LOCK]));
  assert.deepEqual([locked.paid_in, locked.still_locked, locked.balanced], ['205', '205', true]);
  const settled = accountEscrow(v, verifyTransactions(v, [LOCK, SETTLE]));
  assert.deepEqual(
    [settled.paid_in, settled.to_host, settled.to_guest, settled.to_fee, settled.still_locked, settled.deposit_returned, settled.refunded, settled.balanced],
    ['205', '150', '50', '5', '0', '50', '0', true],
  );
  // Under-payment then top-up: 100 + 120 in, 205 locked and 15 back.
  const topUp = accountEscrow(v, verifyTransactions(v, [rave(1, 'locked', [[GUEST, '15']], { locked: '205', paidIn: '220' })]));
  assert.deepEqual([topUp.paid_in, topUp.to_guest, topUp.still_locked, topUp.balanced], ['220', '15', '205', true]);
  // A late cancellation: host 75, fee 5, guest 125.
  const late = accountEscrow(v, verifyTransactions(v, [LOCK, rave(2, 'guest_cancelled_late', [[HOST, '75'], [OPS, '5'], [GUEST, '125']])]));
  assert.deepEqual([late.to_host, late.to_fee, late.refunded, late.balanced], ['75', '5', '125', true]);
  // A history that pays out more than came in does not balance.
  const bad = accountEscrow(v, verifyTransactions(v, [LOCK, SETTLE, rave(3, 'settled', [[HOST, '150']])]));
  assert.equal(bad.balanced, false);
  assert.equal(bad.unaccounted, '-150');
});

test('consumed payments are read from the RAVE inputs, in the booking unit only', () => {
  assert.equal(consumedPayments(LOCK, '1'), '205');
  assert.equal(consumedPayments(LOCK, '0'), '0');
  assert.equal(consumedPayments(SETTLE, '1'), '0');
});

// ── Recovery status ─────────────────────────────────────────────────────────────────────────

test('a lock executed on Unyt but not yet recorded is Synchronising, with a verified outcome', () => {
  const v = view({ booking_status: 'AwaitingPayment', payment_status: 'AuthorisationPending', last_outcome: null });
  const a = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK]), lifecycle: lifecycle({ status: 'AwaitingPayment', awaiting_executor: true }), viewer: 'guest' });
  assert.equal(a.status, 'Synchronising');
  assert.equal(a.outstanding, 'lock_not_recorded');
  assert.equal(a.verified_outcome, 'locked');
  assert.ok(a.financial_outcome_verified);
});

test('an executor delay is reported as unavailable, never as recovery being possible', () => {
  const v = view({ booking_status: 'SettlementPending', payment_status: 'SettlementPending' });
  v.events = [executedEvent(LOCK, 'locked')];
  const a = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK]), lifecycle: lifecycle({ status: 'SettlementPending', awaiting_executor: true, executor_delayed: true }), viewer: 'guest' });
  assert.equal(a.status, 'ExecutorUnavailable');
  assert.equal(a.outstanding, 'settlement_pending');
  assert.equal(a.earliest_participant_recovery, null);
  assert.equal(a.profile.participant_recovery, false);
  const readOnly = ['check_status', 'view_payment_history', 'view_recovery_details', 'complete_receipt', 'resume_authorisation', 'resend_cancellation'];
  assert.ok(a.actions.every(x => readOnly.includes(x)), `no fund-moving action is offered: ${a.actions}`);
  const msg = recoveryMessage(a, 'guest', 'HHT-EUR');
  assert.match(msg!.body, /Your payment is locked\. Settlement is waiting for the escrow service to reconnect/);
  assert.match(msg!.body, /requires its original executor/);
});

test('a payout waiting for the viewer is ReceiptPending with a complete-receipt action', () => {
  const v = view({ booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'settled' });
  v.events = [executedEvent(LOCK, 'locked'), executedEvent(SETTLE, 'settled')];
  const a = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK, SETTLE]), lifecycle: lifecycle({ status: 'Completed' }), pending: [SETTLE], viewer: 'guest' });
  assert.equal(a.status, 'ReceiptPending');
  assert.equal(a.receipt_pending, '50');
  assert.ok(a.actions.includes('complete_receipt'));
  assert.match(recoveryMessage(a, 'guest', 'HHT-EUR')!.body, /50 HHT-EUR is waiting for your account/);
  const host = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK, SETTLE]), lifecycle: lifecycle({ status: 'Completed' }), pending: [SETTLE], viewer: 'host' });
  assert.equal(host.receipt_pending, '150');
});

test('a closed escrow with everything recorded and collected is Reconciled', () => {
  const v = view({ booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'settled' });
  v.events = [executedEvent(LOCK, 'locked'), executedEvent(SETTLE, 'settled')];
  const a = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK, SETTLE]), lifecycle: lifecycle({ status: 'Completed' }), pending: [], viewer: 'guest' });
  assert.equal(a.status, 'Reconciled');
  assert.equal(recoveryMessage(a, 'guest', 'HHT-EUR'), null);
});

test('records that do not match the terms need a person, and are never presented as settled', () => {
  const v = view({ booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'settled' });
  const a = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK, rave(2, 'settled', [[OTHER, '150'], [GUEST, '50'], [OPS, '5']])]), viewer: 'guest' });
  assert.equal(a.status, 'ManualInterventionRequired');
  assert.equal(a.financial_outcome_verified, false);
});

test('a payment parked without its authorisation event is found, and resuming it is offered (not paying again)', () => {
  const v = view({ booking_status: 'AwaitingPayment', payment_status: 'Unpaid', last_outcome: null, unyt_agreement: null });
  const a = assessRecovery({ view: v, history: [], viewer: 'guest', orphan_payment: { agreement: AGREEMENT, spend: fake('uhCkk', 30) } });
  assert.equal(a.outstanding, 'authorisation_not_recorded');
  assert.ok(a.actions.includes('resume_authorisation'));
});

test('an open dispute is never offered a way around it', () => {
  const v = view({ booking_status: 'Disputed', payment_status: 'Disputed', last_outcome: 'disputed' });
  const d = rave(2, 'disputed', [], { locked: '205' });
  v.events = [executedEvent(LOCK, 'locked'), executedEvent(d, 'disputed')];
  const a = assessRecovery({ view: v, history: verifyTransactions(v, [LOCK, d]), lifecycle: lifecycle({ status: 'Disputed', awaiting_executor: true, executor_delayed: true }), viewer: 'host' });
  assert.equal(a.outstanding, 'dispute_awaiting_award');
  assert.deepEqual(a.actions.filter(x => !['check_status', 'view_payment_history', 'view_recovery_details'].includes(x)), []);
});

test('the same inputs give the same assessment (deterministic)', () => {
  const v = view();
  const input = { view: v, history: verifyTransactions(v, [LOCK]), lifecycle: lifecycle(), viewer: 'guest' as const, now: CHECK_IN };
  assert.deepEqual(assessRecovery(input), assessRecovery(input));
});

test('every currency keeps its own unit: GBP, EUR and USD', () => {
  for (const [unit, currency] of [[0, 'HHT-GBP'], [1, 'HHT-EUR'], [2, 'HHT-USD']] as const) {
    const v = view({}, unit, currency);
    const txs = [rave(1, 'locked', [], { locked: '205', paidIn: '205', unit: String(unit) }), rave(2, 'settled', [[HOST, '150'], [GUEST, '50'], [OPS, '5']], { unit: String(unit) })];
    const acc = accountEscrow(v, verifyTransactions(v, txs));
    assert.deepEqual([acc.currency, acc.paid_in, acc.to_host, acc.balanced], [currency, '205', '150', true]);
    // A RAVE paying in another unit is flagged.
    const wrong = verifyTransactions(v, [rave(3, 'settled', [[HOST, '150']], { unit: String((unit + 1) % 3) })]);
    assert.ok(wrong[0].problems.length > 0, currency);
  }
});

test('legacy agreements keep their profile: original executor only, no participant recovery', () => {
  assert.equal(LEGACY_ESCROW_PROFILE.method, 'original_executor_only');
  assert.equal(LEGACY_ESCROW_PROFILE.participant_recovery, false);
  assert.equal(LEGACY_ESCROW_PROFILE.secondary_executor, false);
  assert.equal(recoveryProfileFor(view()), LEGACY_ESCROW_PROFILE);
});

function viewV2(over: Partial<BookingPaymentView['state']> = {}, unit = 0, currency = 'HHT-GBP'): BookingPaymentView {
  const base = view(over, unit, currency);
  return {
    ...base,
    terms: {
      ...base.terms,
      accommodation: '275',
      deposit: '125',
      service_fee: '5',
      total: '400',
      late_cancel_host_amount: '125',
      payment_deadline: CHECK_IN - 2 * DAY,
      v2: {
        policy_revision: raw(fake('uhCkk', 31)),
        reconfirmation: null,
        check_in_at: CHECK_IN,
        check_out_at: CHECK_IN + 2 * DAY,
        lock_deadline: CHECK_IN - 2 * DAY + 600_000_000,
        inspection_ends: CHECK_IN + 3 * DAY,
        claim_response_until: CHECK_IN + 6 * DAY,
        host_payout: '270',
      },
    },
  };
}

function raveV2(
  seq: number,
  outcome: string,
  allocs: [string, string][],
  opts: { locked?: string; paidIn?: string; unit?: string; claim?: string } = {},
): UnytTransaction {
  const unit = opts.unit ?? '0';
  const paidHost = allocs.filter(([w]) => w === HOST).reduce((s, [, a]) => s + Number(a), 0);
  const paidGuest = allocs.filter(([w]) => w === GUEST).reduce((s, [, a]) => s + Number(a), 0);
  const paidFee = allocs.filter(([w]) => w === OPS).reduce((s, [, a]) => s + Number(a), 0);
  return {
    id: fake('uhCkk', 100 + seq),
    creator: OPS,
    timestamp: CHECK_IN + seq * 1_000_000,
    details: {
      RAVE: {
        smart_agreement: AGREEMENT,
        required_inputs: {
          consumed_inputs: {
            guest_spender_allocations: opts.paidIn
              ? [{ data: { amount: { [unit]: opts.paidIn }, source: fake('uhCkk', 200 + seq) } }]
              : [],
          },
        },
        output: {
          unyt_allocation: allocs.map(([receiver, a]) => ({ receiver, amounts: { [unit]: a }, sources: [] })),
          locked: opts.locked ? { [unit]: opts.locked } : {},
          carryover: { phase: 'closed', claim: opts.claim ?? '0' },
          computed_values: {
            outcome,
            phase: 'closed',
            terms_version: '2',
            paid_host: String(paidHost),
            paid_guest: String(paidGuest),
            paid_fee: String(paidFee),
            locked: opts.locked ?? '0',
          },
        },
      },
    },
  } as unknown as UnytTransaction;
}

test('v2 recovery profile distinguishes same-identity restart from unsupported failover', () => {
  const v = viewV2();
  const profile = recoveryProfileFor(v);
  assert.equal(profile, V2_ESCROW_PROFILE);
  assert.equal(profile.template, 'holohomes_booking_escrow_v2');
  assert.equal(profile.template_version, 'v2');
  assert.equal(profile.secondary_executor, false);
  assert.match(profile.limitations.join(' '), /failover/i);
});

test('v2 multi-RAVE accounting balances Scenario C through accommodation settlement and partial deposit claim', () => {
  const v = viewV2({ booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'deposit_claim_settled' });
  const lock = raveV2(1, 'locked', [], { locked: '400', paidIn: '400' });
  const settle = raveV2(2, 'accommodation_settled', [[HOST, '270'], [OPS, '5']], { locked: '125' });
  const claim = raveV2(3, 'deposit_claimed', [], { locked: '125', claim: '40' });
  const claimSettled = raveV2(4, 'deposit_claim_settled', [[HOST, '40'], [GUEST, '85']], { claim: '40' });
  const history = verifyTransactions(v, [lock, settle, claim, claimSettled]);
  assert.deepEqual(history.flatMap(h => h.problems), []);
  const acc = accountEscrow(v, history);
  assert.equal(acc.balanced, true);
  assert.equal(acc.paid_in, '400');
  assert.equal(acc.to_host, '310');
  assert.equal(acc.to_guest, '85');
  assert.equal(acc.to_fee, '5');
  assert.equal(acc.deposit_returned, '85');
  assert.equal(acc.still_locked, '0');
});

test('v2 stay dispute award smaller than service fee verifies accurately', () => {
  const v = viewV2({ booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'dispute_resolved' });
  const lock = raveV2(1, 'locked', [], { locked: '400', paidIn: '400' });
  const resolved = raveV2(2, 'dispute_resolved', [[OPS, '2'], [GUEST, '398']]);
  const history = verifyTransactions(v, [lock, resolved]);
  assert.deepEqual(history.flatMap(h => h.problems), []);
});

test('v2 lock grace keeps pending payment as lock_pending until lock_deadline passes', () => {
  const v = viewV2({ booking_status: 'AwaitingPayment', payment_status: 'AuthorisationPending', last_outcome: null });
  const insideGrace = assessRecovery({
    view: v,
    history: [],
    lifecycle: lifecycle({ status: 'AwaitingPayment', awaiting_executor: true }),
    now: v.terms.payment_deadline + 60_000_000,
  });
  assert.equal(insideGrace.outstanding, 'lock_pending');

  const pastGrace = assessRecovery({
    view: v,
    history: [],
    lifecycle: lifecycle({ status: 'AwaitingPayment', awaiting_executor: true }),
    now: v.terms.v2!.lock_deadline + 1,
  });
  assert.equal(pastGrace.outstanding, 'late_payment_return_pending');
});

test('v2 inspection, claim and dispute states map to specific outstanding operations', () => {
  const v = viewV2({ booking_status: 'Completed', payment_status: 'DepositHeld', last_outcome: 'accommodation_settled' });
  const lock = raveV2(1, 'locked', [], { locked: '400', paidIn: '400' });
  const settle = raveV2(2, 'accommodation_settled', [[HOST, '270'], [OPS, '5']], { locked: '125' });
  v.events = [executedEvent(lock, 'locked'), executedEvent(settle, 'accommodation_settled')];
  const history = verifyTransactions(v, [lock, settle]);

  assert.equal(
    assessRecovery({ view: v, history, lifecycle: lifecycle({ status: 'InspectionPending' }) }).outstanding,
    'inspection_pending',
  );
  assert.equal(
    assessRecovery({ view: v, history, lifecycle: lifecycle({ status: 'DepositClaimed' }) }).outstanding,
    'deposit_claim_pending',
  );
  assert.equal(
    assessRecovery({ view: v, history, lifecycle: lifecycle({ status: 'DepositDisputed' }) }).outstanding,
    'deposit_disputed',
  );
});
