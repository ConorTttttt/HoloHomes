// Used by devnet/rehearse-network.sh. One-machine rehearsal of the multi-machine procedure: drives a
// paid escrow booking through participants started with `network-node.ts join`, using only their connection files and the
// public network.json. The operator's own executor loop must lock the payment.
//   node devnet/rehearsal-check.ts <network.json> <host connection file> <guest connection file>
import { readFileSync } from 'node:fs';
import { connectAdmin, connectApp } from '../lib/conductor.ts';
import { authorisePayment, HoloHomesClient } from '../lib/escrow.ts';
import { b64, raw, UnytClient } from '../lib/transactor.ts';

const [netFile, hostConn, guestConn] = process.argv.slice(2);
const network = JSON.parse(readFileSync(netFile, 'utf8'));

async function open(file: string, name: string) {
  const c = JSON.parse(readFileSync(file, 'utf8'));
  const admin = await connectAdmin(c.adminPort);
  return {
    name,
    hh: new HoloHomesClient(await connectApp(admin, c.appPort, `holohomes-${name}`)),
    unyt: new UnytClient(await connectApp(admin, c.appPort, `unyt-${name}`)),
  };
}

async function until<T>(what: string, f: () => Promise<T | null | undefined | false>, timeoutMs = 180_000): Promise<T> {
  const t0 = Date.now();
  let last: unknown;
  while (Date.now() - t0 < timeoutMs) {
    try {
      const v = await f();
      if (v) {
        console.log(`ok   ${what} (${Date.now() - t0} ms)`);
        return v as T;
      }
    } catch (e) {
      last = e;
    }
    await new Promise(r => setTimeout(r, 500));
  }
  throw new Error(`timed out: ${what} ${last ? String(last) : ''}`);
}

const host = await open(hostConn, 'host');
const guest = await open(guestConn, 'guest');
const OXFORD = { lat: 51.752, lng: -1.2577 };
const DAY = 86_400_000_000;
const checkIn = Math.floor(Date.now() * 1000 / DAY + 30) * DAY;

type Matches = { matches: { listing: { title: string }; listing_hash: Uint8Array }[] };
type Created = { signed_action: { hashed: { hash: Uint8Array } } };
const listing = await until('the host’s example listing reaches the guest (radius search near Oxford)', async () =>
  (await guest.hh.call<Matches>('search_listings', { center: OXFORD, radius_km: 5, method: 'Both' })).matches.find((m: { listing: { title: string } }) => m.listing.title === 'Example listing by host')?.listing_hash,
);
const req = (await until('the guest requests two nights', async () => guest.hh.call<Created>('request_booking', { listing_hash: listing, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 1, message: 'rehearsal' }), 60_000)).signed_action.hashed.hash;
await until('the request reaches the host', async () =>
  ((await host.hh.call<{ request_hash: Uint8Array }[] | null>('get_booking_requests_for_listing', listing)) ?? []).some((v: { request_hash: Uint8Array }) => b64(v.request_hash) === b64(req)),
);
await host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(network.escrowServices.GBP) });
const view = await until('the signed, itemised terms reach the guest', async () => {
  const v = await guest.hh.getBookingPayment(req);
  return v && v.pricing === 'Itemised' ? v : null;
});
console.log(`     total ${view.terms.total} ${view.terms.currency}`);
const service = (await guest.hh.getEscrowServices()).find((s: { service_hash: Uint8Array }) => b64(s.service_hash) === network.escrowServices.GBP)!.service;
await authorisePayment({ hh: guest.hh, unyt: guest.unyt }, view, service);
for (const p of [guest, host]) {
  await until(`the operator’s executor locks the payment: ${p.name} reads Confirmed/FundsLocked`, async () => {
    const lc = (await p.hh.getBooking(req))?.lifecycle;
    return lc && lc.status === 'Confirmed' && lc.payment_status === 'FundsLocked';
  });
}
console.log('rehearsal booking confirmed across three conductors started by net:operator and net:join');
process.exit(0);
