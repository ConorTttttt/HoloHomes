/**
 * Live booking agreements v2 escrow validation on the REAL pinned Unyt DNA and REAL v2
 * HoloHomes DNA (docs/ALPHA_1_4_FINANCIAL_VALIDATION.md).
 *
 * Track 1 runs the full HoloHomes v2 flow (policy -> quote -> request -> accept -> lock ->
 * cancel/dispute/refusals) with the real clock.
 *
 * Track 2 runs the EXACT, unmodified production `holohomes_booking_escrow_v2` template directly
 * on the real pinned Unyt conductor with already-elapsed UTC timestamps for multi-day paths
 * (checkout after check_in_at, partial unlock leaving deposit locked for inspection, early and
 * automatic deposit release, damage claims, claim arbitration, zero-deposit settlement, expiry
 * and late payment return). Nothing in the template or Unyt DNA is modified or bypassed.
 *
 * Writes per-scenario ledger reconciliation to:
 *   ${HH_ESCROW_V2_REPORT || '/mnt/holochain/hh-tmp/alpha-1.4/escrow-v2-reconciliation.json'}
 */
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import {
  authorisePayment,
  buildEscrowAgreement,
  collectIncoming,
  collectPayouts,
  escrowHistory,
  runExecutorPass,
  sendEscrowSignal,
  utc19,
  type BookingPaymentView,
} from '../../lib/escrow.ts';
import { HHT_UNITS, type EscrowFiat } from '../../lib/network.ts';
import { accountEscrow, collectedRaves, verifyTransactions } from '../../lib/recovery.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { b64, fromMicros, raw, toMicros, unitAmount, type B64, type UnytTransaction } from '../../lib/transactor.ts';
import { balance, balances, ctx, DAY, executeUntil, liveStack, nowMicros, paymentView, retry, sleep, until } from './helpers.ts';

const REPORT_PATH =
  process.env.HH_ESCROW_V2_REPORT || '/mnt/holochain/hh-tmp/alpha-1.4/escrow-v2-reconciliation.json';

interface ScenarioRecord {
  name: string;
  track: 'full_holohomes_real_clock' | 'real_unyt_direct_deterministic_deadlines';
  currency: string;
  unit: string;
  initial_balances: Record<string, string>;
  terms: {
    accommodation: string;
    deposit: string;
    service_fee: string;
    total: string;
    host_payout: string;
    late_cancel_host_amount: string;
    policy: string;
  };
  authorised_amount: string;
  locked_amounts: string[];
  outcomes: string[];
  accommodation_payout_net: string;
  deposit_refund: string;
  host_service_fee: string;
  guest_refund_total: string;
  arbitration_award: string | null;
  final_balances: Record<string, string>;
  deltas_micros: Record<string, string>;
  conservation_sum_micros: string;
  receipt_counts: Record<string, number>;
  rave_count: number;
}

const report: ScenarioRecord[] = [];
let stack: Stack;
let guestSeq = 0;

before(async () => {
  stack = await liveStack('escrow-v2');
});

after(async () => {
  try {
    mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    writeFileSync(
      REPORT_PATH,
      JSON.stringify(
        {
          generated_at: new Date().toISOString(),
          unyt_dna_hash: stack?.unytDnaHash ?? null,
          template_title: 'holohomes_booking_escrow_v2',
          code_template: stack?.codeTemplate ?? null,
          scenarios: report,
        },
        null,
        2,
      ),
    );
  } finally {
    await stack?.stop();
  }
});

const hashOf = (r: unknown): ActionHash =>
  (r as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

const deltaMicros = (beforeMap: Record<string, string>, afterMap: Record<string, string>) => {
  const out: Record<string, string> = {};
  for (const k of Object.keys(afterMap)) {
    out[k] = String(toMicros(afterMap[k]) - toMicros(beforeMap[k] ?? '0'));
  }
  return out;
};

const sumMicros = (d: Record<string, string>) =>
  Object.values(d).reduce((s, v) => s + BigInt(v), 0n);

async function collectCount(p: Participant, expectedMin = 0): Promise<number> {
  const before = (await collectedRaves(ctx(p))).raves.size;
  if (expectedMin > 0) {
    await until(`${p.name} collects >= ${expectedMin} payout(s)`, async () => {
      await collectPayouts(p.unyt);
      return (await collectedRaves(ctx(p))).raves.size - before >= expectedMin || null;
    });
  } else {
    await collectIncoming(p.unyt);
  }
  return (await collectedRaves(ctx(p))).raves.size - before;
}

async function createV2ListingAndPolicy(
  fiat: EscrowFiat,
  opts: {
    nightly?: number;
    cleaning?: number;
    deposit?: string;
    policy?: 'Flexible' | 'Moderate' | 'Strict';
    acceptance?: 'Manual' | 'Automatic' | 'Conditional';
    title?: string;
    timeZone?: string;
    checkInMinutes?: number;
    checkOutMinutes?: number;
  } = {},
) {
  const svc = stack.services[fiat];
  const listing = hashOf(
    await retry('create v2 listing', () =>
      stack.host.hh.call('create_listing', {
        title: opts.title ?? `V2 ${fiat} ${Date.now()}`,
        description: 'Alpha 1.4 live v2 escrow validation listing (HHT test credits only).',
        location: { lat: 51.5072, lng: -0.1276 },
        max_guests: 4,
        nightly_price: opts.nightly ?? 125,
        cleaning_fee: opts.cleaning ?? 25,
        currency: fiat,
        cancellation_policy: opts.policy ?? 'Moderate',
        property_type: 'Apartment',
      }),
    ),
  );
  const policyView = await retry('set booking policy', () =>
    stack.host.hh.call<{ revision: ActionHash }>('set_booking_policy', {
      listing_hash: listing,
      time_zone: opts.timeZone ?? 'Europe/London',
      check_in_minutes: opts.checkInMinutes ?? 15 * 60,
      check_out_minutes: opts.checkOutMinutes ?? 11 * 60,
      payment: 'Escrow',
      security_deposit: opts.deposit ?? '125',
      cancellation_policy: opts.policy ?? 'Moderate',
      acceptance: opts.acceptance ?? 'Manual',
      conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
      escrow_service: raw(svc.hash),
      inspection_hours: 24,
    }),
  );
  return { listing, policyRevision: policyView.revision, svc };
}

async function quoteRequestAcceptV2(
  listing: ActionHash,
  policyRevision: ActionHash,
  fiat: EscrowFiat,
  opts: { startInDays?: number; startAt?: number; nights?: number; guest?: Participant } = {},
) {
  const guest = opts.guest ?? stack.guest;
  const checkIn = opts.startAt ?? Math.floor(nowMicros() / DAY + (opts.startInDays ?? 10)) * DAY;
  const checkOut = checkIn + (opts.nights ?? 2) * DAY;
  const quote = await retry('quote_booking_v2', () =>
    guest.hh.call<{
      money: { guest_total: string; host_payout: string; accommodation: string; security_deposit: string; service_fee: string } | null;
      problems: { code: string; message: string }[];
    }>('quote_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      offer: null,
      escrow_service_hash: null,
    }),
  );
  assert.ok(quote.money, `quote had problems: ${JSON.stringify(quote.problems)}`);
  const reqOut = await retry('request_booking_v2', () =>
    guest.hh.call<{ request_hash: ActionHash; auto_accept: string }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'v2 live escrow test',
      policy_revision: policyRevision,
      max_guest_total: quote.money!.guest_total,
      offer: null,
    }),
  );
  const request = reqOut.request_hash;
  if (reqOut.auto_accept !== 'Accepted') {
    await retry('accept_booking_v2', () =>
      stack.host.hh.call('accept_booking_v2', {
        request_hash: request,
        escrow_service_hash: raw(stack.services[fiat].hash),
        note: 'Accepted for v2 escrow validation',
      }),
    );
  }
  const view = await paymentView(guest, request, v => !!v.terms?.v2);
  return { request, view, quote, guest };
}

/** Runs executeRave with retries only while parked links/signals propagate. */
async function runRave(
  agreement: B64,
  fiat: EscrowFiat,
  expectOutcome: string,
  executorInputs: Record<string, unknown> = {},
) {
  const svc = stack.services[fiat].service;
  return until(`RAVE outcome ${expectOutcome}`, async () => {
    try {
      const [rave, hash] = await stack.ops.unyt.executeRave({
        ea_id: agreement,
        global_definition: svc.global_definition,
        executor_inputs: executorInputs,
      });
      const cv = (rave.output.computed_values ?? {}) as Record<string, string>;
      if (cv.outcome === expectOutcome) return { rave, hash: b64(hash), cv };
      throw new Error(`expected ${expectOutcome}, got ${cv.outcome}`);
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      if (/expected .* got /.test(msg)) throw e;
      return null;
    }
  }, 40, 1500);
}

/** Builds a direct SmartAgreement on the REAL pinned Unyt DNA using the exact production v2 template. */
async function createDirectV2Agreement(
  fiat: EscrowFiat,
  guest: Participant,
  opts: {
    accommodation?: string;
    cleaning?: string;
    deposit?: string;
    serviceFee?: string;
    lateCancelHostAmount?: string;
    checkInAt?: number;
    checkOutAt?: number;
    paymentDeadline?: number;
    lockDeadline?: number;
    cancelDeadline?: number;
    hostSettleAfter?: number;
    inspectionEnds?: number;
    claimResponseUntil?: number;
    bookingRef?: string;
  } = {},
) {
  const now = nowMicros();
  const unit = HHT_UNITS.find(u => u.fiat === fiat)!;
  const svc = stack.services[fiat];
  const acc = opts.accommodation ?? '275';
  const dep = opts.deposit ?? '125';
  const fee = opts.serviceFee ?? '5';
  const total = fromMicros(toMicros(acc) + toMicros(dep));
  const hostPayout = fromMicros(toMicros(acc) - toMicros(fee));
  const ref = opts.bookingRef ?? `direct-v2-${fiat}-${++guestSeq}-${Date.now()}`;
  const fakeTermsHash = b64(svc.hash);
  const terms = {
    booking_ref: ref,
    terms_hash: fakeTermsHash,
    terms_version: '2',
    host: b64(stack.host.key),
    guest: b64(guest.key),
    fee_receiver: b64(stack.ops.key),
    accommodation: acc,
    deposit: dep,
    service_fee: fee,
    total,
    host_payout: hostPayout,
    late_cancel_host_amount: opts.lateCancelHostAmount ?? '125',
    payment_deadline: utc19(opts.paymentDeadline ?? now + 30 * 60_000_000),
    lock_deadline: utc19(opts.lockDeadline ?? now + 40 * 60_000_000),
    cancel_deadline: utc19(opts.cancelDeadline ?? now - 60 * 60_000_000),
    check_in_at: utc19(opts.checkInAt ?? now - 10 * 60_000_000),
    check_out_at: utc19(opts.checkOutAt ?? now - 5 * 60_000_000),
    host_settle_after: utc19(opts.hostSettleAfter ?? now + 24 * 60 * 60_000_000),
    inspection_ends: utc19(opts.inspectionEnds ?? now + 24 * 60 * 60_000_000),
    claim_response_until: utc19(opts.claimResponseUntil ?? now + 96 * 60 * 60_000_000),
    policy: 'moderate_v1',
    unit: unit.index,
  };
  const agreement = b64(
    await guest.unyt.createSmartAgreement({
      title: `HoloHomes v2 direct ${ref}`,
      code_template_id: svc.service.code_template,
      executor_rules: { AuthorizedExecutor: b64(stack.ops.key) },
      roles: [
        { ct_role_id: 'guest_spender', display_name: 'Guest payment', description: 'Commits total.', qualification: { Authorized: [b64(guest.key)] } },
        { ct_role_id: 'guest_signal', display_name: 'Guest instructions', description: 'Guest signals.', qualification: { Authorized: [b64(guest.key)] } },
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
  return { agreement, ref, unit, terms, svc };
}

const allServices = () => new Map(Object.values(stack.services).map(s => [b64(s.hash), s.service]));

const MAX_CONDUCTOR_RSS_MB = Number(process.env.HH_TEST_MAX_CONDUCTOR_MB ?? 2800);
async function restartIfHeavy() {
  try {
    const status = readFileSync(`/proc/${stack.conductor.pid}/status`, 'utf8');
    const rssMb = Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1] ?? 0) / 1024;
    if (rssMb > MAX_CONDUCTOR_RSS_MB) {
      console.log(`# conductor RSS ${rssMb.toFixed(0)} MB > ${MAX_CONDUCTOR_RSS_MB} MB: restarting on persisted data`);
      await stack.restart();
    }
  } catch {
    // ignore
  }
}

async function parkSignal(
  who: Participant,
  role: 'guest' | 'host',
  agreement: B64,
  bookingRef: string,
  kind: string,
  extra: Record<string, unknown> = {},
) {
  await who.unyt.createParkedData({
    ea_id: agreement,
    ct_role_id: `${role}_signal`,
    executor: b64(stack.ops.key),
    data: { [`${role}_instruction`]: { kind, booking_ref: bookingRef, ...extra } },
  });
}

function recordScenario(entry: ScenarioRecord) {
  assert.equal(
    entry.conservation_sum_micros,
    '0',
    `CONSERVATION VIOLATION in ${entry.name}: sum=${entry.conservation_sum_micros}, deltas=${JSON.stringify(entry.deltas_micros)}`,
  );
  report.push(entry);
}

// ── Track 1: Full HoloHomes v2 DNA + real Unyt DNA + real clock ────────────────────────────

test('Track 1: v2 template registration and Scenario C lock/refusals across GBP, EUR, USD', async () => {
  for (const unit of HHT_UNITS) {
    const fiat = unit.fiat;
    const startBal = await balances(stack, [], unit.index);
    const { listing, policyRevision } = await createV2ListingAndPolicy(fiat, {
      nightly: 125,
      cleaning: 25,
      deposit: '125',
      policy: 'Moderate',
    });
    const { request, view } = await quoteRequestAcceptV2(listing, policyRevision, fiat, { startInDays: 10, nights: 2 });
    assert.equal(view.terms.accommodation, '275');
    assert.equal(view.terms.deposit, '125');
    assert.equal(view.terms.service_fee, '5');
    assert.equal(view.terms.total, '400');
    assert.equal(view.terms.v2?.host_payout, '270');

    const { agreement } = await authorisePayment(ctx(stack.guest), view, stack.services[fiat].service);
    const locked = await executeUntil(stack, request, 'locked');
    assert.equal(locked.state.booking_status, 'Confirmed');
    assert.equal(locked.state.payment_status, 'FundsLocked');
    const history = await escrowHistory(stack.ops.unyt, locked);
    assert.equal(history.length, 1);
    assert.deepEqual(history[0].output.locked, { [unit.index]: '400' });
    assert.deepEqual(history[0].problems, []);

    // Premature checkout before check_in_at MUST hold (never settle early).
    await sendEscrowSignal(ctx(stack.guest), locked, 'checkout');
    await runExecutorPass({ ...ctx(stack.ops), service: stack.services[fiat].service, services: allServices() });
    const afterPremature = await paymentView(stack.guest, request);
    assert.notEqual(afterPremature.state.last_outcome, 'accommodation_settled');
    assert.notEqual(afterPremature.state.last_outcome, 'settled');

    // Non-executor MUST be rejected by Unyt: ParkedSpendCredit/ParkedData are scoped to the named
    // AuthorizedExecutor, so a non-executor sees zero parked inputs and can author zero RAVEs.
    await sendEscrowSignal(ctx(stack.host), afterPremature, 'cancel', 'host cancel test');
    await sleep(1000);
    await assert.rejects(
      stack.guest.unyt.executeRave({
        ea_id: agreement,
        global_definition: stack.services[fiat].service.global_definition,
        executor_inputs: {},
      }),
      (err: unknown) => {
        const msg = String((err as Error)?.message ?? err);
        console.log(`[non-executor executeRave rejected (${fiat})]: ${msg.slice(0, 200)}`);
        assert.match(msg, /no payment has been parked yet|executor|authorized|unauthor|not.*allow|invalid|Rule/i);
        return true;
      },
    );
    const done = await executeUntil(stack, request, 'host_cancelled_full_refund');
    const rawRaves = await stack.ops.unyt.call<{ creator?: Uint8Array | string }[]>(
      'get_raves_for_smart_agreement',
      raw(done.state.unyt_agreement!),
    );
    const guestAuthored = rawRaves.filter(
      r => r.creator && b64(r.creator) === b64(stack.guest.key),
    );
    assert.equal(guestAuthored.length, 0, 'non-executor must have authored zero RAVEs');
    assert.equal(done.state.payment_status, 'Refunded');

    const rcGuest = await collectCount(stack.guest, 1);
    const rcHost = await collectCount(stack.host, 0);
    const rcOps = await collectCount(stack.ops, 0);
    // Second receipt pass is strictly idempotent.
    assert.equal((await collectPayouts(stack.guest.unyt)).length, 0);

    const endBal = await balances(stack, [], unit.index);
    const dm = deltaMicros(startBal, endBal);
    assert.equal(dm.guest, '0');
    assert.equal(dm.host, '0');
    assert.equal(dm['holohomes-ops'], '0');

    const runs = await escrowHistory(stack.ops.unyt, done);
    recordScenario({
      name: `track1_lock_premature_checkout_host_cancel_${fiat}`,
      track: 'full_holohomes_real_clock',
      currency: unit.currency,
      unit: unit.index,
      initial_balances: startBal,
      terms: {
        accommodation: view.terms.accommodation,
        deposit: view.terms.deposit,
        service_fee: view.terms.service_fee,
        total: view.terms.total,
        host_payout: view.terms.v2!.host_payout,
        late_cancel_host_amount: view.terms.late_cancel_host_amount,
        policy: view.terms.policy,
      },
      authorised_amount: '400',
      locked_amounts: runs.map(r => r.locked),
      outcomes: runs.map(r => r.outcome),
      accommodation_payout_net: '0',
      deposit_refund: '125',
      host_service_fee: '0',
      guest_refund_total: '400',
      arbitration_award: null,
      final_balances: endBal,
      deltas_micros: dm,
      conservation_sum_micros: String(sumMicros(dm)),
      receipt_counts: { guest: rcGuest, host: rcHost, ops: rcOps },
      rave_count: runs.length,
    });
  }
});

test('Track 1: wrong-currency spend and underpayment are refused by real Unyt v2 execution', async () => {
  const eur = stack.services.EUR;
  const { listing, policyRevision } = await createV2ListingAndPolicy('EUR', { nightly: 60, cleaning: 0, deposit: '60' });
  const { view } = await quoteRequestAcceptV2(listing, policyRevision, 'EUR', { startInDays: 20, nights: 2 });
  const agreement = await stack.guest.unyt.createSmartAgreement(buildEscrowAgreement(view, eur.service.code_template));
  // Wrong currency (unit 0 instead of 1)
  await stack.guest.unyt.createParkedSpend({ ea_id: agreement, ct_role_id: 'guest_spender', amount: { '0': view.terms.total }, executor: view.terms.executor });
  let wrongCurrencyError = '';
  for (let i = 0; i < 30 && !wrongCurrencyError; i++) {
    try {
      await stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: eur.service.global_definition, executor_inputs: {} });
      assert.fail('must refuse wrong currency');
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      if (/escrow: only unit/.test(msg)) wrongCurrencyError = msg;
      else if (/must refuse/.test(msg)) throw e;
      else await sleep(1500);
    }
  }
  assert.match(wrongCurrencyError, /only unit 1/);

  // Underpayment (separate agreement)
  const { listing: l2, policyRevision: pr2 } = await createV2ListingAndPolicy('USD', { nightly: 100, cleaning: 0, deposit: '100' });
  const { view: v2 } = await quoteRequestAcceptV2(l2, pr2, 'USD', { startInDays: 25, nights: 1 });
  const ag2 = await stack.guest.unyt.createSmartAgreement(buildEscrowAgreement(v2, stack.services.USD.service.code_template));
  await stack.guest.unyt.createParkedSpend({ ea_id: ag2, ct_role_id: 'guest_spender', amount: { '2': '50' }, executor: v2.terms.executor });
  let underpayError = '';
  for (let i = 0; i < 30 && !underpayError; i++) {
    try {
      await stack.ops.unyt.executeRave({ ea_id: ag2, global_definition: stack.services.USD.service.global_definition, executor_inputs: {} });
      assert.fail('must refuse underpayment');
    } catch (e) {
      const msg = String((e as Error).message ?? e);
      if (/does not cover the total/.test(msg)) underpayError = msg;
      else if (/must refuse/.test(msg)) throw e;
      else await sleep(1500);
    }
  }
  assert.match(underpayError, /does not cover the total 200/);
});

test('Track 1: guest late cancellation and stay dispute (including low award < service fee)', async () => {
  // Fresh guest keeps balances completely isolated from earlier tests.
  const gLate = await stack.addParticipant('t1-late-gbp');
  try {
    // Late cancellation: Moderate (5 days), check-in tomorrow (1 day away).
    // Nights = 2 * 125 = 250, cleaning = 25, accommodation = 275, deposit = 125, total = 400, fee = 5.
    // Moderate late share = 50% of 250 discounted nights = 125 (cleaning 25 refunded!).
    // Host receives 125 - 5 = 120, fee beneficiary receives 5, guest receives 400 - 125 = 275!
    const startLate = await balances(stack, [gLate], '0');
    const { listing: lLate, policyRevision: prLate } = await createV2ListingAndPolicy('GBP', {
      nightly: 125,
      cleaning: 25,
      deposit: '125',
      policy: 'Moderate',
    });
    const { request: rLate, view: vLate } = await quoteRequestAcceptV2(lLate, prLate, 'GBP', {
      startInDays: 1,
      nights: 2,
      guest: gLate,
    });
    await authorisePayment(ctx(gLate), vLate, stack.services.GBP.service);
    const lockedLate = await executeUntil(stack, rLate, 'locked');
    await sendEscrowSignal(ctx(gLate), lockedLate, 'cancel', 'late cancel');
    const doneLate = await executeUntil(stack, rLate, 'guest_cancelled_late');
    assert.equal(doneLate.state.payment_status, 'PartiallyRefunded');
    const rcG = await collectCount(gLate, 1);
    const rcH = await collectCount(stack.host, 1);
    const rcO = await collectCount(stack.ops, 1);
    const endLate = await balances(stack, [gLate], '0');
    const dmLate = deltaMicros(startLate, endLate);
    assert.equal(dmLate.host, String(120n * 1_000_000n));
    assert.equal(dmLate['holohomes-ops'], String(5n * 1_000_000n));
    assert.equal(dmLate[gLate.name], String(-125n * 1_000_000n));
    const lateRuns = await escrowHistory(stack.ops.unyt, doneLate);
    recordScenario({
      name: 'track1_guest_cancelled_late_GBP',
      track: 'full_holohomes_real_clock',
      currency: 'HHT-GBP',
      unit: '0',
      initial_balances: startLate,
      terms: {
        accommodation: vLate.terms.accommodation,
        deposit: vLate.terms.deposit,
        service_fee: vLate.terms.service_fee,
        total: vLate.terms.total,
        host_payout: vLate.terms.v2!.host_payout,
        late_cancel_host_amount: vLate.terms.late_cancel_host_amount,
        policy: vLate.terms.policy,
      },
      authorised_amount: '400',
      locked_amounts: lateRuns.map(r => r.locked),
      outcomes: lateRuns.map(r => r.outcome),
      accommodation_payout_net: '120',
      deposit_refund: '125',
      host_service_fee: '5',
      guest_refund_total: '275',
      arbitration_award: null,
      final_balances: endLate,
      deltas_micros: dmLate,
      conservation_sum_micros: String(sumMicros(dmLate)),
      receipt_counts: { guest: rcG, host: rcH, ops: rcO },
      rave_count: lateRuns.length,
    });
  } finally {
    await stack.retire(gLate).catch(() => {});
    await restartIfHeavy();
  }

  // Stay dispute with low award (2 < service fee 5): fee = min(5, 2) = 2, host = 0, guest = 398!
  const startDisp = await balances(stack, [], '1');
  const { listing: lDisp, policyRevision: prDisp } = await createV2ListingAndPolicy('EUR', {
    nightly: 125,
    cleaning: 25,
    deposit: '125',
    policy: 'Flexible',
  });
  const { request: rDisp, view: vDisp } = await quoteRequestAcceptV2(lDisp, prDisp, 'EUR', { startInDays: 15, nights: 2 });
  await authorisePayment(ctx(stack.guest), vDisp, stack.services.EUR.service);
  const lockedDisp = await executeUntil(stack, rDisp, 'locked');
  await sendEscrowSignal(ctx(stack.guest), lockedDisp, 'dispute', 'heating failed', 'safety');
  await executeUntil(stack, rDisp, 'disputed');
  // Excessive award (> 400) refused.
  await runExecutorPass(
    { ...ctx(stack.ops), service: stack.services.EUR.service, services: allServices() },
    { resolutions: new Map([[b64(rDisp), '401']]) },
  );
  assert.equal((await paymentView(stack.ops, rDisp)).state.last_outcome, 'disputed');

  const resolved = await executeUntil(stack, rDisp, 'dispute_resolved', new Map([[b64(rDisp), '2']]));
  const rcGd = await collectCount(stack.guest, 1);
  const rcOd = await collectCount(stack.ops, 1);
  const endDisp = await balances(stack, [], '1');
  const dmDisp = deltaMicros(startDisp, endDisp);
  assert.equal(dmDisp.host, '0');
  assert.equal(dmDisp['holohomes-ops'], String(2n * 1_000_000n));
  assert.equal(dmDisp.guest, String(-2n * 1_000_000n));
  const dispRuns = await escrowHistory(stack.ops.unyt, resolved);
  assert.deepEqual(dispRuns.flatMap(r => r.problems), []);
  recordScenario({
    name: 'track1_stay_dispute_low_award_EUR',
    track: 'full_holohomes_real_clock',
    currency: 'HHT-EUR',
    unit: '1',
    initial_balances: startDisp,
    terms: {
      accommodation: vDisp.terms.accommodation,
      deposit: vDisp.terms.deposit,
      service_fee: vDisp.terms.service_fee,
      total: vDisp.terms.total,
      host_payout: vDisp.terms.v2!.host_payout,
      late_cancel_host_amount: vDisp.terms.late_cancel_host_amount,
      policy: vDisp.terms.policy,
    },
    authorised_amount: '400',
    locked_amounts: dispRuns.map(r => r.locked),
    outcomes: dispRuns.map(r => r.outcome),
    accommodation_payout_net: '0',
    deposit_refund: '0',
    host_service_fee: '2',
    guest_refund_total: '398',
    arbitration_award: '2',
    final_balances: endDisp,
    deltas_micros: dmDisp,
    conservation_sum_micros: String(sumMicros(dmDisp)),
    receipt_counts: { guest: rcGd, host: 0, ops: rcOd },
    rave_count: dispRuns.length,
  });
});

// ── Track 2: Exact production v2 template on real pinned Unyt DNA (deterministic deadlines) ─

test('Track 2: Scenario C checkout partial unlock + early deposit release across GBP, EUR, USD', async () => {
  for (const unit of HHT_UNITS) {
    const fiat = unit.fiat;
    const g = await stack.addParticipant(`t2-c-${fiat.toLowerCase()}`);
    try {
      const startBal = await balances(stack, [g], unit.index);
      const { agreement, ref, terms } = await createDirectV2Agreement(fiat, g, {
        accommodation: '275', // 250 accommodation + 25 cleaning
        deposit: '125',
        serviceFee: '5',
      });
      await g.unyt.createParkedSpend({
        ea_id: agreement,
        ct_role_id: 'guest_spender',
        amount: { [unit.index]: '400' },
        executor: b64(stack.ops.key),
      });
      const lock = await runRave(agreement, fiat, 'locked');
      assert.deepEqual(lock.rave.output.locked, { [unit.index]: '400' });

      // Checkout after check_in_at -> PARTIAL UNLOCK! Host 270, Fee 5, Deposit 125 stays locked!
      await parkSignal(g, 'guest', agreement, ref, 'checkout');
      const settle = await runRave(agreement, fiat, 'accommodation_settled');
      assert.deepEqual(settle.rave.output.locked, { [unit.index]: '125' }, 'deposit MUST remain locked in Unyt DNA');
      assert.equal(settle.cv.phase, 'inspection');
      assert.equal(settle.cv.paid_host, '270');
      assert.equal(settle.cv.paid_fee, '5');

      // Early release by host -> Deposit 125 returned to guest, escrow closes!
      await parkSignal(stack.host, 'host', agreement, ref, 'release_deposit');
      const release = await runRave(agreement, fiat, 'deposit_released');
      assert.equal(release.cv.phase, 'closed');
      assert.equal(release.cv.paid_guest, '125');

      const rcG = await collectCount(g, 1);
      const rcH = await collectCount(stack.host, 1);
      const rcO = await collectCount(stack.ops, 1);

      // Late payment parked after close MUST be returned (`late_payment_returned`).
      await g.unyt.createParkedSpend({
        ea_id: agreement,
        ct_role_id: 'guest_spender',
        amount: { [unit.index]: '10' },
        executor: b64(stack.ops.key),
      });
      const lateRet = await runRave(agreement, fiat, 'late_payment_returned');
      assert.equal(lateRet.cv.paid_guest, '10');
      await collectCount(g, 1);

      const endBal = await balances(stack, [g], unit.index);
      const dm = deltaMicros(startBal, endBal);
      assert.equal(dm[g.name], String(-275n * 1_000_000n), `${fiat} guest final cost = 275`);
      assert.equal(dm.host, String(270n * 1_000_000n), `${fiat} host payout = 270`);
      assert.equal(dm['holohomes-ops'], String(5n * 1_000_000n), `${fiat} service fee = 5`);

      const txs = await stack.ops.unyt.call<UnytTransaction[]>('get_raves_for_smart_agreement', raw(agreement));
      recordScenario({
        name: `track2_scenario_c_partial_unlock_early_release_${fiat}`,
        track: 'real_unyt_direct_deterministic_deadlines',
        currency: unit.currency,
        unit: unit.index,
        initial_balances: startBal,
        terms: {
          accommodation: terms.accommodation,
          deposit: terms.deposit,
          service_fee: terms.service_fee,
          total: terms.total,
          host_payout: terms.host_payout,
          late_cancel_host_amount: terms.late_cancel_host_amount,
          policy: terms.policy,
        },
        authorised_amount: '400',
        locked_amounts: ['400', '125', '0', '0'],
        outcomes: ['locked', 'accommodation_settled', 'deposit_released', 'late_payment_returned'],
        accommodation_payout_net: '270',
        deposit_refund: '125',
        host_service_fee: '5',
        guest_refund_total: '125',
        arbitration_award: null,
        final_balances: endBal,
        deltas_micros: dm,
        conservation_sum_micros: String(sumMicros(dm)),
        receipt_counts: { guest: rcG + 1, host: rcH, ops: rcO },
        rave_count: txs.length,
      });
    } finally {
      await stack.retire(g).catch(() => {});
      await restartIfHeavy();
    }
  }
});

test('Track 2: partial damage claim, excessive claim refusal, guest accept, dispute & arbitration on real Unyt DNA', async () => {
  // 1. Partial claim accepted by guest (claim 40 of 125 deposit)
  const g1 = await stack.addParticipant('t2-claim-gbp');
  try {
    const s1 = await balances(stack, [g1], '0');
    const d1 = await createDirectV2Agreement('GBP', g1);
    await g1.unyt.createParkedSpend({ ea_id: d1.agreement, ct_role_id: 'guest_spender', amount: { '0': '400' }, executor: b64(stack.ops.key) });
    await runRave(d1.agreement, 'GBP', 'locked');
    await parkSignal(g1, 'guest', d1.agreement, d1.ref, 'checkout');
    await runRave(d1.agreement, 'GBP', 'accommodation_settled');
    // Excessive claim (> 125) MUST be refused by real Unyt execution.
    await parkSignal(stack.host, 'host', d1.agreement, d1.ref, 'claim_deposit', { amount: '126', category: 'damage' });
    let excessErr = '';
    for (let i = 0; i < 30 && !excessErr; i++) {
      try {
        await stack.ops.unyt.executeRave({ ea_id: d1.agreement, global_definition: d1.svc.service.global_definition, executor_inputs: {} });
        assert.fail('must refuse excessive claim');
      } catch (e) {
        const m = String((e as Error).message ?? e);
        if (/cannot exceed the deposit/.test(m)) excessErr = m;
        else if (/must refuse/.test(m)) throw e;
        else await sleep(1500);
      }
    }
    assert.match(excessErr, /cannot exceed the deposit/);

    // Valid claim 40 (zero allocations, lock stays 125!)
    await parkSignal(stack.host, 'host', d1.agreement, d1.ref, 'claim_deposit', { amount: '40', category: 'damage' });
    const c1 = await runRave(d1.agreement, 'GBP', 'deposit_claimed');
    assert.deepEqual(c1.rave.output.locked, { '0': '125' });
    await parkSignal(g1, 'guest', d1.agreement, d1.ref, 'accept_claim');
    await runRave(d1.agreement, 'GBP', 'deposit_claim_settled');
    const rc1G = await collectCount(g1, 1);
    const rc1H = await collectCount(stack.host, 2);
    const rc1O = await collectCount(stack.ops, 1);
    const e1 = await balances(stack, [g1], '0');
    const dm1 = deltaMicros(s1, e1);
    assert.equal(dm1.host, String(310n * 1_000_000n));
    assert.equal(dm1[g1.name], String(-315n * 1_000_000n));
    assert.equal(dm1['holohomes-ops'], String(5n * 1_000_000n));
    recordScenario({
      name: 'track2_partial_claim_accepted_GBP',
      track: 'real_unyt_direct_deterministic_deadlines',
      currency: 'HHT-GBP',
      unit: '0',
      initial_balances: s1,
      terms: {
        accommodation: d1.terms.accommodation,
        deposit: d1.terms.deposit,
        service_fee: d1.terms.service_fee,
        total: d1.terms.total,
        host_payout: d1.terms.host_payout,
        late_cancel_host_amount: d1.terms.late_cancel_host_amount,
        policy: d1.terms.policy,
      },
      authorised_amount: '400',
      locked_amounts: ['400', '125', '125', '0'],
      outcomes: ['locked', 'accommodation_settled', 'deposit_claimed', 'deposit_claim_settled'],
      accommodation_payout_net: '270',
      deposit_refund: '85',
      host_service_fee: '5',
      guest_refund_total: '85',
      arbitration_award: null,
      final_balances: e1,
      deltas_micros: dm1,
      conservation_sum_micros: String(sumMicros(dm1)),
      receipt_counts: { guest: rc1G, host: rc1H, ops: rc1O },
      rave_count: 4,
    });
  } finally {
    await stack.retire(g1).catch(() => {});
    await restartIfHeavy();
  }

  // 2. Disputed claim resolved by arbitration (claim 40, award 25, 41 refused!)
  const g2 = await stack.addParticipant('t2-disp-usd');
  try {
    const s2 = await balances(stack, [g2], '2');
    const d2 = await createDirectV2Agreement('USD', g2);
    await g2.unyt.createParkedSpend({ ea_id: d2.agreement, ct_role_id: 'guest_spender', amount: { '2': '400' }, executor: b64(stack.ops.key) });
    await runRave(d2.agreement, 'USD', 'locked');
    await parkSignal(g2, 'guest', d2.agreement, d2.ref, 'checkout');
    await runRave(d2.agreement, 'USD', 'accommodation_settled');
    await parkSignal(stack.host, 'host', d2.agreement, d2.ref, 'claim_deposit', { amount: '40', category: 'extra_cleaning' });
    await runRave(d2.agreement, 'USD', 'deposit_claimed');
    await parkSignal(g2, 'guest', d2.agreement, d2.ref, 'dispute', { reason: 'dispute claim' });
    await runRave(d2.agreement, 'USD', 'deposit_disputed');
    // Award > claim refused
    await assert.rejects(
      stack.ops.unyt.executeRave({
        ea_id: d2.agreement,
        global_definition: d2.svc.service.global_definition,
        executor_inputs: { resolution_host_amount: '41' },
      }),
      /between 0 and the claim/,
    );
    await runRave(d2.agreement, 'USD', 'deposit_dispute_resolved', { resolution_host_amount: '25' });
    const rc2G = await collectCount(g2, 1);
    const rc2H = await collectCount(stack.host, 2);
    const rc2O = await collectCount(stack.ops, 1);
    const e2 = await balances(stack, [g2], '2');
    const dm2 = deltaMicros(s2, e2);
    assert.equal(dm2.host, String(295n * 1_000_000n));
    assert.equal(dm2[g2.name], String(-300n * 1_000_000n));
    assert.equal(dm2['holohomes-ops'], String(5n * 1_000_000n));
    recordScenario({
      name: 'track2_deposit_claim_disputed_arbitration_USD',
      track: 'real_unyt_direct_deterministic_deadlines',
      currency: 'HHT-USD',
      unit: '2',
      initial_balances: s2,
      terms: {
        accommodation: d2.terms.accommodation,
        deposit: d2.terms.deposit,
        service_fee: d2.terms.service_fee,
        total: d2.terms.total,
        host_payout: d2.terms.host_payout,
        late_cancel_host_amount: d2.terms.late_cancel_host_amount,
        policy: d2.terms.policy,
      },
      authorised_amount: '400',
      locked_amounts: ['400', '125', '125', '125', '0'],
      outcomes: ['locked', 'accommodation_settled', 'deposit_claimed', 'deposit_disputed', 'deposit_dispute_resolved'],
      accommodation_payout_net: '270',
      deposit_refund: '100',
      host_service_fee: '5',
      guest_refund_total: '100',
      arbitration_award: '25',
      final_balances: e2,
      deltas_micros: dm2,
      conservation_sum_micros: String(sumMicros(dm2)),
      receipt_counts: { guest: rc2G, host: rc2H, ops: rc2O },
      rave_count: 5,
    });
  } finally {
    await stack.retire(g2).catch(() => {});
    await restartIfHeavy();
  }

  // 3. Host inactivity auto-release (inspection_ends elapsed)
  const g3 = await stack.addParticipant('t2-inact-eur');
  try {
    const s3 = await balances(stack, [g3], '1');
    const d3 = await createDirectV2Agreement('EUR', g3, { inspectionEnds: nowMicros() - 5 * 60_000_000 });
    await g3.unyt.createParkedSpend({ ea_id: d3.agreement, ct_role_id: 'guest_spender', amount: { '1': '400' }, executor: b64(stack.ops.key) });
    await runRave(d3.agreement, 'EUR', 'locked');
    await parkSignal(g3, 'guest', d3.agreement, d3.ref, 'checkout');
    await runRave(d3.agreement, 'EUR', 'accommodation_settled');
    await runRave(d3.agreement, 'EUR', 'deposit_released');
    const rc3G = await collectCount(g3, 1);
    const rc3H = await collectCount(stack.host, 1);
    const rc3O = await collectCount(stack.ops, 1);
    const e3 = await balances(stack, [g3], '1');
    const dm3 = deltaMicros(s3, e3);
    assert.equal(dm3.host, String(270n * 1_000_000n));
    assert.equal(dm3[g3.name], String(-275n * 1_000_000n));
    assert.equal(dm3['holohomes-ops'], String(5n * 1_000_000n));
    recordScenario({
      name: 'track2_host_inactivity_auto_release_EUR',
      track: 'real_unyt_direct_deterministic_deadlines',
      currency: 'HHT-EUR',
      unit: '1',
      initial_balances: s3,
      terms: {
        accommodation: d3.terms.accommodation,
        deposit: d3.terms.deposit,
        service_fee: d3.terms.service_fee,
        total: d3.terms.total,
        host_payout: d3.terms.host_payout,
        late_cancel_host_amount: d3.terms.late_cancel_host_amount,
        policy: d3.terms.policy,
      },
      authorised_amount: '400',
      locked_amounts: ['400', '125', '0'],
      outcomes: ['locked', 'accommodation_settled', 'deposit_released'],
      accommodation_payout_net: '270',
      deposit_refund: '125',
      host_service_fee: '5',
      guest_refund_total: '125',
      arbitration_award: null,
      final_balances: e3,
      deltas_micros: dm3,
      conservation_sum_micros: String(sumMicros(dm3)),
      receipt_counts: { guest: rc3G, host: rc3H, ops: rc3O },
      rave_count: 3,
    });
  } finally {
    await stack.retire(g3).catch(() => {});
    await restartIfHeavy();
  }

  // 4. Zero-deposit direct settlement
  const g4 = await stack.addParticipant('t2-zerodep-gbp');
  try {
    const s4 = await balances(stack, [g4], '0');
    const d4 = await createDirectV2Agreement('GBP', g4, { deposit: '0' });
    await g4.unyt.createParkedSpend({ ea_id: d4.agreement, ct_role_id: 'guest_spender', amount: { '0': '275' }, executor: b64(stack.ops.key) });
    await runRave(d4.agreement, 'GBP', 'locked');
    await parkSignal(g4, 'guest', d4.agreement, d4.ref, 'checkout');
    await runRave(d4.agreement, 'GBP', 'settled');
    const rc4H = await collectCount(stack.host, 1);
    const rc4O = await collectCount(stack.ops, 1);
    const e4 = await balances(stack, [g4], '0');
    const dm4 = deltaMicros(s4, e4);
    assert.equal(dm4.host, String(270n * 1_000_000n));
    assert.equal(dm4[g4.name], String(-275n * 1_000_000n));
    assert.equal(dm4['holohomes-ops'], String(5n * 1_000_000n));
    recordScenario({
      name: 'track2_zero_deposit_direct_settle_GBP',
      track: 'real_unyt_direct_deterministic_deadlines',
      currency: 'HHT-GBP',
      unit: '0',
      initial_balances: s4,
      terms: {
        accommodation: d4.terms.accommodation,
        deposit: d4.terms.deposit,
        service_fee: d4.terms.service_fee,
        total: d4.terms.total,
        host_payout: d4.terms.host_payout,
        late_cancel_host_amount: d4.terms.late_cancel_host_amount,
        policy: d4.terms.policy,
      },
      authorised_amount: '275',
      locked_amounts: ['275', '0'],
      outcomes: ['locked', 'settled'],
      accommodation_payout_net: '270',
      deposit_refund: '0',
      host_service_fee: '5',
      guest_refund_total: '0',
      arbitration_award: null,
      final_balances: e4,
      deltas_micros: dm4,
      conservation_sum_micros: String(sumMicros(dm4)),
      receipt_counts: { guest: 0, host: rc4H, ops: rc4O },
      rave_count: 2,
    });
  } finally {
    await stack.retire(g4).catch(() => {});
    await restartIfHeavy();
  }

  // 5. Expired after lock_deadline -> full return
  const g5 = await stack.addParticipant('t2-expired-gbp');
  try {
    const s5 = await balances(stack, [g5], '0');
    const d5 = await createDirectV2Agreement('GBP', g5, {
      paymentDeadline: nowMicros() - 20 * 60_000_000,
      lockDeadline: nowMicros() - 10 * 60_000_000,
    });
    await g5.unyt.createParkedSpend({ ea_id: d5.agreement, ct_role_id: 'guest_spender', amount: { '0': '400' }, executor: b64(stack.ops.key) });
    await runRave(d5.agreement, 'GBP', 'expired');
    const rc5G = await collectCount(g5, 1);
    const e5 = await balances(stack, [g5], '0');
    const dm5 = deltaMicros(s5, e5);
    assert.equal(dm5[g5.name], '0');
    recordScenario({
      name: 'track2_expired_after_lock_deadline_GBP',
      track: 'real_unyt_direct_deterministic_deadlines',
      currency: 'HHT-GBP',
      unit: '0',
      initial_balances: s5,
      terms: {
        accommodation: d5.terms.accommodation,
        deposit: d5.terms.deposit,
        service_fee: d5.terms.service_fee,
        total: d5.terms.total,
        host_payout: d5.terms.host_payout,
        late_cancel_host_amount: d5.terms.late_cancel_host_amount,
        policy: d5.terms.policy,
      },
      authorised_amount: '400',
      locked_amounts: ['0'],
      outcomes: ['expired'],
      accommodation_payout_net: '0',
      deposit_refund: '0',
      host_service_fee: '0',
      guest_refund_total: '400',
      arbitration_award: null,
      final_balances: e5,
      deltas_micros: dm5,
      conservation_sum_micros: String(sumMicros(dm5)),
      receipt_counts: { guest: rc5G, host: 0, ops: 0 },
      rave_count: 1,
    });
  } finally {
    await stack.retire(g5).catch(() => {});
  }
});

// Keep imports referenced for strict TS checks
void accountEscrow;
void verifyTransactions;
void balance;
void unitAmount;
void (undefined as unknown as BookingPaymentView);
