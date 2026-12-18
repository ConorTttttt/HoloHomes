/**
 * Financial reconciliation on INDEPENDENT conductors (docs/FINANCIAL_RECONCILIATION.md).
 *
 * Investigates the browser scenario J & K discrepancy (an EUR guest delta of -185 where -125 was
 * expected: exactly the 60 deposit). A settlement pays the guest's deposit back in a RAVE; the
 * guest's own conductor must see that RAVE as incoming and write a receipt before the deposit is
 * in its ledger. These tests measure, per receiver, when each of these becomes true:
 *
 *   hh_settled   the HoloHomes record says Settled (what the UI lifecycle shows as Completed)
 *   rave_seen    the verified settlement RAVE is readable from the agreement
 *   incoming     the receiver's conductor lists the RAVE as incoming (collectable)
 *   collected    a Receipt for it is on the receiver's own chain
 *
 * and check that every payout is collected exactly once and the ledgers reconcile exactly, under:
 * simultaneous bookings in two currencies, delayed receipt collection, concurrent private-message
 * delivery receipts, concurrent collection attempts, and a guest conductor frozen during settlement.
 *
 * Diagnostics are structured and carry no private data: booking hashes (shortened), units,
 * amounts, outcomes, states and relative times. Written to <network root>/reconciliation-report.json.
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, collectIncoming, sendEscrowSignal, type BookingPaymentView } from '../../lib/escrow.ts';
import { reconcilePayouts, receiptRave, verifiedHistory, type PayoutState } from '../../lib/recovery.ts';
import type { Participant } from '../../lib/stack.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../lib/topology.ts';
import { WriteLanes } from '../../lib/writeLane.ts';
import { addAmounts, raw, subAmounts, toMicros } from '../../lib/transactor.ts';
import { b64, balances, ctx, DAY, nowMicros, retry, sleep } from './helpers.ts';
import { hashOf, liveTopology, LONDON, measured, paymentSeen, waitFor, watch, writeNetworkReport } from './network.ts';

let net: Topology;
let executor: ExecutorProcess;
const report: unknown[] = [];

before(async () => {
  net = await liveTopology('reconcile');
  executor = await startExecutorProcess(net, { intervalMs: 1000, log: process.env.VERBOSE ? l => console.log(`  [executor] ${l}`) : undefined });
});
after(async () => {
  try {
    await executor?.stop();
    if (net) {
      writeNetworkReport(net, 'reconcile');
      writeFileSync(path.join(net.root, 'reconciliation-report.json'), JSON.stringify(report, null, 2));
    }
  } finally {
    await net?.stop();
  }
});

const short = (h: ActionHash | string) => b64(h as ActionHash).slice(0, 12);
const UNIT = { GBP: '0', EUR: '1' } as const;
type Fiat = keyof typeof UNIT;
const listings: Partial<Record<Fiat, ActionHash>> = {};
let nextDay = Math.floor(nowMicros() / DAY) + 30;

async function listing(fiat: Fiat): Promise<ActionHash> {
  if (listings[fiat]) return listings[fiat]!;
  const l = hashOf(
    await net.host.hh.call('create_listing', {
      title: `Reconciliation flat (${fiat})`,
      description: 'Financial reconciliation test listing. HHT test credits only.',
      location: LONDON,
      max_guests: 4,
      currency: fiat,
      cancellation_policy: 'Moderate',
      property_type: 'Apartment',
      nightly_price: 60,
    }),
  );
  await retry(`${fiat} listing reaches the guest`, async () => {
    const r = await net.guest.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', { center: LONDON, radius_km: 5, method: 'Both' });
    if (!r.matches.some(m => b64(m.listing_hash) === b64(l))) throw new Error('not yet');
  }, 240, 500);
  listings[fiat] = l;
  return l;
}

/** A booking with escrow, paid and locked: returns the guest's payment view. */
async function lockedBooking(t: TestContext, fiat: Fiat, label: string, day?: number): Promise<BookingPaymentView> {
  const l = await listing(fiat);
  const checkIn = (day ?? nextDay) * DAY;
  if (day === undefined) nextDay += 3;
  const req = hashOf(
    await retry('request', () => net.guest.hh.call('request_booking', { listing_hash: l, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 2, message: '' }), 60, 500),
  );
  await waitFor(t, net, `${label}: request reaches the host`, async () => (await net.host.hh.getBooking(req))?.lifecycle ?? null, 180_000);
  const svc = net.services[fiat];
  await retry('accept with escrow', () => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(svc.hash) }), 60, 500);
  const v = (await paymentSeen(t, net, net.guest, req, `${label}: terms reach the guest`, v => !!v.terms, 180_000)).value;
  await authorisePayment(ctx(net.guest), v, svc.service);
  return (await paymentSeen(t, net, net.guest, req, `${label}: guest sees FundsLocked`, v => v.state.payment_status === 'FundsLocked' && !!v.state.unyt_agreement, 240_000)).value;
}

type Policy = { collect: 'immediately' } | { collect: 'after'; ms: number } | { collect: 'twice-concurrently' };

interface Track {
  who: string;
  booking: string;
  unit: string;
  first: Partial<Record<'hh_settled' | 'rave_seen' | PayoutState, number>>;
  /** True if this receiver saw Settled on HoloHomes while its own payout was not yet collectable. */
  settled_before_collectable: boolean;
  collected_by_this_client: number;
  claims: { outcome: string; amount: string; state: PayoutState }[];
}

/**
 * Follows one receiver's view of one booking from checkout to a collected payout, collecting per
 * `policy`. Every state is read from the receiver's own conductor.
 */
async function track(who: Participant, req: ActionHash, t0: number, policy: Policy, timeoutMs = 300_000): Promise<Track> {
  const tr: Track = { who: who.name, booking: short(req), unit: '', first: {}, settled_before_collectable: false, collected_by_this_client: 0, claims: [] };
  const mark = (k: keyof Track['first']) => {
    if (tr.first[k] === undefined) tr.first[k] = Date.now() - t0;
  };
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await who.hh.getBookingPayment(req).catch(() => null);
    if (v) {
      tr.unit = String(v.terms.unit_index);
      const settled = v.state.payment_status === 'Settled';
      if (settled) mark('hh_settled');
      const history = await verifiedHistory(ctx(who), v).catch(() => []);
      if (history.some(h => h.outcome === 'settled')) mark('rave_seen');
      const rec = await reconcilePayouts(ctx(who), v, who.key, history).catch(() => null);
      const settledRuns = rec?.claims.filter(c => c.outcome === 'settled') ?? [];
      for (const c of settledRuns) mark(c.state);
      if (settled && !settledRuns.some(c => c.state !== 'not_yet_visible')) tr.settled_before_collectable = true;
      const awaiting = settledRuns.some(c => c.state === 'awaiting_receipt');
      if (awaiting && tr.first.awaiting_receipt !== undefined) {
        const since = Date.now() - t0 - tr.first.awaiting_receipt;
        const agreement = v.state.unyt_agreement!;
        // Only this booking's payouts: another booking's are another track's to collect.
        const select = (tx: { details?: unknown }) => {
          const sa = (tx.details as { RAVE?: { smart_agreement?: unknown } })?.RAVE?.smart_agreement;
          return sa !== undefined && sa !== null && b64(sa as ActionHash) === b64(agreement as unknown as ActionHash);
        };
        if (policy.collect === 'immediately' || (policy.collect === 'after' && since >= policy.ms)) {
          tr.collected_by_this_client += (await collectIncoming(who.unyt, { select })).collected.length;
        } else if (policy.collect === 'twice-concurrently') {
          const [a, b] = await Promise.all([collectIncoming(who.unyt, { select }), collectIncoming(who.unyt, { select })]);
          tr.collected_by_this_client += a.collected.length + b.collected.length;
        }
      }
      if (rec && settledRuns.length && rec.reconciled) {
        tr.claims = rec.claims.map(c => ({ outcome: c.outcome, amount: c.amount, state: c.state }));
        return tr;
      }
    }
    await sleep(250);
  }
  throw new Error(`${who.name} did not reconcile booking ${short(req)} within ${timeoutMs} ms: ${JSON.stringify(tr)}`);
}

/** How many receipts on `who`'s own chain collect `rave`. */
async function receiptsFor(who: Participant, rave: string): Promise<number> {
  let n = 0;
  let high: number | null = null;
  for (let page = 0; page < 40; page++) {
    const h = (await who.unyt.getHistory(50, high)) as { items: unknown[]; low_boundary: number; end_of_chain: boolean };
    for (const item of h.items) if (receiptRave(item) === rave) n++;
    if (h.end_of_chain || !h.items.length) break;
    high = h.low_boundary;
  }
  return n;
}

async function settlementRave(req: ActionHash): Promise<string> {
  const v = (await net.ops.hh.getBookingPayment(req))!;
  const h = await verifiedHistory(ctx(net.ops), v);
  const s = h.filter(x => x.outcome === 'settled');
  assert.equal(s.length, 1, 'exactly one settlement run');
  return s[0].rave;
}

/**
 * Exact per-unit ledger deltas from `before` (taken once the payments were locked) to when
 * everything is collected: the guest gets its deposit back, the host the accommodation, the fee
 * receiver the fee. And exactly one receipt per receiver.
 */
async function assertReconciled(t: TestContext, bookings: BookingPaymentView[], before: Record<string, Record<string, string>>) {
  const byUnit = new Map<string, BookingPaymentView[]>();
  for (const b of bookings) byUnit.set(String(b.terms.unit_index), [...(byUnit.get(String(b.terms.unit_index)) ?? []), b]);
  for (const [unit, bs] of byUnit) {
    const expected = { guest: '0', host: '0', 'holohomes-ops': '0' };
    for (const b of bs) {
      expected.guest = addAmounts(expected.guest, b.terms.deposit);
      expected.host = addAmounts(expected.host, b.terms.accommodation);
      expected['holohomes-ops'] = addAmounts(expected['holohomes-ops'], b.terms.service_fee);
    }
    // The executor process collects the fee on its own; wait for that (an observed state, not a sleep).
    const { value: now } = await waitFor(t, net, `unit ${unit}: the fee receiver collects`, async () => {
      const cur = await balances(net, [], unit);
      return toMicros(subAmounts(cur['holohomes-ops'], before[unit]['holohomes-ops'])) === toMicros(expected['holohomes-ops']) ? cur : null;
    }, 180_000);
    const actual = Object.fromEntries((['guest', 'host', 'holohomes-ops'] as const).map(k => [k, subAmounts(now[k], before[unit][k])]));
    t.diagnostic(`reconcile unit ${unit}: expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)}`);
    for (const k of ['guest', 'host', 'holohomes-ops'] as const) assert.equal(toMicros(actual[k]), toMicros(expected[k]), `unit ${unit} ${k}: ${actual[k]} vs ${expected[k]}`);
  }
  for (const b of bookings) {
    const rave = await settlementRave(b.request_hash);
    for (const who of [net.guest, net.host, net.ops]) assert.equal(await receiptsFor(who, rave), 1, `${who.name}: exactly one receipt for ${short(b.request_hash)}'s settlement`);
  }
}

function record(t: TestContext, scenario: string, tracks: Track[], extra: Record<string, unknown> = {}) {
  report.push({ scenario, tracks, ...extra });
  for (const tr of tracks) t.diagnostic(`reconcile ${scenario} ${tr.who} ${tr.booking} unit ${tr.unit}: ${JSON.stringify(tr.first)} settled_before_collectable=${tr.settled_before_collectable} collected=${tr.collected_by_this_client}`);
}

const before3 = async () => ({ '0': await balances(net, [], '0'), '1': await balances(net, [], '1') });

// ── REC 1 ──────────────────────────────────────────────────────────────────────────────────

test('REC 1: simultaneous GBP and EUR bookings (browser scenario J & K) settle, and each receiver collects exactly once; the guest may see Settled before its deposit is collectable', async t => {
  const trials = Number(process.env.REC_TRIALS ?? 3);
  let windows = 0;
  for (let i = 0; i < trials; i++) {
    const gbp = await lockedBooking(t, 'GBP', `REC1.${i} GBP`);
    const eur = await lockedBooking(t, 'EUR', `REC1.${i} EUR`);
    const before = await before3();
    const t0 = Date.now();
    await sendEscrowSignal(ctx(net.guest), gbp, 'checkout');
    await sendEscrowSignal(ctx(net.guest), eur, 'checkout');
    const tracks = await Promise.all(
      [gbp, eur].flatMap(b => [track(net.guest, b.request_hash, t0, { collect: 'immediately' }), track(net.host, b.request_hash, t0, { collect: 'immediately' })]),
    );
    record(t, `REC1.${i}`, tracks);
    windows += tracks.filter(tr => tr.who === 'guest' && tr.settled_before_collectable).length;
    await assertReconciled(t, [gbp, eur], before);
  }
  t.diagnostic(`reconcile REC1: guest saw Settled before its deposit was collectable in ${windows} of ${2 * trials} bookings`);
  report.push({ scenario: 'REC1-summary', trials, guest_bookings: 2 * trials, settled_before_collectable: windows });
});

// ── REC 2 ──────────────────────────────────────────────────────────────────────────────────

test('REC 2: delayed guest collection, concurrent private-message delivery receipts and concurrent collection attempts: still exactly once, and the deposit stays owed (never lost) while uncollected', async t => {
  const b = await lockedBooking(t, 'EUR', 'REC2');
  const before = await before3();
  const target = { type: 'Booking', request_hash: b.request_hash };
  const t0 = Date.now();
  await sendEscrowSignal(ctx(net.guest), b, 'checkout');

  // Background: the host writes private messages, the guest's conductor syncs them (writing
  // delivery receipts on the guest's HoloHomes chain) while it collects on Unyt.
  let stop = false;
  let sent = 0;
  let syncs = 0;
  const chatter = (async () => {
    while (!stop) {
      await net.host.hh.call('send_private_message', { target, body: `reconciliation chatter ${sent}` }).then(() => sent++).catch(() => {});
      await net.guest.hh.call('sync_private_messages', null).then(() => syncs++).catch(() => {});
      await sleep(300);
    }
  })();
  try {
    const [g, h] = await Promise.all([
      track(net.guest, b.request_hash, t0, { collect: 'after', ms: 20_000 }),
      track(net.host, b.request_hash, t0, { collect: 'twice-concurrently' }),
    ]);
    record(t, 'REC2', [g, h], { messages_sent: sent, message_syncs: syncs });
    assert.ok(g.first.awaiting_receipt !== undefined && g.first.collected! - g.first.awaiting_receipt >= 20_000, 'the guest held an uncollected, visible deposit for the delay');
    assert.equal(h.collected_by_this_client, 1, 'two concurrent collections by the host write one receipt');
  } finally {
    stop = true;
    await chatter;
  }
  assert.ok(sent > 0 && syncs > 0, 'messages and delivery receipts were written during the settlement');
  await assertReconciled(t, [b], before);
});

// ── REC 3 ──────────────────────────────────────────────────────────────────────────────────

test('REC 3: the guest conductor is frozen during settlement; on resuming it finds its deposit owed and collects it exactly once', async t => {
  const b = await lockedBooking(t, 'EUR', 'REC3');
  const before = await before3();
  const t0 = Date.now();
  await sendEscrowSignal(ctx(net.guest), b, 'checkout');
  net.pauseNode('guest');
  let resumedAt = 0;
  try {
    await watch(net.host, b.request_hash, lc => lc.status === 'Completed', { t0, timeoutMs: 240_000 });
  } finally {
    net.resumeNode('guest');
    resumedAt = Date.now();
  }
  measured(t, net, 'REC3: guest frozen during settlement for', resumedAt - t0);
  const [g, h] = await Promise.all([track(net.guest, b.request_hash, resumedAt, { collect: 'immediately' }, 600_000), track(net.host, b.request_hash, t0, { collect: 'immediately' })]);
  record(t, 'REC3', [g, h], { frozen_ms: resumedAt - t0 });
  measured(t, net, 'REC3: guest resumed → deposit collected', g.first.collected!);
  await assertReconciled(t, [b], before);
});

// ── REC 4 ──────────────────────────────────────────────────────────────────────────────────

const kindOf = (e: { event: { kind: unknown } }) => (typeof e.event.kind === 'string' ? e.event.kind : Object.keys(e.event.kind as object)[0]);

test('REC 4: everything at once — incoming private messages, guest checkout, host acceptance of another booking, arrival-information updates, payment authorisation and simultaneous payout collection — and every financial operation happens exactly once', async t => {
  // The guest's and host's clients use write lanes, as the UI does (lib/writeLane.ts).
  const lanes = { guest: new WriteLanes(), host: new WriteLanes() };
  net.guest.hh.writeLanes = net.guest.unyt.writeLanes = lanes.guest;
  net.host.hh.writeLanes = net.host.unyt.writeLanes = lanes.host;
  try {
    // A private listing whose access details are due as soon as a booking is confirmed.
    const arrivalListing = hashOf(
      await net.host.hh.call('create_listing', {
        title: 'Reconciliation loft (arrival)',
        description: 'Concurrency test listing. HHT test credits only.',
        exact_location: { lat: 51.5502, lng: -0.1401 },
        private_details: {
          street_address: 'Reconciliation Road (live test)',
          property_number: '3',
          unit: '',
          postcode: 'NW5 1AA',
          locality: 'London',
          country: 'United Kingdom',
          arrival_instructions: 'Ring once',
          parking_instructions: '',
          directions: '',
          address_release: 'OnConfirmation',
        },
        // Due as soon as the booking is confirmed: B1's check-in is 10 days away, the bound is 30 days.
        access_details: { access_instructions: 'REC4 code v0', release_hours_before_check_in: 720 },
        max_guests: 4,
        currency: 'EUR',
        cancellation_policy: 'Moderate',
        property_type: 'Loft',
        nightly_price: 70,
      }),
    );
    listings.EUR = arrivalListing; // lockedBooking books the EUR listing it is given
    const b1 = await lockedBooking(t, 'EUR', 'REC4 B1', Math.floor(nowMicros() / DAY) + 10);
    await waitFor(t, net, 'REC4: host delivers B1 arrival information once it sees the lock', async () => {
      const s = await net.host.hh.call<{ access: { state: string } }>('deliver_arrival_info', b1.request_hash);
      return s.access.state === 'Delivered' ? s : null;
    }, 180_000);

    // B2: requested now, accepted by the host in the middle of everything else.
    const gbp = await listing('GBP');
    const b2CheckIn = nextDay * DAY;
    nextDay += 3;
    const b2 = hashOf(await retry('request B2', () => net.guest.hh.call('request_booking', { listing_hash: gbp, check_in: b2CheckIn, check_out: b2CheckIn + 2 * DAY, guests: 2, message: '' }), 60, 500));
    await waitFor(t, net, 'REC4: B2 reaches the host', async () => (await net.host.hh.getBooking(b2))?.lifecycle ?? null, 180_000);

    const before = await before3();
    const target = { type: 'Booking', request_hash: b1.request_hash };
    let stop = false;
    let sent = 0;
    let updates = 0;
    let latestCode = 'REC4 code v0';
    const background = Promise.all([
      (async () => {
        for (let i = 0; !stop; i++) {
          await Promise.allSettled([
            net.host.hh.call('send_private_message', { target, body: `REC4 host ${i}` }).then(() => sent++),
            net.guest.hh.call('send_private_message', { target, body: `REC4 guest ${i}` }).then(() => sent++),
            net.guest.hh.call('sync_private_messages', null),
            net.host.hh.call('sync_private_messages', null),
          ]);
          await sleep(200);
        }
      })(),
      (async () => {
        for (let v = 1; !stop; v++) {
          await net.host.hh
            .call('set_access_details', { listing_hash: arrivalListing, details: { access_instructions: `REC4 code v${v}`, release_hours_before_check_in: 720 } })
            .then(() => {
              updates++;
              latestCode = `REC4 code v${v}`;
            })
            .catch(() => {});
          await net.host.hh.call('deliver_arrival_info', b1.request_hash).catch(() => {});
          await sleep(500);
        }
      })(),
    ]);

    const t0 = Date.now();
    let b2View: BookingPaymentView;
    try {
      // At the same moment: the guest checks out of B1, the host accepts B2 with escrow.
      await Promise.all([
        sendEscrowSignal(ctx(net.guest), b1, 'checkout'),
        retry('accept B2', () => net.host.hh.acceptWithEscrow({ request_hash: b2, escrow_service_hash: raw(net.services.GBP.hash) }), 60, 500),
      ]);
      // While B1 settles, both collect their payouts and the guest pays for B2.
      b2View = (await paymentSeen(t, net, net.guest, b2, 'REC4: B2 terms reach the guest', v => !!v.terms, 180_000)).value;
      const [g, h] = await Promise.all([
        track(net.guest, b1.request_hash, t0, { collect: 'immediately' }),
        track(net.host, b1.request_hash, t0, { collect: 'twice-concurrently' }),
        authorisePayment(ctx(net.guest), b2View, net.services.GBP.service),
      ]);
      record(t, 'REC4', [g, h], { messages_sent: sent, access_updates: updates });
      b2View = (await paymentSeen(t, net, net.guest, b2, 'REC4: B2 locked', v => v.state.payment_status === 'FundsLocked', 240_000)).value;
    } finally {
      stop = true;
      await background;
    }
    assert.ok(sent > 0 && updates > 0, `messages (${sent}) and access updates (${updates}) ran during the settlement`);

    // Exactly once: one settlement for B1 with one event, one payment and one lock for B2.
    const v1 = (await net.ops.hh.getBookingPayment(b1.request_hash))!;
    const runs1 = await verifiedHistory(ctx(net.ops), v1);
    assert.deepEqual(runs1.map(r => r.outcome), ['locked', 'settled'], 'B1: one lock, one settlement');
    const executed1 = v1.events.filter(e => kindOf(e) === 'EscrowExecuted');
    assert.equal(new Set(executed1.map(e => b64((e.event.kind as { EscrowExecuted: { unyt_rave: string } }).EscrowExecuted.unyt_rave))).size, executed1.length, 'no RAVE recorded twice');
    assert.equal(executed1.length, 2);
    const v2 = (await net.ops.hh.getBookingPayment(b2))!;
    assert.equal(v2.events.filter(e => kindOf(e) === 'PaymentAuthorised').length, 1, 'B2 authorised once');
    assert.deepEqual((await verifiedHistory(ctx(net.ops), v2)).map(r => r.outcome), ['locked'], 'B2 locked once');

    // B1 reconciles exactly (B2 is still locked: the guest is down its total in GBP).
    await assertReconciled(t, [b1], before);
    const gbpNow = await balances(net, [], '0');
    assert.equal(toMicros(subAmounts(before['0'].guest, gbpNow.guest)), toMicros(b2View.terms.total), 'B2: the guest paid its total once');

    // Arrival information follows the lifecycle: delivered while the booking was eligible, kept by
    // the guest after the stay (only a cancelled, expired or declined booking withdraws it), and
    // nothing new delivered once the stay has ended — however often the host edits it.
    const afterStay = await net.host.hh.call<{ eligibility: { eligibility: string }; delivered_now: unknown[] }>('deliver_arrival_info', b1.request_hash);
    assert.equal(afterStay.eligibility.eligibility, 'StayEnded');
    assert.equal(afterStay.delivered_now.length, 0, 'nothing is delivered after the stay');
    const kept = await net.guest.hh.call<{ access: { state: string; info?: { access_instructions?: string } } }>('get_arrival_info', b1.request_hash);
    assert.equal(kept.access.state, 'Delivered');
    assert.match(kept.access.info?.access_instructions ?? '', /^REC4 code v\d+$/, 'a version the host set');
    t.diagnostic(`reconcile REC4 arrival after the stay: guest holds "${kept.access.info?.access_instructions}"; host set ${updates} updates, last ${latestCode}; host eligibility ${afterStay.eligibility.eligibility}`);
    const thread = await waitFor(t, net, 'REC4: every message reaches the guest once', async () => {
      const m = (await net.guest.hh.call<{ messages: { content: { body?: string } }[] }>('get_conversation_messages', { target })).messages;
      return m.length >= sent ? m : null;
    }, 180_000);
    const bodies = thread.value.map(m => m.content.body);
    assert.equal(new Set(bodies).size, bodies.length, 'no message delivered twice');
    report.push({ scenario: 'REC4-lanes', guest: { hh: lanes.guest.lane(`rentals:${b64(net.guest.key)}`).stats }, host: { hh: lanes.host.lane(`rentals:${b64(net.host.key)}`).stats } });
    t.diagnostic(`reconcile REC4 lanes guest ${JSON.stringify(lanes.guest.lane(`rentals:${b64(net.guest.key)}`).stats)} host ${JSON.stringify(lanes.host.lane(`rentals:${b64(net.host.key)}`).stats)}`);
  } finally {
    net.guest.hh.writeLanes = net.guest.unyt.writeLanes = null;
    net.host.hh.writeLanes = net.host.unyt.writeLanes = null;
  }
});
