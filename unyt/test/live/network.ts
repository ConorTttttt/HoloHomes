/**
 * Helpers for the multi-conductor network suites (13 and 14). See docs/MULTI_CONDUCTOR_TESTING.md.
 *
 * Everything here waits for observed state. A wait that succeeds reports how long it took (a
 * propagation or recovery time); a wait that times out fails with every state it saw.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import type { BookingLifecycleSummary, BookingPaymentView } from '../../lib/escrow.ts';
import { HOLOHOMES_HAPP, type Participant } from '../../lib/stack.ts';
import { cgroupMemoryPeakMb, observe, startTopology, type Topology } from '../../lib/topology.ts';
import { sleep } from './helpers.ts';

export const LONDON = { lat: 51.5072, lng: -0.1276 };
export const hashOf = (record: unknown): ActionHash => (record as { signed_action: { hashed: { hash: ActionHash } } }).signed_action.hashed.hash;

export async function liveTopology(label: string): Promise<Topology> {
  const root = mkdtempSync(path.join(process.env.HC_TMP ?? os.tmpdir(), `hh-net-${label}-`));
  return startTopology({ root, log: process.env.VERBOSE ? m => console.log(`[${label}] ${m}`) : undefined });
}

/** Records a measurement on the topology and prints it as a `# net ...` diagnostic. */
export function measured(t: TestContext, net: Topology, what: string, ms: number) {
  net.measurements.push({ what, ms, at: new Date().toISOString() });
  t.diagnostic(`net ${what}: ${ms} ms`);
}

/** `observe`, recorded on the topology and reported. */
export async function waitFor<T>(
  t: TestContext,
  net: Topology,
  what: string,
  check: () => Promise<T | null | undefined | false>,
  timeoutMs = 120_000,
): Promise<{ value: T; ms: number }> {
  const r = await observe(what, check, { timeoutMs, intervalMs: 200 });
  measured(t, net, what, r.ms);
  return r;
}

export type Seen = { ms: number; status: string; escrow: string; payment: string | null; actions: string[]; holds: boolean };
export const enabled = (lc: BookingLifecycleSummary) =>
  Object.entries(lc.actions)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .sort();
export const MONEY_ACTIONS = ['can_pay', 'can_escrow_cancel', 'can_check_in', 'can_check_out', 'can_dispute'];

/**
 * Reads `who`'s lifecycle of `request` every 200 ms until `done` holds, recording every distinct
 * state (so a transient wrong state is caught, not just the last one). A booking not yet visible
 * to `who` reads as nothing and is retried.
 */
async function watchLoop(
  who: Participant,
  request: ActionHash,
  done: (lc: BookingLifecycleSummary) => boolean,
  opts: { timeoutMs?: number; t0?: number },
) {
  const t0 = opts.t0 ?? Date.now();
  const limit = opts.timeoutMs ?? 120_000;
  const seen: Seen[] = [];
  let lastError: string | null = null;
  for (;;) {
    let lc: BookingLifecycleSummary | null = null;
    try {
      lc = (await who.hh.getBooking(request))?.lifecycle ?? null;
    } catch (e) {
      lastError = String((e as Error)?.message ?? e);
    }
    if (lc) {
      const s: Seen = { ms: Date.now() - t0, status: lc.status, escrow: lc.escrow, payment: lc.payment_status, actions: enabled(lc), holds: lc.holds_dates };
      const last = seen.at(-1);
      if (!last || last.status !== s.status || last.escrow !== s.escrow || last.payment !== s.payment || last.actions.join() !== s.actions.join() || last.holds !== s.holds) {
        seen.push(s);
      }
      if (done(lc)) return { seen, ms: s.ms, lc, timedOut: false as const, lastError };
    }
    if (Date.now() - t0 > limit) return { seen, ms: Date.now() - t0, lc: null, timedOut: true as const, lastError };
    await sleep(200);
  }
}

export async function watch(who: Participant, request: ActionHash, done: (lc: BookingLifecycleSummary) => boolean, opts: { timeoutMs?: number; t0?: number } = {}) {
  const r = await watchLoop(who, request, done, opts);
  if (r.timedOut) {
    throw new Error(`${who.name} never reached the expected state in ${opts.timeoutMs ?? 120_000} ms; saw ${JSON.stringify(r.seen)}${r.lastError ? ` (last error: ${r.lastError})` : ''}`);
  }
  return { seen: r.seen, ms: r.ms, lc: r.lc };
}

/** `watch`, but a timeout returns what was seen (`lc: null`, `timedOut: true`) instead of failing. */
export const watchUpTo = (who: Participant, request: ActionHash, done: (lc: BookingLifecycleSummary) => boolean, opts: { timeoutMs: number; t0?: number }) =>
  watchLoop(who, request, done, opts);

/** States in which no acceptance is visible to the reader yet (escrow is reported `NotApplicable` there). */
export const UNDECIDED = new Set(['Requested', 'Withdrawn', 'Declined']);

/**
 * An escrow booking must never look like a booking without escrow, and payment is offered only
 * against visible terms. Before the reader can see the acceptance at all it reads the booking as
 * a request (`Requested`, escrow `NotApplicable`): on independent conductors that is the normal
 * propagation delay, not a reading of the acceptance. From the first state that reflects the
 * acceptance onwards, `NotApplicable` is a failure.
 */
export function assertNeverFree(seen: Seen[], who: string) {
  for (const s of seen) {
    if (s.status === 'AcceptedNoEscrow' || (s.escrow === 'NotApplicable' && !UNDECIDED.has(s.status))) {
      throw new Error(`${who} saw an escrow booking as one without escrow: ${JSON.stringify(seen)}`);
    }
    if (s.actions.includes('can_pay') && s.escrow !== 'Escrow') throw new Error(`${who} was offered payment without terms: ${JSON.stringify(seen)}`);
  }
}

/** A booking accepted without escrow never offers anything that moves money. */
export function assertNoMoneyActions(seen: Seen[], who: string) {
  for (const s of seen) {
    if (s.actions.some(a => MONEY_ACTIONS.includes(a))) throw new Error(`${who} was offered a money action: ${JSON.stringify(seen)}`);
  }
}

type BusyRange = { check_in: number; check_out: number };
export const busy = (who: Participant, listing: ActionHash) => who.hh.call<BusyRange[]>('get_busy_ranges_for_listing', listing);
export const covers = (ranges: BusyRange[], checkIn: number, checkOut: number) => ranges.some(r => r.check_in === checkIn && r.check_out === checkOut);

/** Waits until `who`'s calendar holds (or no longer holds) exactly these dates. */
export function calendar(t: TestContext, net: Topology, who: Participant, listing: ActionHash, checkIn: number, checkOut: number, held: boolean, label = '') {
  return waitFor(t, net, `${who.name}'s calendar ${held ? 'holds' : 'releases'} the dates${label ? ` (${label})` : ''}`, async () =>
    covers(await busy(who, listing), checkIn, checkOut) === held || null,
  );
}

/** The transport URLs (one per conductor) in a conductor's peer store, from its agent infos. */
export function peerUrls(agentInfos: string[]): Set<string> {
  const urls = new Set<string>();
  const visit = (v: unknown) => {
    if (typeof v === 'string') {
      if (v.startsWith('{')) {
        try {
          visit(JSON.parse(v));
        } catch {
          /* not JSON */
        }
      }
      return;
    }
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k === 'url' && typeof x === 'string') urls.add(x);
        else visit(x);
      }
    }
  };
  agentInfos.forEach(visit);
  return urls;
}

/** The payment view `who` holds once `ready` holds (terms arrive over the network). */
export function paymentSeen(t: TestContext, net: Topology, who: Participant, request: ActionHash, what: string, ready: (v: BookingPaymentView) => boolean = () => true, timeoutMs = 120_000) {
  return waitFor(
    t,
    net,
    what,
    async () => {
      const v = await who.hh.getBookingPayment(request);
      return v && ready(v) ? v : null;
    },
    timeoutMs,
  );
}

/** Writes every measurement and the memory peaks to <root>/network-report.json, and prints a summary. */
export function writeNetworkReport(net: Topology, label: string) {
  const report = {
    suite: label,
    network_seed: net.networkSeed,
    // The hApp under test, to match the report with a build manifest (dist/holohomes-manifest.json).
    happ: { file: path.basename(HOLOHOMES_HAPP), sha256: createHash('sha256').update(readFileSync(HOLOHOMES_HAPP)).digest('hex') },
    conductors: [...net.nodes.values()].map(n => ({ name: n.name, data_dir: n.dataDir, participants: n.participants.map(p => p.name) })),
    measurements: net.measurements,
    memory_peak: net.memoryPeak(),
    cgroup_memory_peak_mb: cgroupMemoryPeakMb(),
  };
  const file = path.join(net.root, 'network-report.json');
  writeFileSync(file, JSON.stringify(report, null, 2));
  const dir = process.env.HH_NET_REPORT_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, `network-report-${label}.json`), JSON.stringify(report, null, 2));
  }
  console.log(`# net report ${label}: ${file}`);
  console.log(`# net memory peak (MB, RSS): ${JSON.stringify(report.memory_peak)}; cgroup peak ${report.cgroup_memory_peak_mb ?? 'n/a'} MB`);
}
