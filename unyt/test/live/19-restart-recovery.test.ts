/**
 * Restart recovery, stage by stage (docs/RESTART_RECOVERY.md).
 *
 * The standalone booking suite restarts BOTH participants (guest stops, host stops, host starts,
 * guest starts) while the operator/executor stays up, then times a message the host sends. That
 * took 85-90 s. This test reproduces exactly that sequence on independent conductors (executor,
 * host, guest; the same conductor configuration as the standalone launcher) and times every stage
 * separately, over repeated trials:
 *
 *   ready / admin / appInterface   conductor process start-up (databases, in-process keystore)
 *   apps / appSockets / cells       installed-app discovery, app websockets reconnected, cells answer
 *   own_url                        the node holds its own agent info with a transport URL (relay
 *                                  registered, agent info signed)
 *   rediscovery                    each other node holds that new URL (bootstrap poll)
 *   full_arc                       the node declares its full storage arc again (kitsune2 0.5.1 starts
 *                                  every join, restarts included, at an empty arc: until then it is
 *                                  no authority, peers do not publish to it and its reads go out)
 *   old_url_retired_at_executor    after the stop, the executor no longer holds a live agent info
 *                                  for the old address (null: still held 3 s after the stops; no
 *                                  tombstone was observed after SIGINT or SIGTERM stops)
 *   marks                          every unresponsive mark any node sets on another's URL, and when
 *                                  it clears (kitsune2 peer meta, read through the admin API)
 *   sync_ok                        the first sync_private_messages that completes without error
 *                                  (DHT query availability as the app sees it)
 *   probes                         a message every 5 s in each direction; per probe the time from
 *                                  send until the recipient can read it (the UI's drawer read)
 *   receipt                        the first host probe shows Delivered to the host
 *
 * A trial ends when two consecutive probes in each direction arrived within 5 s, or after
 * RESTART_STAGE_MS (default 300 s). Nothing is hidden by a timeout: incomplete stages are null.
 *
 * Environment: RESTART_TRIALS (default 5), RESTART_KINDS (comma list of dual|guest|host, default
 * dual), and every HOLOHOMES_* network variable (NETWORK_DEFAULTS).
 */
import { randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import type { Participant } from '../../lib/stack.ts';
import { NETWORK_DEFAULTS } from '../../lib/conductor.ts';
import type { NetNode, Topology } from '../../lib/topology.ts';
import { b64, retry, sleep } from './helpers.ts';
import { hashOf, liveTopology, LONDON, writeNetworkReport } from './network.ts';

let net: Topology;
const trials: Record<string, unknown>[] = [];
const eff = (name: keyof typeof NETWORK_DEFAULTS) => process.env[name] || `${NETWORK_DEFAULTS[name]} (HoloHomes default)`;
const config = {
  bootstrap_poll_max_ms: eff('HOLOHOMES_BOOTSTRAP_POLL_MAX_MS'),
  min_publish_interval_ms: eff('HOLOHOMES_MIN_PUBLISH_INTERVAL_MS'),
  request_timeout_s: eff('HOLOHOMES_REQUEST_TIMEOUT_S'),
  agent_info_refresh_ms: eff('HOLOHOMES_AGENT_INFO_REFRESH_MS'),
  gossip_initiate_ms: process.env.HOLOHOMES_GOSSIP_INITIATE_MS ?? 'default (120000)',
  rust_log: process.env.RUST_LOG ?? 'warn',
  trials: Number(process.env.RESTART_TRIALS ?? 5),
  kinds: (process.env.RESTART_KINDS ?? 'dual').split(',').map(s => s.trim()).filter(Boolean),
  stage_ms: Number(process.env.RESTART_STAGE_MS ?? 300_000),
};

before(async () => {
  net = await liveTopology('restart');
});
after(async () => {
  try {
    if (net) {
      writeNetworkReport(net, 'restart');
      writeFileSync(path.join(net.root, 'restart-report.json'), JSON.stringify({ config, trials, summary: summarise(), memory_peak: net.memoryPeak() }, null, 2));
    }
  } finally {
    await net?.stop();
  }
});

type View = { message_hash: ActionHash; delivery: { status: string } | null };
type Target = { type: 'Enquiry'; listing_hash: ActionHash; guest: ActionHash | null };
let guestTarget: Target;
let hostTarget: Target;

const send = async (who: Participant, to: Target, body: string) =>
  b64((await who.hh.call<View>('send_private_message', { target: to, body, message_id: new Uint8Array(randomBytes(16)) })).message_hash);
const read = async (who: Participant, to: Target) =>
  (await who.hh.call<{ messages: View[] }>('get_conversation_messages', { target: to, before: null, after: null, limit: 200 })).messages;

/** Agent infos a node holds: url, creation time, storage arc and tombstone flag per kitsune agent id. */
type Info = { agent: string; url: string | null; createdAt: number; arc: string; tombstone: boolean };
async function infos(node: NetNode): Promise<Info[]> {
  const raw = await node.conductor.admin.agentInfo({ dna_hashes: null });
  return raw.map(r => {
    const outer = JSON.parse(r) as { agentInfo: string };
    const inner = JSON.parse(outer.agentInfo) as { agent: string; url?: string | null; createdAt: string | number; storageArc?: unknown; isTombstone?: boolean };
    return { agent: inner.agent, url: inner.url ?? null, createdAt: Math.floor(Number(inner.createdAt) / 1000), arc: JSON.stringify(inner.storageArc ?? null), tombstone: !!inner.isTombstone };
  });
}
/** The executor's own declared arc: it never restarts, so this is what "full arc" looks like here. */
async function fullArc(): Promise<string> {
  const ex = node('executor');
  const mine = new Set(agentsOf(ex));
  return (await infos(ex)).find(i => mine.has(i.agent) && !i.tombstone)?.arc ?? 'unknown';
}
/** kitsune2 agent id of a Holochain agent key: its 32 core bytes, base64url without padding. */
const kAgent = (key: Uint8Array) => Buffer.from(key.slice(3, 35)).toString('base64url');
const node = (name: string) => net.nodes.get(name)!;
const agentsOf = (n: NetNode) => n.participants.map(p => kAgent(p.key)).concat(n.unytOnly.map(u => kAgent(u.key)));

/** Unresponsive marks `observer` holds for `url` (kitsune2 peer meta). */
async function unresponsive(observer: NetNode, url: string): Promise<boolean> {
  const meta = await observer.conductor.admin.peerMetaInfo({ url });
  return Object.values(meta).some(perDna => Object.keys(perDna).some(k => k.includes('unresponsive')));
}

/** Transport events in a node's conductor log since `since` (ms epoch), as ms after `since`. */
const PATTERNS: Record<string, RegExp> = {
  unknown_relay: /Peer is on unknown relay/,
  before_relay_known: /Outbound connection attempted before relay address is known/,
  connect_timeout: /iroh connect timed out/,
  no_peers: /NoPeersForLocation/,
  request_timeout: /likely response timeout|response channel dropped/,
  established: /Connection established/,
  gossip_round_timeout: /round timed out/,
};
function logEvents(n: NetNode, since: number): Record<string, { count: number; first: number | null; last: number | null }> {
  const out: Record<string, { count: number; first: number | null; last: number | null }> = {};
  for (const k of Object.keys(PATTERNS)) out[k] = { count: 0, first: null, last: null };
  let text = '';
  try {
    text = readFileSync(path.join(n.dataDir, 'conductor.log'), 'utf8');
  } catch {
    return out;
  }
  for (const line of text.split('\n')) {
    const m = /(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)/.exec(line.replace(/\x1b\[[0-9;]*m/g, ''));
    if (!m) continue;
    const at = Date.parse(m[1]) - since;
    if (at < 0) continue;
    for (const [k, re] of Object.entries(PATTERNS)) {
      if (!re.test(line)) continue;
      const e = out[k];
      e.count++;
      e.first ??= at;
      e.last = at;
    }
  }
  return out;
}

async function restartTrial(t: TestContext, kind: string, label: string) {
  const restarted = kind === 'dual' ? ['host', 'guest'] : [kind];
  const trial: Record<string, unknown> = { kind, label };
  const before = new Map<string, Set<string>>();
  for (const n of ['executor', 'host', 'guest']) before.set(n, new Set((await infos(node(n))).map(i => i.url).filter((u): u is string => !!u)));
  const ownBefore = new Map<string, Set<string>>();
  for (const n of restarted) {
    const mine = new Set(agentsOf(node(n)));
    ownBefore.set(n, new Set((await infos(node(n))).filter(i => mine.has(i.agent) && i.url).map(i => i.url as string)));
  }
  const full = await fullArc();
  trial.full_arc = full;
  const stoppedAt = Date.now();
  // The standalone suite's order: guest stops, host stops, host starts, guest starts.
  if (restarted.includes('guest')) await net.stopNode('guest');
  if (restarted.includes('host')) await net.stopNode('host');
  // Did the clean shutdown retire the old addresses? The executor's view, from the first stop.
  const retired: Record<string, number | null> = {};
  for (let waited = 0; waited <= 3_000; waited += 250) {
    const held = await infos(node('executor')).catch(() => []);
    for (const n of restarted) {
      if (retired[n] !== undefined && retired[n] !== null) continue;
      // Only the node's own addresses: `before` also holds every peer's, the executor's included.
      const own = ownBefore.get(n)!;
      const live = held.some(i => i.url !== null && own.has(i.url) && !i.tombstone);
      retired[n] = live ? null : Date.now() - stoppedAt;
    }
    if (restarted.every(n => retired[n] !== null)) break;
    await sleep(250);
  }
  trial.old_url_retired_at_executor = retired;
  if (restarted.includes('host')) await net.startNode('host');
  if (restarted.includes('guest')) await net.startNode('guest');
  const back = Date.now();
  trial.offline_ms = back - stoppedAt;
  const starts: Record<string, unknown> = {};
  for (const n of restarted) starts[n] = { ...node(n).lastStart, launchedAt: undefined, launched_before_back: back - node(n).lastStart!.launchedAt };
  trial.startup = starts;

  // Stages, all in ms after `back` (both restarted nodes answer zome calls).
  const at = () => Date.now() - back;
  const stages: Record<string, number | null> = {};
  const marks: { observer: string; target: string; set: number | null; cleared: number | null }[] = [];
  const probes: { from: string; sent: number; arrived: number | null; hash: string }[] = [];
  const sendErrors: { from: string; at: number; error: string }[] = [];
  const syncs: { who: string; at: number; ms: number; error: string | null }[] = [];
  let done = false;
  const deadline = back + config.stage_ms;

  const freshUrl = new Map<string, string>();
  const watcher = (async () => {
    while (!done && Date.now() < deadline) {
      for (const n of restarted) {
        if (freshUrl.has(n)) continue;
        const mine = new Set(agentsOf(node(n)));
        const own = (await infos(node(n)).catch(() => [])).find(i => mine.has(i.agent) && i.url && !before.get(n)!.has(i.url));
        if (own?.url) {
          freshUrl.set(n, own.url);
          stages[`own_url_${n}`] = at();
        }
      }
      for (const n of restarted) {
        if (stages[`full_arc_${n}`] !== undefined) continue;
        const mine = new Set(agentsOf(node(n)));
        const own = (await infos(node(n)).catch(() => [])).find(i => mine.has(i.agent) && !i.tombstone && i.url === freshUrl.get(n));
        if (own && own.arc === full) stages[`full_arc_${n}`] = at();
      }
      for (const n of restarted) {
        const url = freshUrl.get(n);
        if (!url) continue;
        for (const o of ['executor', 'host', 'guest'].filter(x => x !== n)) {
          const key = `rediscovery_${o}_knows_${n}`;
          if (stages[key] !== undefined) continue;
          if ((await infos(node(o)).catch(() => [])).some(i => i.url === url)) stages[key] = at();
        }
      }
      // Unresponsive marks on every current URL of every other node.
      for (const o of ['executor', 'host', 'guest']) {
        for (const tgt of ['executor', 'host', 'guest'].filter(x => x !== o)) {
          const url = freshUrl.get(tgt) ?? [...before.get(tgt)!][0];
          if (!url) continue;
          const isMarked = await unresponsive(node(o), url).catch(() => false);
          const open = marks.find(m => m.observer === o && m.target === tgt && m.cleared === null);
          if (isMarked && !open) marks.push({ observer: o, target: tgt, set: at(), cleared: null });
          if (!isMarked && open) open.cleared = at();
        }
      }
      await sleep(500);
    }
  })();
  const syncer = (async () => {
    // The app's background poll: a sync every 5 s on each side.
    while (!done && Date.now() < deadline) {
      await Promise.all([net.guest, net.host].map(async p => {
        const t0 = Date.now();
        try {
          await p.hh.call('sync_private_messages');
          syncs.push({ who: p.name, at: t0 - back, ms: Date.now() - t0, error: null });
          if (stages[`sync_ok_${p.name}`] === undefined) stages[`sync_ok_${p.name}`] = at();
        } catch (e) {
          syncs.push({ who: p.name, at: t0 - back, ms: Date.now() - t0, error: String(e).slice(0, 160) });
        }
      }));
      await sleep(5000);
    }
  })();
  const sender = (async () => {
    for (let i = 0; !done && Date.now() < deadline; i++) {
      await Promise.all(
        ([['host', net.host, hostTarget], ['guest', net.guest, guestTarget]] as const).map(async ([from, p, to]) => {
          const sent = at();
          try {
            probes.push({ from, sent, arrived: null, hash: await send(p, to, `restart ${label} ${from} ${i}`) });
          } catch (e) {
            sendErrors.push({ from, at: sent, error: String(e).slice(0, 160) });
          }
        }),
      );
      await sleep(5000);
    }
  })();
  const steady = (from: string) => {
    const ps = probes.filter(p => p.from === from).sort((a, b) => a.sent - b.sent);
    for (let i = 1; i < ps.length; i++) {
      const ok = (p: (typeof ps)[number]) => p.arrived !== null && p.arrived - p.sent <= 5000;
      if (ok(ps[i - 1]) && ok(ps[i])) return true;
    }
    return false;
  };
  const reader = (async () => {
    while (!done && Date.now() < deadline) {
      const [g, h] = await Promise.all([read(net.guest, guestTarget).catch(() => []), read(net.host, hostTarget).catch(() => [])]);
      const gs = new Set(g.map(m => b64(m.message_hash)));
      const hs = new Map(h.map(m => [b64(m.message_hash), m.delivery?.status ?? null]));
      for (const p of probes) {
        if (p.arrived !== null) continue;
        if ((p.from === 'host' && gs.has(p.hash)) || (p.from === 'guest' && hs.has(p.hash))) p.arrived = at();
      }
      const firstHost = probes.filter(p => p.from === 'host').sort((a, b) => a.sent - b.sent)[0];
      if (firstHost && stages.receipt_first_host_probe === undefined) {
        const s = hs.get(firstHost.hash);
        if (s === 'Delivered' || s === 'Read') stages.receipt_first_host_probe = at();
      }
      if (steady('host') && steady('guest') && stages.receipt_first_host_probe !== undefined && restarted.every(n => stages[`full_arc_${n}`] !== undefined)) done = true;
      await sleep(1000);
    }
    done = true;
  })();
  await Promise.all([watcher, syncer, sender, reader]);

  const first = (from: string) => probes.filter(p => p.from === from && p.arrived !== null).sort((a, b) => a.arrived! - b.arrived!)[0];
  stages.first_host_to_guest = first('host')?.arrived ?? null;
  stages.first_guest_to_host = first('guest')?.arrived ?? null;
  const steadyFrom = (from: string) => {
    const ps = probes.filter(p => p.from === from).sort((a, b) => a.sent - b.sent);
    const i = ps.findIndex(p => p.arrived !== null && p.arrived - p.sent <= 5000);
    return i < 0 ? null : ps[i].sent;
  };
  stages.fast_delivery_from_host = steadyFrom('host');
  stages.fast_delivery_from_guest = steadyFrom('guest');
  trial.stages = stages;
  trial.marks = marks;
  trial.probes = probes.map(p => ({ from: p.from, sent: p.sent, latency: p.arrived === null ? null : p.arrived - p.sent }));
  trial.send_errors = sendErrors;
  trial.sync_errors = syncs.filter(s => s.error);
  trial.slow_syncs = syncs.filter(s => !s.error && s.ms > 2000).map(s => ({ who: s.who, at: s.at, ms: s.ms }));
  trial.log = Object.fromEntries(['executor', 'host', 'guest'].map(n => [n, logEvents(node(n), back)]));
  trial.complete = done && stages.first_host_to_guest !== null;
  trials.push(trial);
  t.diagnostic(`restart ${JSON.stringify(trial)}`);
}

function stats(xs: number[]) {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { n: s.length, median: mid, min: s[0], max: s[s.length - 1], all: s };
}
function summarise() {
  const out: Record<string, unknown> = {};
  for (const kind of config.kinds) {
    const ts = trials.filter(tr => tr.kind === kind);
    const keys = new Set(ts.flatMap(tr => Object.keys(tr.stages as object)));
    const row: Record<string, unknown> = { failures: ts.filter(tr => !tr.complete).length };
    for (const k of keys) {
      const xs = ts.map(tr => (tr.stages as Record<string, number | null>)[k]).filter((x): x is number => typeof x === 'number');
      row[k] = stats(xs);
    }
    out[kind] = row;
  }
  return out;
}

test('RESTART: dual participant restart with the executor online, every recovery stage measured', async t => {
  const listing = hashOf(
    await net.host.hh.call('create_listing', {
      title: 'Restart recovery loft',
      description: 'Restart recovery test listing. HHT test credits only.',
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
  guestTarget = { type: 'Enquiry', listing_hash: listing, guest: null };
  hostTarget = { type: 'Enquiry', listing_hash: listing, guest: net.guest.key };
  await send(net.guest, guestTarget, 'hello (opens the enquiry)');
  await retry('host sees the enquiry', async () => {
    if (!(await read(net.host, hostTarget)).length) throw new Error('not yet');
  }, 240, 500);
  t.diagnostic(`restart config ${JSON.stringify(config)}`);

  for (let i = 0; i < config.trials; i++) {
    for (const kind of config.kinds) {
      await restartTrial(t, kind, `${kind}-${i}`);
      // Let every quarantine clear before the next trial (agent info refresh plus a bootstrap poll).
      await sleep(30_000);
    }
  }
  t.diagnostic(`restart summary ${JSON.stringify(summarise())}`);
  assert.equal(trials.length, config.trials * config.kinds.length);
});
