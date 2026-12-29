/**
 * Booking synchronisation on real conductors (defect 11 and its regression tests).
 *
 * A host's acceptance now carries its payment mode in the tag of the signed link from the
 * request to the response, written in the same commit. These tests check, on a real Holochain
 * 0.7.1 conductor with every agent on it (where a network agent-activity read finds no remote
 * peer and reports nothing), that:
 *
 *  - a booking accepted without escrow reads as such for the guest at once, and keeps doing so
 *    across reconnection, the host going offline, a conductor restart and repeated reads;
 *  - a booking accepted with escrow never reads as one without escrow at any point;
 *  - an acceptance from an older coordinator (no tag) keeps its old, conservative reading: it
 *    shows "synchronising" (no payment action, cancellation refused, dates held) until the host's
 *    chain proves there are no terms, and never guesses.
 *
 * Every observed state is recorded, not just the last, so a transient wrong state fails the test.
 * Times are printed as diagnostics (`# sync ...`).
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { HoloHomesClient, type BookingLifecycleSummary } from '../../lib/escrow.ts';
import { connectApp } from '../../lib/conductor.ts';
import { UNYT_DIR } from '../../lib/library.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { raw } from '../../lib/transactor.ts';
import { b64, createCottage, DAY, liveStack, nowMicros, retry, sleep, until } from './helpers.ts';

let stack: Stack;

/**
 * The hApp as it was before acceptance tags (same integrity zomes, so the same DNA hash). Built
 * only for SYNC 6. On an experimental DNA (release/experimental/ACTIVE) no older coordinator shares
 * the network, so the build reports a different DNA hash and SYNC 6 is skipped with that reason.
 */
function legacyHapp(): { happ: string } | { inapplicable: string } {
  if (process.env.HH_LEGACY_HAPP) return { happ: process.env.HH_LEGACY_HAPP };
  try {
    const out = execFileSync('bash', [path.resolve(UNYT_DIR, '..', 'scripts', 'build-legacy-happ.sh')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { happ: out.trim().split('\n').pop()! };
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? err);
    if (/DNA hash differs/.test(stderr)) return { inapplicable: stderr.trim().split('\n').pop()! };
    throw err;
  }
}

before(async () => {
  stack = await liveStack('sync');
});
after(async () => {
  await stack?.stop();
});

const hashOf = (record: unknown): ActionHash => (record as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;
type BusyRange = { check_in: number; check_out: number };
type Seen = { ms: number; status: string; escrow: string; actions: string[]; holds: boolean };

const enabled = (lc: BookingLifecycleSummary) => Object.entries(lc.actions).filter(([, v]) => v).map(([k]) => k).sort();
const MONEY_ACTIONS = ['can_pay', 'can_escrow_cancel', 'can_check_in', 'can_check_out', 'can_dispute'];

/** Reads `who`'s lifecycle of `request` every 250 ms from `t0` until `done` holds; returns every state seen. */
async function watch(who: Participant, request: ActionHash, t0: number, done: (lc: BookingLifecycleSummary) => boolean, limitMs = 60_000) {
  const seen: Seen[] = [];
  for (;;) {
    const lc = (await who.hh.getBooking(request))?.lifecycle;
    if (lc) {
      const last = seen.at(-1);
      const s = { ms: Date.now() - t0, status: lc.status, escrow: lc.escrow, actions: enabled(lc), holds: lc.holds_dates };
      if (!last || last.status !== s.status || last.escrow !== s.escrow || last.actions.join() !== s.actions.join()) seen.push(s);
      if (done(lc)) return { seen, ms: s.ms, lc };
    }
    if (Date.now() - t0 > limitMs) {
      throw new Error(`${who.name} never reached the expected state; saw ${JSON.stringify(seen)}`);
    }
    await sleep(250);
  }
}

async function request(guest: Participant, listing: ActionHash, startInDays: number, nights = 2) {
  const checkIn = Math.floor(nowMicros() / DAY + startInDays) * DAY;
  const req = hashOf(
    await retry('request booking', () =>
      guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + nights * DAY, guests: 1, message: 'sync test' }),
    ),
  );
  return { req, checkIn, checkOut: checkIn + nights * DAY };
}

const acceptPlain = (host: Participant, req: ActionHash) =>
  retry('host accepts without escrow', () => host.hh.call('respond_to_booking', { request_hash: req, decision: 'Accepted', note: '' }));

const busy = (who: Participant, listing: ActionHash) => who.hh.call<BusyRange[]>('get_busy_ranges_for_listing', listing);
const holds = async (who: Participant, listing: ActionHash, checkIn: number) => (await busy(who, listing)).some(r => r.check_in === checkIn);

function assertNoEscrowBooking(lc: BookingLifecycleSummary, who: string) {
  assert.equal(lc.status, 'AcceptedNoEscrow', `${who}: status`);
  assert.equal(lc.escrow, 'NotApplicable', `${who}: escrow`);
  assert.equal(lc.holds_dates, true, `${who}: holds the dates`);
  assert.deepEqual(enabled(lc), ['can_cancel'], `${who}: the only action is an ordinary cancellation`);
  assert.equal(lc.review.eligible, false, `${who}: no review before the stay`);
}

const report = (t: TestContext, what: string, ms: number, since = 'the accept call returned') => t.diagnostic(`sync ${what}: ${ms} ms after ${since}`);

let plain: { listing: ActionHash; req: ActionHash; checkIn: number };
let escrow: { req: ActionHash };

test('SYNC 1: a booking accepted without escrow reads as such for the guest at once, with dates held and only an ordinary cancellation offered', async t => {
  const listing = await createCottage(stack.host, { title: 'Sync cottage (no escrow)' });
  const { req, checkIn } = await request(stack.guest, listing, 40);
  await acceptPlain(stack.host, req);
  const t0 = Date.now();
  const { seen, ms, lc } = await watch(stack.guest, req, t0, l => l.status === 'AcceptedNoEscrow', 30_000);
  report(t, 'no-escrow acceptance (guest)', ms);
  for (const s of seen) assert.ok(!s.actions.some(a => MONEY_ACTIONS.includes(a)), `no money action offered while synchronising: ${JSON.stringify(s)}`);
  assertNoEscrowBooking(lc, 'guest');
  assertNoEscrowBooking((await stack.host.hh.getBooking(req))!.lifecycle!, 'host');
  await until('calendar holds the dates', async () => (await holds(stack.guest, listing, checkIn)) || null);
  assert.equal(await stack.guest.hh.getBookingPayment(req), null, 'no payment terms');
  plain = { listing, req, checkIn };
});

test('SYNC 2: a booking accepted with escrow never reads as one without escrow, from the first read to payment being due', async t => {
  const listing = await createCottage(stack.host, { title: 'Sync cottage (escrow)' });
  const { req } = await request(stack.guest, listing, 45);
  await retry('host accepts with escrow', () => stack.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(stack.serviceHash) }));
  const t0 = Date.now();
  const { seen, ms, lc } = await watch(stack.guest, req, t0, l => l.status === 'AwaitingPayment', 30_000);
  report(t, 'escrow acceptance (guest sees AwaitingPayment)', ms);
  for (const s of seen) {
    assert.notEqual(s.status, 'AcceptedNoEscrow', `never a booking without escrow: ${JSON.stringify(seen)}`);
    assert.notEqual(s.escrow, 'NotApplicable', `never "no escrow": ${JSON.stringify(seen)}`);
    if (s.actions.includes('can_pay')) assert.equal(s.escrow, 'Escrow', 'payment is offered only against visible terms');
  }
  assert.equal(lc.escrow, 'Escrow');
  assert.ok(lc.actions.can_pay, 'the guest can now pay');
  escrow = { req };
});

test('SYNC 3: repeated reads agree, and the booking is listed once', async () => {
  const first = (await stack.guest.hh.getBooking(plain.req))!.lifecycle!;
  for (let i = 0; i < 20; i++) {
    const lc = (await stack.guest.hh.getBooking(plain.req))!.lifecycle!;
    assert.deepEqual([lc.status, lc.escrow, enabled(lc)], [first.status, first.escrow, enabled(first)], `read ${i}`);
    const esc = (await stack.guest.hh.getBooking(escrow.req))!.lifecycle!;
    assert.deepEqual([esc.status, esc.escrow], ['AwaitingPayment', 'Escrow'], `escrow read ${i}`);
  }
  const mine = await stack.guest.hh.call<{ request_hash: ActionHash; lifecycle: BookingLifecycleSummary }[]>('get_my_bookings');
  for (const req of [plain.req, escrow.req]) {
    const matches = mine.filter(v => b64(v.request_hash) === b64(req));
    assert.equal(matches.length, 1, 'listed exactly once');
  }
  const listed = mine.find(v => b64(v.request_hash) === b64(plain.req))!;
  assert.equal(listed.lifecycle.status, 'AcceptedNoEscrow', 'the list agrees with the single read');
});

test('SYNC 4: a guest who was offline during the acceptance reads it correctly on reconnecting', async t => {
  const listing = await createCottage(stack.host, { title: 'Sync cottage (reconnect)' });
  const { req } = await request(stack.guest, listing, 50);
  const { admin, appPort } = stack.conductor;
  await admin.disableApp({ installed_app_id: 'holohomes-guest' });
  try {
    await acceptPlain(stack.host, req);
  } finally {
    await admin.enableApp({ installed_app_id: 'holohomes-guest' });
  }
  stack.guest.hh = new HoloHomesClient(await connectApp(admin, appPort, 'holohomes-guest'));
  const t0 = Date.now();
  const { seen, ms, lc } = await watch(stack.guest, req, t0, l => l.status === 'AcceptedNoEscrow', 30_000);
  report(t, 'no-escrow acceptance after the guest reconnects', ms);
  for (const s of seen) assert.ok(!s.actions.some(a => MONEY_ACTIONS.includes(a)), JSON.stringify(s));
  assertNoEscrowBooking(lc, 'guest after reconnecting');
});

test('SYNC 5: with the host offline, the guest still reads both kinds of acceptance correctly', async t => {
  const listing = await createCottage(stack.host, { title: 'Sync cottage (host offline)' });
  const a = await request(stack.guest, listing, 55);
  const b = await request(stack.guest, listing, 60);
  await acceptPlain(stack.host, a.req);
  await retry('host accepts with escrow', () => stack.host.hh.acceptWithEscrow({ request_hash: b.req, escrow_service_hash: raw(stack.serviceHash) }));
  const { admin, appPort } = stack.conductor;
  await admin.disableApp({ installed_app_id: 'holohomes-host' });
  try {
    const t0 = Date.now();
    const plainSeen = await watch(stack.guest, a.req, t0, l => l.status === 'AcceptedNoEscrow', 30_000);
    report(t, 'no-escrow acceptance with the host offline', plainSeen.ms);
    assertNoEscrowBooking(plainSeen.lc, 'guest, host offline');
    const escrowSeen = await watch(stack.guest, b.req, t0, l => l.status === 'AwaitingPayment', 30_000);
    report(t, 'escrow acceptance with the host offline', escrowSeen.ms);
    for (const s of escrowSeen.seen) assert.ok(s.status !== 'AcceptedNoEscrow' && s.escrow !== 'NotApplicable', JSON.stringify(escrowSeen.seen));
  } finally {
    await admin.enableApp({ installed_app_id: 'holohomes-host' });
    stack.host.hh = new HoloHomesClient(await connectApp(admin, appPort, 'holohomes-host'));
    await retry('host cell answers again', () => stack.host.hh.getEscrowServices(), 40, 500);
  }
});

test('SYNC 6: a legacy acceptance (no tag) stays "synchronising" without guessing, refuses cancellation meanwhile, and resolves once the host chain proves no terms', async t => {
  const legacy = legacyHapp();
  if ('inapplicable' in legacy) {
    t.skip(`no legacy coordinator shares this DNA: ${legacy.inapplicable}`);
    return;
  }
  const legacyHost = await stack.addParticipant('legacy-host', { holohomesHapp: legacy.happ });
  const listing = await createCottage(legacyHost, { title: 'Legacy cottage' });
  const { req, checkIn } = await request(stack.guest, listing, 65);
  await acceptPlain(legacyHost, req);
  assertNoEscrowBooking((await legacyHost.hh.getBooking(req))!.lifecycle!, 'legacy host');

  // The guest cannot prove there are no terms yet: it waits, offers nothing that moves money,
  // holds the dates, and refuses either kind of cancellation until it knows which applies.
  const sync = await watch(stack.guest, req, Date.now(), l => l.status === 'Synchronising', 30_000);
  for (let i = 0; i < 8; i++) {
    const lc = (await stack.guest.hh.getBooking(req))!.lifecycle!;
    assert.deepEqual([lc.status, lc.escrow], ['Synchronising', 'Unknown'], `read ${i}: no guess either way`);
    assert.ok(!enabled(lc).some(a => MONEY_ACTIONS.includes(a)), 'no money action');
    assert.equal(lc.holds_dates, true, 'dates held');
    await sleep(500);
  }
  assert.ok(sync.seen.every(s => s.status !== 'AcceptedNoEscrow'));
  await until('calendar holds the dates', async () => (await holds(stack.guest, listing, checkIn)) || null);
  await assert.rejects(
    stack.guest.hh.call('cancel_booking', { booking_request_hash: req, reason: null }),
    /synchronising/i,
    'an ordinary cancellation waits until it is known there is no escrow',
  );
  await assert.rejects(stack.guest.hh.recordEscrowCancellation(req), /synchronising|escrow|payment/i, 'no escrow cancellation without terms');

  // The legacy host does something else; its next action is not payment terms, which the guest can now see.
  await createCottage(legacyHost, { title: 'Legacy cottage 2' });
  const resolved = await watch(stack.guest, req, Date.now(), l => l.status === 'AcceptedNoEscrow', 60_000);
  report(t, 'legacy no-escrow acceptance', resolved.ms, "the host's next commit");
  assertNoEscrowBooking(resolved.lc, 'guest, legacy acceptance');

  // A legacy acceptance with escrow is read from its terms.
  const e = await request(stack.guest, listing, 70);
  await retry('legacy host accepts with escrow', () => legacyHost.hh.acceptWithEscrow({ request_hash: e.req, escrow_service_hash: raw(stack.serviceHash) }));
  const esc = await watch(stack.guest, e.req, Date.now(), l => l.status === 'AwaitingPayment', 30_000);
  for (const s of esc.seen) assert.ok(s.status !== 'AcceptedNoEscrow' && s.escrow !== 'NotApplicable', JSON.stringify(esc.seen));
  await stack.retire(legacyHost);
});

test('SYNC 7: after a conductor restart the guest reads every booking the same way at once', async t => {
  const before = await Promise.all([plain.req, escrow.req].map(async r => (await stack.guest.hh.getBooking(r))!.lifecycle!));
  await stack.restart();
  const t0 = Date.now();
  const lc = (await stack.guest.hh.getBooking(plain.req))!.lifecycle!;
  report(t, 'first read after restart', Date.now() - t0, 'the conductor came back');
  assertNoEscrowBooking(lc, 'guest after restart');
  const esc = (await stack.guest.hh.getBooking(escrow.req))!.lifecycle!;
  assert.deepEqual([esc.status, esc.escrow], [before[1].status, before[1].escrow]);
  assert.ok(await holds(stack.guest, plain.listing, plain.checkIn), 'dates still held');

  // The ordinary cancellation still works and releases the dates, once.
  await stack.guest.hh.call('cancel_booking', { booking_request_hash: plain.req, reason: 'plans changed' });
  const done = await watch(stack.guest, plain.req, Date.now(), l => l.status === 'Cancelled', 30_000);
  assert.equal(done.lc.holds_dates, false);
  assert.deepEqual(enabled(done.lc), [], 'nothing more to do');
  await assert.rejects(stack.guest.hh.call('cancel_booking', { booking_request_hash: plain.req, reason: null }), /cancel/i, 'no second cancellation');
  await until('calendar releases the dates', async () => !(await holds(stack.guest, plain.listing, plain.checkIn)) || null);
});
