/**
 * Private property locations and authorised arrival information on INDEPENDENT conductors
 * (docs/PRIVATE_ARRIVAL_INFORMATION.md), with real Unyt escrow: the guest, the host and the
 * escrow executor each run their own Holochain 0.7.1 conductor process, and the executor's loop is
 * its own OS process. Every cross-party observation travelled over the network.
 *
 *   PRIV 1  the public listing carries only the public area; search still finds it
 *   PRIV 2  nothing is shared before the escrow lock; after it the address and the access codes
 *           reach the guest, sealed; the executor cannot read them; money is unaffected
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, type BookingPaymentView } from '../../lib/escrow.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../lib/topology.ts';
import { amountEq, raw, subAmounts } from '../../lib/transactor.ts';
import { b64, balances, ctx, DAY, nowMicros, retry } from './helpers.ts';
import { hashOf, liveTopology, paymentSeen, waitFor, watch, writeNetworkReport } from './network.ts';

let net: Topology;
let executor: ExecutorProcess;

before(async () => {
  net = await liveTopology('private-arrival');
  executor = await startExecutorProcess(net, { intervalMs: 1000, log: process.env.VERBOSE ? l => console.log(`  [executor] ${l}`) : undefined });
});
after(async () => {
  try {
    await executor?.stop();
    if (net) writeNetworkReport(net, 'private-arrival');
  } finally {
    await net?.stop();
  }
});

/** A home in Kentish Town, London; the listing publishes only its resolution 7 area. */
const HOME = { lat: 51.550731, lng: -0.140457 };
const STREET = 'Leighton Road (live test)';
const CODE = 'Key safe 4711 (live test)';
const EUR = '1';

type Listing = { location: { lat: number; lng: number }; h3_cell: string; geohash: string; public_area_resolution: number };
type ItemState = { state: string; info?: Record<string, unknown>; reason?: string };
type GuestArrivalInfo = { eligibility: { eligibility: string }; address: ItemState; access: ItemState };
type HostSharingStatus = { eligibility: { eligibility: string }; delivered_now: unknown[]; address: ItemState; access: ItemState };

let listing: ActionHash;
let req: ActionHash;

test('PRIV 1: the public listing carries only the public area, and a guest on another conductor still finds it', async t => {
  listing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Private loft',
      description: 'A test listing whose address is shared only with confirmed guests. HHT test credits only.',
      exact_location: HOME,
      private_details: {
        street_address: STREET,
        property_number: '12',
        unit: 'Flat 3',
        postcode: 'NW5 2QE',
        locality: 'London',
        country: 'United Kingdom',
        arrival_instructions: 'Ring the top bell',
        parking_instructions: '',
        directions: '',
        address_release: 'OnConfirmation',
      },
      // 30 days before check-in: due as soon as the booking is confirmed (check-in is in 21 days).
      access_details: { access_instructions: CODE, release_hours_before_check_in: 720 },
      max_guests: 4,
      currency: 'EUR',
      cancellation_policy: 'Moderate',
      property_type: 'Loft',
      nightly_price: 80,
    }),
  );

  const { value: found } = await waitFor(t, net, 'listing reaches the guest (search from the home itself)', async () =>
    (
      await net.guest.hh.call<{ matches: { listing_hash: ActionHash; listing: Listing; haversine_km: number; public_area_radius_km: number }[] }>('search_listings', {
        center: HOME,
        radius_km: 5,
        method: 'Both',
      })
    ).matches.find(m => b64(m.listing_hash) === b64(listing)),
  );
  const pub = found.listing;
  assert.equal(pub.public_area_resolution, 7);
  assert.notDeepEqual(pub.location, HOME, 'the published point is not the home');
  assert.ok(found.haversine_km > 0.05 && found.haversine_km <= found.public_area_radius_km, `distance is to the area centre (${found.haversine_km} km)`);
  const published = JSON.stringify(await net.guest.hh.call('get_listing', listing));
  for (const secret of [String(HOME.lat), String(HOME.lng), 'Leighton', 'NW5', '4711']) {
    assert.ok(!published.includes(secret), `the public listing does not contain ${secret}`);
  }
  // The host, and only the host, reads the exact details back from its own chain.
  const mine = await net.host.hh.call<{ exact_location: { lat: number; lng: number }; street_address: string }>('get_my_private_property_details', listing);
  assert.deepEqual([mine.exact_location, mine.street_address], [HOME, STREET]);
  await assert.rejects(net.guest.hh.call('get_my_private_property_details', listing), /Only the listing's host/);
});

test('PRIV 2: nothing is shared until the escrow lock; then the sealed address and codes reach the guest; the executor cannot read them; money is unaffected', async t => {
  const eur = net.services.EUR;
  const day = Math.floor(nowMicros() / DAY) + 21;
  const checkIn = day * DAY;
  req = hashOf(
    await retry('request booking', () => net.guest.hh.call('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 3 * DAY, guests: 2, message: 'private arrival test' }), 60, 500),
  );
  await waitFor(t, net, 'booking request reaches the host', async () => (await net.host.hh.getBooking(req))?.lifecycle);

  // Pending: nothing to deliver, nothing to read.
  const pending = await net.host.hh.call<HostSharingStatus>('deliver_arrival_info', req);
  assert.equal(pending.eligibility.eligibility, 'PendingRequest');
  assert.equal(pending.delivered_now.length, 0);

  await retry('host accepts with escrow', () => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(eur.hash) }), 60, 500);
  await watch(net.guest, req, lc => lc.status === 'AwaitingPayment', { t0: Date.now(), timeoutMs: 180_000 });
  const awaiting = await net.host.hh.call<HostSharingStatus>('deliver_arrival_info', req);
  assert.equal(awaiting.eligibility.eligibility, 'AwaitingPayment');
  assert.equal(awaiting.delivered_now.length, 0, 'nothing is delivered before the payment is locked');
  assert.equal((await net.guest.hh.call<GuestArrivalInfo>('get_arrival_info', req)).address.state, 'NotEligible');

  // The guest pays; the executor process locks the funds.
  const view = (await paymentSeen(t, net, net.guest, req, 'terms reach the guest')).value as BookingPaymentView;
  const before = await balances(net, [], EUR);
  await authorisePayment(ctx(net.guest), view, eur.service);
  await executor.waitFor(new RegExp(`${b64(req)} → locked recorded`), { timeoutMs: 180_000 });
  await watch(net.host, req, lc => lc.status === 'Confirmed', { t0: Date.now(), timeoutMs: 180_000 });
  const locked = await balances(net, [], EUR);

  // The guest asks the host's conductor (call_remote); the host delivers both items.
  const { value: asked } = await waitFor(t, net, 'the host delivers once it sees the lock', async () => {
    const r = await net.guest.hh.call<{ result: string; outcome?: { eligibility: { eligibility: string }; delivered_now: string[] } }>('ask_host_for_arrival_info', req);
    return r.result === 'Answered' && r.outcome!.eligibility.eligibility === 'Eligible' ? r : null;
  }, 180_000);
  t.diagnostic(`net ask_host_for_arrival_info → ${JSON.stringify(asked.outcome)}`);
  const status = await net.host.hh.call<HostSharingStatus>('get_arrival_sharing_status', req);
  assert.deepEqual([status.address.state, status.access.state], ['Delivered', 'Delivered']);

  const { value: info } = await waitFor(t, net, 'sealed address and codes reach the guest', async () => {
    const i = await net.guest.hh.call<GuestArrivalInfo>('get_arrival_info', req);
    return i.address.state === 'Delivered' && i.access.state === 'Delivered' ? i : null;
  }, 180_000);
  assert.equal(info.address.info!.street_address, STREET);
  assert.deepEqual(info.address.info!.exact_location, HOME);
  assert.equal(info.access.info!.access_instructions, CODE);

  // The executor holds the booking's records but cannot read the arrival information.
  await assert.rejects(net.ops.hh.call('get_arrival_info', req), /Only the booking's guest/);
  await assert.rejects(net.ops.hh.call('deliver_arrival_info', req), /Only the listing's host/);

  // Sharing moved no money: ledgers are exactly as the lock left them.
  const afterSharing = await balances(net, [], EUR);
  assert.deepEqual(afterSharing, locked, 'arrival information never touches the ledgers');
  assert.equal(subAmounts(before.guest, locked.guest), view.terms.total, 'the guest paid exactly the agreed total into escrow');
  assert.ok(amountEq(locked.host, before.host), 'the host is not paid at lock time');
});
