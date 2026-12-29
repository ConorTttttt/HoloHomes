/**
 * Booking agreements v2, pure parts: the rules in lib/agreementsV2.ts against the shared vectors
 * (which the Rust coordinator's `agreement_vectors` test also reads), and the v2 branches of
 * lib/escrow.ts (terms → agreement, RAVE verification, guest share). No network.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  deriveDeadlinesV2,
  ESCROW_POLICIES,
  fmt,
  lateHostGross,
  payoutV2,
  paymentWindow,
  toMicros,
  type TermsAmountsV2,
} from '../../lib/agreementsV2.ts';
import {
  buildEscrowAgreement,
  escrowTemplateTitle,
  escrowTerms,
  guestShareOfLock,
  readEscrowExecution,
  verifyEscrowAgreement,
  verifyExecution,
  type BookingPaymentView,
  type EscrowOutcome,
} from '../../lib/escrow.ts';
import type { UnytTransaction } from '../../lib/transactor.ts';

const VECTORS = JSON.parse(readFileSync(new URL('../fixtures/agreements-v2-vectors.json', import.meta.url), 'utf8'));

test('payment windows follow the tiers at every boundary (shared vectors)', () => {
  for (const v of VECTORS.payment_windows) assert.equal(paymentWindow(v.lead_micros), v.window_micros, `lead ${v.lead_micros}`);
  // The brief's tiers, stated directly.
  const H = 3_600_000_000;
  assert.equal(paymentWindow(8 * 24 * H), 24 * H);
  assert.equal(paymentWindow(5 * 24 * H), 12 * H);
  assert.equal(paymentWindow(48 * H), 4 * H);
  assert.equal(paymentWindow(12 * H), H);
  assert.equal(paymentWindow(3 * H), H / 2);
  assert.equal(paymentWindow(H / 2), H / 6, 'under an hour: pay now, within 10 minutes');
  assert.equal(paymentWindow(H / 4), null, 'under 20 minutes: refused');
});

test('deadlines match the shared vectors and never produce an expired agreement', () => {
  for (const v of VECTORS.deadlines) {
    const d = deriveDeadlinesV2(ESCROW_POLICIES[v.policy], v.check_in_at, v.check_out_at, v.accepted_at);
    assert.deepEqual(d, v.deadlines, JSON.stringify(v));
    if (d) {
      assert.ok(d.payment_deadline > v.accepted_at, 'deadline after acceptance');
      assert.ok(d.lock_deadline <= v.check_in_at, 'locked before arrival');
    }
  }
});

test('the next-day defect: accepting at 10:00 for a 15:00 arrival tomorrow leaves a usable window', () => {
  const checkInAt = Date.UTC(2026, 11, 22, 15) * 1000;
  const acceptedAt = Date.UTC(2026, 11, 21, 10) * 1000;
  const d = deriveDeadlinesV2(ESCROW_POLICIES.flexible_v1, checkInAt, checkInAt + 3 * 86_400_000_000, acceptedAt)!;
  // 29 h lead → 4 h window. v1 gave min(accepted + 48 h, check-in day 00:00 UTC) = 14 h, but a
  // booking accepted after midnight UTC of the arrival day had already expired.
  assert.equal(d.payment_deadline - acceptedAt, 4 * 3_600_000_000);
  const lateNight = Date.UTC(2026, 11, 22, 0, 30) * 1000;
  const d2 = deriveDeadlinesV2(ESCROW_POLICIES.flexible_v1, checkInAt, checkInAt + 1, lateNight)!;
  assert.ok(d2.payment_deadline > lateNight, 'accepted after midnight UTC of the arrival day: still payable');
});

test('late shares are the policy share of the discounted nights, rounded down (shared vectors)', () => {
  for (const v of VECTORS.late_shares) {
    assert.equal(fmt(lateHostGross(toMicros(v.discounted_nights), ESCROW_POLICIES[v.policy])), v.late_host_gross);
  }
});

test('every v2 payout conserves the guest total, in every currency (shared vectors)', () => {
  const currencies = new Set<string>();
  for (const v of VECTORS.payouts) {
    currencies.add(v.currency);
    // What is locked when the run starts: the deposit alone once the stay has settled.
    const carried = v.outcome.startsWith('deposit_') ? toMicros(v.deposit) : toMicros(v.accommodation) + toMicros(v.deposit);
    const sum = toMicros(v.host) + toMicros(v.fee) + toMicros(v.guest) + toMicros(v.locked);
    assert.equal(sum, carried, `${v.currency} ${v.outcome}: ${sum} != ${carried}`);
    assert.ok(toMicros(v.fee) <= toMicros(v.service_fee), 'never more than one fee');
    if (['host_cancelled_full_refund', 'guest_cancelled_full_refund', 'deposit_released'].includes(v.outcome)) assert.equal(v.fee, '0');
  }
  assert.deepEqual([...currencies].sort(), ['HHT-EUR', 'HHT-GBP', 'HHT-USD']);
});

test('payoutV2 bounds awards and claims', () => {
  const t: TermsAmountsV2 = { accommodation: 150_000_000n, deposit: 50_000_000n, service_fee: 5_000_000n, late_host_gross: 75_000_000n };
  assert.throws(() => payoutV2(t, 'dispute_resolved', 200_000_001n));
  assert.throws(() => payoutV2(t, 'deposit_claim_settled', 50_000_001n));
  assert.deepEqual(payoutV2(t, 'dispute_resolved', 3_000_000n), { outcome: 'dispute_resolved', host: 0n, fee: 3_000_000n, guest: 197_000_000n, locked: 0n });
});

// ── escrow.ts, v2 branches ───────────────────────────────────────────────────────────────────

const fake = (prefix: string, n: number) => prefix + String(n).padStart(48, 'A');
const HOST = fake('uhCAk', 1);
const GUEST = fake('uhCAk', 2);
const EXEC = fake('uhCAk', 3);
const FEE = fake('uhCAk', 5);
const TEMPLATE_V2 = fake('uhCkk', 19);
const raw = (s: string) => s as unknown as Uint8Array;
const H = 3_600_000_000;
const CHECK_IN_AT = Date.UTC(2027, 0, 15, 15) * 1000;
const CHECK_OUT_AT = Date.UTC(2027, 0, 18, 11) * 1000;

function v2View(deposit = '50'): BookingPaymentView {
  const d = deriveDeadlinesV2(ESCROW_POLICIES.flexible_v1, CHECK_IN_AT, CHECK_OUT_AT, CHECK_IN_AT - 7 * 24 * H - 1)!;
  return {
    request_hash: raw(fake('uhCkk', 4)),
    guest: raw(GUEST),
    host: raw(HOST),
    check_in: Date.UTC(2027, 0, 15) * 1000,
    check_out: Date.UTC(2027, 0, 18) * 1000,
    terms_hash: raw(fake('uhCkk', 5)),
    terms: {
      request_hash: raw(fake('uhCkk', 4)),
      accepted_response_hash: raw(fake('uhCkk', 6)),
      escrow_service_hash: raw(fake('uhCkk', 7)),
      executor: raw(EXEC),
      fee_receiver: raw(FEE),
      currency: 'HHT-USD',
      unit_index: 2,
      accommodation: '150',
      deposit,
      service_fee: '5',
      total: fmt(150_000_000n + toMicros(deposit)),
      policy: 'flexible_v1',
      late_cancel_host_amount: '60',
      payment_deadline: d.payment_deadline,
      cancel_deadline: d.cancel_deadline,
      host_settle_after: d.host_settle_after,
      v2: {
        policy_revision: raw(fake('uhCkk', 8)),
        reconfirmation: null,
        check_in_at: CHECK_IN_AT,
        check_out_at: CHECK_OUT_AT,
        lock_deadline: d.lock_deadline,
        inspection_ends: d.inspection_ends,
        claim_response_until: d.claim_response_until,
        host_payout: '145',
      },
    },
    events: [],
    state: {
      booking_status: 'AwaitingPayment', payment_status: 'Unpaid', last_outcome: null, unyt_agreement: null,
      guest_checked_in: false, host_checked_in: false, guest_checked_out: false, host_checked_out: false, releases_dates: false,
    },
  };
}

test('v2 terms build a v2 agreement whose Fixed terms the v2 template reads', () => {
  const view = v2View();
  const t = escrowTerms(view);
  assert.equal(t.terms_version, '2');
  assert.equal(t.total, '200', 'the guest pays accommodation + deposit; the fee is the host’s');
  assert.equal(t.host_payout, '145');
  assert.equal(t.late_cancel_host_amount, '60', 'the signed late share, used as signed');
  assert.equal(t.check_in_at, '2027-01-15T15:00:00');
  assert.equal(t.inspection_ends, '2027-01-19T11:00:00');
  assert.equal(t.claim_response_until, '2027-01-22T11:00:00');
  // Every field the v2 template requires is present.
  const sig = JSON.parse(readFileSync(new URL('../../templates/holohomes_booking_escrow_v2/runtime_input_signature.json', import.meta.url), 'utf8'));
  for (const k of sig.properties.inputs.properties.terms.required) assert.ok(k in t, `missing ${k}`);
  const sa = buildEscrowAgreement(view, TEMPLATE_V2);
  assert.deepEqual(verifyEscrowAgreement(view, { ...sa, id: 'x' } as never, TEMPLATE_V2), []);
  assert.equal(escrowTemplateTitle(2), 'holohomes_booking_escrow_v2');
  assert.equal(escrowTemplateTitle(undefined), 'holohomes_booking_escrow');
});

function rave(outcome: EscrowOutcome, alloc: [string, string][], locked?: string, carryover: Record<string, unknown> = {}, termsVersion = '2'): UnytTransaction {
  const sum = (who: string) => fmt(alloc.filter(a => a[0] === who).reduce((s, a) => s + toMicros(a[1]), 0n));
  return {
    id: fake('uhCkk', 11),
    timestamp: 1,
    details: {
      RAVE: {
        output: {
          unyt_allocation: alloc.map(([receiver, amount]) => ({ receiver, amounts: { '2': amount }, sources: [] })),
          locked: locked ? { '2': locked } : null,
          carryover,
          computed_values: { outcome, phase: 'x', terms_version: termsVersion, paid_host: sum(HOST), paid_fee: sum(FEE), paid_guest: sum(GUEST), locked: locked ?? '0' },
        },
      },
    },
  };
}
const check = (view: BookingPaymentView, tx: UnytTransaction) => verifyExecution(view, readEscrowExecution(tx)!);

test('verifyExecution (v2) accepts what the v2 template pays and names every deviation', () => {
  const view = v2View();
  assert.deepEqual(check(view, rave('locked', [], '200')), []);
  assert.deepEqual(check(view, rave('accommodation_settled', [[HOST, '145'], [FEE, '5']], '50')), []);
  assert.match(check(view, rave('accommodation_settled', [[HOST, '150'], [FEE, '5']], '45')).join(), /should pay the host 145/);
  assert.match(check(view, rave('accommodation_settled', [[HOST, '145'], [FEE, '5']])).join(), /should leave 50 locked/);
  assert.deepEqual(check(view, rave('deposit_released', [[GUEST, '50']])), []);
  assert.match(check(view, rave('deposit_released', [[HOST, '50']])).join(), /should pay the host 0/);
  assert.deepEqual(check(view, rave('guest_cancelled_late', [[HOST, '55'], [FEE, '5'], [GUEST, '140']])), []);
  assert.deepEqual(check(view, rave('deposit_claimed', [], '50', { claim: '30' })), []);
  assert.deepEqual(check(view, rave('deposit_claim_settled', [[HOST, '30'], [GUEST, '20']], undefined, { claim: '30' })), []);
  assert.match(check(view, rave('deposit_claim_settled', [[HOST, '40'], [GUEST, '10']], undefined, { claim: '30' })).join(), /pays the host the claim 30/);
  assert.match(check(view, rave('deposit_dispute_resolved', [[HOST, '31'], [GUEST, '19']], undefined, { claim: '30' })).join(), /exceeds the claim/);
  assert.deepEqual(check(view, rave('dispute_resolved', [[HOST, '95'], [FEE, '5'], [GUEST, '100']])), []);
  assert.deepEqual(check(view, rave('dispute_resolved', [[FEE, '3'], [GUEST, '197']])), [], 'an award below the fee is all fee');
  assert.match(check(view, rave('dispute_resolved', [[HOST, '200'], [FEE, '5']])).join(), /exceeds accommodation \+ deposit/);
  assert.match(check(view, rave('held', [[HOST, '1']], '200')).join(), /held run/);
  assert.match(check(view, rave('locked', [], '200', {}, '1')).join(), /not produced by the v2 escrow template/);
  assert.match(check(v2View('0'), rave('accommodation_settled', [[HOST, '145'], [FEE, '5']])).join(), /does not match a deposit of 0/);
  assert.deepEqual(check(v2View('0'), rave('settled', [[HOST, '145'], [FEE, '5']])), []);
});

test('guestShareOfLock (v2) agrees with payoutV2 and conserves the lock', () => {
  const view = v2View();
  const t = view.terms;
  assert.equal(guestShareOfLock(t, 'guest_cancelled_late', '55'), '140');
  assert.equal(guestShareOfLock(t, 'accommodation_settled', '145'), '0');
  assert.equal(guestShareOfLock(t, 'deposit_released', '0'), '50');
  assert.equal(guestShareOfLock(t, 'deposit_claim_settled', '30'), '20');
  assert.equal(guestShareOfLock(t, 'dispute_resolved', '95', undefined, '5'), '100');
  assert.equal(guestShareOfLock(t, 'dispute_resolved', '0', undefined, '3'), '197');
  assert.equal(guestShareOfLock(t, 'locked', '0'), '-200');
});
