/**
 * Payout reconciliation (docs/FINANCIAL_RECONCILIATION.md): what a verified escrow run owes a
 * receiver, and whether the receiver has collected it. Hand-written fixtures, NO network.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BookingPaymentView } from '../../lib/escrow.ts';
import { classifyPayouts, collectedRaves, receiptRave, verifyTransactions } from '../../lib/recovery.ts';
import type { UnytClient, UnytTransaction } from '../../lib/transactor.ts';

const fake = (prefix: string, n: number) => prefix + String(n).padStart(48, 'A');
const HOST = fake('uhCAk', 1);
const GUEST = fake('uhCAk', 2);
const OPS = fake('uhCAk', 3);
const AGREEMENT = fake('uhCkk', 20);
const raw = (s: string) => s as unknown as Uint8Array;
const DAY = 86_400_000_000;
const CHECK_IN = Date.UTC(2027, 0, 10) * 1000;

const VIEW = {
  request_hash: raw(fake('uhCkk', 4)),
  guest: raw(GUEST),
  host: raw(HOST),
  check_in: CHECK_IN,
  check_out: CHECK_IN + 2 * DAY,
  terms_hash: raw(fake('uhCkk', 5)),
  terms: {
    request_hash: raw(fake('uhCkk', 4)),
    accepted_response_hash: raw(fake('uhCkk', 6)),
    escrow_service_hash: raw(fake('uhCkk', 7)),
    executor: raw(OPS),
    fee_receiver: raw(OPS),
    currency: 'HHT-EUR',
    unit_index: 1,
    accommodation: '120',
    deposit: '60',
    service_fee: '5',
    total: '185',
    policy: 'flexible_v1',
    late_cancel_host_amount: '60',
    payment_deadline: CHECK_IN - 5 * DAY,
    cancel_deadline: CHECK_IN - DAY,
    host_settle_after: CHECK_IN + 3 * DAY,
  },
  events: [],
  state: { booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'settled', unyt_agreement: AGREEMENT },
} as unknown as BookingPaymentView;

function rave(n: number, outcome: string, pays: [string, string][], locked?: string): UnytTransaction {
  const sum = (who: string) => pays.filter(([w]) => w === who).reduce((s, [, a]) => s + Number(a), 0);
  return {
    id: fake('uhCkk', 100 + n),
    creator: OPS,
    timestamp: 1_000_000 + n,
    details: {
      RAVE: {
        smart_agreement: AGREEMENT,
        required_inputs: { consumed_inputs: locked ? { guest_spender_allocations: [{ data: { amount: { '1': locked } } }] } : {} },
        output: {
          unyt_allocation: pays.map(([receiver, amount]) => ({ receiver, amounts: { '1': amount }, sources: [] })),
          locked: locked ? { '1': locked } : null,
          computed_values: { outcome, phase: locked ? 'locked' : 'closed', paid_host: String(sum(HOST)), paid_guest: String(sum(GUEST)), paid_fee: String(sum(OPS)), locked: locked ?? '0' },
        },
      },
    },
  };
}

const LOCK = rave(1, 'locked', [], '185');
const SETTLE = rave(2, 'settled', [[HOST, '120'], [GUEST, '60'], [OPS, '5']]);
const HISTORY = verifyTransactions(VIEW, [LOCK, SETTLE]);
const receipt = (r: UnytTransaction, ts = 2_000_000) => ({ id: fake('uhCkk', 300), tx_type: 'Receipt', timestamp: ts, details: { Receipt: { source: { ExecutionInstance: r.id } } } });

test('the settlement owes the guest its deposit: not visible, then awaiting receipt, then collected', () => {
  assert.deepEqual(HISTORY.map(h => h.problems), [[], []]);
  const none = new Set<string>();
  const hidden = classifyPayouts(HISTORY, GUEST, 1, none, none);
  assert.deepEqual(hidden.claims.map(c => [c.outcome, c.amount, c.state]), [['settled', '60', 'not_yet_visible']]);
  assert.equal(hidden.outstanding, '60');
  assert.equal(hidden.reconciled, false, 'a payout not visible yet is owed, never "nothing to collect"');

  const visible = classifyPayouts(HISTORY, GUEST, 1, new Set([SETTLE.id]), none);
  assert.deepEqual(visible.claims.map(c => c.state), ['awaiting_receipt']);
  assert.equal(visible.outstanding, '60');

  const done = classifyPayouts(HISTORY, GUEST, 1, none, new Set([SETTLE.id]));
  assert.deepEqual(done.claims.map(c => c.state), ['collected']);
  assert.equal(done.outstanding, '0');
  assert.equal(done.reconciled, true);
});

test('each receiver is owed its own allocation; the lock owes nobody', () => {
  const none = new Set<string>();
  assert.equal(classifyPayouts(HISTORY, HOST, 1, none, none).outstanding, '120');
  assert.equal(classifyPayouts(HISTORY, OPS, 1, none, none).outstanding, '5');
  assert.deepEqual(classifyPayouts([HISTORY[0]], GUEST, 1, none, none), { claims: [], outstanding: '0', reconciled: true, receipts_complete: true });
  // Another unit is a different ledger: nothing owed in GBP by an EUR agreement.
  assert.equal(classifyPayouts(HISTORY, GUEST, 0, none, none).outstanding, '0');
});

test('an unverified RAVE is not a claim', () => {
  const forged = verifyTransactions(VIEW, [LOCK, { ...SETTLE, creator: HOST }]);
  assert.ok(forged[1].problems.length > 0);
  assert.equal(classifyPayouts(forged, GUEST, 1, new Set(), new Set()).claims.length, 0);
});

test('receipts are recognised only as Receipt items naming an ExecutionInstance', () => {
  assert.equal(receiptRave(receipt(SETTLE)), SETTLE.id);
  assert.equal(receiptRave({ tx_type: 'Accept', details: { Receipt: { source: { ExecutionInstance: SETTLE.id } } } }), null);
  assert.equal(receiptRave({ tx_type: 'Receipt', details: { Receipt: { source: { Accept: SETTLE.id } } } }), null);
  assert.equal(receiptRave(null), null);
});

test('the receipt scan pages back through the history and stops at the oldest run, the chain start or its bound', async () => {
  const pages = [
    { items: [{ id: 'x', tx_type: 'RAVE', timestamp: 3_000_000 }, receipt(SETTLE, 2_500_000)], low_boundary: 40, end_of_chain: false },
    { items: [{ id: 'y', tx_type: 'Parked', timestamp: 999_000 }], low_boundary: 20, end_of_chain: false },
    { items: [], low_boundary: 0, end_of_chain: true },
  ];
  const asked: (number | null)[] = [];
  const unyt = {
    getHistory: async (_per: number, high: number | null) => {
      asked.push(high);
      return pages[asked.length - 1];
    },
  } as unknown as UnytClient;
  const r = await collectedRaves({ unyt }, { sinceMicros: 1_000_000 });
  assert.deepEqual([...r.raves], [SETTLE.id]);
  assert.equal(r.complete, true);
  assert.deepEqual(asked, [null, 40], 'stopped at the first item older than the oldest run');

  asked.length = 0;
  const bounded = await collectedRaves({ unyt }, { maxPages: 1 });
  assert.equal(bounded.complete, false, 'a scan cut short says so');
});
