/**
 * The v2 frontend contract: every fixture has the contract's shape (checked by `tsc` through the
 * typed constants below) and the money invariants the escrow guarantees (checked here).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  ERROR_CODES, TRANSITIONS, errorCodeOf, fromMicros, toMicros,
  type BookingProjectionV2, type LifecycleStatusV2, type QuoteV2,
} from './bookingAgreementsV2';

const dir = new URL('./fixtures/', import.meta.url);
const read = <T,>(name: string): T => JSON.parse(readFileSync(new URL(name, dir), 'utf8')) as T;

const projections: [string, BookingProjectionV2][] = readdirSync(dir)
  .filter(f => f.startsWith('projections.'))
  .flatMap(f => Object.entries(read<Record<string, BookingProjectionV2>>(f)).map(([k, v]) => [`${f}:${k}`, v] as [string, BookingProjectionV2]));
const quotes: [string, QuoteV2][] = readdirSync(dir).filter(f => f.startsWith('quote.')).map(f => [f, read<QuoteV2>(f)]);

const ALL_STATUSES: LifecycleStatusV2[] = [
  'Requested', 'Withdrawn', 'Declined', 'AcceptedNoEscrow', 'Synchronising', 'AwaitingPayment', 'PaymentReconciling', 'Confirmed',
  'CheckedIn', 'CheckedOut', 'SettlementPending', 'InspectionPending', 'DepositClaimed', 'DepositDisputed', 'Completed',
  'CancellationPending', 'Cancelled', 'Expired', 'Disputed',
];

test('fixtures cover three currencies and every key status', () => {
  assert.ok(projections.length >= 3 * 16);
  const currencies = new Set(projections.map(([, p]) => p.money?.currency));
  assert.deepEqual([...currencies].sort(), ['HHT-EUR', 'HHT-GBP', 'HHT-USD']);
  for (const [, p] of projections) assert.ok(ALL_STATUSES.includes(p.status), p.status);
});

test('v2 money: guest pays accommodation + deposit; host receives accommodation − fee', () => {
  for (const [name, p] of [...projections, ...quotes.map(([n, q]) => [n, { money: q.money }] as const)]) {
    const m = p.money!;
    assert.equal(m.fee_payer, 'Host', name);
    assert.equal(toMicros(m.guest_total), toMicros(m.accommodation) + toMicros(m.security_deposit), name);
    assert.equal(toMicros(m.host_payout), toMicros(m.accommodation) - toMicros(m.service_fee), name);
    const discounted = toMicros(m.accommodation_subtotal) - toMicros(m.automatic_discount) - (m.offer ? toMicros(m.offer.amount) : 0n);
    assert.equal(toMicros(m.accommodation), discounted + toMicros(m.cleaning_fee), name);
    assert.equal(m.network_fee, '0', name);
  }
});

test('cancellation quotes conserve the held amount exactly', () => {
  for (const [name, p] of projections) {
    const c = p.cancellation;
    if (!c) continue;
    const held = toMicros(c.held!);
    assert.equal(toMicros(c.guest_refund) + toMicros(c.host_compensation) + toMicros(c.fee_amount), held, name);
    assert.equal(toMicros(c.non_refundable), held - toMicros(c.guest_refund), name);
    assert.ok(toMicros(c.deposit_refund) === toMicros(p.money!.security_deposit), `${name}: deposit always refunded on cancel`);
  }
});

test('deadlines are ordered and the payment deadline is never already passed at acceptance', () => {
  for (const [name, p] of projections) {
    const d = p.deadlines;
    if (d.payment_deadline === null) continue;
    assert.ok(d.lock_deadline! > d.payment_deadline, name);
    assert.ok(d.lock_deadline! <= d.check_in_at!, name);
    assert.ok(d.check_in_at! < d.check_out_at!, name);
    assert.ok(d.inspection_ends! > d.check_out_at!, name);
  }
});

test('at most one cancellation route, and money actions match the status', () => {
  for (const [name, p] of projections) {
    const a = p.actions;
    assert.ok(!(a.can_cancel && a.can_escrow_cancel), name);
    if (a.can_pay) assert.ok(p.status === 'AwaitingPayment' && p.payment_window_open, name);
    if (a.can_claim_deposit || a.can_release_deposit) assert.equal(p.status, 'InspectionPending', name);
    if (a.can_accept_claim || a.can_dispute_claim) assert.equal(p.status, 'DepositClaimed', name);
  }
});

test('the transition table only names known statuses', () => {
  for (const t of TRANSITIONS) {
    assert.ok(ALL_STATUSES.includes(t.from) && ALL_STATUSES.includes(t.to), `${t.from} → ${t.to}`);
  }
});

test('error codes round-trip from zome error text', () => {
  assert.equal(errorCodeOf(new Error(`Guest error: [TOO_CLOSE_TO_ARRIVAL] ${ERROR_CODES.TOO_CLOSE_TO_ARRIVAL}`)), 'TOO_CLOSE_TO_ARRIVAL');
  assert.equal(errorCodeOf('nothing here'), null);
  assert.equal(fromMicros(toMicros('121.485')), '121.485');
});
