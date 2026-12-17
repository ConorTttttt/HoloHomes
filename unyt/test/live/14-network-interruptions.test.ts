/**
 * Interruptions and eventual consistency on INDEPENDENT conductors (docs/MULTI_CONDUCTOR_TESTING.md).
 *
 * Same topology as suite 13 (guest, host and executor each on their own conductor process, the
 * executor loop as its own OS process), with real faults injected at the process level:
 *
 *   offline     the conductor is stopped (SIGTERM) and later started again on its persisted data;
 *   crash       the conductor is killed (SIGKILL) and later started again;
 *   frozen      the conductor is suspended (SIGSTOP) and later resumed (SIGCONT): to its peers it is
 *               a node whose network dropped without a clean disconnect;
 *   bootstrap   the bootstrap and relay server is frozen while established peers keep working.
 *
 * A test never decides that something happened because time passed: every wait is for observed
 * state, and every observed state is recorded (an escrow booking that ever looks free fails).
 * Missing information is never read as a financial outcome: money is checked on Unyt ledgers and
 * verified RAVE histories only.
 */
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, collectPayouts, sendEscrowSignal, type BookingPaymentView, type BookingViewWithLifecycle } from '../../lib/escrow.ts';
import { accountEscrow, resumeAuthorisation, verifiedHistory } from '../../lib/recovery.ts';
import type { Participant } from '../../lib/stack.ts';
import { bootstrapPollMaxMs } from '../../lib/conductor.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../lib/topology.ts';
import { amountEq, raw, subAmounts, toMicros, type UnytTransaction } from '../../lib/transactor.ts';
import { b64, balance, balances, ctx, DAY, nowMicros, retry } from './helpers.ts';
import {
  assertNeverFree,
  assertNoMoneyActions,
  busy,
  calendar,
  covers,
  hashOf,
  liveTopology,
  LONDON,
  measured,
  paymentSeen,
  waitFor,
  watch,
  watchUpTo,
  writeNetworkReport,
} from './network.ts';

let net: Topology;
let executor: ExecutorProcess | null = null;
const UNITS = ['0', '1', '2'];
let startLedgers: Record<string, Record<string, string>>;

/** Every booking this suite creates, for the network-wide reconciliation at the end. */
const tracked: { label: string; req: ActionHash; listing: ActionHash; checkIn: number; checkOut: number; escrow: boolean; guest: string }[] = [];

/**
 * The bound for anything that needs a restarted conductor to be reachable again. A restarted
 * conductor has a new network address; its peers learn it at their next bootstrap poll (at most
 * `bootstrapPollMaxMs()` apart), then publish and gossip deliver what it missed. The bound covers
 * Holochain's default 5-minute poll too, so the suite also passes with
 * HOLOHOMES_BOOTSTRAP_POLL_MAX_MS=300000; every wait still ends as soon as the state is observed.
 */
const RECOVERY_MS = bootstrapPollMaxMs() + 300_000;

const startExecutor = async (startupTimeoutMs = RECOVERY_MS) => {
  executor = await startExecutorProcess(net, {
    intervalMs: 1000,
    startupTimeoutMs,
    log: process.env.VERBOSE ? l => console.log(`  [executor] ${l}`) : undefined,
  });
  return executor;
};

before(async () => {
  net = await liveTopology('interrupt');
  await startExecutor();
  startLedgers = {};
  for (const u of UNITS) startLedgers[u] = await balances(net, [], u);
});
after(async () => {
  // Stop the conductors even if stopping the executor or writing the report fails.
  try {
    await executor?.stop();
    if (net) writeNetworkReport(net, 'interruptions');
  } finally {
    await net?.stop();
  }
});

async function listing(title: string, policy: 'Flexible' | 'Moderate' = 'Flexible') {
  return hashOf(
    await net.host.hh.call('create_listing', {
      title,
      description: 'Interruption test listing. HHT test credits only.',
      location: LONDON,
      max_guests: 4,
      nightly_price: 50,
      currency: 'GBP',
      cancellation_policy: policy,
      property_type: 'Cottage',
    }),
  );
}

const hostSees = async (l: ActionHash, r: ActionHash) =>
  ((await net.host.hh.call<BookingViewWithLifecycle[]>('get_booking_requests_for_listing', l)) ?? []).some(v => b64(v.request_hash) === b64(r)) || null;

async function request(t: TestContext, guest: Participant, l: ActionHash, checkIn: number, checkOut: number, label: string, escrow: boolean) {
  const req = hashOf(await retry('request booking', () => guest.hh.call('request_booking', { listing_hash: l, check_in: checkIn, check_out: checkOut, guests: 1, message: label }), 60, 500));
  await waitFor(t, net, `request (${label}) reaches the host`, () => hostSees(l, req));
  tracked.push({ label, req, listing: l, checkIn, checkOut, escrow, guest: guest.name });
  return req;
}
const daysAhead = (d: number) => Math.floor(nowMicros() / DAY + d) * DAY;
const acceptEscrow = (req: ActionHash) => retry('host accepts with escrow', () => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(net.serviceHash) }), 30, 500);
const payable = (v: BookingPaymentView) => v.pricing === 'Itemised' || v.pricing === 'Legacy';

async function payAndLock(t: TestContext, req: ActionHash, label: string) {
  const { value: v } = await paymentSeen(t, net, net.guest, req, `terms (${label}) reach the guest`, payable);
  const paid = await authorisePayment(ctx(net.guest), v, net.service);
  // More than one attempt: the guest's conductor could not yet validate against the host's terms
  // (a transient missing dependency), and the payment record was retried instead of failing.
  t.diagnostic(`net payment (${label}) recorded on attempt ${paid.recordAttempts}`);
  const t0 = Date.now();
  const g = await watch(net.guest, req, lc => lc.status === 'Confirmed', { t0, timeoutMs: RECOVERY_MS });
  measured(t, net, `payment (${label}) → guest sees Confirmed`, g.ms);
  assertNeverFree(g.seen, 'guest');
  return (await paymentSeen(t, net, net.guest, req, `lock (${label}) on the guest's view`, x => x.state.payment_status === 'FundsLocked' && !!x.state.unyt_agreement)).value;
}

/**
 * The verified escrow outcomes `who` reads on its own Unyt cell, once at least `n` have arrived.
 * HoloHomes and Unyt are separate DHTs: a lifecycle can read Confirmed before the RAVE behind it
 * reaches this conductor's Unyt cell. Every RAVE must verify; a duplicate shows as an extra
 * outcome, and INT 10 checks every history again at the end.
 */
async function outcomes(t: TestContext, who: Participant, req: ActionHash, n: number) {
  const { value } = await waitFor(
    t,
    net,
    `${who.name} reads ${n} verified escrow outcome(s) on Unyt`,
    async () => {
      const v = await who.hh.getBookingPayment(req);
      if (!v) return null;
      const h = await verifiedHistory(ctx(who), v);
      return h.length >= n ? h : null;
    },
    RECOVERY_MS,
  );
  assert.deepEqual(value.flatMap(x => x.problems), [], 'every RAVE verifies');
  return value.map(x => x.outcome);
}

// ── INT 1 ──────────────────────────────────────────────────────────────────────────────────

test('INT 1: a guest offline while the host accepts reads both kinds of acceptance correctly when its conductor returns', async t => {
  const l = await listing('Interrupt cottage (guest offline)');
  const a = await request(t, net.guest, l, daysAhead(60), daysAhead(62), 'INT1 no escrow', false);
  const b = await request(t, net.guest, l, daysAhead(64), daysAhead(66), 'INT1 escrow', true);

  await net.stopNode('guest');
  try {
    await net.host.hh.call('respond_to_booking', { request_hash: a, decision: 'Accepted', note: '' });
    await acceptEscrow(b);
    // The rest of the network has both acceptances while the guest is away.
    await waitFor(t, net, 'escrow acceptance reaches the executor while the guest is offline', async () => (await net.ops.hh.getBookingPayment(b)) ?? null);
  } finally {
    measured(t, net, 'guest conductor restart (INT 1)', await net.startNode('guest'));
  }
  const t0 = Date.now();
  const pa = await watch(net.guest, a, lc => lc.status === 'AcceptedNoEscrow', { t0, timeoutMs: RECOVERY_MS });
  measured(t, net, 'guest back online → reads the no-escrow acceptance', pa.ms);
  assertNoMoneyActions(pa.seen, 'guest');
  const pb = await watch(net.guest, b, lc => lc.status === 'AwaitingPayment' && lc.escrow === 'Escrow', { t0, timeoutMs: RECOVERY_MS });
  measured(t, net, 'guest back online → reads the escrow acceptance (AwaitingPayment)', pb.ms);
  assertNeverFree(pb.seen, 'guest');
  t.diagnostic(`net INT 1 guest states: no-escrow ${JSON.stringify(pa.seen.map(s => s.status))}, escrow ${JSON.stringify(pb.seen.map(s => s.status))}`);
});

// ── INT 2 ──────────────────────────────────────────────────────────────────────────────────

let int2: ActionHash;

test('INT 2: a host that goes offline right after accepting: the guest still pays, the executor locks, and the host reads the confirmation on return', async t => {
  const l = await listing('Interrupt cottage (host offline)');
  const r = await request(t, net.guest, l, daysAhead(70), daysAhead(72), 'INT2', true);
  int2 = r;
  await acceptEscrow(r);
  await net.stopNode('host'); // at once: the host closes its laptop
  const t0 = Date.now();
  // The acceptance either left the host before it stopped, or arrives once the host returns. Both
  // are correct; what is never correct is a wrong state in between.
  const first = await watchUpTo(net.guest, r, lc => lc.status === 'AwaitingPayment' && lc.escrow === 'Escrow', { t0, timeoutMs: 90_000 });
  assertNeverFree(first.seen, 'guest');
  const visibleWhileOffline = !first.timedOut;
  t.diagnostic(`net INT 2 acceptance visible to the guest while the host was offline: ${visibleWhileOffline} (${first.ms} ms); states ${JSON.stringify(first.seen.map(s => s.status))}`);
  if (visibleWhileOffline) {
    measured(t, net, 'escrow acceptance reaches the guest with the host offline', first.ms);
    await payAndLock(t, r, 'INT2, host offline');
    measured(t, net, 'host conductor restart (INT 2)', await net.startNode('host'));
  } else {
    measured(t, net, 'host conductor restart (INT 2)', await net.startNode('host'));
    const g = await watch(net.guest, r, lc => lc.status === 'AwaitingPayment' && lc.escrow === 'Escrow', { timeoutMs: RECOVERY_MS });
    measured(t, net, 'host back online → escrow acceptance reaches the guest', g.ms);
    assertNeverFree(g.seen, 'guest');
    await payAndLock(t, r, 'INT2');
  }
  const h = await watch(net.host, r, lc => lc.status === 'Confirmed', { timeoutMs: RECOVERY_MS });
  measured(t, net, 'host back online → reads Confirmed', h.ms);
  assertNeverFree(h.seen, 'host');
  assert.deepEqual(await outcomes(t, net.host, r, 1), ['locked'], 'exactly one lock');
});

// ── INT 3 + 4 ──────────────────────────────────────────────────────────────────────────────

let int3: ActionHash;

test('INT 3: with the executor (process and conductor) offline, an authorised payment stays unconfirmed; when it returns it locks exactly once', async t => {
  const l = await listing('Interrupt cottage (executor offline)');
  const r = await request(t, net.guest, l, daysAhead(76), daysAhead(78), 'INT3', true);
  int3 = r;
  await acceptEscrow(r);
  const { value: v } = await paymentSeen(t, net, net.guest, r, 'terms (INT3) reach the guest', payable);
  const hostStart = await balance(net.host, '0');

  await executor!.stop();
  await net.stopNode('executor');
  await authorisePayment(ctx(net.guest), v, net.service);
  // The guest's authorisation reaches the host; nothing is confirmed, because only the executor can lock.
  const g = await watch(net.guest, r, lc => lc.payment_status === 'AuthorisationPending', { timeoutMs: 120_000 });
  const h = await watch(net.host, r, lc => lc.payment_status === 'AuthorisationPending', { timeoutMs: 180_000 });
  measured(t, net, 'payment authorisation reaches the host (executor offline)', h.ms);
  for (const s of [...g.seen, ...h.seen]) assert.ok(s.status !== 'Confirmed' && s.payment !== 'FundsLocked', `not confirmed without the executor: ${JSON.stringify(s)}`);
  assertNeverFree([...g.seen, ...h.seen], 'guest/host');
  assert.equal(g.lc.stay_confirmed, false);
  // Read on the host's own conductor (the executor's is down).
  assert.ok(amountEq(await balance(net.host, '0'), hostStart), 'the host is not credited');

  const back = Date.now();
  measured(t, net, 'executor conductor restart (INT 3)', await net.startNode('executor'));
  await startExecutor();
  for (const who of [net.guest, net.host]) {
    const c = await watch(who, r, lc => lc.status === 'Confirmed', { t0: back, timeoutMs: RECOVERY_MS });
    measured(t, net, `executor back → ${who.name} sees Confirmed`, c.ms);
    assertNeverFree(c.seen, who.name);
  }
  assert.deepEqual(await outcomes(t, net.guest, r, 1), ['locked'], 'exactly one lock');
});

test('INT 4: the executor crashes during settlement (after Unyt ran it, before HoloHomes recorded it); on restart it records the settlement and never runs it again', async t => {
  const r = int3;
  const locked = (await paymentSeen(t, net, net.guest, r, 'INT4 lock on the guest view', x => x.state.payment_status === 'FundsLocked' && !!x.state.unyt_agreement)).value;
  const agreement = locked.state.unyt_agreement!;
  const start = await balances(net, [], '0');

  // The executor's loop is stopped; the test plays its next run, which crashes half way.
  await executor!.stop();
  await sendEscrowSignal(ctx(net.guest), locked, 'checkout');
  const { value: rave } = await waitFor(t, net, 'checkout reaches the executor, which settles on Unyt', async () =>
    net.ops.unyt
      .executeRave({ ea_id: agreement, global_definition: net.network.globalDefinition, executor_inputs: {} })
      .then(
        ([x]) => ((x.output.computed_values as Record<string, string>).outcome === 'settled' ? x : null),
        () => null,
      ),
  );
  assert.ok(rave);
  await net.crashNode('executor'); // SIGKILL straight after the Unyt commit
  // HoloHomes has not heard of the settlement; nobody has been paid.
  const lag = (await net.guest.hh.getBookingPayment(r))!;
  assert.notEqual(lag.state.payment_status, 'Settled', 'not settled on HoloHomes before the executor recovers');
  assert.ok(amountEq(await balance(net.host, '0'), start.host), 'the host is not paid before the executor recovers');

  const back = Date.now();
  measured(t, net, 'executor conductor restart after a crash (INT 4)', await net.startNode('executor'));
  const ex = await startExecutor();
  const recorded = await ex.waitFor(new RegExp(`${b64(r)} → settled recorded`), { timeoutMs: RECOVERY_MS });
  measured(t, net, 'restarted executor records the crashed settlement', Date.now() - back);
  assert.ok(recorded);
  for (const who of [net.guest, net.host]) {
    const done = await watch(who, r, lc => lc.status === 'Completed' && lc.payment_status === 'Settled', { t0: back, timeoutMs: RECOVERY_MS });
    measured(t, net, `executor recovered → ${who.name} sees Completed`, done.ms);
  }
  assert.ok(!ex.lines.some(l => l.includes(`${b64(r)} agreement executed`)), `the settlement was not run a second time:\n${ex.lines.join('\n')}`);
  assert.deepEqual(await outcomes(t, net.host, r, 2), ['locked', 'settled'], 'one lock, one settlement');
  for (const who of [net.host, net.guest]) {
    let got = 0;
    await waitFor(t, net, `${who.name} collects its INT 4 payout`, async () => {
      got += (await collectPayouts(who.unyt)).length;
      return got >= 1 || null;
    });
  }
  await waitFor(t, net, 'executor collects the INT 4 fee', async () => !amountEq((await balances(net, [], '0'))['holohomes-ops'], start['holohomes-ops']) || null);
  const end = await balances(net, [], '0');
  assert.deepEqual(
    ['host', 'guest', 'holohomes-ops'].map(k => subAmounts(end[k], start[k])),
    ['100', '50', '5'],
    'one settlement: host 2 nights, deposit back, fee once',
  );
});

// ── INT 5 ──────────────────────────────────────────────────────────────────────────────────

test('INT 5: the guest is offline while the executor refunds its cancellation; on return it reads the refund and collects it once', async t => {
  const l = await listing('Interrupt cottage (refund while offline)');
  const r = await request(t, net.guest, l, daysAhead(84), daysAhead(86), 'INT5', true);
  await acceptEscrow(r);
  const locked = await payAndLock(t, r, 'INT5');
  const agreement = locked.state.unyt_agreement!;
  const start = await balances(net, [], '0');

  // Hold the executor so the refund happens only once the guest is gone.
  await executor!.stop();
  await sendEscrowSignal(ctx(net.guest), locked, 'cancel', 'cannot travel');
  // The instruction must have reached the executor (on Unyt and on HoloHomes) before the guest leaves.
  // What the executor reads before running (runExecutorPass): the items parked on the agreement.
  // The lock consumed the payment, so the only one now is the guest's cancel instruction.
  await waitFor(
    t,
    net,
    'cancel instruction reaches the executor on Unyt',
    async () => (await net.ops.unyt.call<UnytTransaction[]>('get_parked_links_by_ea', raw(agreement))).length > 0 || null,
    RECOVERY_MS,
  );
  await waitFor(t, net, 'cancellation record reaches the executor on HoloHomes', async () => ((await net.ops.hh.getBooking(r))?.lifecycle?.status === 'CancellationPending') || null, RECOVERY_MS);
  await net.stopNode('guest');
  try {
    await startExecutor();
    const h = await watch(net.host, r, lc => lc.status === 'Cancelled', { timeoutMs: RECOVERY_MS });
    measured(t, net, 'refund executed with the guest offline → host sees Cancelled', h.ms);
    assertNeverFree(h.seen, 'host');
  } finally {
    measured(t, net, 'guest conductor restart (INT 5)', await net.startNode('guest'));
  }
  const t0 = Date.now();
  const g = await watch(net.guest, r, lc => lc.status === 'Cancelled', { t0, timeoutMs: RECOVERY_MS });
  measured(t, net, 'guest back online → reads its refunded cancellation', g.ms);
  assertNeverFree(g.seen, 'guest');
  let got = 0;
  await waitFor(t, net, 'guest collects the refund after returning', async () => {
    got += (await collectPayouts(net.guest.unyt)).length;
    return got >= 1 || null;
  });
  assert.equal(got, 1, 'one refund collected');
  assert.deepEqual(await collectPayouts(net.guest.unyt), [], 'nothing left to collect twice');
  assert.deepEqual(await outcomes(t, net.guest, r, 2), ['locked', 'guest_cancelled_full_refund']);
  const end = await balances(net, [], '0');
  assert.equal(subAmounts(end.guest, start.guest), locked.terms.total, 'the whole payment comes back');
  for (const k of ['host', 'holohomes-ops']) assert.ok(amountEq(end[k], start[k]), `${k} unchanged`);
  for (const p of [net.guest, net.host, net.ops]) await calendar(t, net, p, l, daysAhead(84), daysAhead(86), false, 'INT 5 refunded');
});

// ── INT 6 + 7 ──────────────────────────────────────────────────────────────────────────────

let int6: ActionHash;

test('INT 6 (delayed propagation): a guest whose conductor is frozen while the host accepts catches up on resuming, and never sees a wrong state', async t => {
  const l = await listing('Interrupt cottage (frozen guest)');
  const r = await request(t, net.guest, l, daysAhead(90), daysAhead(92), 'INT6', true);
  int6 = r;
  const frozenAt = Date.now();
  net.pauseNode('guest');
  try {
    await acceptEscrow(r);
    await waitFor(t, net, 'terms reach the executor while the guest is frozen', async () => (await net.ops.hh.getBookingPayment(r)) ?? null);
  } finally {
    net.resumeNode('guest');
  }
  measured(t, net, 'guest frozen for', Date.now() - frozenAt);
  const g = await watch(net.guest, r, lc => lc.status === 'AwaitingPayment' && lc.escrow === 'Escrow', { timeoutMs: 240_000 });
  measured(t, net, 'guest resumed → reads the escrow acceptance', g.ms);
  assertNeverFree(g.seen, 'guest');
});

test('INT 7 (temporary disconnection): the host drops off the network while the guest pays and the executor locks; on return it reconciles to Confirmed', async t => {
  const r = int6;
  const droppedAt = Date.now();
  net.pauseNode('host');
  try {
    await payAndLock(t, r, 'INT7, host frozen');
  } finally {
    net.resumeNode('host');
  }
  measured(t, net, 'host disconnected (frozen) for', Date.now() - droppedAt);
  const h = await watch(net.host, r, lc => lc.status === 'Confirmed', { timeoutMs: 240_000 });
  measured(t, net, 'host reconnected → reads Confirmed', h.ms);
  assertNeverFree(h.seen, 'host');
  assert.deepEqual(await outcomes(t, net.host, r, 1), ['locked']);

  // With the bootstrap and relay server frozen, peers that already know each other keep working.
  net.bootstrap.pause();
  try {
    const l2 = await listing('Listed while the bootstrap server is down');
    await waitFor(t, net, 'listing reaches the guest with the bootstrap server frozen', async () =>
      (await net.guest.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', { center: LONDON, radius_km: 5, method: 'Both' })).matches.some(m => b64(m.listing_hash) === b64(l2)) || null,
    );
  } finally {
    net.bootstrap.resume();
  }
});

// ── INT 8 ──────────────────────────────────────────────────────────────────────────────────

async function snapshot() {
  const bookings: Record<string, string> = {};
  for (const b of tracked) {
    for (const p of [net.guest, net.host, net.ops]) {
      const lc = (await p.hh.getBooking(b.req))?.lifecycle;
      bookings[`${b.label} @ ${p.name}`] = lc ? `${lc.status}/${lc.payment_status ?? '-'}/${lc.holds_dates ? 'holds' : 'free'}` : 'missing';
    }
  }
  const ledgers: Record<string, Record<string, string>> = {};
  for (const u of UNITS) ledgers[u] = await balances(net, [], u);
  return { bookings, ledgers };
}

test('INT 8: every conductor restarts on its persisted data; each reads every booking and ledger exactly as before, and the executor finds nothing to redo', async t => {
  const before = await snapshot();
  await executor!.stop();
  for (const n of ['guest', 'host', 'executor']) await net.stopNode(n);
  for (const n of ['executor', 'host', 'guest']) measured(t, net, `conductor ${n} restart (all stopped)`, await net.startNode(n));
  const t0 = Date.now();
  const after = await snapshot();
  measured(t, net, 'first full read of every booking and ledger after the restart', Date.now() - t0);
  assert.deepEqual(after, before);
  const ex = await startExecutor();
  const startup = ex.lines.find(l => /startup recovery pass/.test(l))!;
  t.diagnostic(`net executor after the restart: ${startup}`);
  assert.ok(!/"executed"/.test(startup), `nothing to execute again: ${startup}`);
  assert.ok(!ex.lines.some(l => / agreement executed /.test(l)));
});

// ── INT 9 ──────────────────────────────────────────────────────────────────────────────────

test('INT 9: two guests on two conductors compete for the same nights; exactly one acceptance holds, it expires unpaid everywhere, and the nights go to the other guest', async t => {
  const guestB = await net.addNode('guest-b', 'guest-b');
  const four = net.memory();
  t.diagnostic(`net memory with four conductors (MB): ${JSON.stringify(four)}`);
  const l = await listing('Contested cottage');
  // guest-b's conductor joined moments ago: let the listing reach both guests before the expiry clock starts.
  for (const g of [net.guest, guestB]) {
    await waitFor(t, net, `listing (INT9) reaches ${g.name}`, async () => (await g.hh.call('get_listing', l)) ?? null);
  }
  // Check-ins about three minutes away, so an unpaid acceptance expires in real time.
  const aIn = nowMicros() + 180 * 1_000_000;
  const bIn = aIn + 30 * 1_000_000;
  const reqA = await request(t, net.guest, l, aIn, aIn + DAY, 'INT9 guest', true);
  const reqB = await request(t, guestB, l, bIn, bIn + DAY, 'INT9 guest-b', true);

  const results = await Promise.allSettled([acceptEscrowOnce(reqA), acceptEscrowOnce(reqB)]);
  const won = results.map(r => r.status === 'fulfilled');
  assert.equal(won.filter(Boolean).length, 1, `exactly one acceptance succeeds: ${JSON.stringify(results.map(r => (r.status === 'rejected' ? String(r.reason) : 'ok')))}`);
  assert.match(String((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason), /overlap|head|moved|chain/i);
  const [winner, loser] = won[0] ? [{ who: net.guest, req: reqA, ci: aIn }, { who: guestB, req: reqB, ci: bIn }] : [{ who: guestB, req: reqB, ci: bIn }, { who: net.guest, req: reqA, ci: aIn }];
  t.diagnostic(`net INT 9 winner: ${winner.who.name}`);

  const w = await watch(winner.who, winner.req, lc => lc.status === 'AwaitingPayment', { timeoutMs: 120_000 });
  measured(t, net, `winning acceptance reaches ${winner.who.name}`, w.ms);
  assertNeverFree(w.seen, winner.who.name);
  const lo = (await loser.who.hh.getBooking(loser.req))!.lifecycle!;
  assert.deepEqual([lo.status, lo.holds_dates], ['Requested', false], 'the other request is still only a request');
  for (const p of [net.guest, guestB, net.host, net.ops]) await calendar(t, net, p, l, winner.ci, winner.ci + DAY, true, 'INT 9 winner');
  assert.ok(!covers(await busy(net.host, l), loser.ci, loser.ci + DAY));
  await assert.rejects(net.host.hh.acceptWithEscrow({ request_hash: loser.req, escrow_service_hash: raw(net.serviceHash) }), /overlap/i, 'no second acceptance while the dates are held');

  // Nobody pays: past its payment deadline (its check-in) the reservation expires, on every conductor.
  for (const p of [winner.who, net.host, net.ops]) {
    const e = await watch(p, winner.req, lc => lc.status === 'Expired', { timeoutMs: 420_000 });
    measured(t, net, `unpaid reservation expires for ${p.name} (after its check-in)`, Math.max(0, Date.now() - Math.floor(winner.ci / 1000)));
    assertNeverFree(e.seen, p.name);
    assert.ok(!e.lc.holds_dates && !e.lc.actions.can_pay);
  }
  for (const p of [net.guest, guestB, net.host, net.ops]) await calendar(t, net, p, l, winner.ci, winner.ci + DAY, false, 'INT 9 expired');
  const v = (await winner.who.hh.getBookingPayment(winner.req))!;
  await assert.rejects(authorisePayment(ctx(winner.who), v, net.service), /deadline|expired|already/i, 'an expired reservation cannot be paid');

  // The nights are free again: the other guest asks for them and the host accepts.
  const again = await request(t, loser.who, l, aIn + DAY / 4, aIn + DAY / 4 + DAY, 'INT9 replacement', true);
  await acceptEscrow(again);
  const rep = await watch(loser.who, again, lc => lc.status === 'AwaitingPayment', { timeoutMs: 180_000 });
  assert.ok(rep.lc.holds_dates);
  assertNeverFree(rep.seen, loser.who.name);
  await net.stopNode('guest-b');
  // Its bookings stay in the record; reconciliation below reads them on the guest, host and executor.
});

const acceptEscrowOnce = (req: ActionHash) => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(net.serviceHash) });

// ── INT 10 ─────────────────────────────────────────────────────────────────────────────────

test('INT 10: after every interruption the network converges: all conductors agree on every booking, each escrow is verified and balanced, nothing ran twice, and value is conserved', async t => {
  // Agreement on state (eventual consistency: wait until every reader agrees).
  for (const b of tracked) {
    const { value } = await waitFor(t, net, `guest, host and executor agree on ${b.label}`, async () => {
      // The booking's parties that are still running (guest-b is offline by now).
      const seen = await Promise.all([net.host, net.ops, ...(b.guest === net.guest.name ? [net.guest] : [])].map(async p => {
        const lc = (await p.hh.getBooking(b.req))?.lifecycle;
        return lc ? `${lc.status}/${lc.payment_status ?? '-'}/${lc.holds_dates}` : 'missing';
      }));
      return seen.every(s => s === seen[0]) && seen[0] !== 'missing' ? seen[0] : null;
    });
    t.diagnostic(`net ${b.label}: ${value}`);
    // The calendar agrees with the booking state on every running conductor, including a guest who
    // is not a party to the booking (it must not be offered nights someone else holds).
    const holds = value.endsWith('/true');
    for (const p of [net.guest, net.host, net.ops]) await calendar(t, net, p, b.listing, b.checkIn, b.checkOut, holds, `INT 10 ${b.label}`);
  }

  // Every payout collected, then: each escrow verifies, balances, and has each outcome at most once.
  for (const p of [net.guest, net.host]) await collectPayouts(p.unyt);
  let stillLocked = 0n;
  for (const b of tracked.filter(x => x.escrow)) {
    let v = await net.host.hh.getBookingPayment(b.req);
    const status = v?.state.payment_status ?? 'Unpaid';
    if (v && !v.state.unyt_agreement && status !== 'Unpaid' && b.guest === net.guest.name) {
      // Money moved but the guest's authorisation never reached HoloHomes (an orphaned payment).
      // The guest's client records it when it reconnects, as its booking screen offers to.
      const resumed = await resumeAuthorisation(ctx(net.guest), (await net.guest.hh.getBookingPayment(b.req))!);
      t.diagnostic(`net ${b.label}: orphaned payment (${status}) recorded by the returning guest: ${JSON.stringify(resumed)}`);
      v = (
        await waitFor(t, net, `${b.label}: the recorded authorisation reaches the host`, async () => {
          const x = await net.host.hh.getBookingPayment(b.req);
          return x?.state.unyt_agreement ? x : null;
        })
      ).value;
    }
    // A booking without an agreement must be one whose money never moved: it is never skipped
    // silently, or locked money would vanish from the accounts below.
    if (!v?.state.unyt_agreement) {
      assert.equal(status, 'Unpaid', `${b.label}: payment ${status} but no escrow agreement is recorded`);
      continue;
    }
    const history = await verifiedHistory(ctx(net.host), v);
    assert.deepEqual(history.flatMap(x => x.problems), [], `${b.label}: verified`);
    const names = history.map(x => x.outcome);
    assert.equal(new Set(names).size, names.length, `${b.label}: no outcome twice (${names.join(', ')})`);
    const acc = accountEscrow(v, history);
    assert.ok(acc.balanced, `${b.label}: balanced`);
    stillLocked += toMicros(acc.still_locked);
  }
  // The executor's loop collects the fee; wait until nothing addressed to anyone is left uncollected.
  await waitFor(t, net, 'every payout collected', async () => {
    const pending = await Promise.all([net.guest, net.host, net.ops].map(p => p.unyt.getIncomingRaves()));
    return pending.every(x => x.length === 0) || null;
  });

  // Conservation per unit across every wallet since the start (guest-b never paid anything):
  // whatever left a wallet is in another wallet or still locked in an escrow.
  for (const u of UNITS) {
    const now = await balances(net, [], u);
    const change = Object.keys(now).reduce((s, k) => s + toMicros(subAmounts(now[k], startLedgers[u][k])), 0n);
    assert.equal(change + (u === '0' ? stillLocked : 0n), 0n, `unit ${u}: change ${change}, locked ${u === '0' ? stillLocked : 0n}`);
  }
  t.diagnostic(`net still locked in GBP escrows: ${Number(stillLocked) / 1e6}`);
});
