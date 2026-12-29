/**
 * Complete accommodation pricing (hh-pricing-v2) on the real Unyt hApp and real HoloHomes
 * conductors: the itemised quote a guest sees is the amount the host signs, the agreement locks
 * and the RAVEs pay; a cleaning fee is refunded on any cancellation before the stay; a changed
 * price must be reviewed again; and value is conserved across guest, host, fee receiver and lock.
 *
 * The listing (the fixture's "live suite stay"): 20/night, weekend rate 30 (×1.5), cleaning 15,
 * weekly discount 10%, Flexible. Wednesday to Wednesday is 5 × 20 + 2 × 30 = 160, −16 weekly,
 * +15 cleaning = 159 for the host on settlement; + 20 deposit + 5 fee = 184 paid. A late
 * cancellation pays the host half the discounted nights, 72 (the signed bound is 79.5).
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, escrowHistory, sendEscrowSignal, type BookingPaymentView } from '../../lib/escrow.ts';
import { priceStay } from '../../lib/pricing.ts';
import type { Participant, Stack } from '../../lib/stack.ts';
import { amountEq, raw } from '../../lib/transactor.ts';
import { b64, balances, collectAll, ctx, DAY, delta, executeUntil, liveStack, nowMicros, paymentView, retry } from './helpers.ts';

let stack: Stack;
before(async () => {
  stack = await liveStack('pricing');
});
after(async () => {
  await stack?.stop();
});

const hashOf = (r: unknown): ActionHash => (r as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

const RULES = { nightly_price: 20, weekend_multiplier: 1.5, cleaning_fee: 15, discounts: { weekly_percent: 10 } };

async function pricedCottage(title: string, currency: 'GBP' | 'EUR' | 'USD' = 'GBP', rules = RULES) {
  return hashOf(
    await stack.host.hh.call('create_listing', {
      title,
      description: 'A listing with weekend rates, a cleaning fee and a weekly discount. HHT test credits.',
      location: { lat: 51.5072, lng: -0.1276 },
      max_guests: 4,
      currency,
      cancellation_policy: 'Flexible',
      property_type: 'Cottage',
      ...rules,
    }),
  );
}

/** A Wednesday at UTC midnight at least `days` from now (1970-01-01 was a Thursday). */
function wednesdayIn(days: number) {
  const day = Math.floor(nowMicros() / DAY) + days;
  return (day + ((3 - ((day + 4) % 7) + 7) % 7)) * DAY;
}

async function book(listing: ActionHash, checkIn: number, nights: number, serviceHash = stack.serviceHash, guest: Participant = stack.guest) {
  const request = hashOf(
    await retry('request', () =>
      guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + nights * DAY, guests: 2, message: 'pricing' }),
    ),
  );
  await retry('accept', () => stack.host.hh.acceptWithEscrow({ request_hash: request, escrow_service_hash: raw(serviceHash) }));
  return request;
}

const itemised = (v: BookingPaymentView) => v.pricing === 'Itemised' && !!v.agreed_quote;

test('the itemised quote is what the host signs, the agreement locks and settlement pays: host 159, deposit 20 back, fee 5', async () => {
  const start = await balances(stack);
  const listing = await pricedCottage('Priced cottage (settled)');
  const checkIn = wednesdayIn(14);
  const quote = await retry('quote', () =>
    stack.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkIn + 7 * DAY, escrow_service_hash: raw(stack.serviceHash) }),
  );
  const b = quote.breakdown;
  assert.deepEqual([b.standard_nights, b.weekend_nights, b.accommodation_subtotal, b.discount?.kind, b.discount?.amount], [5, 2, '160', 'Weekly', '16']);
  assert.deepEqual([b.cleaning_fee, quote.accommodation, quote.deposit, quote.service_fee, quote.total], ['15', '159', '20', '5', '184']);
  // The TypeScript twin gives the same breakdown.
  assert.deepEqual(
    priceStay(RULES, { checkInUs: checkIn, checkOutUs: checkIn + 7 * DAY, depositNights: 1, serviceFee: '5', lateCancelHostBps: 5000 }),
    b,
  );

  const request = await book(listing, checkIn, 7);
  const view = await paymentView(stack.guest, request, itemised);
  assert.deepEqual(view.agreed_quote!.breakdown, b, 'the agreed quote is the quote the guest saw');
  for (const k of ['accommodation', 'deposit', 'service_fee', 'total'] as const) assert.ok(amountEq(view.terms[k], quote[k]), k);
  assert.equal(view.late_cancel_host_payout, '72');
  assert.equal(view.terms.late_cancel_host_amount, '79.5');
  const verified = await stack.guest.hh.verifyBookingQuote(request);
  assert.deepEqual(verified.problems, []);

  const { agreement } = await authorisePayment(ctx(stack.guest), view, stack.service);
  const sa = await stack.guest.unyt.getSmartAgreement(agreement);
  const fixed = (sa.input_rules.find(r => r.name === 'terms')!.instruction as { Fixed: Record<string, string> }).Fixed;
  assert.deepEqual(
    [fixed.total, fixed.accommodation, fixed.late_cancel_host_amount, fixed.pricing_version, fixed.cleaning_fee, fixed.signed_late_cancel_host_amount],
    ['184', '159', '72', 'hh-pricing-v2', '15', '79.5'],
    'the agreement carries the itemised terms',
  );
  const locked = await executeUntil(stack, request, 'locked');
  const lockRave = (await escrowHistory(stack.ops.unyt, locked)).at(-1)!;
  assert.deepEqual(lockRave.output.locked, { '0': '184' }, 'the amount shown is the amount locked');
  assert.deepEqual(lockRave.problems, []);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: -184, 'holohomes-ops': 0 });

  await sendEscrowSignal(ctx(stack.guest), locked, 'checkout');
  const settled = await executeUntil(stack, request, 'settled');
  assert.deepEqual((await escrowHistory(stack.ops.unyt, settled)).flatMap(h => h.problems), []);
  await collectAll([stack.guest, stack.host, stack.ops]);
  const d = await delta(stack, start);
  assert.deepEqual(d, { host: 159, guest: -164, 'holohomes-ops': 5 });
  assert.equal(d.host + d.guest + d['holohomes-ops'], 0, 'value is conserved');
});

test('a late guest cancellation refunds the cleaning fee and deposit: host 72, fee 5, guest 107 back', async () => {
  const start = await balances(stack);
  const listing = await pricedCottage('Priced cottage (late cancel)');
  // Check-in in 12 hours: past flexible_v1's free-cancellation deadline. The rules apply to
  // whatever nights fall in the next 7 days, so the expected amounts come from the twin.
  const checkIn = nowMicros() + DAY / 2;
  const expected = priceStay(RULES, { checkInUs: checkIn, checkOutUs: checkIn + 7 * DAY, depositNights: 1, serviceFee: '5', lateCancelHostBps: 5000 });
  const request = await book(listing, checkIn, 7);
  const view = await paymentView(stack.guest, request, itemised);
  assert.equal(view.late_cancel_host_payout, expected.late_cancel_host_payout);
  await authorisePayment(ctx(stack.guest), view, stack.service);
  const locked = await executeUntil(stack, request, 'locked');
  await sendEscrowSignal(ctx(stack.guest), locked, 'cancel');
  const done = await executeUntil(stack, request, 'guest_cancelled_late');
  assert.equal(done.state.payment_status, 'PartiallyRefunded');
  const rave = (await escrowHistory(stack.ops.unyt, done)).at(-1)!;
  assert.deepEqual(rave.problems, []);
  assert.equal(rave.paid_host, expected.late_cancel_host_payout, 'the host gets the policy share of the nights, no cleaning fee');
  await collectAll([stack.guest, stack.host, stack.ops]);
  const host = Number(expected.late_cancel_host_payout);
  const d = await delta(stack, start);
  assert.deepEqual(d, { host, guest: -(host + 5), 'holohomes-ops': 5 });
  // The guest's refund is the cleaning fee, the deposit and the rest of the nights.
  assert.equal(rave.paid_guest, String(Number(expected.cleaning_fee) + Number(expected.deposit) + Number(expected.discounted_accommodation) - host));
});

test('a host cancellation refunds everything, cleaning fee and service fee included', async () => {
  const start = await balances(stack);
  const listing = await pricedCottage('Priced cottage (host cancel)');
  const request = await book(listing, wednesdayIn(30), 7);
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request, itemised), stack.service);
  const locked = await executeUntil(stack, request, 'locked');
  await sendEscrowSignal(ctx(stack.host), locked, 'cancel');
  await executeUntil(stack, request, 'host_cancelled_full_refund');
  await collectAll([stack.guest]);
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 });
});

test('a dispute award is bounded by accommodation (cleaning included) + deposit: award 100 of 179', async () => {
  const start = await balances(stack);
  const listing = await pricedCottage('Priced cottage (dispute)');
  const request = await book(listing, wednesdayIn(40), 7);
  await authorisePayment(ctx(stack.guest), await paymentView(stack.guest, request, itemised), stack.service);
  await executeUntil(stack, request, 'locked');
  const confirmed = await paymentView(stack.guest, request, v => v.state.payment_status === 'FundsLocked');
  await sendEscrowSignal(ctx(stack.guest), confirmed, 'dispute', 'The cleaning was not done');
  await executeUntil(stack, request, 'disputed');
  const resolved = await executeUntil(stack, request, 'dispute_resolved', new Map([[b64(request), '100']]));
  assert.deepEqual((await escrowHistory(stack.ops.unyt, resolved)).flatMap(h => h.problems), []);
  await collectAll([stack.guest, stack.host, stack.ops]);
  // Guest paid 184, gets 179 − 100 = 79 back; host 100; fee 5.
  assert.deepEqual(await delta(stack, start), { host: 100, guest: -105, 'holohomes-ops': 5 });
});

test('a price change before acceptance must be reviewed: a payment for the price shown at request time is refused', async () => {
  const listing = await pricedCottage('Priced cottage (changed)');
  const checkIn = wednesdayIn(50);
  const shown = await retry('quote', () =>
    stack.guest.hh.quote({ listing_hash: listing, check_in: checkIn, check_out: checkIn + 7 * DAY, escrow_service_hash: raw(stack.serviceHash) }),
  );
  const request = hashOf(
    await retry('request', () =>
      stack.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 7 * DAY, guests: 2, message: '' }),
    ),
  );
  // The host raises the cleaning fee, then accepts.
  const latest = (await stack.host.hh.call('get_listing', listing)) as { signed_action: { hashed: { hash: ActionHash } } };
  await retry('update', () =>
    stack.host.hh.call('update_listing', {
      original_listing_hash: listing,
      previous_listing_hash: latest.signed_action.hashed.hash,
      title: 'Priced cottage (changed)',
      description: 'Cleaning fee raised',
      max_guests: 4,
      status: 'Active',
      cleaning_fee: 25,
    }),
  );
  await retry('accept', () => stack.host.hh.acceptWithEscrow({ request_hash: request, escrow_service_hash: raw(stack.serviceHash) }));
  const view = await paymentView(stack.guest, request, itemised);
  assert.equal(view.terms.total, '194');
  assert.notEqual(view.terms.total, shown.total);
  assert.equal(view.agreed_quote!.breakdown.cleaning_fee, '25');

  // A screen still showing the old price cannot authorise the new terms.
  const start = await balances(stack);
  await assert.rejects(
    authorisePayment(ctx(stack.guest), view, stack.service, { terms_hash: view.terms_hash, total: shown.total }),
    /differ from the ones you reviewed/,
  );
  assert.deepEqual(await delta(stack, start), { host: 0, guest: 0, 'holohomes-ops': 0 }, 'nothing was parked');

  // After reviewing the new terms the guest can pay exactly them.
  await authorisePayment(ctx(stack.guest), view, stack.service, { terms_hash: view.terms_hash, total: view.terms.total });
  const locked = await executeUntil(stack, request, 'locked');
  assert.deepEqual((await escrowHistory(stack.ops.unyt, locked)).at(-1)!.output.locked, { '0': '194' });

  // A later listing change does not alter the accepted booking.
  const now = (await stack.host.hh.call('get_listing', listing)) as { signed_action: { hashed: { hash: ActionHash } } };
  await retry('update again', () =>
    stack.host.hh.call('update_listing', {
      original_listing_hash: listing,
      previous_listing_hash: now.signed_action.hashed.hash,
      title: 'Priced cottage (changed)',
      description: 'Price doubled',
      max_guests: 4,
      status: 'Active',
      nightly_price: 40,
    }),
  );
  const after = await stack.guest.hh.getBookingPayment(request);
  assert.deepEqual(after!.terms, view.terms);
  assert.deepEqual(after!.agreed_quote, view.agreed_quote);
  assert.deepEqual((await stack.guest.hh.verifyBookingQuote(request)).problems, []);
});

test('USD and EUR bookings price and lock in their own unit', async () => {
  for (const [fiat, unit] of [['USD', '2'], ['EUR', '1']] as const) {
    const start = await balances(stack, [], unit);
    const svc = stack.services[fiat];
    const listing = await pricedCottage(`Priced ${fiat} flat`, fiat);
    const request = await book(listing, wednesdayIn(60), 7, svc.hash);
    const view = await paymentView(stack.guest, request, itemised);
    assert.equal(view.terms.currency, `HHT-${fiat}`);
    assert.equal(view.terms.total, '184');
    await authorisePayment(ctx(stack.guest), view, svc.service);
    const locked = await executeUntil(stack, request, 'locked');
    assert.deepEqual((await escrowHistory(stack.ops.unyt, locked)).at(-1)!.output.locked, { [unit]: '184' });
    assert.deepEqual(await delta(stack, start, [], unit), { host: 0, guest: -184, 'holohomes-ops': 0 });
  }
});
