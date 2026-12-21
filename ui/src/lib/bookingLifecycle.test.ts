import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { BookingView } from '../adapters/HoloHomesAdapter';
import { mockNonEscrowLifecycle } from '../adapters/mockLifecycle';
import {
  LIFECYCLE_STATUSES,
  hostGroup,
  hostAttention, staySection,
  lifecycleOf,
  paymentLabel,
  statusBadge,
  statusExplanation,
  transitionMessage,
  executorDelayMessage,
  tripGroup,
  type BookingLifecycle,
  type LifecycleStatus,
  type PaymentStatus,
} from './bookingLifecycle';

const DAY = 86_400_000_000;
const NOW = 1_790_000_000_000_000;
const GUEST = 'uhCAkGuest';
const HOST = 'uhCAkHost';

function booking(decision: 'Accepted' | 'Declined' | 'Cancelled' | null, checkInDays = 10, nights = 3): BookingView {
  const request = {
    listing_hash: 'uhCkkListing',
    check_in: NOW + checkInDays * DAY,
    check_out: NOW + (checkInDays + nights) * DAY,
    guests: 2,
    message: '',
  };
  return {
    request_hash: 'uhCkkReq',
    request_record: {
      signed_action: { hashed: { hash: 'uhCkkReq', content: { author: GUEST, timestamp: NOW - DAY } } },
      entry: { Present: request },
    },
    request,
    response_hash: decision ? 'uhCkkResp' : null,
    response: decision ? { request_hash: 'uhCkkReq', decision, note: '' } : null,
  };
}

/** An escrow lifecycle as the coordinator would send it, for presentation tests. */
function escrow(status: LifecycleStatus, payment: PaymentStatus | null, extra: Partial<BookingLifecycle> = {}): BookingLifecycle {
  const base = mockNonEscrowLifecycle(booking('Accepted'), GUEST, HOST, false, NOW);
  return {
    ...base,
    escrow: 'Escrow',
    status,
    payment_status: payment,
    stay_confirmed: ['Confirmed', 'CheckedIn', 'CheckedOut', 'SettlementPending', 'Completed', 'Disputed'].includes(status),
    actions: { ...base.actions, can_cancel: false },
    cancellation: null,
    ...extra,
  };
}

test('every lifecycle status has a badge and an explanation for guest and host', () => {
  for (const status of LIFECYCLE_STATUSES) {
    for (const viewer of ['guest', 'host'] as const) {
      const lc = escrow(status, 'Unpaid');
      assert.ok(statusBadge(lc, viewer).label.length > 0, `${status} ${viewer}`);
      assert.ok(statusExplanation(lc, viewer).length > 0, `${status} ${viewer}`);
    }
  }
});

test('awaiting payment and payment in flight are never presented as confirmed', () => {
  for (const p of ['Unpaid', 'AuthorisationPending', 'PaymentFailed'] as const) {
    for (const viewer of ['guest', 'host'] as const) {
      const label = statusBadge(escrow('AwaitingPayment', p), viewer).label;
      assert.doesNotMatch(label, /confirm/i, `${p} ${viewer}: ${label}`);
    }
  }
  assert.match(statusBadge(escrow('AwaitingPayment', 'Unpaid'), 'guest').label, /payment required/i);
  assert.match(statusBadge(escrow('AwaitingPayment', 'AuthorisationPending'), 'guest').label, /processing/i);
  assert.match(statusBadge(escrow('Confirmed', 'FundsLocked'), 'guest').label, /confirmed/i);
});

test('refunds are only claimed once the escrow outcome is recorded', () => {
  const pending = escrow('CancellationPending', 'FundsLocked', { cancelled_by: 'Guest', awaiting_executor: true });
  assert.doesNotMatch(statusBadge(pending, 'guest').label, /refunded/i);
  assert.doesNotMatch(transitionMessage('Confirmed', pending, 'guest', 'Loft', 'x') ?? '', /refunded/i);
  assert.match(statusExplanation(pending, 'guest'), /nothing has been refunded yet/i);
  assert.equal(paymentLabel(pending), 'Locked · refund pending');

  const unpaid = escrow('Cancelled', 'Unpaid');
  assert.doesNotMatch(transitionMessage('AwaitingPayment', unpaid, 'guest', 'Loft', 'x') ?? '', /refund/i);

  const refunded = escrow('Cancelled', 'Refunded');
  assert.match(transitionMessage('CancellationPending', refunded, 'guest', 'Loft', 'x') ?? '', /refunded/i);
  assert.match(statusBadge(escrow('Cancelled', 'PartiallyRefunded'), 'guest').label, /partly refunded/i);
});

test('trip groups keep anything with money in motion out of Past and Cancelled', () => {
  const cases: [BookingLifecycle, string][] = [
    [escrow('Requested', null), 'Requests'],
    [escrow('AwaitingPayment', 'Unpaid'), 'Upcoming'],
    [escrow('Confirmed', 'FundsLocked'), 'Upcoming'],
    [escrow('SettlementPending', 'SettlementPending'), 'Upcoming'],
    [escrow('CancellationPending', 'FundsLocked'), 'Upcoming'],
    [escrow('Disputed', 'Disputed'), 'Upcoming'],
    [escrow('Expired', 'Refunded', { awaiting_executor: true }), 'Upcoming'],
    [escrow('Expired', 'Unpaid'), 'Cancelled'],
    [escrow('Cancelled', 'Refunded'), 'Cancelled'],
    [escrow('Cancelled', 'PartiallyRefunded', { stay_completed: true }), 'Past'],
    [escrow('Completed', 'Settled'), 'Past'],
    [escrow('Declined', null), 'Cancelled'],
    [escrow('Withdrawn', null), 'Cancelled'],
  ];
  for (const [lc, group] of cases) {
    assert.equal(tripGroup(lc), group, `${lc.status}/${lc.payment_status}`);
  }
  assert.equal(hostGroup(escrow('CancellationPending', 'FundsLocked')), 'Active');
  assert.equal(hostGroup(escrow('Expired', 'Unpaid')), 'Closed');
});

test('a view without a lifecycle is shown as synchronising, with nothing to act on', () => {
  const lc = lifecycleOf(booking('Accepted'));
  assert.equal(lc.status, 'Synchronising');
  assert.ok(Object.values(lc.actions).every((a) => !a));
  assert.equal(lifecycleOf(booking(null)).status, 'Requested');
  assert.equal(lifecycleOf(booking('Declined')).status, 'Declined');
});

test('mock non-escrow lifecycle matches the coordinator rules', () => {
  const req = mockNonEscrowLifecycle(booking(null), GUEST, HOST, false, NOW);
  assert.equal(req.status, 'Requested');
  assert.ok(req.actions.can_withdraw && !req.actions.can_respond && !req.holds_dates);
  assert.ok(mockNonEscrowLifecycle(booking(null), HOST, HOST, false, NOW).actions.can_respond);

  const accepted = mockNonEscrowLifecycle(booking('Accepted'), GUEST, HOST, false, NOW);
  assert.equal(accepted.status, 'AcceptedNoEscrow');
  assert.ok(accepted.holds_dates && accepted.stay_confirmed && accepted.actions.can_cancel);
  assert.ok(!accepted.actions.can_escrow_cancel, 'one cancellation route');
  assert.equal(accepted.cancellation?.money_moves, false);
  assert.equal(accepted.review.reason, 'You can only leave a review after your stay has checked out.');

  const past = mockNonEscrowLifecycle(booking('Accepted', -5), GUEST, HOST, false, NOW);
  assert.equal(past.status, 'Completed');
  assert.ok(past.actions.can_review && !past.actions.can_cancel);
  const reviewed = mockNonEscrowLifecycle(booking('Accepted', -5), GUEST, HOST, true, NOW);
  assert.ok(!reviewed.actions.can_review && reviewed.review.already_reviewed);
  assert.ok(!mockNonEscrowLifecycle(booking('Accepted', -5), HOST, HOST, false, NOW).actions.can_review);

  const cancelled = mockNonEscrowLifecycle(booking('Cancelled', -5), GUEST, HOST, false, NOW);
  assert.equal(cancelled.status, 'Cancelled');
  assert.ok(!cancelled.holds_dates && !cancelled.actions.can_review);
  assert.match(cancelled.review.reason ?? '', /cancelled before a stay/);
  assert.equal(mockNonEscrowLifecycle(booking('Declined'), GUEST, HOST, false, NOW).review.reason, 'Only accepted bookings can be reviewed');
});

test('executor delay: one plain notice, never a claim that money moved', () => {
  assert.equal(executorDelayMessage(escrow('SettlementPending', 'SettlementPending', { awaiting_executor: true }), 'guest', 'Cottage', '1–4 Jan'), null);
  const settle = escrowDelay('SettlementPending', 'SettlementPending');
  assert.equal(
    executorDelayMessage(settle, 'guest', 'Cottage', '1–4 Jan'),
    'Your payment for Cottage (1–4 Jan) is locked. Settlement is waiting for the escrow service to reconnect.',
  );
  const cancel = executorDelayMessage(escrowDelay('CancellationPending', 'FundsLocked'), 'guest', 'Cottage', '1–4 Jan')!;
  assert.match(cancel, /nothing has been refunded yet/);
  for (const [status, pay] of [['AwaitingPayment', 'AuthorisationPending'], ['Disputed', 'Disputed'], ['SettlementPending', 'SettlementPending']] as const) {
    for (const viewer of ['guest', 'host'] as const) {
      const m = executorDelayMessage(escrowDelay(status, pay), viewer, 'Cottage', '1–4 Jan')!;
      assert.doesNotMatch(m, /refunded in full|has been paid|settled\b|released/i, m);
    }
  }
  assert.match(statusExplanation(settle, 'guest'), /temporarily unavailable; we will check again automatically/);
  assert.match(statusExplanation(settle, 'guest'), /original executor/);
});

function escrowDelay(status: LifecycleStatus, payment: PaymentStatus): BookingLifecycle {
  return escrow(status, payment, { awaiting_executor: true, executor_delayed: true });
}

// ── Contract with the coordinator (lifecycle.rs) ──────────────────────────────────────────────
// The coordinator serialises these types with serde's default naming, so the TypeScript mirror
// must use exactly the same variant and field names. These tests read the Rust source.


const LIFECYCLE_RS = readFileSync(
  new URL('../../../dnas/rentals/zomes/coordinator/rentals/src/lifecycle.rs', import.meta.url),
  'utf8',
);

/** The body of `pub enum|struct <name> { ... }`: its variant or field names, doc comments skipped. */
function rustItemNames(kind: 'enum' | 'struct', name: string): string[] {
  const start = LIFECYCLE_RS.indexOf(`pub ${kind} ${name} {`);
  assert.ok(start >= 0, `pub ${kind} ${name} not found in lifecycle.rs`);
  const body = LIFECYCLE_RS.slice(LIFECYCLE_RS.indexOf('{', start) + 1, LIFECYCLE_RS.indexOf('\n}', start));
  return body
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('//') && !l.startsWith('#'))
    .map((l) => (kind === 'struct' ? l.replace(/^pub\s+/, '').replace(/:.*$/, '') : l.replace(/[,{(].*$/, '')).trim())
    .filter(Boolean);
}

test('LifecycleStatus mirrors the coordinator enum exactly, in order', () => {
  assert.deepEqual([...LIFECYCLE_STATUSES], rustItemNames('enum', 'LifecycleStatus'));
});

test('the lifecycle object has exactly the fields the coordinator serialises', () => {
  const lc = mockNonEscrowLifecycle(booking('Accepted'), GUEST, HOST, false, NOW);
  const sorted = (xs: string[]) => [...xs].sort();
  assert.deepEqual(sorted(Object.keys(lc)), sorted(rustItemNames('struct', 'BookingLifecycle')));
  assert.deepEqual(sorted(Object.keys(lc.actions)), sorted(rustItemNames('struct', 'LifecycleActions')));
  assert.deepEqual(sorted(Object.keys(lc.deadlines)), sorted(rustItemNames('struct', 'LifecycleDeadlines')));
  assert.deepEqual(sorted(Object.keys(lc.review)), sorted(rustItemNames('struct', 'ReviewEligibility')));
});

test('marketplace separates active, pending and historical bookings', () => {
  const confirmed = escrow('Confirmed','FundsLocked');
  assert.equal(staySection(confirmed, NOW),'Upcoming');
  assert.equal(staySection(confirmed, confirmed.deadlines.check_in),'Active');
  assert.equal(staySection(escrow('CheckedIn','FundsLocked'), NOW),'Active');
  assert.equal(staySection(escrow('PaymentReconciling','AuthorisationPending'), NOW),'Upcoming');
  assert.equal(staySection(escrow('InspectionPending','DepositHeld'), NOW),'Active');
  assert.equal(staySection(escrow('DepositClaimed','DepositHeld'), NOW),'Active');
  assert.equal(staySection(escrow('DepositDisputed','DepositHeld'), NOW),'Active');
  assert.equal(staySection(escrow('Completed','Settled'), NOW),'Past');
  assert.equal(staySection(escrow('Requested',null), NOW),'Requests');
  assert.equal(staySection(escrow('Expired',null), NOW),'Cancelled');
  const request = booking(null);
  const cancelled = {...booking('Cancelled'),request_hash:'cancel'};
  assert.deepEqual(hostAttention([request,cancelled],new Set(['cancel',request.request_hash,'stale'])),[request,cancelled]);
  assert.deepEqual(hostAttention([request,cancelled],new Set()),[request]);
});
