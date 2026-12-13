/**
 * Unit tests for the pure parts of the integration: exact amounts, terms → agreement, agreement
 * and RAVE verification. These use hand-written fixtures and NO network; they are not evidence
 * of a working Unyt integration (the live tests in test/live are).
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEscrowAgreement,
  escrowTerms,
  paidTo,
  readEscrowExecution,
  utc19,
  verifyEscrowAgreement,
  verifyExecution,
  type BookingPaymentView,
} from '../../lib/escrow.ts';
import { addAmounts, amountEq, fromMicros, subAmounts, toMicros, type SmartAgreementExt, type UnytTransaction } from '../../lib/transactor.ts';

// Fixture keys/hashes: syntactically valid base64 holohashes, not real agents.
const fake = (prefix: string, n: number) => prefix + String(n).padStart(48, 'A');
const HOST = fake('uhCAk', 1);
const GUEST = fake('uhCAk', 2);
const OPS = fake('uhCAk', 3);
const TEMPLATE = fake('uhCkk', 9);
const raw = (s: string) => s as unknown as Uint8Array; // b64() passes strings through

const DAY = 86_400_000_000;
const CHECK_IN = Date.UTC(2027, 0, 10) * 1000;

function fixtureView(): BookingPaymentView {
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
      currency: 'HHT-EUR',
      unit_index: 1,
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
      booking_status: 'AwaitingPayment',
      payment_status: 'Unpaid',
      last_outcome: null,
      unyt_agreement: null,
      guest_checked_in: false,
      host_checked_in: false,
      guest_checked_out: false,
      host_checked_out: false,
      releases_dates: false,
    },
  };
}

test('amounts are exact decimal micro-units, never floats', () => {
  assert.equal(toMicros('205'), 205_000_000n);
  assert.equal(toMicros('0.000001'), 1n);
  assert.equal(fromMicros(150_000_000n), '150');
  assert.equal(addAmounts('0.1', '0.2'), '0.3'); // 0.30000000000000004 in floating point
  assert.equal(subAmounts(subAmounts('205', '75'), '5'), '125');
  assert.ok(amountEq('50', '50.000000'));
  assert.throws(() => toMicros('1e3'));
  assert.throws(() => toMicros('0.0000001'), 'more precision than HHT has');
  assert.throws(() => toMicros('12,5'));
});

test('utc19 gives the fixed-width UTC prefix the escrow script compares', () => {
  assert.equal(utc19(CHECK_IN), '2027-01-10T00:00:00');
  assert.equal(utc19(CHECK_IN + 1), '2027-01-10T00:00:00');
  assert.ok(utc19(CHECK_IN - DAY) < utc19(CHECK_IN), 'string order is time order');
});

test('the agreement carries the host-signed terms verbatim and limits every role', () => {
  const view = fixtureView();
  const sa = buildEscrowAgreement(view, TEMPLATE);
  assert.deepEqual(sa.executor_rules, { AuthorizedExecutor: OPS });
  const terms = sa.input_rules.find(r => r.name === 'terms')!.instruction as { Fixed: ReturnType<typeof escrowTerms> };
  assert.deepEqual(terms.Fixed, {
    booking_ref: fake('uhCkk', 4),
    terms_hash: fake('uhCkk', 5),
    host: HOST,
    guest: GUEST,
    fee_receiver: OPS,
    accommodation: '150',
    deposit: '50',
    service_fee: '5',
    total: '205',
    late_cancel_host_amount: '75',
    payment_deadline: '2027-01-05T00:00:00',
    cancel_deadline: '2027-01-09T00:00:00',
    host_settle_after: '2027-01-14T00:00:00',
    policy: 'flexible_v1',
    unit: '1',
  });
  assert.deepEqual(
    sa.roles.map(r => [r.ct_role_id, r.qualification]),
    [
      ['guest_spender', { Authorized: [GUEST] }],
      ['guest_signal', { Authorized: [GUEST] }],
      ['host_signal', { Authorized: [HOST] }],
    ],
  );
});

test('verifyEscrowAgreement accepts the real agreement and names every tampering', () => {
  const view = fixtureView();
  const good = { ...buildEscrowAgreement(view, TEMPLATE), id: fake('uhCkk', 8) } as SmartAgreementExt;
  assert.deepEqual(verifyEscrowAgreement(view, good, TEMPLATE), []);
  // Unit variants come back from Unyt as bare strings.
  const stored = structuredClone(good);
  stored.input_rules.find(r => r.name === 'resolution_host_amount')!.instruction = { ExecutorProvided: null };
  assert.deepEqual(verifyEscrowAgreement(view, stored, TEMPLATE), []);

  const otherHost = { ...buildEscrowAgreement({ ...view, host: raw(GUEST) }, TEMPLATE), id: 'x' } as SmartAgreementExt;
  const problems = verifyEscrowAgreement(view, otherHost, TEMPLATE);
  assert.ok(problems.includes('input rule terms differs from the terms'), problems.join());
  assert.ok(problems.includes('role host_signal is not limited to the right participant'), problems.join());

  const anyExecutor = { ...good, executor_rules: { Any: null } } as SmartAgreementExt;
  assert.deepEqual(verifyEscrowAgreement(view, anyExecutor, TEMPLATE), ['agreement names another executor']);
  assert.deepEqual(verifyEscrowAgreement(view, good, fake('uhCkk', 10)), ['agreement does not use the HoloHomes escrow template']);
});

function fixtureRave(outcome: string, allocations: [string, string][], locked?: string, unit = '1'): UnytTransaction {
  return {
    id: fake('uhCkk', 11),
    timestamp: 1,
    details: {
      RAVE: {
        output: {
          unyt_allocation: allocations.map(([receiver, amount]) => ({ receiver, amounts: { [unit]: amount }, sources: [] })),
          locked: locked ? { [unit]: locked } : null,
          computed_values: {
            outcome,
            phase: 'closed',
            paid_host: allocations.filter(a => a[0] === HOST).reduce((s, a) => addAmounts(s, a[1]), '0'),
            paid_fee: allocations.filter(a => a[0] === OPS).reduce((s, a) => addAmounts(s, a[1]), '0'),
            paid_guest: allocations.filter(a => a[0] === GUEST).reduce((s, a) => addAmounts(s, a[1]), '0'),
            locked: locked ?? '0',
          },
        },
      },
    },
  };
}

test('verifyExecution checks RAVE allocations against the outcome and the terms', () => {
  const view = fixtureView();
  const settled = readEscrowExecution(fixtureRave('settled', [[HOST, '150'], [GUEST, '50'], [OPS, '5']]))!;
  assert.equal(paidTo(settled.output, raw(GUEST), 1), '50');
  assert.equal(paidTo(settled.output, raw(GUEST), 0), '0', 'nothing was paid in the GBP unit');
  assert.deepEqual(verifyExecution(view, settled), []);

  const lateCancel = readEscrowExecution(fixtureRave('guest_cancelled_late', [[HOST, '75'], [OPS, '5'], [GUEST, '125']]))!;
  assert.deepEqual(verifyExecution(view, lateCancel), []);

  const overpaysHost = readEscrowExecution(fixtureRave('settled', [[HOST, '200'], [OPS, '5']]))!;
  assert.match(verifyExecution(view, overpaysHost).join(), /should pay the host 150, not 200/);

  const lock = readEscrowExecution(fixtureRave('locked', [], '205'))!;
  assert.deepEqual(verifyExecution(view, lock), []);
  const shortLock = readEscrowExecution(fixtureRave('locked', [], '200'))!;
  assert.match(verifyExecution(view, shortLock).join(), /lock holds 200 HHT-EUR, terms say 205/);

  // A EUR booking settled in the GBP unit is flagged, even with the right numbers.
  const wrongUnit = readEscrowExecution(fixtureRave('settled', [[HOST, '150'], [GUEST, '50'], [OPS, '5']], undefined, '0'))!;
  assert.match(verifyExecution(view, wrongUnit).join(), /RAVE pays in unit 0, terms are in unit 1 \(HHT-EUR\)/);

  assert.equal(readEscrowExecution({ id: 'x', details: { Commitment: {} } }), null);
});
