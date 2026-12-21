/**
 * Starts a private local "HoloHomes Test" network: one conductor running the released Unyt hApp
 * and the HoloHomes hApp for four test agents (unyt-admin, holohomes-ops, host, guest), with
 * HHT test credits (one unit per currency: HHT-GBP, HHT-EUR, HHT-USD), the escrow template, one
 * EscrowService per currency, example listings in GBP and EUR, the test
 * executor loop (unless --no-executor) and the DEMO price oracle (unless --no-oracle; it prices
 * HOT from CoinGecko as a stand-in for HoloFuel; TODO(release): actual HoloFuel pricing).
 * Writes .devnet/devnet.json for the dev UI.
 *
 *   HOLOCHAIN_BIN=/path/to/holochain-0.7.1 npm run devnet -w unyt [-- --no-executor --no-oracle]
 *
 * Test network only: HHT has no monetary value, the executor is a trusted test service, and
 * .devnet/devnet.json holds the local test agents' zome-call signing keys (dev only, gitignored).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeHashToBase64, getSigningCredentials, type CellId } from '@holochain/client';
import { executorLoop } from '../lib/executor-loop.ts';
import { DEMO_PRICING_NOTE, runPriceOracle } from '../lib/price-oracle.ts';
import { UNYT_DIR } from '../lib/library.ts';
import { HHT_UNITS } from '../lib/network.ts';
import { startStack, type Participant } from '../lib/stack.ts';
import { b64, raw } from '../lib/transactor.ts';

// HOLOHOMES_DEVNET_DIR moves the whole devnet (conductor data and devnet.json) elsewhere, e.g. so a
// test run never touches a developer's own devnet. Whatever directory it is, its conductor/ is
// replaced: a fresh network every time.
const DEVNET_DIR = process.env.HOLOHOMES_DEVNET_DIR ? path.resolve(process.env.HOLOHOMES_DEVNET_DIR) : path.join(UNYT_DIR, '.devnet');
const DATA_DIR = path.join(DEVNET_DIR, 'conductor');
const adminPort = Number(process.env.HOLOHOMES_DEVNET_ADMIN_PORT ?? 47201);
const appPort = Number(process.env.HOLOHOMES_DEVNET_APP_PORT ?? 47202);
const runExecutor = !process.argv.includes('--no-executor');
const runOracle = !process.argv.includes('--no-oracle');

rmSync(DATA_DIR, { recursive: true, force: true }); // a fresh network every time
mkdirSync(DATA_DIR, { recursive: true });

const log = (m: string) => console.log(`[devnet] ${m}`);
log('starting conductor (this takes ~20 s)…');
const stack = await startStack({ dataDir: DATA_DIR, adminPort, appPort, log });

async function exportAgent(p: Omit<Participant, 'hh'> & { hh?: Participant['hh'] }, apps: string[]) {
  const out: Record<string, unknown> = { pubKey: b64(p.key) };
  for (const appId of apps) {
    const info = (await stack.conductor.admin.listApps({})).find(a => a.installed_app_id === appId);
    if (!info) continue;
    const { token } = await stack.conductor.admin.issueAppAuthenticationToken({ installed_app_id: appId, single_use: false, expiry_seconds: 0 });
    const cells = [];
    for (const [role, list] of Object.entries(info.cell_info)) {
      for (const cell of list) {
        if (cell.type !== 'provisioned') continue;
        const cellId: CellId = cell.value.cell_id;
        const creds = getSigningCredentials(cellId); // authorised by connectApp in this process
        if (!creds) throw new Error(`no signing credentials for ${appId}/${role}`);
        cells.push({
          role,
          cellId: [encodeHashToBase64(cellId[0]), encodeHashToBase64(cellId[1])],
          capSecret: Array.from(creds.capSecret),
          signingKey: Array.from(creds.signingKey),
          keyPair: { publicKey: Array.from(creds.keyPair.publicKey), privateKey: Array.from(creds.keyPair.privateKey) },
        });
      }
    }
    out[appId.startsWith('unyt-') ? 'unyt' : 'holohomes'] = { appId, token, cells };
  }
  return out;
}

// Example listings, so there is something to book straight away: one priced in GBP (paid in
// HHT-GBP) and one in EUR (paid in HHT-EUR).
const listingHash = (record: unknown) => b64((record as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash);
const eurListing = await stack.host.hh.call('create_listing', {
  title: 'Example HoloHomes Apartment (EUR)',
  description: 'A test listing on the HoloHomes Test network. €60 per night; paid in HHT-EUR test credits through a Unyt Smart Agreement.',
  location: { lat: 48.8566, lng: 2.3522 },
  max_guests: 2,
  nightly_price: 60,
  currency: 'EUR',
  cancellation_policy: 'Flexible',
  property_type: 'Apartment',
  bedrooms: 1,
  beds: 1,
  bathrooms: 1,
  amenities: ['Wifi', 'Kitchen'],
  host_name: 'Test host',
});
const listing = await stack.host.hh.call('create_listing', {
  title: 'Example HoloHomes Cottage',
  description: 'A test listing on the HoloHomes Test network. £50 per night; paid in HHT-GBP test credits through a Unyt Smart Agreement.',
  location: { lat: 51.7520, lng: -1.2577 },
  max_guests: 4,
  nightly_price: 50,
  currency: 'GBP',
  cancellation_policy: 'Flexible',
  property_type: 'Cottage',
  bedrooms: 2,
  beds: 2,
  bathrooms: 1,
  amenities: ['Wifi', 'Kitchen'],
  host_name: 'Test host',
});

const eurHash = eurListing as { signed_action: { hashed: { hash: Uint8Array } } };
const gbpHash = listing as { signed_action: { hashed: { hash: Uint8Array } } };
await stack.host.hh.call('set_booking_policy', {
  listing_hash: eurHash.signed_action.hashed.hash,
  time_zone: 'Europe/Paris',
  check_in_minutes: 15 * 60,
  check_out_minutes: 11 * 60,
  payment: 'Escrow',
  security_deposit: '60',
  cancellation_policy: 'Flexible',
  acceptance: 'Manual',
  conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 2 },
  escrow_service: raw(stack.services.EUR.hash),
  inspection_hours: 24,
});
await stack.host.hh.call('set_booking_policy', {
  listing_hash: gbpHash.signed_action.hashed.hash,
  time_zone: 'Europe/London',
  check_in_minutes: 15 * 60,
  check_out_minutes: 11 * 60,
  payment: 'Escrow',
  security_deposit: '50',
  cancellation_policy: 'Flexible',
  acceptance: 'Manual',
  conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
  escrow_service: raw(stack.services.GBP.hash),
  inspection_hours: 24,
});

const agents: Record<string, unknown> = {
  'unyt-admin': await exportAgent(stack.progenitor, ['unyt-admin']),
};
for (const p of [stack.ops, stack.host, stack.guest]) {
  agents[p.name] = await exportAgent(p, [`holohomes-${p.name}`, `unyt-${p.name}`]);
}
const devnet = {
  warning: 'Local test network only. HHT has no monetary value. Contains test signing keys: never commit or share.',
  adminPort: stack.conductor.adminPort,
  appPort: stack.conductor.appPort,
  network: {
    name: 'HoloHomes Test',
    currencies: HHT_UNITS.map(u => ({ symbol: u.currency, fiat: u.fiat, index: u.index, name: u.definition.unit_name, testOnly: true })),
    unytDnaHash: stack.unytDnaHash,
    globalDefinition: stack.network.globalDefinition,
    codeTemplate: stack.codeTemplate,
    escrowServices: Object.fromEntries(Object.entries(stack.services).map(([fiat, s]) => [fiat, s.hash])),
    executor: b64(stack.ops.key),
    pricingOracle: b64(stack.oracle.key),
    pricing: DEMO_PRICING_NOTE,
    exampleListing: listingHash(listing),
    exampleListingEur: listingHash(eurListing),
  },
  agents,
};
writeFileSync(path.join(DEVNET_DIR, 'devnet.json'), JSON.stringify(devnet, null, 2));

log(`ready. admin ws :${devnet.adminPort}, app ws :${devnet.appPort}`);
log(`agents: ${Object.entries(agents).map(([k, v]) => `${k} ${(v as { pubKey: string }).pubKey}`).join(', ')}`);
log('UI: npm run dev -w ui, then open http://localhost:5173/?devnet=guest (or ?devnet=host, ?devnet=holohomes-ops)');

const abort = new AbortController();
const shutdown = async () => {
  abort.abort();
  log('stopping…');
  await stack.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (runOracle) {
  log(`price oracle running: ${DEMO_PRICING_NOTE}`);
  void runPriceOracle(stack.oracle.unyt, stack.network.globalDefinition, {
    signal: abort.signal,
    intervalMs: Number(process.env.HOLOHOMES_ORACLE_INTERVAL_MS ?? 5 * 60_000),
    apiKey: process.env.COINGECKO_API_KEY,
    log,
  });
} else {
  log('no price oracle: escrow terms will carry no HoloFuel reference price');
}

if (runExecutor) {
  log('test executor running (holohomes-ops). Start with --no-executor to run it separately: npm run executor -w unyt');
  await executorLoop({ hh: stack.ops.hh, unyt: stack.ops.unyt, service: stack.service, log }, { signal: abort.signal });
} else {
  log('no executor running: payments will wait in AuthorisationPending until `npm run executor -w unyt` starts one');
  await new Promise(() => {});
}
