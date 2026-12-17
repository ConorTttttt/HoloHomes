/**
 * Escrow recovery, executor resilience and fund safety on the REAL pinned Unyt runtime and the
 * real HoloHomes hApp (docs/ESCROW_RECOVERY.md). Nothing is mocked.
 *
 * Outages are produced two ways, and each test says which:
 * - "agent offline": the agent's two apps are disabled on the conductor (its cells stop
 *   answering and acting), then enabled again;
 * - "process restart": the conductor process is killed and a new one started on the same data
 *   (TEST 15), and executor restarts are fresh executor contexts with no carried state.
 *
 * Every financial scenario checks conservation of value from the verified Unyt record, and
 * receipts (collection into ledgers) separately from agreement-level outcomes.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, afterEach, before, test } from 'node:test';
import {
  authorisePayment,
  buildEscrowAgreement,
  runExecutorPass,
  sendEscrowSignal,
  type BookingPaymentView,
  type BookingViewWithLifecycle,
} from '../../lib/escrow.ts';
import { RetryTracker } from '../../lib/retry.ts';
import {
  accountEscrow,
  assessRecovery,
  completeReceipts,
  findOrphanPayment,
  participantReconcile,
  pendingReceipts,
  recoveryMessage,
  recoveryReport,
  resumeAuthorisation,
  spendStanding,
  verifiedHistory,
  LEGACY_ESCROW_PROFILE,
} from '../../lib/recovery.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { b64, raw, toMicros, unitAmount } from '../../lib/transactor.ts';
import { createCottage, liveStack, paymentView, requestAndAccept, retry, sleep, until } from './helpers.ts';

let stack: Stack;
let n = 0;
before(async () => {
  stack = await liveStack('recovery2');
});
after(async () => {
  await stack?.stop();
});

const ctxOf = (p: Participant) => ({ hh: p.hh, unyt: p.unyt });
const exCtx = () => ({ ...ctxOf(stack.ops), service: stack.service });
const UNIT = '0';

/** Each scenario gets its own guest, so ledgers and credit limits never interfere. */
// Every test gets its own participants; they are retired when it ends. Each runs two cells, and
// keeping ~20 of them on one conductor costs several GB. TEST 16 reads only through the executor.
const inTest: Participant[] = [];
const addForTest = async (name: string) => {
  const p = await stack.addParticipant(name);
  inTest.push(p);
  return p;
};
const freshGuest = () => addForTest(`guest-r${++n}`);
// The conductor's memory grows with every test and is only released by a process restart
// (~1 GB per test here; a full run would need >13 GB). Restarting on the persisted data between
// tests keeps the suite bounded; TESTs 14 and 15 show that a restart preserves everything.
const MAX_CONDUCTOR_RSS_MB = Number(process.env.HH_TEST_MAX_CONDUCTOR_MB ?? 3000);
const conductorRssMb = () => {
  try {
    const status = readFileSync(`/proc/${stack.conductor.pid}/status`, 'utf8');
    return Number(/VmRSS:\s+(\d+) kB/.exec(status)?.[1] ?? 0) / 1024;
  } catch {
    return 0; // not Linux, or already gone
  }
};
afterEach(async () => {
  for (const p of inTest.splice(0)) await stack.retire(p).catch(() => {});
  const rss = conductorRssMb();
  if (rss > MAX_CONDUCTOR_RSS_MB) {
    console.log(`# conductor RSS ${rss.toFixed(0)} MB > ${MAX_CONDUCTOR_RSS_MB} MB: restarting it on its persisted data`);
    await stack.restart();
  }
});

const setOnline = async (p: Participant, online: boolean) => {
  for (const app of [`unyt-${p.name}`, `holohomes-${p.name}`]) {
    // Retried: just after a conductor restart the admin API can report a transient "database is locked".
    await retry(`${online ? 'enable' : 'disable'} ${app}`, () =>
      online
        ? stack.conductor.admin.enableApp({ installed_app_id: app })
        : stack.conductor.admin.disableApp({ installed_app_id: app }),
      10,
      500,
    );
  }
};

const ledger = async (ps: Participant[], unit = UNIT) => {
  const out: Record<string, bigint> = {};
  for (const p of ps) out[p.name] = toMicros(unitAmount((await p.unyt.getLedger()).balance, unit));
  return out;
};
const deltaOf = (a: Record<string, bigint>, b: Record<string, bigint>) =>
  Object.fromEntries(Object.keys(b).map(k => [k, Number(b[k] - (a[k] ?? 0n)) / 1e6]));

const lifecycleOf = async (p: Participant, request: Uint8Array) => (await p.hh.getBooking(request))?.lifecycle ?? null;

async function booking(guest: Participant, opts: { startInDays: number; listing?: Uint8Array; serviceHash?: string } = { startInDays: 20 }) {
  const listing = opts.listing ?? (await createCottage(stack.host, { title: `Recovery cottage ${n}` }));
  const { request } = await requestAndAccept(stack, listing, { guest, startInDays: opts.startInDays, serviceHash: opts.serviceHash });
  return request;
}

/** Runs executor passes (a fresh executor each time: no carried state) until `ready` holds. */
async function executeUntil(request: Uint8Array, ready: (v: BookingPaymentView) => boolean, what: string) {
  return until(what, async () => {
    await runExecutorPass(exCtx());
    const v = await stack.ops.hh.getBookingPayment(request);
    return v && ready(v) ? v : null;
  });
}

async function payAndLock(guest: Participant, request: Uint8Array) {
  const { agreement } = await authorisePayment(ctxOf(guest), await paymentView(guest, request), stack.service);
  await executeUntil(request, v => v.state.payment_status === 'FundsLocked', 'lock');
  const locked = await paymentView(guest, request, v => v.state.payment_status === 'FundsLocked');
  return { agreement, locked };
}

/** Conservation of value for one booking from the verified Unyt record, as the guest reads it. */
async function assertConserved(guest: Participant, request: Uint8Array, expect: { in: string; host?: string; guest?: string; fee?: string; locked?: string }) {
  const v = await paymentView(guest, request);
  const history = await verifiedHistory(ctxOf(guest), v);
  assert.deepEqual(history.flatMap(h => h.problems), [], 'every RAVE matches the terms');
  const acc = accountEscrow(v, history);
  assert.ok(acc.balanced, `escrow balances: ${JSON.stringify(acc)}`);
  assert.equal(acc.paid_in, expect.in);
  if (expect.host !== undefined) assert.equal(acc.to_host, expect.host, 'host');
  if (expect.guest !== undefined) assert.equal(acc.to_guest, expect.guest, 'guest');
  if (expect.fee !== undefined) assert.equal(acc.to_fee, expect.fee, 'fee');
  if (expect.locked !== undefined) assert.equal(acc.still_locked, expect.locked, 'still locked');
  return { history, acc };
}

/** Collects payouts on `agreement` for each participant until their ledgers moved by `expect`. */
async function collectUntil(agreement: string, start: Record<string, bigint>, ps: Participant[], expect: Record<string, number>) {
  return until('payouts collected', async () => {
    for (const p of ps) await completeReceipts(ctxOf(p), agreement).catch(() => []);
    const d = deltaOf(start, await ledger(ps));
    return JSON.stringify(d) === JSON.stringify(expect) ? d : null;
  });
}

const outcomes = (h: { outcome: string }[]) => h.map(x => x.outcome);
const executedEvents = (v: BookingPaymentView) =>
  v.events.flatMap(e => (typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind ? [e.event.kind.EscrowExecuted.unyt_rave] : []));

// ─────────────────────────────────────────────────────────────────────────────────────────────

test('TEST 1 — executor offline before the lock: accurate pending status, then exactly one lock (agent offline)', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 20 });
  const start = await ledger([guest]);
  await setOnline(stack.ops, false);
  try {
    await authorisePayment(ctxOf(guest), await paymentView(guest, request), stack.service);
    const pending = await paymentView(guest, request, v => v.state.payment_status === 'AuthorisationPending');
    assert.equal(pending.state.booking_status, 'AwaitingPayment', 'not confirmed until locked');
    const lc = await lifecycleOf(guest, request);
    assert.ok(lc?.awaiting_executor, 'the lifecycle says the executor is awaited');
    const { assessment } = await participantReconcile(ctxOf(guest), pending, 'guest', lc);
    assert.equal(assessment.status, 'AwaitingExecution');
    assert.equal(assessment.outstanding, 'lock_pending');
    assert.equal(assessment.verified_outcome, null, 'no execution is claimed');
    const spend = pending.events.find(e => typeof e.event.kind === 'object' && 'PaymentAuthorised' in e.event.kind)!;
    assert.equal(await spendStanding(ctxOf(guest), (spend.event.kind as { PaymentAuthorised: { unyt_spend: string } }).PaymentAuthorised.unyt_spend), 'Parked');
  } finally {
    await setOnline(stack.ops, true);
  }
  const locked = await executeUntil(request, v => v.state.payment_status === 'FundsLocked', 'lock after restart');
  assert.equal(locked.state.booking_status, 'Confirmed');
  // More passes change nothing.
  await runExecutorPass(exCtx());
  await runExecutorPass(exCtx());
  const { history } = await assertConserved(guest, request, { in: '205', locked: '205' });
  assert.deepEqual(outcomes(history), ['locked'], 'exactly one lock');
  assert.deepEqual(deltaOf(start, await ledger([guest])), { [guest.name]: -205 });
});

test('TEST 2 — interrupted after the lock: the RAVE is discovered and recorded, never run again', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 24 });
  const { agreement } = await authorisePayment(ctxOf(guest), await paymentView(guest, request), stack.service);
  // The executor runs the agreement and "crashes" before writing the HoloHomes event.
  await until('raw execution', async () =>
    stack.ops.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} }).then(() => true, () => null),
  );
  const lagging = await paymentView(guest, request);
  assert.equal(lagging.state.payment_status, 'AuthorisationPending');
  // The guest can already verify the lock on Unyt, without the executor (capability Q13).
  const { assessment } = await participantReconcile(ctxOf(guest), lagging, 'guest', await lifecycleOf(guest, request));
  assert.equal(assessment.status, 'Synchronising');
  assert.equal(assessment.outstanding, 'lock_not_recorded');
  assert.equal(assessment.verified_outcome, 'locked');
  assert.ok(assessment.financial_outcome_verified);
  // A restarted executor (fresh context) records it and runs nothing.
  const results = await runExecutorPass(exCtx());
  const mine = results.filter(r => r.booking === b64(request));
  assert.ok(mine.some(r => r.action === 'recorded' && r.outcome === 'locked'), JSON.stringify(mine));
  assert.ok(!mine.some(r => r.action === 'executed'), 'the lock is not executed a second time');
  const v = await paymentView(stack.ops, request, x => x.state.payment_status === 'FundsLocked');
  assert.equal(executedEvents(v).length, 1);
  const { history } = await assertConserved(guest, request, { in: '205', locked: '205' });
  assert.deepEqual(outcomes(history), ['locked']);
});

test('TEST 3 — executor offline during checkout: settlement stays pending, then settles exactly once', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 28 });
  const { locked } = await payAndLock(guest, request);
  const start = await ledger([guest, stack.host, stack.ops]);
  await setOnline(stack.ops, false);
  try {
    await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
    const pending = await paymentView(guest, request, v => v.state.payment_status === 'SettlementPending');
    assert.equal(pending.state.booking_status, 'SettlementPending');
    await sleep(3000);
    const { history } = await assertConserved(guest, request, { in: '205', locked: '205', host: '0' });
    assert.deepEqual(outcomes(history), ['locked'], 'nothing settled while the executor is away');
    const lc = await lifecycleOf(guest, request);
    const a = assessRecovery({ view: pending, history, lifecycle: lc, viewer: 'guest' });
    assert.equal(a.outstanding, 'settlement_pending');
    assert.ok(['AwaitingExecution', 'ExecutorUnavailable'].includes(a.status));
  } finally {
    await setOnline(stack.ops, true);
  }
  await executeUntil(request, v => v.state.payment_status === 'Settled', 'settled');
  for (let i = 0; i < 3; i++) await runExecutorPass(exCtx());
  const { history } = await assertConserved(guest, request, { in: '205', host: '150', guest: '50', fee: '5', locked: '0' });
  assert.deepEqual(outcomes(history), ['locked', 'settled'], 'settled exactly once');
  const agreement = (await paymentView(guest, request)).state.unyt_agreement!;
  // Agreement-level outcome above; ledger level (receipts) here, separately.
  await collectUntil(agreement, start, [guest, stack.host, stack.ops], { [guest.name]: 50, host: 150, 'holohomes-ops': 5 });
});

test('TEST 4 — executor offline during cancellation: no false refund, then the policy outcome', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 30 });
  const { locked } = await payAndLock(guest, request);
  await setOnline(stack.ops, false);
  try {
    const sent = await sendEscrowSignal(ctxOf(guest), locked, 'cancel', 'plans changed');
    assert.ok(sent.mirrored, 'cancellation mirrored on HoloHomes');
    const lc = await until('cancellation pending', async () => {
      const l = await lifecycleOf(guest, request);
      return l?.status === 'CancellationPending' ? l : null;
    });
    assert.equal(lc.payment_status, 'FundsLocked', 'the money is still locked');
    const v = await paymentView(guest, request);
    assert.notEqual(v.state.payment_status, 'Refunded', 'no refund is claimed');
    const { assessment } = await participantReconcile(ctxOf(guest), v, 'guest', lc);
    assert.equal(assessment.outstanding, 'cancellation_pending');
    const msg = recoveryMessage(assessment, 'guest', 'HHT-GBP');
    assert.ok(!msg || !/refund has been executed/i.test(msg.title), 'never says the refund happened');
  } finally {
    await setOnline(stack.ops, true);
  }
  const done = await executeUntil(request, v => v.state.payment_status === 'Refunded', 'refunded');
  assert.equal(done.state.booking_status, 'Cancelled');
  assert.equal(done.state.last_outcome, 'guest_cancelled_full_refund');
  await assertConserved(guest, request, { in: '205', guest: '205', host: '0', fee: '0', locked: '0' });
});

test('TEST 5 — interrupted settlement recording: reconciliation records it and moves no money', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 34 });
  const { agreement, locked } = await payAndLock(guest, request);
  await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
  await until('raw settlement', async () =>
    stack.ops.unyt
      .executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} })
      .then(([r]) => ((r.output.computed_values as Record<string, string>).outcome === 'settled' ? true : null), () => null),
  );
  const ps = [guest, stack.host, stack.ops];
  const before = await ledger(ps);
  const lagging = await paymentView(stack.ops, request);
  assert.equal(lagging.state.payment_status, 'SettlementPending', 'HoloHomes has not heard of the settlement');
  const results = (await runExecutorPass(exCtx())).filter(r => r.booking === b64(request));
  assert.ok(results.some(r => r.action === 'recorded' && r.outcome === 'settled'), JSON.stringify(results));
  assert.ok(!results.some(r => r.action === 'executed'));
  assert.deepEqual(await ledger(ps), before, 'reconciliation changed no balance');
  await paymentView(guest, request, v => v.state.payment_status === 'Settled');
  const { history } = await assertConserved(guest, request, { in: '205', host: '150', guest: '50', fee: '5', locked: '0' });
  assert.deepEqual(outcomes(history), ['locked', 'settled']);
});

test('TEST 6 — missing receipt: a recipient offline at settlement collects once on return', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 38 });
  const { agreement, locked } = await payAndLock(guest, request);
  const hostBefore = (await ledger([stack.host]))[stack.host.name];
  await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
  await setOnline(stack.host, false);
  try {
    await executeUntil(request, v => v.state.payment_status === 'Settled', 'settled while the host is offline');
  } finally {
    await setOnline(stack.host, true);
  }
  // The host's reconnected client discovers the payout addressed to it.
  const v = await paymentView(stack.host, request, x => x.state.payment_status === 'Settled');
  const pending = await until('host sees its payout', async () => {
    const p = await pendingReceipts(ctxOf(stack.host), agreement);
    return p.length ? p : null;
  });
  const before = assessRecovery({ view: v, history: await verifiedHistory(ctxOf(stack.host), v), lifecycle: await lifecycleOf(stack.host, request), pending, viewer: 'host' });
  assert.equal(before.status, 'ReceiptPending');
  assert.equal(before.receipt_pending, '150');
  assert.match(recoveryMessage(before, 'host', 'HHT-GBP')!.body, /150 HHT-GBP is waiting for your account/);
  assert.equal((await completeReceipts(ctxOf(stack.host), agreement)).length, 1);
  assert.equal((await completeReceipts(ctxOf(stack.host), agreement)).length, 0, 'a second completion collects nothing');
  assert.equal((await ledger([stack.host]))[stack.host.name] - hostBefore, 150_000_000n, 'credited exactly once');
  const { assessment } = await participantReconcile(ctxOf(stack.host), v, 'host', await lifecycleOf(stack.host, request));
  assert.equal(assessment.receipt_pending, '0');
});

test('TEST 6b — duplicate receipts: concurrent and repeated receipts for one payout credit it once (Unyt, not the client)', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 40 });
  const { agreement, locked } = await payAndLock(guest, request);
  const hostBefore = (await ledger([stack.host]))[stack.host.name];
  await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
  await setOnline(stack.host, false);
  try {
    await executeUntil(request, v => v.state.payment_status === 'Settled', 'settled while the host is offline');
  } finally {
    await setOnline(stack.host, true);
  }
  const [rave] = await until('host sees its payout', async () => {
    const p = await pendingReceipts(ctxOf(stack.host), agreement);
    return p.length ? p : null;
  });
  // Straight to Unyt, past the app's one-collection-at-a-time guard: two devices racing.
  const raced = await Promise.allSettled([0, 1, 2].map(() => stack.host.unyt.createReceiptFromRave(rave.id, 'race')));
  const written = raced.filter(r => r.status === 'fulfilled').length;
  // And later, a stale client trying again.
  const again = await stack.host.unyt.createReceiptFromRave(rave.id, 'repeat').then(() => 'written', (e: Error) => e.message);
  const credited = (await ledger([stack.host]))[stack.host.name] - hostBefore;
  console.log(`[TEST 6b] concurrent receipts written: ${written}/3; repeat: ${again === 'written' ? 'written' : `refused (${again.slice(0, 120)})`}; credited ${credited}`);
  assert.equal(credited, 150_000_000n, 'the 150 payout is credited exactly once');
  assert.notEqual(again, 'written', 'Unyt refuses a receipt for a payout already collected');
  assert.equal((await pendingReceipts(ctxOf(stack.host), agreement)).length, 0);
  assert.deepEqual(await completeReceipts(ctxOf(stack.host), agreement), [], 'the app has nothing left to collect');
});

test('TEST 7 — duplicate recovery requests: repeated and parallel passes settle once', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 42 });
  const { locked } = await payAndLock(guest, request);
  await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
  await paymentView(stack.ops, request, v => v.state.payment_status === 'SettlementPending');
  await Promise.allSettled([0, 1, 2, 3, 4].map(() => runExecutorPass(exCtx())));
  for (let i = 0; i < 3; i++) await runExecutorPass(exCtx());
  const v = await paymentView(stack.ops, request, x => x.state.payment_status === 'Settled');
  const { history } = await assertConserved(guest, request, { in: '205', host: '150', guest: '50', fee: '5', locked: '0' });
  assert.deepEqual(outcomes(history), ['locked', 'settled'], 'one lock, one settlement');
  const recorded = executedEvents(v);
  assert.equal(new Set(recorded).size, recorded.length, 'no RAVE recorded twice on HoloHomes');
  assert.deepEqual(new Set(recorded), new Set(history.map(h => h.rave)));
});

test('TEST 8 — concurrent execution: the executor races itself and a secondary agent; one run wins', async () => {
  const guest = await freshGuest();
  const secondary = await addForTest('holohomes-recovery');
  const request = await booking(guest, { startInDays: 46 });
  const { agreement } = await authorisePayment(ctxOf(guest), await paymentView(guest, request), stack.service);
  await until('executor sees the payment', async () => ((await stack.ops.unyt.call<unknown[]>('get_parked_links_by_ea', raw(agreement))).length ? true : null));
  const run = (p: Participant) => p.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} });
  const settled = await Promise.allSettled([run(stack.ops), run(stack.ops), run(secondary), run(stack.ops), run(secondary)]);
  const ok = settled.filter(r => r.status === 'fulfilled');
  assert.equal(ok.length, 1, `exactly one run commits: ${settled.map(r => (r.status === 'fulfilled' ? 'ok' : String((r.reason as Error)?.message).slice(0, 80))).join(' | ')}`);
  await runExecutorPass(exCtx());
  const { history } = await assertConserved(guest, request, { in: '205', locked: '205' });
  assert.deepEqual(outcomes(history), ['locked']);
  assert.ok(history.every(h => h.executor === b64(stack.ops.key)), 'only the authorised executor authored RAVEs');
});

test('TEST 9 — recovery attempts before any deadline are refused by Unyt, not by the UI', async () => {
  const guest = await freshGuest();
  const secondary = await addForTest(`holohomes-recovery-${n}`);
  const request = await booking(guest, { startInDays: 50 });
  const { agreement, locked } = await payAndLock(guest, request);
  const ps = [guest, stack.host, stack.ops];
  const before = await ledger(ps);
  for (const p of [guest, stack.host, secondary]) {
    await assert.rejects(
      p.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: { resolution_host_amount: '0' } }),
      /no payment has been parked|authorized executor|not.*executor/i,
      `${p.name} cannot run the escrow`,
    );
  }
  await assert.rejects(authorisePayment(ctxOf(guest), locked, stack.service), /already FundsLocked/);
  assert.deepEqual(await ledger(ps), before);
  await assertConserved(guest, request, { in: '205', locked: '205' });
});

test('TEST 10 — an open dispute cannot be bypassed: checkout, cancel and other runs release nothing', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 54 });
  const { agreement, locked } = await payAndLock(guest, request);
  await sendEscrowSignal(ctxOf(guest), locked, 'dispute', 'not as described');
  const disputed = await executeUntil(request, v => v.state.payment_status === 'Disputed', 'disputed');
  await sendEscrowSignal(ctxOf(guest), disputed, 'checkout');
  await sendEscrowSignal(ctxOf(stack.host), disputed, 'checkout');
  await sendEscrowSignal(ctxOf(guest), disputed, 'cancel', 'give it back');
  for (let i = 0; i < 3; i++) await runExecutorPass(exCtx());
  await assert.rejects(guest.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: { resolution_host_amount: '0' } }));
  const v = await paymentView(stack.ops, request);
  assert.equal(v.state.payment_status, 'Disputed');
  const { history } = await assertConserved(guest, request, { in: '205', locked: '205', host: '0', guest: '0' });
  const a = assessRecovery({ view: v, history, lifecycle: await lifecycleOf(guest, request), viewer: 'guest' });
  assert.equal(a.outstanding, 'dispute_awaiting_award');
  assert.ok(!a.actions.includes('complete_receipt') && !a.actions.includes('resume_authorisation'));
  // Only the executor's award, within the script's bounds, closes it.
  await until('resolved with an award', async () => {
    await runExecutorPass(exCtx(), { resolutions: new Map([[b64(request), '100']]) });
    return (await stack.ops.hh.getBookingPayment(request))?.state.last_outcome === 'dispute_resolved' || null;
  });
  await assertConserved(guest, request, { in: '205', host: '100', fee: '5', guest: '100', locked: '0' });
});

test('TEST 11 — permanent executor loss: the limitation is reported and no settlement is fabricated', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 58 });
  const { agreement, locked } = await payAndLock(guest, request);
  await setOnline(stack.ops, false);
  try {
    await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
    const before = await ledger([guest, stack.host]);
    // Wait past the lifecycle's executor-delay threshold (2 minutes) on real time.
    const lc = await until(
      'the executor is reported delayed',
      async () => {
        const l = await lifecycleOf(guest, request);
        return l?.executor_delayed ? l : null;
      },
      60,
      3000,
    );
    const v = await paymentView(guest, request);
    const { assessment } = await participantReconcile(ctxOf(guest), v, 'guest', lc);
    assert.equal(assessment.status, 'ExecutorUnavailable');
    assert.equal(assessment.outstanding, 'settlement_pending');
    assert.equal(assessment.profile.participant_recovery, false);
    assert.equal(assessment.earliest_participant_recovery, null);
    const msg = recoveryMessage(assessment, 'guest', 'HHT-GBP')!;
    assert.match(msg.body, /requires its original executor/);
    // Nobody else can complete it, however long it has been.
    await assert.rejects(guest.unyt.executeRave({ ea_id: agreement, global_definition: stack.network.globalDefinition, executor_inputs: {} }));
    assert.equal(v.state.payment_status, 'SettlementPending', 'no settlement is shown');
    await assertConserved(guest, request, { in: '205', locked: '205', host: '0' });
    assert.deepEqual(await ledger([guest, stack.host]), before);
  } finally {
    await setOnline(stack.ops, true);
  }
});

test('TEST 12 — legacy agreements keep their exact original rules and recovery profile', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 62 });
  const { agreement } = await payAndLock(guest, request);
  const v = await paymentView(guest, request);
  const sa = await guest.unyt.getSmartAgreement(agreement);
  const expected = buildEscrowAgreement(v, stack.codeTemplate);
  assert.deepEqual(sa.executor_rules, expected.executor_rules, 'one authorised executor, as before');
  assert.deepEqual(sa.input_rules.map(r => r.name).sort(), expected.input_rules.map(r => r.name).sort(), 'no new inputs');
  const report = await recoveryReport(ctxOf(guest), [{ view: v, lifecycle: await lifecycleOf(guest, request) }], 'guest');
  assert.deepEqual(report[0].assessment.profile, LEGACY_ESCROW_PROFILE);
  assert.equal(report[0].assessment.status, 'Healthy');
});

test('TEST 13 — recovery in every currency: HHT-GBP, HHT-EUR and HHT-USD settle once after an outage', async () => {
  for (const fiat of ['GBP', 'EUR', 'USD'] as const) {
    const unit = String(stack.services[fiat].service.unit_index);
    const guest = await freshGuest();
    const listing = await createCottage(stack.host, { title: `Recovery ${fiat} flat`, currency: fiat });
    const request = await booking(guest, { startInDays: 66, listing, serviceHash: stack.services[fiat].hash });
    const service = stack.services[fiat].service;
    const { agreement } = await authorisePayment(ctxOf(guest), await paymentView(guest, request), service);
    const svcCtx = () => ({ ...ctxOf(stack.ops), service });
    await until(`lock ${fiat}`, async () => {
      await runExecutorPass(svcCtx());
      return (await stack.ops.hh.getBookingPayment(request))?.state.payment_status === 'FundsLocked' || null;
    });
    const otherUnits = ['0', '1', '2'].filter(u => u !== unit);
    const before = await Promise.all(otherUnits.map(u => ledger([guest, stack.host], u)));
    await setOnline(stack.ops, false);
    try {
      await sendEscrowSignal(ctxOf(guest), await paymentView(guest, request, v => v.state.payment_status === 'FundsLocked'), 'checkout');
      await sleep(2000);
    } finally {
      await setOnline(stack.ops, true);
    }
    await until(`settle ${fiat}`, async () => {
      await runExecutorPass(svcCtx());
      return (await stack.ops.hh.getBookingPayment(request))?.state.payment_status === 'Settled' || null;
    });
    await runExecutorPass(svcCtx());
    const v = await paymentView(guest, request);
    assert.equal(v.terms.currency, `HHT-${fiat}`);
    const history = await verifiedHistory(ctxOf(guest), v, agreement);
    assert.deepEqual(history.flatMap(h => h.problems), []);
    assert.deepEqual(outcomes(history), ['locked', 'settled'], fiat);
    const acc = accountEscrow(v, history);
    assert.ok(acc.balanced && acc.unit === unit && acc.to_host === '150', `${fiat}: ${JSON.stringify(acc)}`);
    await completeReceipts(ctxOf(guest), agreement);
    const after = await Promise.all(otherUnits.map(u => ledger([guest, stack.host], u)));
    assert.deepEqual(after, before, `${fiat}: other units never move`);
  }
});

test('TEST 14 — guest and host restart: a fresh client reconstructs state, and an interrupted payment resumes without paying twice', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 70 });
  const v0 = await paymentView(guest, request);
  // The guest's client creates the agreement and parks the payment, then stops before recording.
  const agreement = await guest.unyt.createSmartAgreement(buildEscrowAgreement(v0, stack.codeTemplate));
  const spend = b64(
    await guest.unyt.createParkedSpend({
      ea_id: agreement,
      ct_role_id: 'guest_spender',
      amount: { '0': v0.terms.total },
      executor: v0.terms.executor,
      spender_payload: { booking_ref: b64(request) },
    }),
  );
  // Guest and host "restart": apps disabled and enabled, clients reconnected with no local state.
  await setOnline(guest, false);
  await setOnline(stack.host, false);
  await setOnline(guest, true);
  await setOnline(stack.host, true);
  await stack.restart(); // reconnect every client (and, here, a real conductor restart too)
  // The executor finds the orphaned payment through Unyt and locks it.
  let discovered = false;
  await until('orphan payment locked and recorded', async () => {
    const r = await runExecutorPass(exCtx());
    discovered ||= r.some(x => x.booking === b64(request) && x.action === 'discovered_orphan_payment');
    return (await stack.ops.hh.getBookingPayment(request))?.state.payment_status === 'FundsLocked' || null;
  });
  assert.ok(discovered, 'found through Unyt, not through a HoloHomes event');
  // The guest's fresh client finds its own parked payment on Unyt and records it — no new payment.
  const v1 = await paymentView(guest, request, v => v.state.payment_status === 'FundsLocked');
  assert.equal(v1.state.unyt_agreement, null, 'HoloHomes does not know the agreement yet');
  const orphan = await findOrphanPayment(ctxOf(guest), v1);
  assert.deepEqual(orphan, { agreement, spend });
  await resumeAuthorisation(ctxOf(guest), v1);
  const v2 = await paymentView(guest, request, v => v.state.unyt_agreement === agreement);
  assert.equal(v2.state.payment_status, 'FundsLocked');
  const { history } = await assertConserved(guest, request, { in: '205', locked: '205' });
  assert.deepEqual(outcomes(history), ['locked']);
  // The host's fresh client derives the same booking from authoritative records.
  const hostView = await paymentView(stack.host, request, v => v.state.unyt_agreement === agreement);
  assert.deepEqual(
    [hostView.state.booking_status, hostView.state.payment_status, hostView.state.last_outcome],
    [v2.state.booking_status, v2.state.payment_status, v2.state.last_outcome],
  );
  assert.equal(unitAmount((await guest.unyt.getLedger()).balance, '0'), '-205', 'paid once, not twice');
});

test('TEST 15 — genuine conductor restart with persisted state: outstanding settlement completes once', async () => {
  const guest = await freshGuest();
  const request = await booking(guest, { startInDays: 74 });
  const { agreement, locked } = await payAndLock(guest, request);
  await sendEscrowSignal(ctxOf(guest), locked, 'checkout');
  await paymentView(stack.ops, request, v => v.state.payment_status === 'SettlementPending');
  const pid = stack.conductor.adminPort;
  await stack.restart();
  assert.equal(stack.conductor.adminPort, pid, 'same admin port after restart');
  // Everything below is read back from the restarted process.
  const after = await paymentView(guest, request);
  assert.equal(after.state.payment_status, 'SettlementPending', 'state survived the restart');
  const tracker = new RetryTracker();
  await until('settled after restart', async () => {
    await runExecutorPass(exCtx(), { retries: tracker });
    return (await stack.ops.hh.getBookingPayment(request))?.state.payment_status === 'Settled' || null;
  });
  const { history } = await assertConserved(guest, request, { in: '205', host: '150', guest: '50', fee: '5', locked: '0' });
  assert.deepEqual(outcomes(history), ['locked', 'settled']);
  const start = { [guest.name]: -205_000_000n };
  await collectUntil(agreement, start, [guest], { [guest.name]: 50 });
});

test('TEST 16 — conservation of value across every booking in this file, and ledgers match collected payouts', async () => {
  const views: { view: BookingPaymentView; lifecycle: BookingViewWithLifecycle['lifecycle'] }[] = [];
  for (const v of await stack.ops.hh.getEscrowWork()) views.push({ view: v, lifecycle: null });
  const report = await recoveryReport(ctxOf(stack.ops), views, 'executor');
  assert.ok(report.length >= 15, `bookings in this file: ${report.length}`);
  for (const r of report) {
    const a = r.assessment;
    assert.deepEqual(a.problems, [], `${r.booking}: no verification problems`);
    if (a.accounting) assert.ok(a.accounting.balanced, `${r.booking}: ${JSON.stringify(a.accounting)}`);
    assert.equal(a.unrecorded.length, 0, `${r.booking}: every Unyt execution is recorded on HoloHomes`);
  }
  // Agreement level vs. ledger level, for the fee receiver: collected + still to collect = paid.
  let feesPaid = 0n;
  for (const r of report) if (r.assessment.accounting && r.assessment.accounting.unit === UNIT) feesPaid += toMicros(r.assessment.accounting.to_fee);
  let feesPending = 0n;
  for (const r of report) {
    if (!r.agreement) continue;
    for (const tx of await pendingReceipts(ctxOf(stack.ops), r.agreement)) {
      const out = (tx.details as { RAVE: { output: { unyt_allocation: { receiver: string; amounts: Record<string, string> }[] } } }).RAVE.output;
      for (const al of out.unyt_allocation) if (b64(al.receiver) === b64(stack.ops.key)) feesPending += toMicros(unitAmount(al.amounts, UNIT));
    }
  }
  const opsLedger = toMicros(unitAmount((await stack.ops.unyt.getLedger()).balance, UNIT));
  assert.equal(opsLedger + feesPending, feesPaid, 'fee receiver: ledger + uncollected = fees paid by RAVEs (each counted once)');
});
