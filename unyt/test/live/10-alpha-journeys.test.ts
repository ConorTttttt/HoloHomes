/**
 * Alpha 1 cross-system journeys on the real Unyt and HoloHomes hApps. Each test follows one
 * booking through HoloHomes (search, calendar, lifecycle), Unyt (agreement, lock, RAVEs, ledgers)
 * and the client libraries (verification, accounting) together, where the other live files each
 * check one part:
 *
 *   1. a successful stay in HHT-EUR, from discovery to collected payouts, with the wallet's
 *      ledgers reconciled to the verified escrow record (scenarios 1, 8, 12);
 *   2. two overlapping requests accepted concurrently, then a replacement booking accepted once
 *      the unpaid one expires (scenarios 2, 5);
 *   3. a third identity sees no one else's booking, actions or money (scenario 9);
 *   4. an ordinary booking without escrow still works end to end (scenario 10).
 *
 * Real time only. A review after check-out cannot be reached here: an escrow stay in the past
 * cannot lock (its payment deadline is its check-in), so that step is covered by the Sweettest
 * `escrow_booking_from_request_to_settlement_and_review` with recorded executor events.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, sendEscrowSignal, type BookingLifecycleSummary, type BookingPaymentView } from '../../lib/escrow.ts';
import { accountEscrow, verifiedHistory } from '../../lib/recovery.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { amountEq, raw, subAmounts, toMicros } from '../../lib/transactor.ts';
import { b64, balances, collectAll, createCottage, ctx, DAY, executeUntil, liveStack, nowMicros, paymentView, retry, until } from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('alpha');
});
after(async () => {
  await stack?.stop();
});

const LONDON = { lat: 51.5072, lng: -0.1276 };
const hashOf = (record: unknown): ActionHash => (record as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

type BusyRange = { check_in: number; check_out: number };
type SearchMatch = { listing_hash: ActionHash; listing: { title: string; currency: string }; busy_ranges: BusyRange[] };
type MyBooking = { request_hash: ActionHash };

async function lifecycle(who: Participant, request: ActionHash, ready: (lc: BookingLifecycleSummary) => boolean = () => true, tries = 40) {
  let last: BookingLifecycleSummary | null = null;
  try {
    return await until(
      `lifecycle for ${who.name}`,
      async () => {
        const view = await who.hh.getBooking(request);
        last = view?.lifecycle ?? null;
        return last && ready(last) ? last : null;
      },
      tries,
    );
  } catch (e) {
    const seen = last as (BookingLifecycleSummary & { escrow?: string }) | null;
    throw new Error(`${(e as Error).message}; last seen: ${seen ? `${seen.status} (escrow ${seen.escrow}, payment ${seen.payment_status})` : 'no lifecycle'}`);
  }
}

async function request(guest: Participant, listing: ActionHash, checkIn: number, checkOut: number) {
  return hashOf(
    await retry('request booking', () =>
      guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkOut, guests: 2, message: 'alpha journey' }),
    ),
  );
}

const busy = (who: Participant, listing: ActionHash) => who.hh.call<BusyRange[]>('get_busy_ranges_for_listing', listing);
const covers = (ranges: BusyRange[], checkIn: number, checkOut: number) => ranges.some(r => r.check_in === checkIn && r.check_out === checkOut);
const search = (who: Participant, extra: Record<string, unknown> = {}) =>
  who.hh.call<{ matches: SearchMatch[] }>('search_listings', { center: LONDON, radius_km: 5, method: 'Both', ...extra });
const noActions = (lc: BookingLifecycleSummary) => Object.entries(lc.actions).filter(([, v]) => v).map(([k]) => k);

test('JOURNEY 1: publish, discover, quote, pay, lock, occupy, settle, collect and reconcile the wallet in HHT-EUR', async () => {
  const eur = stack.services.EUR;
  const listing = await createCottage(stack.host, { title: 'Alpha journey loft', currency: 'EUR', nightly: 89.99, policy: 'Moderate' });

  // The guest discovers the listing by location, from its own cell.
  const found = await until('guest discovers the listing', async () => (await search(stack.guest)).matches.find(m => b64(m.listing_hash) === b64(listing)));
  assert.equal(found.listing.currency, 'EUR');
  assert.deepEqual(found.busy_ranges, []);

  const checkIn = Math.floor(nowMicros() / DAY + 20) * DAY;
  const checkOut = checkIn + 4 * DAY;
  const quote = await retry('quote', () => stack.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkOut, escrow_service_hash: raw(eur.hash) }));
  assert.deepEqual(
    [quote.currency, quote.unit_index, quote.nights, quote.accommodation, quote.deposit, quote.service_fee, quote.total, quote.policy, quote.late_cancel_host_amount, quote.test_network],
    ['HHT-EUR', 1, 4, '359.96', '89.99', '5', '454.95', 'moderate_v1', '179.98', true],
  );

  // The host accepts with escrow: the signed terms are exactly what the guest was quoted.
  const req = await request(stack.guest, listing, checkIn, checkOut);
  const accepted = await retry('host accepts with escrow', () => stack.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(eur.hash) }));
  for (const k of ['currency', 'unit_index', 'accommodation', 'deposit', 'service_fee', 'total', 'policy', 'late_cancel_host_amount', 'cancel_deadline', 'host_settle_after'] as const) {
    assert.deepEqual(accepted.terms[k], quote[k], `terms.${k} matches the quote`);
  }
  const gbpBefore = await balances(stack, [], '0');
  const eurBefore = await balances(stack, [], '1');

  // Accepted with escrow holds the dates, but is not confirmed until the money is locked.
  const awaiting = await lifecycle(stack.guest, req, lc => lc.status === 'AwaitingPayment');
  assert.ok(awaiting.holds_dates && !awaiting.stay_confirmed && awaiting.actions.can_pay);
  await until('calendar shows the held dates', async () => covers(await busy(stack.guest, listing), checkIn, checkOut) || null);

  // The guest authorises exactly the quoted total in HHT-EUR; the executor locks it.
  const view = await paymentView(stack.guest, req);
  assert.equal(view.terms.total, quote.total);
  await authorisePayment(ctx(stack.guest), view, eur.service);
  await executeUntil(stack, req, 'locked');
  for (const who of [stack.guest, stack.host]) {
    const lc = await lifecycle(who, req, l => l.status === 'Confirmed');
    assert.ok(lc.stay_confirmed && lc.holds_dates, `${who.name} sees a confirmed stay`);
  }
  // Occupied: busy in the calendar and excluded from an availability search for those nights.
  assert.ok(covers(await busy(stack.host, listing), checkIn, checkOut));
  const available = await search(stack.guest, { available_check_in: checkIn + DAY, available_check_out: checkIn + 2 * DAY });
  assert.ok(!available.matches.some(m => b64(m.listing_hash) === b64(listing)), 'not offered for occupied nights');

  // Locked money is held by the agreement, not yet anyone's: the guest's ledger is down by the
  // total, and no one has been credited.
  const lockedEur = await balances(stack, [], '1');
  assert.equal(subAmounts(eurBefore.guest, lockedEur.guest), quote.total);
  assert.ok(amountEq(lockedEur.host, eurBefore.host) && amountEq(lockedEur['holohomes-ops'], eurBefore['holohomes-ops']));

  // Checkout, settlement and collection.
  await sendEscrowSignal(ctx(stack.guest), await paymentView(stack.guest, req, v => !!v.state.unyt_agreement), 'checkout');
  const settledView = await executeUntil(stack, req, 'settled');

  // Before receivers collect, a payout is pending, not a credit.
  const uncollected = await balances(stack, [], '1');
  assert.ok(amountEq(uncollected.host, eurBefore.host), 'the host is not credited before collecting');
  await collectAll([stack.host, stack.guest, stack.ops]);

  // Wallet reconciliation: every ledger movement equals the verified escrow record, in HHT-EUR.
  const history = await verifiedHistory(ctx(stack.guest), settledView);
  assert.deepEqual(history.flatMap(h => h.problems), [], 'every RAVE verifies against the terms');
  const acc = accountEscrow(settledView, history);
  assert.deepEqual(
    [acc.balanced, acc.paid_in, acc.to_host, acc.to_guest, acc.to_fee, acc.still_locked, acc.deposit_returned, acc.refunded, acc.unit],
    [true, '454.95', '359.96', '89.99', '5', '0', '89.99', '0', '1'],
  );
  const eurAfter = await balances(stack, [], '1');
  assert.equal(subAmounts(eurAfter.host, eurBefore.host), acc.to_host);
  assert.equal(subAmounts(eurAfter['holohomes-ops'], eurBefore['holohomes-ops']), acc.to_fee, 'the service fee is credited once');
  assert.equal(subAmounts(eurAfter.guest, eurBefore.guest), subAmounts(acc.to_guest, acc.paid_in));
  // Conservation across the three wallets: nothing created or lost.
  const net = ['host', 'guest', 'holohomes-ops'].reduce((s, k) => s + toMicros(subAmounts(eurAfter[k], eurBefore[k])), 0n);
  assert.equal(net, 0n);
  // Other currencies never move.
  const gbpAfter = await balances(stack, [], '0');
  for (const k of Object.keys(gbpBefore)) assert.ok(amountEq(gbpAfter[k], gbpBefore[k]), `${k} HHT-GBP unchanged`);

  // Completed on both sides; the stay is in the future, so no review yet, and the reason says so.
  for (const who of [stack.guest, stack.host]) await lifecycle(who, req, l => l.status === 'Completed' && l.payment_status === 'Settled');
  const g = await lifecycle(stack.guest, req);
  assert.ok(!g.review.eligible && /check/i.test(g.review.reason ?? ''), `review reason: ${g.review.reason}`);
});

test('JOURNEY 2: concurrent acceptance of overlapping requests holds one; after it expires unpaid, a replacement is accepted', async () => {
  const listing = await createCottage(stack.host, { title: 'Alpha overlap cottage' });
  const guestB = await stack.addParticipant('guest-b');
  try {
    // A's stay starts in about two minutes, so its unpaid reservation expires in real time.
    const aIn = nowMicros() + 120 * 1_000_000;
    const aOut = aIn + DAY;
    const bIn = aIn + DAY / 2; // overlaps A's night
    const bOut = bIn + DAY;
    const reqA = await request(stack.guest, listing, aIn, aOut);
    const reqB = await request(guestB, listing, bIn, bOut);
    await until('host sees both requests', async () => ((await stack.host.hh.getBooking(reqB)) && (await stack.host.hh.getBooking(reqA))) || null);

    // Two acceptances race on the host's cell. Exactly one may hold the dates.
    const results = await Promise.allSettled([
      stack.host.hh.acceptWithEscrow({ request_hash: reqA, escrow_service_hash: raw(stack.serviceHash) }),
      stack.host.hh.acceptWithEscrow({ request_hash: reqB, escrow_service_hash: raw(stack.serviceHash) }),
    ]);
    const won = results.map(r => r.status === 'fulfilled');
    assert.equal(won.filter(Boolean).length, 1, `exactly one acceptance succeeds: ${JSON.stringify(results.map(r => (r.status === 'rejected' ? String(r.reason) : 'ok')))}`);
    const loserError = String((results.find(r => r.status === 'rejected') as PromiseRejectedResult).reason);
    assert.match(loserError, /overlap|head|moved|chain/i, 'refused as an overlap or a lost race on the source chain');

    // Whatever won the race, make A the held booking (deterministic from here on).
    if (!won[0]) {
      // B won: the host cannot also accept A. Undo by cancelling B before payment, then accept A.
      await assert.rejects(stack.host.hh.acceptWithEscrow({ request_hash: reqA, escrow_service_hash: raw(stack.serviceHash) }), /overlap/i);
      await stack.host.hh.call('cancel_booking', { booking_request_hash: reqB, reason: 'test: keep A' });
      await lifecycle(stack.host, reqB, lc => !lc.holds_dates);
      await retry('accept A', () => stack.host.hh.acceptWithEscrow({ request_hash: reqA, escrow_service_hash: raw(stack.serviceHash) }));
      // A cancelled B cannot be accepted again; use a fresh overlapping request as the replacement.
    }
    const replacement = won[0] ? reqB : await request(guestB, listing, bIn, bOut);

    const held = await lifecycle(stack.guest, reqA, lc => lc.status === 'AwaitingPayment');
    assert.ok(held.holds_dates);
    await assert.rejects(
      stack.host.hh.acceptWithEscrow({ request_hash: replacement, escrow_service_hash: raw(stack.serviceHash) }),
      /overlap/i,
      'an overlapping acceptance is refused while A holds the dates',
    );

    // A is never paid. Past its deadline (its check-in) it expires: dates released, no review.
    const expired = await lifecycle(stack.guest, reqA, lc => lc.status === 'Expired', 120);
    assert.ok(!expired.holds_dates && !expired.actions.can_pay && !expired.review.eligible);
    assert.deepEqual(noActions(expired), []);
    await until('calendar releases the expired dates', async () => !covers(await busy(stack.guest, listing), aIn, aOut) || null);

    // The replacement can now be accepted, and holds the dates in its own right.
    await retry('accept the replacement', () => stack.host.hh.acceptWithEscrow({ request_hash: replacement, escrow_service_hash: raw(stack.serviceHash) }), 10);
    const b = await lifecycle(guestB, replacement, lc => lc.status === 'AwaitingPayment');
    assert.ok(b.holds_dates && b.actions.can_pay);
  } finally {
    await stack.retire(guestB);
  }
});

test('JOURNEY 3: another identity sees no one else’s booking actions, cannot act on them, and its wallet is untouched', async () => {
  const stranger = await stack.addParticipant('stranger');
  try {
    const listing = await createCottage(stack.host, { title: 'Alpha isolation cottage' });
    const checkIn = Math.floor(nowMicros() / DAY + 40) * DAY;
    const req = await request(stack.guest, listing, checkIn, checkIn + 2 * DAY);
    await retry('host accepts with escrow', () => stack.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(stack.serviceHash) }));
    const view: BookingPaymentView = await paymentView(stack.guest, req);
    await authorisePayment(ctx(stack.guest), view, stack.service);
    await executeUntil(stack, req, 'locked');

    // Booking lists are per identity.
    const mine = await stack.guest.hh.call<MyBooking[]>('get_my_bookings');
    assert.ok(mine.some(b => b64(b.request_hash) === b64(req)));
    const theirs = await stranger.hh.call<MyBooking[]>('get_my_bookings');
    assert.ok(!theirs.some(b => b64(b.request_hash) === b64(req)), "the stranger's bookings do not include the guest's");

    // The lifecycle is derived for the caller: a third party is 'Other' with no actions.
    const lc = await lifecycle(stranger, req, l => l.status === 'Confirmed');
    assert.equal((lc as BookingLifecycleSummary & { viewer?: string }).viewer, 'Other');
    assert.deepEqual(noActions(lc), []);

    // And cannot act on it, however it calls the zome.
    await assert.rejects(stranger.hh.call('cancel_booking', { booking_request_hash: req, reason: null }), /guest|host|only|escrow/i);
    // Each refusal must come from authorisation, not from a malformed call.
    const notAllowed = /guest|host|only|author|not a party|participant|executor/i;
    await assert.rejects(stranger.hh.recordEvent(req, 'CheckedOut'), notAllowed, 'a stranger cannot check the guest out');
    await assert.rejects(
      stranger.hh.recordEvent(req, { PaymentAuthorised: { unyt_agreement: 'uhCkkX', unyt_spend: 'uhCkkY' } }),
      notAllowed,
      'a stranger cannot claim to have paid',
    );
    await assert.rejects(stranger.hh.call('create_review', { booking_request_hash: req, rating: 1, text: 'not my stay' }), /guest|only|check/i);

    // Wallets are per identity: the stranger's ledger holds nothing in any unit.
    for (const unit of ['0', '1', '2']) {
      const bal = await balances(stack, [stranger], unit);
      assert.ok(amountEq(bal.stranger, '0'), `stranger unit ${unit}: ${bal.stranger}`);
    }
  } finally {
    await stack.retire(stranger);
  }
});

async function plainBooking(title: string, startInDays: number) {
  const listing = await createCottage(stack.host, { title });
  const checkIn = Math.floor(nowMicros() / DAY + startInDays) * DAY;
  const checkOut = checkIn + 3 * DAY;
  const req = await request(stack.guest, listing, checkIn, checkOut);
  await retry('host accepts without escrow', () => stack.host.hh.call('respond_to_booking', { request_hash: req, decision: 'Accepted', note: '' }));
  return { listing, req, checkIn, checkOut };
}

test('JOURNEY 4: an ordinary booking without escrow is accepted, holds dates, and cancels with no executor involved', async () => {
  const { listing, req, checkIn, checkOut } = await plainBooking('Alpha legacy cottage', 50);

  // The host wrote the acceptance and knows there are no terms.
  const lc = await lifecycle(stack.host, req, l => l.status === 'AcceptedNoEscrow');
  assert.deepEqual([lc.escrow, lc.payment_status, lc.holds_dates, lc.actions.can_pay, lc.actions.can_cancel], ['NotApplicable', null, true, false, true]);
  // The guest is never told there is escrow, and is offered nothing that could move money.
  const g = await lifecycle(stack.guest, req, l => l.status === 'AcceptedNoEscrow' || l.status === 'Synchronising');
  assert.ok(!g.actions.can_pay && !g.actions.can_escrow_cancel && g.escrow !== 'Escrow', `guest: ${g.status} / ${g.escrow}`);
  await until('calendar holds the dates', async () => covers(await busy(stack.guest, listing), checkIn, checkOut) || null);
  assert.equal(await stack.guest.hh.getBookingPayment(req), null, 'no payment terms');
  const work = await stack.ops.hh.getEscrowWork();
  assert.ok(!work.some(v => b64(v.request_hash) === b64(req)), 'the executor has nothing to do for it');

  const before = await balances(stack, [], '0');
  await stack.host.hh.call('cancel_booking', { booking_request_hash: req, reason: 'host unavailable' });
  for (const who of [stack.host, stack.guest]) {
    const done = await lifecycle(who, req, l => l.status === 'Cancelled');
    assert.ok(!done.holds_dates && !done.review.eligible, `${who.name} sees it cancelled and released`);
  }
  await until('calendar releases the dates', async () => !covers(await busy(stack.guest, listing), checkIn, checkOut) || null);
  const after = await balances(stack, [], '0');
  for (const k of Object.keys(before)) assert.ok(amountEq(after[k], before[k]), `${k}: no money moved`);
});

// KNOWN DEFECT (docs/INTEGRATION_REPORT.md, defect 11): on a real conductor the guest's
// `terms_in_accept_commit` keeps answering Unknown, so a booking accepted without escrow shows
// "Synchronising" to the guest until the 10-minute grace period ends. The Sweettest
// `cancellations_route_by_payment_state` (H) passes, so the difference is in how agent activity
// is answered live. Kept as a todo so it is reported on every run until fixed.
test('JOURNEY 4b: the guest reads a booking accepted without escrow as such within a minute', { todo: 'defect 11: guest stays Synchronising on a real conductor' }, async () => {
  const { req } = await plainBooking('Alpha legacy cottage (guest view)', 60);
  const lc = await lifecycle(stack.guest, req, l => l.status === 'AcceptedNoEscrow');
  assert.deepEqual([lc.escrow, lc.actions.can_cancel], ['NotApplicable', true]);
});
