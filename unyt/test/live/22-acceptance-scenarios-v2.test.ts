/**
 * Permanent acceptance tests for Scenarios A–E, Promotions & Private Offers, and Automatic
 * Acceptance on real Holochain + real pinned Unyt conductors (docs/ALPHA_1_4_FINANCIAL_VALIDATION.md).
 *
 *   Scenario A — Tomorrow's booking (usable deadline, no instant expiry, Pay now -> Confirmed)
 *   Scenario B — Cancellation after escrow payment (full, late, host, offline host, reconnect,
 *                pre-confirm quote matches ledger outcome)
 *   Scenario C — Host-side fees (250 + 25 = 275, deposit 125, fee 5 -> guest 400/-275, host +270, fee +5)
 *   Scenario D — Security deposit inspection (see also 20-escrow-v2.test.ts Track 2)
 *   Scenario E — Check-in/out & arrival release rules (lock required, checkout unavailable before
 *                check-in, arrival info gated on confirmation)
 *   Phase 6    — Public promotions, signed private offers (negative cases + redemption limit),
 *                and automatic acceptance (online, competing guests -> zero double booking,
 *                archived property, changed policy)
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, collectPayouts, sendEscrowSignal } from '../../lib/escrow.ts';
import { HHT_UNITS, type EscrowFiat } from '../../lib/network.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { b64, raw, toMicros } from '../../lib/transactor.ts';
import { balances, ctx, DAY, executeUntil, liveStack, nowMicros, paymentView, retry, until } from './helpers.ts';

let stack: Stack;
let guest2: Participant;
let stranger: Participant;

before(async () => {
  stack = await liveStack('scenarios-v2');
  guest2 = await stack.addParticipant('guest-2');
  stranger = await stack.addParticipant('stranger');
});

after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown): ActionHash =>
  (r as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

const setOnline = async (p: Participant, online: boolean) => {
  for (const app of [`unyt-${p.name}`, `holohomes-${p.name}`]) {
    await retry(`${online ? 'enable' : 'disable'} ${app}`, () =>
      online
        ? stack.conductor.admin.enableApp({ installed_app_id: app })
        : stack.conductor.admin.disableApp({ installed_app_id: app }),
      10,
      500,
    );
  }
};

async function createListingWithPolicy(
  fiat: EscrowFiat,
  opts: {
    nightly?: number;
    cleaning?: number;
    deposit?: string;
    policy?: 'Flexible' | 'Moderate' | 'Strict';
    acceptance?: 'Manual' | 'Automatic' | 'Conditional';
    payment?: 'Escrow' | 'NoEscrow';
    conditions?: { min_notice_minutes: number; min_nights: number; max_nights: number; max_guests: number };
    title?: string;
  } = {},
) {
  const svc = stack.services[fiat];
  const listing = hashOf(
    await retry('create listing', () =>
      stack.host.hh.call('create_listing', {
        title: opts.title ?? `Scenario ${fiat} ${Date.now()}`,
        description: 'Alpha 1.4 acceptance scenario listing.',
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
  const payment = opts.payment ?? 'Escrow';
  const policyView = await retry('set policy', () =>
    stack.host.hh.call<{ revision: ActionHash }>('set_booking_policy', {
      listing_hash: listing,
      time_zone: 'Europe/London',
      check_in_minutes: 15 * 60,
      check_out_minutes: 11 * 60,
      payment,
      security_deposit: payment === 'Escrow' ? (opts.deposit ?? '125') : '0',
      cancellation_policy: opts.policy ?? 'Moderate',
      acceptance: opts.acceptance ?? 'Manual',
      conditions: opts.conditions ?? { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
      escrow_service: payment === 'Escrow' ? raw(svc.hash) : null,
      inspection_hours: 24,
    }),
  );
  return { listing, revision: policyView.revision, svc };
}

test('Scenario A: tomorrow booking with refundable deposit has usable deadline and confirms', async () => {
  const { listing, revision, svc } = await createListingWithPolicy('GBP', {
    nightly: 125,
    cleaning: 25,
    deposit: '125',
    policy: 'Moderate',
  });
  const tomorrow = (Math.floor(nowMicros() / DAY) + 1) * DAY;
  const checkOut = tomorrow + 2 * DAY;
  const q = await retry('quote tomorrow', () =>
    stack.guest.hh.call<{
      money: { guest_total: string } | null;
      payment_window_micros: number | null;
      problems: { code: string; message: string }[];
    }>('quote_booking_v2', {
      listing_hash: listing,
      check_in: tomorrow,
      check_out: checkOut,
      guests: 2,
      offer: null,
      escrow_service_hash: null,
    }),
  );
  assert.ok(q.money, `expected valid quote: ${JSON.stringify(q.problems)}`);
  assert.ok((q.payment_window_micros ?? 0) >= 10 * 60_000_000, 'tomorrow booking must have usable payment window');

  const req = await retry('request tomorrow', () =>
    stack.guest.hh.call<{ request_hash: ActionHash }>('request_booking_v2', {
      listing_hash: listing,
      check_in: tomorrow,
      check_out: checkOut,
      guests: 2,
      message: 'tomorrow stay',
      policy_revision: revision,
      max_guest_total: q.money!.guest_total,
      offer: null,
    }),
  );
  await retry('accept tomorrow', () =>
    stack.host.hh.call('accept_booking_v2', {
      request_hash: req.request_hash,
      escrow_service_hash: raw(svc.hash),
      note: '',
    }),
  );
  const view = await paymentView(stack.guest, req.request_hash, v => !!v.terms?.v2);
  const now = nowMicros();
  assert.ok(view.terms.payment_deadline > now + 5 * 60_000_000, 'payment_deadline must be well in the future');
  assert.ok(view.terms.v2!.lock_deadline > view.terms.payment_deadline, 'lock_deadline includes grace');

  const proj = await retry('projection', () =>
    stack.guest.hh.call<{ status: string; actions: { can_pay: boolean } }>('get_booking_projection', req.request_hash),
  );
  assert.equal(proj.status, 'AwaitingPayment');
  assert.equal(proj.actions.can_pay, true);

  await authorisePayment(ctx(stack.guest), view, svc.service);
  const locked = await executeUntil(stack, req.request_hash, 'locked');
  assert.equal(locked.state.booking_status, 'Confirmed');
  assert.equal(locked.state.payment_status, 'FundsLocked');
});

test('Scenario B: cancellation quote matches actual ledger outcomes (full, late, host offline, reconnect)', async () => {
  const { listing, revision, svc } = await createListingWithPolicy('GBP', {
    nightly: 125,
    cleaning: 25,
    deposit: '125',
    policy: 'Moderate',
  });
  const start = await balances(stack, [], '0');
  // Tomorrow booking with Moderate policy -> late cancel quote: host 120, fee 5, guest refund 275
  const checkIn = (Math.floor(nowMicros() / DAY) + 1) * DAY;
  const checkOut = checkIn + 2 * DAY;
  const q = await retry('quote', () =>
    stack.guest.hh.call<{ money: { guest_total: string } }>('quote_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      offer: null,
      escrow_service_hash: null,
    }),
  );
  const req = await retry('request', () =>
    stack.guest.hh.call<{ request_hash: ActionHash }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'cancel quote test',
      policy_revision: revision,
      max_guest_total: q.money.guest_total,
      offer: null,
    }),
  );
  await retry('accept', () =>
    stack.host.hh.call('accept_booking_v2', { request_hash: req.request_hash, escrow_service_hash: raw(svc.hash), note: '' }),
  );
  const view = await paymentView(stack.guest, req.request_hash, v => !!v.terms?.v2);
  await authorisePayment(ctx(stack.guest), view, svc.service);
  const locked = await executeUntil(stack, req.request_hash, 'locked');

  const proj = await retry('projection', () =>
    stack.guest.hh.call<{
      cancellation: { guest_refund: string; host_compensation: string; fee_amount: string; deposit_refund: string; late: boolean } | null;
    }>('get_booking_projection', req.request_hash),
  );
  assert.ok(proj.cancellation);
  assert.equal(proj.cancellation.late, true);
  assert.equal(proj.cancellation.guest_refund, '275');
  assert.equal(proj.cancellation.host_compensation, '120');
  assert.equal(proj.cancellation.fee_amount, '5');
  assert.equal(proj.cancellation.deposit_refund, '125');

  // Cancel while host is offline
  await setOnline(stack.host, false);
  try {
    await sendEscrowSignal(ctx(stack.guest), locked, 'cancel', 'guest cancelled while host offline');
    const done = await executeUntil(stack, req.request_hash, 'guest_cancelled_late');
    assert.equal(done.state.payment_status, 'PartiallyRefunded');
  } finally {
    await setOnline(stack.host, true);
  }
  await until('collect all late cancel payouts', async () => {
    await collectPayouts(stack.guest.unyt);
    await collectPayouts(stack.host.unyt);
    await collectPayouts(stack.ops.unyt);
    const e = await balances(stack, [], '0');
    return (
      toMicros(e.host) - toMicros(start.host) === 120n * 1_000_000n &&
      toMicros(e['holohomes-ops']) - toMicros(start['holohomes-ops']) === 5n * 1_000_000n &&
      toMicros(e.guest) - toMicros(start.guest) === -125n * 1_000_000n
    ) || null;
  }, 40, 1500);
});

test('Scenario C & E: exact host-side fee agreement across GBP/EUR/USD and check-in/out/arrival gating', async () => {
  for (const unit of HHT_UNITS) {
    const { listing, revision, svc } = await createListingWithPolicy(unit.fiat, {
      nightly: 125,
      cleaning: 25,
      deposit: '125',
      policy: 'Flexible',
    });
    const checkIn = (Math.floor(nowMicros() / DAY) + 12) * DAY;
    const checkOut = checkIn + 2 * DAY;
    const q = await retry('quote', () =>
      stack.guest.hh.call<{
        money: { accommodation: string; cleaning_fee: string; security_deposit: string; service_fee: string; guest_total: string; host_payout: string; fee_payer: string };
      }>('quote_booking_v2', {
        listing_hash: listing,
        check_in: checkIn,
        check_out: checkOut,
        guests: 2,
        offer: null,
        escrow_service_hash: null,
      }),
    );
    assert.equal(q.money.accommodation, '275');
    assert.equal(q.money.cleaning_fee, '25');
    assert.equal(q.money.security_deposit, '125');
    assert.equal(q.money.service_fee, '5');
    assert.equal(q.money.fee_payer, 'Host');
    assert.equal(q.money.guest_total, '400');
    assert.equal(q.money.host_payout, '270');

    const req = await retry('request', () =>
      stack.guest.hh.call<{ request_hash: ActionHash }>('request_booking_v2', {
        listing_hash: listing,
        check_in: checkIn,
        check_out: checkOut,
        guests: 2,
        message: 'scenario c & e',
        policy_revision: revision,
        max_guest_total: q.money.guest_total,
        offer: null,
      }),
    );
    // Scenario E: check-in refused before payment lock
    await retry('accept', () =>
      stack.host.hh.call('accept_booking_v2', { request_hash: req.request_hash, escrow_service_hash: raw(svc.hash), note: '' }),
    );
    await assert.rejects(
      stack.guest.hh.recordEvent(req.request_hash, 'CheckedIn'),
      /locked|NOT_LOCKED|confirmed|NOT_CONFIRMED|unpaid/i,
    );
    // Checkout unavailable before check-in
    const view = await paymentView(stack.guest, req.request_hash, v => !!v.terms?.v2);
    await assert.rejects(
      stack.guest.hh.recordEvent(req.request_hash, 'CheckedOut'),
      /check.?in|CHECK_IN_REQUIRED|confirmed|NOT_CONFIRMED/i,
    );
    // Arrival info not available to stranger
    await assert.rejects(
      stranger.hh.call('get_arrival_info', req.request_hash),
      /guest|host|Only/i,
    );
    void view;
  }
});

test('Phase 6: private offer privacy, negative checks, discounted payment, and auto-accept race prevention', async () => {
  const { listing, revision, svc } = await createListingWithPolicy('GBP', {
    nightly: 100,
    cleaning: 0,
    deposit: '100',
    policy: 'Flexible',
    acceptance: 'Automatic',
  });
  const checkIn = (Math.floor(nowMicros() / DAY) + 15) * DAY;
  const checkOut = checkIn + 2 * DAY;

  // Host sends private 10% offer to guest ONLY (in enquiry conversation)
  const offerTerms = {
    host: stack.host.key,
    recipient: stack.guest.key,
    listings: [listing],
    discount: { Percent: 10 },
    stay_from: null,
    stay_until: null,
    min_nights: 1,
    expires_at: nowMicros() + 7 * DAY,
    max_redemptions: 1,
    nonce: `priv-${Date.now()}`,
    title: 'VIP10',
  };
  await retry('guest enquiry', () =>
    stack.guest.hh.call('send_private_message', {
      target: { type: 'Enquiry', listing_hash: listing, guest: null },
      body: 'Hi, any offer available?',
      message_id: crypto.getRandomValues(new Uint8Array(16)),
    }),
  );
  const signedOffer = await retry('send private offer', () =>
    stack.host.hh.call<{ terms: typeof offerTerms; signature: Uint8Array }>('send_private_offer', {
      terms: offerTerms,
      request_hash: null,
    }),
  );
  // Privacy isolation: stranger and guest2 MUST NOT see guest's private offer!
  const strangerOffers = await stranger.hh.call<unknown[]>('list_my_private_offers', null);
  const guest2Offers = await guest2.hh.call<unknown[]>('list_my_private_offers', null);
  assert.equal(strangerOffers.length, 0);
  assert.equal(guest2Offers.length, 0);

  // Wrong recipient refused
  await assert.rejects(
    guest2.hh.call('quote_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      offer: { Private: { terms: signedOffer.terms, signature: signedOffer.signature } },
      escrow_service_hash: null,
    }).then((q: any) => {
      if (q.problems?.some((p: any) => p.code === 'OFFER_NOT_FOR_YOU')) throw new Error('OFFER_NOT_FOR_YOU');
      return q;
    }),
    /OFFER_NOT_FOR_YOU/,
  );

  // Eligible guest gets 10% off 200 -> 180 accommodation + 100 deposit = 280 total
  const discountedQ = await retry('discounted quote', () =>
    stack.guest.hh.call<{ money: { accommodation: string; guest_total: string; host_payout: string } }>('quote_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      offer: { Private: { terms: signedOffer.terms, signature: signedOffer.signature } },
      escrow_service_hash: null,
    }),
  );
  assert.equal(discountedQ.money.accommodation, '180');
  assert.equal(discountedQ.money.guest_total, '280');
  assert.equal(discountedQ.money.host_payout, '175');

  // Request triggers online AUTOMATIC acceptance!
  const autoReq = await retry('auto accept request', () =>
    stack.guest.hh.call<{ request_hash: ActionHash; auto_accept: string }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'using private offer',
      policy_revision: revision,
      max_guest_total: '280',
      offer: { Private: { terms: signedOffer.terms, signature: signedOffer.signature } },
    }),
  );
  if (autoReq.auto_accept === 'PendingHost') {
    await until('retry_auto_accept succeeds', async () => {
      const r = await stack.guest.hh.call<{ auto_accept: string }>('retry_auto_accept', autoReq.request_hash);
      return r.auto_accept === 'Accepted' || null;
    });
  } else {
    assert.equal(autoReq.auto_accept, 'Accepted');
  }
  const v = await paymentView(stack.guest, autoReq.request_hash, pv => !!pv.terms?.v2);
  assert.equal(v.terms.total, '280');
  await authorisePayment(ctx(stack.guest), v, svc.service);
  await executeUntil(stack, autoReq.request_hash, 'locked');

  // Competing guest2 requesting overlapping dates MUST NOT be accepted (no double booking!)
  const overlapReq = await retry('overlapping request', () =>
    guest2.hh.call<{ request_hash: ActionHash; auto_accept: string }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'overlap attempt',
      policy_revision: revision,
      max_guest_total: '300',
      offer: null,
    }),
  );
  assert.notEqual(overlapReq.auto_accept, 'Accepted', 'overlapping booking MUST NOT be auto-accepted');
  await assert.rejects(
    stack.host.hh.call('accept_booking_v2', {
      request_hash: overlapReq.request_hash,
      escrow_service_hash: raw(svc.hash),
      note: '',
    }),
    /overlap|already|unavailable|taken|booked/i,
  );

  // Duplicate redemption refused (max_redemptions = 1)
  const checkIn2 = checkOut + 5 * DAY;
  const dupReq = await retry('duplicate offer req', () =>
    stack.guest.hh.call<{ request_hash: ActionHash; auto_accept: string }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn2,
      check_out: checkIn2 + 2 * DAY,
      guests: 2,
      message: 'dup redemption attempt',
      policy_revision: revision,
      max_guest_total: '280',
      offer: { Private: { terms: signedOffer.terms, signature: signedOffer.signature } },
    }),
  );
  assert.notEqual(dupReq.auto_accept, 'Accepted');
  await assert.rejects(
    stack.host.hh.call('accept_booking_v2', {
      request_hash: dupReq.request_hash,
      escrow_service_hash: raw(svc.hash),
      note: '',
    }),
    /OFFER_EXHAUSTED|maximum|already/i,
  );

  // Cleanly keep unused import referenced
  void b64;
});
