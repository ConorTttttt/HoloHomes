/**
 * Reconnection after a node drops off the network (docs/NETWORK_RELIABILITY.md).
 *
 * The private messaging test observed catch-up times from 0.4 s to more than 300 s after a frozen
 * conductor resumed. This file measures the stages of that catch-up separately, over repeated
 * trials, on INDEPENDENT conductors (guest, host, executor):
 *
 *   online_delivery   (baseline) a message sent while both are online becomes readable
 *   transport         first hash-only hint (remote signal) the resumed node receives: a working
 *                     connection from the sender (relay or direct) after resuming
 *   publish_after     a message sent after resuming becomes readable (publish to the resumed node)
 *   convergence       the message sent WHILE frozen appears in the resumed node's own DHT store
 *                     (it is an authority for it, so it is never fetched: publish missed it, gossip
 *                     must deliver it)
 *   retrieval         the resumed node's sync reports that message as new
 *   receipt           the sender sees that message Delivered (the receipt published back)
 *   peer_rediscovery  (restart trials) the sender's conductor learns the restarted node's new
 *                     transport address from the bootstrap server
 *
 * Nothing is hidden by timeouts: every stage is a measured duration, and a stage that does not
 * complete within its bound fails the test with the measurements so far.
 *
 * Network configuration under test (recorded in the report):
 *   HOLOHOMES_GOSSIP_INITIATE_MS / HOLOHOMES_GOSSIP_JITTER_MS   kitsune2 gossip initiation
 *   HOLOHOMES_AGENT_INFO_REFRESH_MS                              agent info re-sign interval
 *   HOLOHOMES_ZERO_ARC_NODES                                     conductors run with arc 0
 *   RECON_TRIALS (freezes), RECON_RESTARTS, RECON_FREEZE_MS
 *   RECON_PEER_META=1   observation only: every 2 s from the interruption until the receipt, record
 *                       the host's and executor's peer meta for the guest's transport address
 *                       (e.g. kitsune2's "unresponsive" mark, which suppresses publishing to it)
 */
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import type { Participant } from '../../lib/stack.ts';
import { NETWORK_DEFAULTS } from '../../lib/conductor.ts';
import { observe, type Topology } from '../../lib/topology.ts';
import { b64, retry, sleep } from './helpers.ts';
import { hashOf, liveTopology, LONDON, measured, peerUrls, writeNetworkReport } from './network.ts';

let net: Topology;
const trials: Record<string, unknown>[] = [];
const hints: { who: string; at: number; message: string }[] = [];

/** The value in effect: the variable, else the HoloHomes test-network default ('default' = Holochain's). */
const eff = (name: keyof typeof NETWORK_DEFAULTS) => process.env[name] || `${NETWORK_DEFAULTS[name]} (HoloHomes default)`;
const config = {
  bootstrap_poll_max_ms: eff('HOLOHOMES_BOOTSTRAP_POLL_MAX_MS'),
  gossip_initiate_ms: process.env.HOLOHOMES_GOSSIP_INITIATE_MS ?? 'default (120000)',
  gossip_jitter_ms: process.env.HOLOHOMES_GOSSIP_JITTER_MS
    ?? (process.env.HOLOHOMES_GOSSIP_INITIATE_MS ? `10% (${Math.round(Number(process.env.HOLOHOMES_GOSSIP_INITIATE_MS) / 10)})` : 'default (10000)'),
  min_publish_interval_ms: eff('HOLOHOMES_MIN_PUBLISH_INTERVAL_MS'),
  request_timeout_s: eff('HOLOHOMES_REQUEST_TIMEOUT_S'),
  agent_info_refresh_ms: eff('HOLOHOMES_AGENT_INFO_REFRESH_MS'),
  zero_arc_nodes: process.env.HOLOHOMES_ZERO_ARC_NODES ?? 'none',
  freeze_ms: Number(process.env.RECON_FREEZE_MS ?? 45_000),
  freezes: Number(process.env.RECON_TRIALS ?? 4),
  restarts: Number(process.env.RECON_RESTARTS ?? 2),
};
/** Per-stage bound: generous on purpose, because the point is to measure the slow cases. */
const STAGE_MS = 900_000;

before(async () => {
  net = await liveTopology('reconnect');
  listen(net.guest);
});
after(async () => {
  try {
    if (net) {
      writeNetworkReport(net, 'reconnect');
      writeFileSync(path.join(net.root, 'reconnection-report.json'), JSON.stringify({ config, trials, summary: summarise() }, null, 2));
    }
  } finally {
    await net?.stop();
  }
});

function listen(p: Participant) {
  p.hh.client.on('signal', s => {
    const payload = (s as { value?: { payload?: { type?: string; message_hash?: Uint8Array } } }).value?.payload;
    if (payload?.type === 'PrivateMessageHint' && payload.message_hash) hints.push({ who: p.name, at: Date.now(), message: b64(payload.message_hash) });
  });
}

type View = { message_hash: ActionHash; content: { state: string; body?: string }; delivery: { status: string } | null };
type Target = { type: 'Enquiry'; listing_hash: ActionHash; guest: ActionHash | null };
let target: Target;
let hostTarget: Target;

const send = async (who: Participant, to: Target, body: string) =>
  b64((await retry(`${who.name} sends`, () => who.hh.call<View>('send_private_message', { target: to, body, message_id: new Uint8Array(randomBytes(16)) }), 60, 500)).message_hash);
const messages = async (who: Participant, to: Target) =>
  (await who.hh.call<{ messages: View[] }>('get_conversation_messages', { target: to, before: null, after: null, limit: 200 })).messages;
const has = async (who: Participant, to: Target, hash: string) => (await messages(who, to)).find(m => b64(m.message_hash) === hash) ?? null;

/** Time from `t0` until `check` holds, polling every 250 ms; fails with the trial so far. */
async function stage(trial: Record<string, unknown>, name: string, t0: number, check: () => Promise<unknown>) {
  try {
    await observe(name, async () => (await check().catch(() => null)) || null, { timeoutMs: STAGE_MS, intervalMs: 250 });
  } catch (e) {
    trial[name] = null;
    trials.push(trial);
    throw new Error(`${name} did not complete within ${STAGE_MS} ms: ${JSON.stringify(trial)} (${e})`);
  }
  trial[name] = Date.now() - t0;
  return trial[name] as number;
}

async function onlineBaseline(t: TestContext, label: string) {
  const trial: Record<string, unknown> = { kind: 'online', label };
  const t0 = Date.now();
  const h = await send(net.host, hostTarget, `online ${label}`);
  await stage(trial, 'online_delivery', t0, async () => (await net.guest.hh.call('sync_private_messages').catch(() => null), await has(net.guest, target, h)));
  // Receipts are written by the recipient's sync (the app runs it in the background). A read alone
  // writes nothing, so the guest keeps syncing here, as it does after an interruption.
  await stage(trial, 'receipt', t0, async () => {
    await net.guest.hh.call('sync_private_messages').catch(() => null);
    const s = (await has(net.host, hostTarget, h))?.delivery?.status;
    return s === 'Delivered' || s === 'Read';
  });
  trials.push(trial);
  t.diagnostic(`recon ${JSON.stringify(trial)}`);
}

/**
 * One interruption: the guest's node goes away (frozen or stopped), the host writes, the node
 * comes back, and each stage of its catch-up is timed from the moment it is back.
 */
async function interruption(t: TestContext, kind: 'freeze' | 'restart', label: string) {
  const trial: Record<string, unknown> = { kind, label, config };
  const urls = async (p: Participant) => peerUrls(await net.nodeOf(p).conductor.admin.agentInfo({ dna_hashes: null }));
  // Every transport address the host knows before the guest goes away (the guest's old one included).
  const knownBefore = await urls(net.host);
  const peerMeta = process.env.RECON_PEER_META === '1' ? samplePeerMeta(await urls(net.guest)) : null;
  if (kind === 'freeze') net.pauseNode('guest');
  else await net.stopNode('guest');
  const away = Date.now();
  const missed = await send(net.host, hostTarget, `while away ${label}`);
  await sleep(config.freeze_ms);
  let back: number;
  if (kind === 'freeze') {
    net.resumeNode('guest');
    back = Date.now();
  } else {
    trial.restart_ms = await net.startNode('guest');
    back = Date.now();
    listen(net.guest);
  }
  trial.away_ms = back - away;

  // Probes: one message from the host every 2 s after the node is back, until one is readable.
  let stopProbes = false;
  const probes: string[] = [];
  const prober = (async () => {
    for (let i = 0; !stopProbes && i < 200; i++) {
      probes.push(await send(net.host, hostTarget, `probe ${label} ${i}`).catch(() => ''));
      await sleep(2000);
    }
  })();
  try {
    await Promise.all([
      kind === 'restart'
        ? stage(trial, 'peer_rediscovery', back, async () => {
            // A restarted node has a new transport address (kitsune2_transport_iroh 0.5 does not keep
            // it): the address the guest knows that nobody knew before. Rediscovered when the host's
            // conductor holds it.
            const fresh = [...(await urls(net.guest))].filter(u => !knownBefore.has(u));
            const hostNow = await urls(net.host);
            return fresh.length > 0 && fresh.some(u => hostNow.has(u));
          })
        : Promise.resolve(),
      stage(trial, 'transport', back, async () => hints.some(h => h.who === 'guest' && h.at >= back)),
      stage(trial, 'publish_after', back, async () => {
        for (const p of probes.filter(Boolean)) if (await has(net.guest, target, p)) return true;
        return false;
      }),
      stage(trial, 'convergence', back, async () => !!(await has(net.guest, target, missed))),
      stage(trial, 'retrieval', back, async () => {
        const s = await net.guest.hh.call<{ new_messages: { message_hash: ActionHash }[] }>('sync_private_messages');
        return s.new_messages.some(m => b64(m.message_hash) === missed) || !!(await has(net.guest, target, missed));
      }),
    ]);
    await stage(trial, 'receipt', back, async () => {
      await net.guest.hh.call('sync_private_messages').catch(() => null);
      const s = (await has(net.host, hostTarget, missed))?.delivery?.status;
      return s === 'Delivered' || s === 'Read';
    });
  } finally {
    stopProbes = true;
    await prober;
    if (peerMeta) trial.peer_meta = await peerMeta.stop(away);
  }
  // A restart's stages are timed from when its cells answer; the conductor's own start-up (which
  // has taken over a minute) is part of the participant's wait, so report the total as well.
  if (kind === 'restart') trial.receipt_from_launch = (trial.restart_ms as number) + (trial.receipt as number);
  trials.push(trial);
  for (const k of ['transport', 'publish_after', 'convergence', 'retrieval', 'receipt', 'peer_rediscovery'] as const) {
    if (typeof trial[k] === 'number') measured(t, net, `recon ${kind} ${label}: ${k}`, trial[k] as number);
  }
  t.diagnostic(`recon ${JSON.stringify(trial)}`);
}

/**
 * Observation only (RECON_PEER_META=1): the peer meta the host's and executor's conductors hold for
 * the guest's address(es), sampled every 2 s; returns each change of the meta keys with its time
 * relative to the interruption.
 */
function samplePeerMeta(guestUrls: Set<string>) {
  const changes: { at_ms: number; who: string; url: string; keys: string[] }[] = [];
  const last = new Map<string, string>();
  let stopped = false;
  let t0 = Date.now();
  const loop = (async () => {
    while (!stopped) {
      for (const [who, p] of [['host', net.host], ['executor', net.ops]] as const) {
        for (const url of guestUrls) {
          const info = await net.nodeOf(p).conductor.admin.peerMetaInfo({ url }).catch(() => null);
          const keys = info ? [...new Set(Object.values(info).flatMap(m => Object.keys(m)))].sort() : ['<error>'];
          const k = `${who} ${url}`;
          if (last.get(k) !== keys.join(',')) {
            last.set(k, keys.join(','));
            changes.push({ at_ms: Date.now() - t0, who, url: url.slice(-12), keys });
          }
        }
      }
      await sleep(2000);
    }
  })();
  return {
    async stop(away: number) {
      stopped = true;
      await loop;
      const shift = away - t0;
      t0 = away;
      return changes.map(c => ({ ...c, at_ms: c.at_ms - shift }));
    },
  };
}

function stats(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { n: s.length, median: mid, worst: s[s.length - 1], best: s[0], all: s };
}
function summarise() {
  const out: Record<string, unknown> = {};
  for (const kind of ['online', 'freeze', 'restart']) {
    const ts = trials.filter(tr => tr.kind === kind);
    const row: Record<string, unknown> = {};
    for (const k of ['online_delivery', 'transport', 'publish_after', 'convergence', 'retrieval', 'receipt', 'peer_rediscovery', 'restart_ms', 'receipt_from_launch']) {
      const xs = ts.map(tr => tr[k]).filter((x): x is number => typeof x === 'number');
      if (xs.length) row[k] = stats(xs);
    }
    out[kind] = row;
  }
  return out;
}

test('RECON: online delivery, then repeated freezes and restarts of the guest node, each catch-up stage measured', async t => {
  const listing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Reconnection loft',
      description: 'Network reliability test listing. HHT test credits only.',
      location: LONDON,
      max_guests: 2,
      currency: 'GBP',
      cancellation_policy: 'Moderate',
      property_type: 'Loft',
      nightly_price: 50,
    }),
  );
  await retry('listing reaches the guest', async () => {
    const r = await net.guest.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', { center: LONDON, radius_km: 5, method: 'Both' });
    if (!r.matches.some(m => b64(m.listing_hash) === b64(listing))) throw new Error('not yet');
  }, 240, 500);
  target = { type: 'Enquiry', listing_hash: listing, guest: null };
  hostTarget = { type: 'Enquiry', listing_hash: listing, guest: net.guest.key };
  await send(net.guest, target, 'hello (opens the enquiry)');
  await retry('host sees the enquiry', async () => {
    if (!(await messages(net.host, hostTarget)).length) throw new Error('not yet');
  }, 240, 500);
  t.diagnostic(`recon config ${JSON.stringify(config)}`);

  for (let i = 0; i < 3; i++) await onlineBaseline(t, `b${i}`);
  for (let i = 0; i < config.freezes; i++) {
    await interruption(t, 'freeze', `f${i}`);
    await onlineBaseline(t, `after-f${i}`);
  }
  for (let i = 0; i < config.restarts; i++) {
    await interruption(t, 'restart', `r${i}`);
    await onlineBaseline(t, `after-r${i}`);
  }
  const summary = summarise();
  t.diagnostic(`recon summary ${JSON.stringify(summary)}`);
  assert.ok(trials.length >= 3 + 2 * (config.freezes + config.restarts));
});
