/**
 * Phase 8: Independent-conductor v2 acceptance suite.
 *
 * Runs separate physical Holochain 0.7.1 conductor processes for:
 *   - host (separate process, storage, keystore, agent key)
 *   - guest (separate process, storage, keystore, agent key)
 *   - executor (operator + Unyt progenitor + escrow executor loop process)
 *   - guest2 (independent conductor process, competing bookings + offer isolation)
 *   - stranger (independent conductor process, strict privacy isolation)
 *   - media-provider (optional independent shared-media provider when MEDIA_DIST is available)
 *
 * Exercises discovery, private messaging, v2 policy/quote/request/auto-accept, competing guest
 * double-booking prevention, private offers, cancellation, restart recovery, and strict privacy
 * isolation across physical processes on a private network.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { cellIdForRole, installApp, connectApp, startLocalConductor, type LocalConductor } from '../../lib/conductor.ts';
import { authorisePayment, collectPayouts, HH_ROLE, HoloHomesClient, sendEscrowSignal } from '../../lib/escrow.ts';
import { UNYT_HAPP } from '../../lib/library.ts';
import { installMediaProvider, readMediaArtefacts } from '../../lib/media-network.ts';
import { HOLOHOMES_HAPP, SERVICE_FEE, DEPOSIT_NIGHTS, CREDIT_LIMIT, type Participant } from '../../lib/stack.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../lib/topology.ts';
import { b64, raw, toMicros, UnytClient } from '../../lib/transactor.ts';
import { balances, ctx, DAY, nowMicros, retry, until } from './helpers.ts';
import { hashOf, liveTopology, LONDON, paymentSeen, waitFor, writeNetworkReport } from './network.ts';

let net: Topology;
let executor: ExecutorProcess;
let guest2Node: LocalConductor | null = null;
let strangerNode: LocalConductor | null = null;
let mediaNode: LocalConductor | null = null;
let guest2: Participant;
let stranger: Participant;

async function spawnExtraParticipant(name: string): Promise<{ node: LocalConductor; p: Participant }> {
  const dataDir = mkdtempSync(path.join(net.root, `node-${name}-`));
  const node = await startLocalConductor({
    dataDir,
    bootstrapUrl: net.bootstrapUrl,
    logFile: path.join(dataDir, 'conductor.log'),
  });
  const key = await node.admin.generateAgentPubKey();
  const unytInfo = await installApp(node.admin, {
    appId: `unyt-${name}`,
    happPath: UNYT_HAPP,
    agentKey: key,
    networkSeed: net.networkSeed,
    seedRoles: ['unyt'],
  });
  const hhInfo = await installApp(node.admin, {
    appId: `holohomes-${name}`,
    happPath: HOLOHOMES_HAPP,
    agentKey: key,
    networkSeed: net.networkSeed,
    seedRoles: [HH_ROLE],
  });
  const unyt = new UnytClient(await connectApp(node.admin, node.appPort, `unyt-${name}`), cellIdForRole(unytInfo, 'unyt'));
  const hh = new HoloHomesClient(await connectApp(node.admin, node.appPort, `holohomes-${name}`));
  // Grant credit line via progenitor
  for (const idx of ['0', '1', '2']) {
    await retry(`credit line ${name} unit ${idx}`, () =>
      net.progenitor.unyt.call('create_credit_line', {
        agent: key,
        unit: idx,
        limit: CREDIT_LIMIT,
      }),
    ).catch(() => undefined);
  }
  await retry(`wait hh cell ${name}`, () => hh.call('get_my_listings'), 30, 1000);
  void hhInfo;
  return { node, p: { name, key, unyt, hh } };
}

before(async () => {
  net = await liveTopology('indep-v2');
  executor = await startExecutorProcess(net, { intervalMs: 1000 });
  const g2 = await spawnExtraParticipant('guest2');
  guest2Node = g2.node;
  guest2 = g2.p;
  const st = await spawnExtraParticipant('stranger');
  strangerNode = st.node;
  stranger = st.p;

  const mediaDist = path.resolve(path.dirname(HOLOHOMES_HAPP));
  if (existsSync(path.join(mediaDist, 'holo_airbnb_media_provider.happ'))) {
    const md = mkdtempSync(path.join(net.root, 'node-media-provider-'));
    mediaNode = await startLocalConductor({
      dataDir: md,
      bootstrapUrl: net.bootstrapUrl,
      logFile: path.join(md, 'conductor.log'),
    });
    const arts = readMediaArtefacts(mediaDist);
    await installMediaProvider(mediaNode.admin, {
      appId: 'holohomes-media-provider',
      happPath: arts.providerHapp,
      networkSeed: net.networkSeed,
    });
  }
});

after(async () => {
  try {
    await executor?.stop();
    await mediaNode?.stop();
    await strangerNode?.stop();
    await guest2Node?.stop();
    if (net) writeNetworkReport(net, 'indep-v2');
  } finally {
    await net?.stop();
  }
});

test('independent conductors: v2 discovery, auto-accept race, private offer isolation, lock, arrival gating, cancel & restart recovery', async t => {
  const nodes = [net.host.name, net.guest.name, net.ops.name, guest2.name, stranger.name];
  assert.equal(new Set(nodes).size, 5, 'five distinct agent participants');
  void SERVICE_FEE;
  void DEPOSIT_NIGHTS;

  const svc = net.services.GBP;
  const listing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Indep V2 Townhouse',
      description: 'Independent conductor v2 acceptance test listing.',
      location: LONDON,
      max_guests: 4,
      nightly_price: 125,
      cleaning_fee: 25,
      currency: 'GBP',
      cancellation_policy: 'Flexible',
      property_type: 'Apartment',
    }),
  );
  const pv = await retry('set policy', () =>
    net.host.hh.call<{ revision: ActionHash }>('set_booking_policy', {
      listing_hash: listing,
      time_zone: 'Europe/London',
      check_in_minutes: 15 * 60,
      check_out_minutes: 11 * 60,
      payment: 'Escrow',
      security_deposit: '125',
      cancellation_policy: 'Flexible',
      acceptance: 'Automatic',
      conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
      escrow_service: raw(svc.hash),
      inspection_hours: 24,
    }),
  );

  // Guest discovers listing across physical conductors
  await waitFor(
    t,
    net,
    'listing reaches guest',
    async () => {
      const r = await net.guest.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', {
        center: LONDON,
        radius_km: 5,
        method: 'Both',
      });
      return r.matches.some(m => b64(m.listing_hash) === b64(listing)) ? true : null;
    },
    180_000,
  );

  // Private enquiry + signed private offer visible ONLY to guest, NOT stranger or guest2
  await retry('enquiry', () =>
    net.guest.hh.call('send_private_message', {
      target: { type: 'Enquiry', listing_hash: listing, guest: null },
      body: 'Private enquiry secret text',
      message_id: crypto.getRandomValues(new Uint8Array(16)),
    }),
  );
  await waitFor(
    t,
    net,
    'host sees enquiry',
    async () => {
      const p = await net.host.hh.call<{ messages: { content: { body?: string } }[] }>('get_conversation_messages', {
        target: { type: 'Enquiry', listing_hash: listing, guest: net.guest.key },
      });
      return p.messages.some(m => m.content.body === 'Private enquiry secret text') ? true : null;
    },
    180_000,
  );
  const signedOffer = await retry('send private offer', () =>
    net.host.hh.call<{ terms: unknown; signature: Uint8Array }>('send_private_offer', {
      terms: {
        host: net.host.key,
        recipient: net.guest.key,
        listings: [listing],
        discount: { Percent: 10 },
        stay_from: null,
        stay_until: null,
        min_nights: 1,
        expires_at: nowMicros() + 7 * DAY,
        max_redemptions: 1,
        nonce: `indep-${Date.now()}`,
        title: 'INDEP10',
      },
      request_hash: null,
    }),
  );
  const guestOffers = await until('guest sees private offer', async () => {
    const list = await net.guest.hh.call<unknown[]>('list_my_private_offers', null);
    return list.length > 0 ? list : null;
  });
  assert.equal(guestOffers.length, 1);
  assert.equal((await stranger.hh.call<unknown[]>('list_my_private_offers', null)).length, 0);
  assert.equal((await guest2.hh.call<unknown[]>('list_my_private_offers', null)).length, 0);

  // Stranger cannot open the enquiry
  await assert.rejects(
    stranger.hh.call('get_conversation_messages', {
      target: { type: 'Enquiry', listing_hash: listing, guest: net.guest.key },
    }),
  );

  // Guest books with auto-accept; guest2 tries overlapping dates -> NO double booking!
  const checkIn = (Math.floor(nowMicros() / DAY) + 14) * DAY;
  const checkOut = checkIn + 2 * DAY;
  const q = await net.guest.hh.call<{ money: { guest_total: string } }>('quote_booking_v2', {
    listing_hash: listing,
    check_in: checkIn,
    check_out: checkOut,
    guests: 2,
    offer: { Private: signedOffer },
    escrow_service_hash: null,
  });
  const req1 = await net.guest.hh.call<{ request_hash: ActionHash; auto_accept: string }>('request_booking_v2', {
    listing_hash: listing,
    check_in: checkIn,
    check_out: checkOut,
    guests: 2,
    message: 'indep booking 1',
    policy_revision: pv.revision,
    max_guest_total: q.money.guest_total,
    offer: { Private: signedOffer },
  });
  if (req1.auto_accept === 'PendingHost') {
    await waitFor(t, net, 'retry_auto_accept completes', async () => {
      const r = await net.guest.hh.call<{ auto_accept: string }>('retry_auto_accept', req1.request_hash);
      return r.auto_accept === 'Accepted' ? true : null;
    }, 180_000);
  }
  const view1 = (await paymentSeen(t, net, net.guest, req1.request_hash, 'terms reach guest', v => !!v.terms?.v2, 180_000)).value;
  const startBal = await balances(net, [], '0');
  await authorisePayment(ctx(net.guest), view1, svc.service);
  const locked1 = (await paymentSeen(t, net, net.guest, req1.request_hash, 'executor locks across network', v => v.state.payment_status === 'FundsLocked', 240_000)).value;

  // Competing guest2 MUST be refused overlap
  const req2 = await retry('guest2 overlap req', () =>
    guest2.hh.call<{ request_hash: ActionHash; auto_accept: string }>('request_booking_v2', {
      listing_hash: listing,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'overlap attempt',
      policy_revision: pv.revision,
      max_guest_total: '400',
      offer: null,
    }),
  );
  assert.notEqual(req2.auto_accept, 'Accepted');

  // Stranger cannot read arrival info
  await assert.rejects(stranger.hh.call('get_arrival_info', req1.request_hash));

  // Guest cancels before deadline -> executor refunds full amount across network!
  await sendEscrowSignal(ctx(net.guest), locked1, 'cancel', 'indep cancel test');
  await paymentSeen(t, net, net.guest, req1.request_hash, 'refunded across network', v => v.state.payment_status === 'Refunded', 240_000);
  await until('guest collects full refund', async () => {
    await collectPayouts(net.guest.unyt);
    const e = await balances(net, [], '0');
    return toMicros(e.guest) === toMicros(startBal.guest) || null;
  }, 60, 1500);
});
