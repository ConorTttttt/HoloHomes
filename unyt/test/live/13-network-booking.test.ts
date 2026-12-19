/**
 * HoloHomes on INDEPENDENT conductors (docs/MULTI_CONDUCTOR_TESTING.md).
 *
 * The guest, the host and the escrow executor each run their own Holochain 0.7.1 conductor
 * process, with separate storage, lair keystores, agent keys and app installations, on a private
 * network with its own bootstrap/relay server and network seed. The executor's loop is its own OS
 * process (`devnet/executor.ts --devnet <file>`) attached only to the executor's conductor. Every
 * cross-party observation in this file travelled over the network (publish and gossip): no
 * conductor can read another's storage.
 *
 * Every wait is for observed state, never a fixed sleep, and its duration is reported as a
 * propagation time (`# net ...` diagnostics, and `<network root>/network-report.json`).
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { cellIdForRole, rssMb } from '../../lib/conductor.ts';
import { authorisePayment, collectPayouts, retryTransientCommit, sendEscrowSignal, type BookingPaymentView, type BookingViewWithLifecycle, type PaymentTerms } from '../../lib/escrow.ts';
import { priceStay } from '../../lib/pricing.ts';
import { accountEscrow, verifiedHistory } from '../../lib/recovery.ts';
import type { Participant } from '../../lib/stack.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../lib/topology.ts';
import { amountEq, raw, subAmounts, toMicros } from '../../lib/transactor.ts';
import { b64, balances, ctx, DAY, nowMicros, retry } from './helpers.ts';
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
  peerUrls,
  waitFor,
  watch,
  writeNetworkReport,
} from './network.ts';

let net: Topology;
let executor: ExecutorProcess;

before(async () => {
  net = await liveTopology('booking');
  executor = await startExecutorProcess(net, { intervalMs: 1000, log: process.env.VERBOSE ? l => console.log(`  [executor] ${l}`) : undefined });
});
after(async () => {
  // Stop the conductors even if stopping the executor or writing the report fails.
  try {
    await executor?.stop();
    if (net) writeNetworkReport(net, 'booking');
  } finally {
    await net?.stop();
  }
});

const parties = () => [net.guest, net.host, net.ops];

async function requestStay(guest: Participant, listing: ActionHash, checkIn: number, checkOut: number, message = 'network test') {
  return hashOf(
    await retry('request booking', () => guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkOut, guests: 2, message }), 60, 500),
  );
}

const hostSeesRequest = async (listing: ActionHash, request: ActionHash) =>
  ((await net.host.hh.call<BookingViewWithLifecycle[]>('get_booking_requests_for_listing', listing)) ?? []).find(v => b64(v.request_hash) === b64(request)) ?? null;

/** Private messages (docs/PRIVATE_MESSAGING.md): sealed on the sender's conductor, opened on the reader's. */
type MessageView = { message_hash: ActionHash; sender: Uint8Array; content: { state: string; body?: string } };
const booking = (request: ActionHash) => ({ type: 'Booking', request_hash: request });
const messages = async (who: Participant, request: ActionHash) =>
  (await who.hh.call<{ messages: MessageView[] }>('get_conversation_messages', { target: booking(request) })).messages.map(m => ({ ...m, body: m.content.body }));
const send = (who: Participant, request: ActionHash, body: string) => who.hh.call('send_private_message', { target: booking(request), body });

// ── NET 1 ──────────────────────────────────────────────────────────────────────────────────

test('NET 1: three independent conductors (own process, storage, keystore, keys and apps) find each other over the network', async t => {
  const nodes = [...net.nodes.values()];
  assert.deepEqual(nodes.map(n => n.name).sort(), ['executor', 'guest', 'host']);
  const pids = nodes.map(n => n.conductor.pid);
  assert.equal(new Set(pids).size, 3, 'three conductor processes');
  for (const n of nodes) assert.notEqual(rssMb(n.conductor.pid), null, `${n.name}'s conductor is running`);
  assert.ok(executor.pid && !pids.includes(executor.pid), 'the executor loop is its own process, not a conductor');

  // Separate persistent storage and keystores, one network.
  assert.equal(new Set(nodes.map(n => n.dataDir)).size, 3);
  for (const n of nodes) {
    const config = readFileSync(path.join(n.dataDir, 'conductor-config.yaml'), 'utf8');
    assert.ok(config.includes(`data_root_path: ${path.join(n.dataDir, 'data')}`), `${n.name} stores its data in its own directory`);
    assert.ok(config.includes(`lair_root: ${path.join(n.dataDir, 'ks')}`), `${n.name} has its own keystore`);
    assert.ok(config.includes(`bootstrap_url: ${net.bootstrap.url}`), `${n.name} uses the network's bootstrap server`);
    assert.ok(existsSync(path.join(n.dataDir, 'ks')) && existsSync(path.join(n.dataDir, 'data')));
  }

  // Each conductor has its own participants' apps and nobody else's.
  const apps: Record<string, string[]> = {};
  for (const n of nodes) apps[n.name] = (await n.conductor.admin.listApps({})).map(a => a.installed_app_id).sort();
  assert.deepEqual(apps, {
    executor: ['holohomes-holohomes-ops', 'unyt-admin', 'unyt-holohomes-ops'],
    host: ['holohomes-host', 'unyt-host'],
    guest: ['holohomes-guest', 'unyt-guest'],
  });
  assert.equal(new Set([net.progenitor.key, net.ops.key, net.host.key, net.guest.key].map(b64)).size, 4, 'four distinct agent keys');

  // One HoloHomes DNA on every conductor, under this network's seed.
  const hhDna = new Set<string>();
  for (const n of nodes) {
    const info = (await n.conductor.admin.listApps({})).find(a => a.installed_app_id.startsWith('holohomes-'))!;
    hhDna.add(b64(cellIdForRole(info, 'rentals')[0]));
  }
  assert.equal(hhDna.size, 1, 'the same HoloHomes DNA everywhere');
  t.diagnostic(`net network seed ${net.networkSeed}; HoloHomes DNA on this network ${[...hhDna][0]}; Unyt DNA ${net.unytDnaHash}`);

  // Peer discovery: every conductor learns all 7 agent infos (Unyt: progenitor, executor, host,
  // guest; HoloHomes: executor, host, guest) and the transport addresses of all three conductors.
  for (const n of nodes) {
    const { value } = await waitFor(t, net, `conductor ${n.name} knows every agent on the network`, async () => {
      const infos = await n.conductor.admin.agentInfo({ dna_hashes: null });
      const urls = peerUrls(infos);
      return infos.length >= 7 && urls.size >= 3 ? { infos: infos.length, urls: urls.size } : null;
    });
    t.diagnostic(`net conductor ${n.name}: ${value.infos} agent infos, ${value.urls} peer transport addresses`);
  }
});

// ── NET 2 ──────────────────────────────────────────────────────────────────────────────────

const RULES = { nightly_price: 89.99, weekend_multiplier: 1.25, cleaning_fee: 30.5 };
let listing: ActionHash;
let checkIn: number;
let checkOut: number;
let req: ActionHash;

test('NET 2: the host publishes, the guest discovers and requests on its own conductor, the host receives the request, and they exchange messages', async t => {
  listing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Network loft',
      description: 'A test listing on independent conductors. HHT test credits only.',
      location: LONDON,
      max_guests: 4,
      currency: 'EUR',
      cancellation_policy: 'Moderate',
      property_type: 'Loft',
      ...RULES,
    }),
  );
  const published = Date.now();

  const { value: found, ms } = await waitFor(t, net, 'listing reaches the guest (search by location)', async () =>
    (
      await net.guest.hh.call<{ matches: { listing_hash: ActionHash; listing: { title: string; currency: string; nightly_price: number } }[] }>('search_listings', {
        center: LONDON,
        radius_km: 5,
        method: 'Both',
      })
    ).matches.find(m => b64(m.listing_hash) === b64(listing)),
  );
  assert.deepEqual([found.listing.title, found.listing.currency, found.listing.nightly_price], ['Network loft', 'EUR', 89.99]);
  assert.ok(ms <= Date.now() - published);

  // A stay of 4 nights from a Wednesday: two standard and two weekend nights (Fri, Sat).
  const day = Math.floor(nowMicros() / DAY) + 21;
  checkIn = (day + ((3 - ((day + 4) % 7) + 7) % 7)) * DAY;
  checkOut = checkIn + 4 * DAY;
  req = await requestStay(net.guest, listing, checkIn, checkOut, 'Hello from the guest conductor');
  const requested = Date.now();
  const { value: hostView } = await waitFor(t, net, 'booking request reaches the host', () => hostSeesRequest(listing, req));
  assert.equal(hostView.lifecycle?.status, 'Requested');
  assert.equal((await waitFor(t, net, 'host reads the request itself', async () => (await net.host.hh.getBooking(req))?.lifecycle)).value.status, 'Requested');
  assert.ok(Date.now() - requested < 120_000);

  // Private messages both ways in the booking's conversation. The request's note travelled
  // sealed too: the public request carries none.
  assert.equal((await net.host.hh.getBooking(req))?.request.message, '');
  await send(net.guest, req, 'Is early check-in possible?');
  const g2h = await waitFor(t, net, 'guest message reaches the host', async () => (await messages(net.host, req)).some(m => m.body === 'Is early check-in possible?') || null);
  await send(net.host, req, 'Yes, from noon.');
  const h2g = await waitFor(t, net, 'host reply reaches the guest', async () => (await messages(net.guest, req)).some(m => m.body === 'Yes, from noon.') || null);
  const thread = await messages(net.guest, req);
  assert.deepEqual(
    thread.map(m => [m.body, b64(m.sender)]),
    [
      ['Hello from the guest conductor', b64(net.guest.key)],
      ['Is early check-in possible?', b64(net.guest.key)],
      ['Yes, from noon.', b64(net.host.key)],
    ],
    'both sides read one conversation in order, each message signed by its sender',
  );
  // The executor's conductor is not a participant.
  await assert.rejects(messages(net.ops, req), /Only the listing's host and this conversation's guest/);
  assert.ok(g2h.ms >= 0 && h2g.ms >= 0);
});

// ── NET 3 ──────────────────────────────────────────────────────────────────────────────────

let accepted: { terms_hash: ActionHash; terms: PaymentTerms };
let paid: BookingPaymentView;
/** EUR ledgers before the guest paid (NET 3), for whole-booking conservation in NET 4. */
let beforePayment: Record<string, string>;
const EUR = '1';

test('NET 3: escrow acceptance reaches the guest with the exact quoted terms, a later price change does not alter them, and the executor process locks payment for both sides', async t => {
  const eur = net.services.EUR;
  // Quote on the guest's conductor, recomputed independently by the TypeScript price model.
  const quote = await retry('quote', () => net.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkOut, escrow_service_hash: raw(eur.hash) }), 60, 500);
  const expected = priceStay(RULES, { checkInUs: checkIn, checkOutUs: checkOut, depositNights: 1, serviceFee: '5', lateCancelHostBps: 5000 });
  const b = quote.breakdown;
  for (const k of ['nights', 'standard_nights', 'weekend_nights', 'accommodation_subtotal', 'cleaning_fee', 'host_accommodation', 'deposit', 'service_fee', 'total', 'late_cancel_host_payout'] as const) {
    assert.deepEqual(b[k], expected[k], `breakdown.${k}: Rust ${b[k]} vs TypeScript ${expected[k]}`);
  }
  assert.deepEqual([b.nights, b.standard_nights, b.weekend_nights], [4, 2, 2]);
  // Exact: weekend rate 89.99 × 1.25 = 112.4875 → 112.49 (half-up to the cent).
  assert.deepEqual([b.base_rate, b.weekend_rate, b.accommodation_subtotal, b.cleaning_fee], ['89.99', '112.49', '404.96', '30.5']);
  assert.deepEqual([quote.currency, quote.unit_index, quote.accommodation, quote.deposit, quote.total], ['HHT-EUR', 1, '435.46', '89.99', '530.45']);
  assert.equal(toMicros(quote.total), toMicros(quote.accommodation) + toMicros(quote.deposit) + toMicros(quote.service_fee), 'total = parts, in micro-units');

  // The host accepts with escrow on its own conductor.
  accepted = await retry('host accepts with escrow', () => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(eur.hash) }), 60, 500);
  const acceptedAt = Date.now();
  for (const k of ['currency', 'unit_index', 'accommodation', 'deposit', 'service_fee', 'total', 'policy', 'late_cancel_host_amount', 'cancel_deadline', 'host_settle_after'] as const) {
    assert.deepEqual((accepted.terms as unknown as Record<string, unknown>)[k], (quote as unknown as Record<string, unknown>)[k], `terms.${k} = quote`);
  }

  // The guest's view: escrow from its first read (the acceptance tag), never a free booking.
  const g = await watch(net.guest, req, lc => lc.status === 'AwaitingPayment' && lc.escrow === 'Escrow', { t0: acceptedAt, timeoutMs: 180_000 });
  measured(t, net, 'escrow acceptance reaches the guest (AwaitingPayment, terms visible)', g.ms);
  assertNeverFree(g.seen, 'guest');
  assert.ok(g.lc.actions.can_pay && g.lc.holds_dates && !g.lc.stay_confirmed);
  t.diagnostic(`net guest states after the escrow acceptance: ${JSON.stringify(g.seen.map(s => `${s.status}/${s.escrow}@${s.ms}ms`))}`);

  // Payment terms and the itemised quote propagate exactly.
  const { value: view } = await paymentSeen(t, net, net.guest, req, 'itemised quote reaches the guest', v => v.pricing === 'Itemised' && !!v.agreed_quote);
  assert.deepEqual(view.terms, accepted.terms, 'the guest holds exactly the terms the host signed');
  assert.equal(b64(view.terms_hash), b64(accepted.terms_hash));
  assert.deepEqual((await net.guest.hh.verifyBookingQuote(req)).problems, [], 'the guest recomputes the quote from the listing revision it names');
  const exView = (await paymentSeen(t, net, net.ops, req, 'terms reach the executor')).value;
  assert.deepEqual(exView.terms, accepted.terms);

  // The host raises its price after accepting. The accepted booking does not change; new quotes do.
  const latest = (await net.host.hh.call('get_listing', listing)) as { signed_action: { hashed: { hash: ActionHash } } };
  await net.host.hh.call('update_listing', {
    original_listing_hash: listing,
    previous_listing_hash: latest.signed_action.hashed.hash,
    title: 'Network loft',
    description: 'Price raised after the first booking was accepted.',
    max_guests: 4,
    status: 'Active',
    nightly_price: 120,
  });
  await waitFor(t, net, 'listing price change reaches the guest', async () => {
    const q = await net.guest.hh.quote({ listing_hash: listing, check_in: checkIn + 10 * DAY, check_out: checkOut + 10 * DAY, escrow_service_hash: raw(eur.hash) });
    return q.breakdown.base_rate === '120' || null;
  });
  const after = (await net.guest.hh.getBookingPayment(req))!;
  assert.deepEqual(after.terms, view.terms, 'agreed terms are immutable');
  assert.deepEqual(after.agreed_quote, view.agreed_quote, 'the agreed quote still names the old listing revision');
  assert.deepEqual((await net.guest.hh.verifyBookingQuote(req)).problems, []);

  // The calendar holds the dates on every conductor.
  for (const p of parties()) await calendar(t, net, p, listing, checkIn, checkOut, true, 'accepted with escrow');

  // The guest pays from its conductor; the separate executor process locks the funds.
  const before = await balances(net, [], EUR);
  beforePayment = before;
  const auth = await authorisePayment(ctx(net.guest), after, eur.service);
  const authorisedAt = Date.now();
  assert.equal(auth.resumed, false);
  const lockLine = executor.waitFor(new RegExp(`${b64(req)} → locked recorded`), { timeoutMs: 180_000 });
  for (const who of [net.guest, net.host]) {
    const c = await watch(who, req, lc => lc.status === 'Confirmed', { t0: authorisedAt, timeoutMs: 180_000 });
    measured(t, net, `payment authorised → ${who.name} sees Confirmed`, c.ms);
    assertNeverFree(c.seen, who.name);
    assert.ok(c.lc.stay_confirmed && c.lc.holds_dates && c.lc.payment_status === 'FundsLocked');
  }
  await lockLine;

  // Locked money belongs to the agreement: the guest's own ledger is down by the total, no one is credited.
  const locked = await balances(net, [], EUR);
  assert.equal(subAmounts(before.guest, locked.guest), accepted.terms.total);
  assert.ok(amountEq(locked.host, before.host) && amountEq(locked['holohomes-ops'], before['holohomes-ops']));

  // Occupied nights are excluded from the guest's availability search.
  const available = await net.guest.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', {
    center: LONDON,
    radius_km: 5,
    method: 'Both',
    available_check_in: checkIn + DAY,
    available_check_out: checkIn + 2 * DAY,
  });
  assert.ok(!available.matches.some(m => b64(m.listing_hash) === b64(listing)), 'not offered for occupied nights');
  paid = (await paymentSeen(t, net, net.guest, req, 'guest holds the lock', v => v.state.payment_status === 'FundsLocked' && !!v.state.unyt_agreement)).value;
});

// ── NET 4 ──────────────────────────────────────────────────────────────────────────────────

test('NET 4: checkout, settlement by the executor process, receipts collected on each conductor, and wallets that reconcile to the verified escrow record', async t => {
  const start = await balances(net, [], EUR);
  await sendEscrowSignal(ctx(net.guest), paid, 'checkout');
  const signalled = Date.now();
  const h = await watch(net.host, req, lc => lc.payment_status === 'Settled' || lc.status === 'SettlementPending' || lc.status === 'Completed', { t0: signalled, timeoutMs: 180_000 });
  measured(t, net, 'guest checkout reaches the host', h.ms);

  for (const who of [net.guest, net.host]) {
    const done = await watch(who, req, lc => lc.status === 'Completed' && lc.payment_status === 'Settled', { t0: signalled, timeoutMs: 240_000 });
    measured(t, net, `checkout → ${who.name} sees Completed and Settled`, done.ms);
    assertNeverFree(done.seen, who.name);
  }

  // A payout is pending, not a credit, until its receiver collects it on its own conductor.
  const settled = (await paymentSeen(t, net, net.guest, req, 'settlement record reaches the guest', v => v.state.payment_status === 'Settled')).value;
  const uncollected = await balances(net, [], EUR);
  assert.ok(amountEq(uncollected.host, start.host), 'the host is not credited before collecting');
  for (const who of [net.host, net.guest]) {
    let got = 0;
    await waitFor(t, net, `${who.name} collects its payout on its own conductor`, async () => {
      got += (await collectPayouts(who.unyt)).length;
      return got >= 1 || null;
    });
  }
  // The executor process collects the fee itself.
  await waitFor(t, net, 'the fee receiver (executor process) collects the fee', async () => {
    const now = await balances(net, [], EUR);
    return !amountEq(now['holohomes-ops'], start['holohomes-ops']) || null;
  });

  // Each side verifies the escrow history from its own conductor; both agree with the ledgers.
  const hostView = (await net.host.hh.getBookingPayment(req))!;
  const expect = { paid_in: '530.45', to_host: '435.46', to_guest: '89.99', to_fee: '5', still_locked: '0' };
  for (const [who, view] of [
    [net.guest, settled],
    [net.host, hostView],
  ] as const) {
    const history = await verifiedHistory(ctx(who), view);
    assert.deepEqual(history.flatMap(x => x.problems), [], `${who.name}: every RAVE verifies against the terms`);
    assert.deepEqual(history.map(x => x.outcome), ['locked', 'settled'], `${who.name}: one lock, one settlement`);
    const acc = accountEscrow(view, history);
    assert.deepEqual(
      [acc.balanced, acc.paid_in, acc.to_host, acc.to_guest, acc.to_fee, acc.still_locked, acc.unit],
      [true, expect.paid_in, expect.to_host, expect.to_guest, expect.to_fee, expect.still_locked, EUR],
      `${who.name}'s accounting`,
    );
  }
  const end = await balances(net, [], EUR);
  assert.equal(subAmounts(end.host, start.host), expect.to_host);
  assert.equal(subAmounts(end['holohomes-ops'], start['holohomes-ops']), expect.to_fee, 'the service fee is credited once');
  assert.equal(subAmounts(end.guest, start.guest), expect.to_guest, 'the deposit comes back');
  // Settlement pays out exactly what was locked, and over the whole booking (from before the
  // guest paid) no value is created or lost across the three wallets.
  const sum = (from: Record<string, string>) => ['host', 'guest', 'holohomes-ops'].reduce((s, k) => s + toMicros(subAmounts(end[k], from[k])), 0n);
  assert.equal(sum(start), toMicros(paid.terms.total), 'payouts since the lock = the locked total');
  assert.equal(sum(beforePayment), 0n, 'conserved over the whole booking');
  for (const unit of ['0', '2']) {
    const other = await balances(net, [], unit);
    for (const k of Object.keys(other)) assert.ok(amountEq(other[k], '0'), `${k}: unit ${unit} never moved (${other[k]})`);
  }

  // A future stay is not reviewable yet, for a stated reason; the coordinator refuses the review.
  const lc = (await net.guest.hh.getBooking(req))!.lifecycle!;
  assert.ok(!lc.review.eligible && /check/i.test(lc.review.reason ?? ''), `review reason: ${lc.review.reason}`);
  await assert.rejects(net.guest.hh.call('create_review', { booking_request_hash: req, rating: 5, text: 'too early' }), /check/i);
});

// ── NET 5 ──────────────────────────────────────────────────────────────────────────────────

test('NET 5 (defect 11 across conductors): a booking accepted without escrow reads as such for the guest at once, and cancels with dates released everywhere', async t => {
  const plainListing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Network cottage (no escrow)',
      description: 'Accepted without escrow.',
      location: LONDON,
      max_guests: 4,
      nightly_price: 50,
      currency: 'GBP',
      cancellation_policy: 'Flexible',
      property_type: 'Cottage',
    }),
  );
  const ci = Math.floor(nowMicros() / DAY + 50) * DAY;
  const co = ci + 2 * DAY;
  const r = await requestStay(net.guest, plainListing, ci, co);
  await waitFor(t, net, 'second request reaches the host', () => hostSeesRequest(plainListing, r));
  // Seeing the request is not the same as being able to validate against it: Holochain can refuse
  // the acceptance with a retryable DepMissingFromDht for a moment longer.
  await retryTransientCommit(() => net.host.hh.call('respond_to_booking', { request_hash: r, decision: 'Accepted', note: '' }));
  const t0 = Date.now();
  const g = await watch(net.guest, r, lc => lc.status === 'AcceptedNoEscrow', { t0, timeoutMs: 180_000 });
  measured(t, net, 'no-escrow acceptance reaches the guest (AcceptedNoEscrow)', g.ms);
  assertNoMoneyActions(g.seen, 'guest');
  t.diagnostic(`net guest states after the no-escrow acceptance: ${JSON.stringify(g.seen.map(s => `${s.status}/${s.escrow}@${s.ms}ms`))}`);
  assert.equal(g.lc.escrow, 'NotApplicable');
  assert.deepEqual(Object.entries(g.lc.actions).filter(([, v]) => v).map(([k]) => k), ['can_cancel']);
  // It was never read as "synchronising for ten minutes": the host's signed tag decided it.
  assert.ok(g.ms < 600_000);
  assert.equal(await net.guest.hh.getBookingPayment(r), null, 'no payment terms');
  const work = await net.ops.hh.getEscrowWork();
  assert.ok(!work.some(v => b64(v.request_hash) === b64(r)), 'the executor has nothing to do for it');
  for (const p of parties()) await calendar(t, net, p, plainListing, ci, co, true, 'no escrow');

  await net.guest.hh.call('cancel_booking', { booking_request_hash: r, reason: 'plans changed' });
  const c = await watch(net.host, r, lc => lc.status === 'Cancelled', { timeoutMs: 180_000 });
  measured(t, net, 'guest cancellation reaches the host', c.ms);
  assert.equal(c.lc.holds_dates, false);
  for (const p of parties()) await calendar(t, net, p, plainListing, ci, co, false, 'cancelled');
});

// ── NET 6 ──────────────────────────────────────────────────────────────────────────────────

test('NET 6: a completed stay becomes reviewable for its guest only, once; the review reaches the host and the executor', async t => {
  // A stay already in the past, accepted without escrow (an escrow stay in the past cannot lock,
  // and a live stay cannot be shorter than one night; see docs/MULTI_CONDUCTOR_TESTING.md).
  const pastListing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Network cottage (past stay)',
      description: 'Reviewed after the stay.',
      location: LONDON,
      max_guests: 4,
      nightly_price: 40,
      currency: 'GBP',
      cancellation_policy: 'Flexible',
      property_type: 'Cottage',
    }),
  );
  const ci = Math.floor(nowMicros() / DAY - 5) * DAY;
  const r = await requestStay(net.guest, pastListing, ci, ci + 2 * DAY);
  await waitFor(t, net, 'past-stay request reaches the host', () => hostSeesRequest(pastListing, r));
  await net.host.hh.call('respond_to_booking', { request_hash: r, decision: 'Accepted', note: '' });
  const { value: lc } = await waitFor(t, net, 'review eligibility reaches the guest', async () => {
    const l = (await net.guest.hh.getBooking(r))?.lifecycle;
    return l?.review.eligible ? l : null;
  });
  // Accepted without escrow and checked out in the past: the stay is complete.
  assert.deepEqual([lc.status, lc.escrow, lc.stay_completed], ['Completed', 'NotApplicable', true]);
  const hostLc = (await net.host.hh.getBooking(r))!.lifecycle!;
  assert.ok(!hostLc.review.eligible, 'the host cannot review its own listing as a guest');
  await assert.rejects(net.host.hh.call('create_review', { booking_request_hash: r, rating: 5, text: 'self review' }), /own bookings|guest/i);
  await assert.rejects(net.ops.hh.call('create_review', { booking_request_hash: r, rating: 1, text: 'not my stay' }), /own bookings|guest/i);

  await net.guest.hh.call('create_review', { booking_request_hash: r, rating: 4, text: 'Lovely cottage, reviewed across conductors.' });
  type Reviews = { reviews: { review: { rating: number; text: string }; reviewer: Uint8Array }[] };
  for (const who of [net.host, net.ops]) {
    const { value } = await waitFor(t, net, `review reaches ${who.name}`, async () => {
      const rv = await who.hh.call<Reviews>('get_reviews_for_listing', pastListing);
      return rv.reviews.length ? rv : null;
    });
    assert.deepEqual(value.reviews.map(x => [x.review.rating, x.review.text, b64(x.reviewer)]), [[4, 'Lovely cottage, reviewed across conductors.', b64(net.guest.key)]]);
  }
  await assert.rejects(net.guest.hh.call('create_review', { booking_request_hash: r, rating: 5, text: 'again' }), /already/i, 'one review per booking');
  const after = (await net.guest.hh.getBooking(r))!.lifecycle!;
  assert.ok(!after.review.eligible && after.review.already_reviewed);
});

// ── NET 7 ──────────────────────────────────────────────────────────────────────────────────

test('NET 7: a guest cancellation after payment is refunded in full by the executor process, collected on the guest conductor, with dates released everywhere', async t => {
  const gbp = net.services.GBP;
  const l = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Network cottage (refund)',
      description: 'Cancelled after payment.',
      location: LONDON,
      max_guests: 4,
      nightly_price: 50,
      currency: 'GBP',
      cancellation_policy: 'Flexible',
      property_type: 'Cottage',
    }),
  );
  const ci = Math.floor(nowMicros() / DAY + 30) * DAY;
  const co = ci + 3 * DAY;
  const r = await requestStay(net.guest, l, ci, co);
  await waitFor(t, net, 'refund-case request reaches the host', () => hostSeesRequest(l, r));
  await net.host.hh.acceptWithEscrow({ request_hash: r, escrow_service_hash: raw(gbp.hash) });
  const { value: v } = await paymentSeen(t, net, net.guest, r, 'refund-case terms reach the guest', x => x.pricing === 'Itemised' || x.pricing === 'Legacy');
  assert.equal(v.terms.total, '205');
  const start = await balances(net, [], '0');
  await authorisePayment(ctx(net.guest), v, gbp.service);
  await watch(net.host, r, lc => lc.status === 'Confirmed', { timeoutMs: 180_000 });
  const lockedView = (await paymentSeen(t, net, net.guest, r, 'refund-case lock reaches the guest', x => x.state.payment_status === 'FundsLocked')).value;

  await sendEscrowSignal(ctx(net.guest), lockedView, 'cancel', 'change of plans');
  const t0 = Date.now();
  for (const who of [net.guest, net.host]) {
    const done = await watch(who, r, lc => lc.status === 'Cancelled', { t0, timeoutMs: 240_000 });
    measured(t, net, `guest cancellation after payment → ${who.name} sees Cancelled`, done.ms);
    assertNeverFree(done.seen, who.name);
    assert.equal(done.lc.holds_dates, false);
  }
  let got = 0;
  await waitFor(t, net, 'guest collects its refund on its own conductor', async () => {
    got += (await collectPayouts(net.guest.unyt)).length;
    return got >= 1 || null;
  });
  const refunded = (await net.guest.hh.getBookingPayment(r))!;
  // The host's conductor reads the escrow history from the network: the refund the guest just
  // collected may reach it a moment later (seen once in CI: only ['locked']). Wait for it, bounded.
  const { value: history } = await waitFor(t, net, 'the refund reaches the host\'s verified history', async () => {
    const h = await verifiedHistory(ctx(net.host), refunded);
    return h.length >= 2 ? h : null;
  });
  assert.deepEqual(history.flatMap(x => x.problems), []);
  assert.deepEqual(history.map(x => x.outcome), ['locked', 'guest_cancelled_full_refund']);
  const acc = accountEscrow(refunded, history);
  assert.deepEqual([acc.balanced, acc.paid_in, acc.to_guest, acc.to_host, acc.to_fee, acc.still_locked], [true, '205', '205', '0', '0', '0']);
  const end = await balances(net, [], '0');
  for (const k of Object.keys(end)) assert.ok(amountEq(end[k], start[k]), `${k}: no net change after a full refund (${start[k]} → ${end[k]})`);
  for (const p of parties()) await calendar(t, net, p, l, ci, co, false, 'refunded');
  assert.ok(!covers(await busy(net.guest, l), ci, co));
});
