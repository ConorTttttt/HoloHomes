/**
 * Financial conservation across representative settlement scenarios, in every HHT currency.
 *
 * The scenarios live in test/fixtures/financial-scenarios.json, which the rentals coordinator's
 * Rust tests read too: the quote and cancellation estimate the coordinator computes, the outcomes
 * the escrow script pays, and the accounting the clients and wallet read are pinned to the same
 * numbers. No network: the live suites (01, 02, 05, 07, 09) run the same rules on real Unyt.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { escrowCurrencyFor, FEE_OUTCOMES, guestShareOfLock, type BookingPaymentView, type EscrowOutcome } from '../../lib/escrow.ts';
import { HHT_UNITS, hhtUnitFor } from '../../lib/network.ts';
import { accountEscrow, verifyTransactions } from '../../lib/recovery.ts';
import { addAmounts, amountEq, fromMicros, subAmounts, toMicros, type UnytTransaction } from '../../lib/transactor.ts';

type Split = { host: string; guest: string; fee: string };
type Scenario = {
  name: string;
  listing_currency: string;
  currency: string;
  unit_index: number;
  nightly: string;
  nights: number;
  deposit_nights: number;
  service_fee: string;
  policy: string;
  quote: { accommodation: string; deposit: string; service_fee: string; total: string; late_cancel_host_amount: string };
  dispute_award: string;
  outcomes: Record<'settled' | 'host_cancelled_full_refund' | 'guest_cancelled_full_refund' | 'guest_cancelled_late' | 'dispute_resolved', Split>;
};
const FIXTURE = JSON.parse(readFileSync(new URL('../fixtures/financial-scenarios.json', import.meta.url), 'utf8')) as {
  amount_vectors: [string, string][];
  scenarios: Scenario[];
};

const fake = (prefix: string, n: number) => prefix + String(n).padStart(48, 'A');
const HOST = fake('uhCAk', 1);
const GUEST = fake('uhCAk', 2);
const EXECUTOR = fake('uhCAk', 3);
const FEE = fake('uhCAk', 4);
const AGREEMENT = fake('uhCkk', 20);
const raw = (s: string) => s as unknown as Uint8Array;
const DAY = 86_400_000_000;
const CHECK_IN = Date.UTC(2027, 5, 10) * 1000;

function view(s: Scenario): BookingPaymentView {
  return {
    request_hash: raw(fake('uhCkk', 4)),
    guest: raw(GUEST),
    host: raw(HOST),
    check_in: CHECK_IN,
    check_out: CHECK_IN + s.nights * DAY,
    terms_hash: raw(fake('uhCkk', 5)),
    terms: {
      request_hash: raw(fake('uhCkk', 4)),
      accepted_response_hash: raw(fake('uhCkk', 6)),
      escrow_service_hash: raw(fake('uhCkk', 7)),
      executor: raw(EXECUTOR),
      fee_receiver: raw(FEE),
      currency: s.currency,
      unit_index: s.unit_index,
      ...s.quote,
      policy: s.policy,
      payment_deadline: CHECK_IN - 5 * DAY,
      cancel_deadline: CHECK_IN - DAY,
      host_settle_after: CHECK_IN + (s.nights + 1) * DAY,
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
    },
  } as BookingPaymentView;
}

/** A RAVE as get_raves_for_smart_agreement returns it, paying `split` in `unit`. */
function rave(n: number, outcome: string, split: Partial<Split>, unit: string, opts: { locked?: string; paidIn?: string } = {}): UnytTransaction {
  const pays = (
    [
      [HOST, split.host],
      [GUEST, split.guest],
      [FEE, split.fee],
    ] as [string, string | undefined][]
  ).filter(([, a]) => a !== undefined && !amountEq(a, '0'));
  return {
    id: fake('uhCkk', 100 + n),
    creator: EXECUTOR,
    timestamp: 1_000 + n,
    details: {
      RAVE: {
        smart_agreement: AGREEMENT,
        required_inputs: {
          consumed_inputs: opts.paidIn
            ? { guest_spender_allocations: [{ data: { amount: { [unit]: opts.paidIn }, source: 'x' }, link_hash: fake('uhCkk', 50 + n) }] }
            : {},
        },
        output: {
          unyt_allocation: pays.map(([receiver, amount]) => ({ receiver, amounts: { [unit]: amount as string }, sources: [] })),
          locked: opts.locked ? { [unit]: opts.locked } : null,
          computed_values: {
            outcome,
            phase: opts.locked ? 'locked' : 'closed',
            paid_host: split.host ?? '0',
            paid_guest: split.guest ?? '0',
            paid_fee: split.fee ?? '0',
            locked: opts.locked ?? '0',
          },
        },
      },
    },
  } as unknown as UnytTransaction;
}

const lockRave = (s: Scenario, paidIn = s.quote.total) =>
  rave(1, 'locked', { guest: subAmounts(paidIn, s.quote.total) }, String(s.unit_index), { locked: s.quote.total, paidIn });

const mul = (amount: string, n: number) => fromMicros(toMicros(amount) * BigInt(n));

test('amounts are exact integer micro-units in both directions', () => {
  for (const [text, micros] of FIXTURE.amount_vectors) {
    assert.equal(toMicros(text), BigInt(micros), text);
    assert.equal(fromMicros(BigInt(micros)), text, micros);
  }
  // The float trap the integer arithmetic avoids: 0.1 + 0.2 is exact here.
  assert.equal(addAmounts('0.1', '0.2'), '0.3');
  assert.throws(() => toMicros('1.0000001'), /at most 6 decimals/);
});

test('each supported listing currency settles in its own HHT unit, in a fixed order', () => {
  assert.deepEqual(
    HHT_UNITS.map(u => [u.fiat, u.currency, u.index]),
    [
      ['GBP', 'HHT-GBP', '0'],
      ['EUR', 'HHT-EUR', '1'],
      ['USD', 'HHT-USD', '2'],
    ],
  );
  for (const s of FIXTURE.scenarios) {
    assert.equal(escrowCurrencyFor(s.listing_currency), s.currency, s.name);
    assert.equal(hhtUnitFor(s.listing_currency)?.index, String(s.unit_index), s.name);
  }
  assert.equal(hhtUnitFor('HF'), undefined, 'HoloFuel-priced listings have no escrow');
  // Every supported currency is exercised by at least one scenario.
  assert.deepEqual([...new Set(FIXTURE.scenarios.map(s => s.currency))].sort(), ['HHT-EUR', 'HHT-GBP', 'HHT-USD']);
});

for (const s of FIXTURE.scenarios) {
  const unit = String(s.unit_index);

  test(`${s.name}: the quote is itemised exactly and its total is what gets locked`, () => {
    const q = s.quote;
    assert.equal(q.accommodation, mul(s.nightly, s.nights));
    assert.equal(q.deposit, mul(s.nightly, s.deposit_nights));
    assert.equal(q.service_fee, s.service_fee);
    assert.equal(q.total, addAmounts(q.accommodation, q.deposit, q.service_fee));
    assert.ok(toMicros(q.late_cancel_host_amount) <= toMicros(q.accommodation), 'the late share never exceeds the accommodation');
    const v = view(s);
    const history = verifyTransactions(v, [lockRave(s)]);
    assert.deepEqual(history[0].problems, []);
    const acc = accountEscrow(v, history);
    assert.deepEqual([acc.paid_in, acc.still_locked, acc.balanced, acc.unit, acc.currency], [q.total, q.total, true, unit, s.currency]);
  });

  for (const [outcome, split] of Object.entries(s.outcomes) as [EscrowOutcome, Split][]) {
    test(`${s.name}: ${outcome} conserves value, charges the fee once at most, and stays in ${s.currency}`, () => {
      const v = view(s);
      const q = s.quote;
      // Conservation: everything locked is paid out, nothing is created.
      assert.equal(addAmounts(split.host, split.guest, split.fee), q.total);
      // The fee is charged exactly once, and only where the policy charges it.
      assert.equal(split.fee, FEE_OUTCOMES.has(outcome) ? q.service_fee : '0');
      // The client's reading of the policy agrees with the fixture.
      assert.equal(guestShareOfLock(v.terms, outcome, split.host), split.guest);

      const history = verifyTransactions(v, [lockRave(s), rave(2, outcome, split, unit)]);
      assert.deepEqual(
        history.flatMap(h => h.problems),
        [],
        'a RAVE that follows the policy passes verification',
      );
      const acc = accountEscrow(v, history);
      assert.equal(acc.balanced, true);
      assert.deepEqual([acc.to_host, acc.to_guest, acc.to_fee, acc.still_locked], [split.host, split.guest, split.fee, '0']);
      // The deposit counts as returned only on settlement; everything else to the guest is a refund.
      const depositBack = outcome === 'settled' ? q.deposit : '0';
      assert.equal(acc.deposit_returned, depositBack);
      assert.equal(acc.refunded, subAmounts(split.guest, depositBack));
      // Host compensation follows the agreed policy.
      const hostWant: Record<string, string> = {
        settled: q.accommodation,
        guest_cancelled_late: q.late_cancel_host_amount,
        host_cancelled_full_refund: '0',
        guest_cancelled_full_refund: '0',
        dispute_resolved: s.dispute_award,
      };
      assert.equal(split.host, hostWant[outcome]);
    });
  }

  test(`${s.name}: a duplicate payment is returned in full and never counted as locked`, () => {
    const v = view(s);
    const extra = s.quote.total;
    const lock = lockRave(s, addAmounts(s.quote.total, extra));
    const history = verifyTransactions(v, [lock, rave(2, 'settled', s.outcomes.settled, unit)]);
    assert.deepEqual(history.flatMap(h => h.problems), []);
    const acc = accountEscrow(v, history);
    assert.equal(acc.balanced, true);
    assert.equal(acc.to_guest, addAmounts(extra, s.outcomes.settled.guest));
    assert.equal(acc.to_host, s.outcomes.settled.host, 'the host is paid once, not for the duplicate');
  });

  test(`${s.name}: the same RAVE read twice is counted once`, () => {
    const v = view(s);
    const settle = rave(2, 'settled', s.outcomes.settled, unit);
    const history = verifyTransactions(v, [lockRave(s), settle, settle]);
    assert.equal(history.length, 2);
    const acc = accountEscrow(v, history);
    assert.equal(acc.balanced, true);
    assert.equal(acc.to_fee, s.quote.service_fee);
  });
}

test('misallocations that still balance are caught by verification, not by conservation', () => {
  const s = FIXTURE.scenarios[1];
  const v = view(s);
  const unit = String(s.unit_index);
  // Settlement that swaps the deposit and the fee: totals balance, the split is wrong.
  const swapped = { host: s.outcomes.settled.host, guest: s.quote.service_fee, fee: s.quote.deposit };
  const history = verifyTransactions(v, [lockRave(s), rave(2, 'settled', swapped, unit)]);
  assert.equal(accountEscrow(v, history).balanced, true);
  const problems = history.flatMap(h => h.problems).join('\n');
  assert.match(problems, /should pay the fee receiver 4\.5, not 89\.99/);
  assert.match(problems, /should pay the guest 89\.99/);
  // A full refund that also takes the fee.
  const feeOnRefund = { host: '0', guest: subAmounts(s.quote.total, s.quote.service_fee), fee: s.quote.service_fee };
  const refund = verifyTransactions(v, [lockRave(s), rave(2, 'host_cancelled_full_refund', feeOnRefund, unit)]);
  assert.match(refund.flatMap(h => h.problems).join('\n'), /should pay the fee receiver 0/);
  // An award beyond accommodation + deposit.
  const over = { host: addAmounts(s.quote.accommodation, s.quote.deposit, '1'), guest: '0', fee: s.quote.service_fee };
  const award = verifyTransactions(v, [rave(2, 'dispute_resolved', over, unit)]);
  assert.match(award.flatMap(h => h.problems).join('\n'), /exceeds accommodation \+ deposit/);
  // A refund paid in another currency's unit.
  const other = verifyTransactions(v, [lockRave(s), rave(2, 'host_cancelled_full_refund', s.outcomes.host_cancelled_full_refund, '0')]);
  assert.match(other.flatMap(h => h.problems).join('\n'), /pays in unit 0, terms are in unit 1/);
});
