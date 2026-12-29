/**
 * A diagnostic report for a supervised HoloHomes Test participant (docs/ALPHA_TESTER_GUIDE.md):
 * versions, DNA identity, connection and synchronisation state, booking lifecycle states, wallet
 * state and recent conductor errors, for the person running the test.
 *
 *   npm run diagnose -w unyt -- --name guest [--data <dir>] [--connection-file <file>] [--out <file>]
 *   npm run diagnose -w unyt -- --name operator --data <operator dir>
 *
 * Run it on the participant's own machine while its node is running (it also reports a node that is
 * not running). It writes holohomes-diagnostics-<name>-<time>.json in the current directory and
 * prints a summary. Read the file before sending it.
 *
 * Read-only: it reuses the local connection file's credentials (as the UI does), so it authorises
 * nothing and writes nothing to the source chains. Left out of the report: signing keys, tokens and
 * capability secrets, message and review text, notes, listing titles and addresses, network
 * addresses and full agent keys or hashes (shortened to 8 characters, enough to match two reports).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AdminWebsocket, AppWebsocket, decodeHashFromBase64, encodeHashToBase64, setSigningCredentials, type CellId } from '@holochain/client';
import { resolveHolochainBin } from '../lib/conductor.ts';
import type { BookingViewWithLifecycle } from '../lib/escrow.ts';
import { UNYT_DIR } from '../lib/library.ts';
import { UnytClient } from '../lib/transactor.ts';
import { identityFile } from '../../scripts/dna-identity.mjs';

const REPO_ROOT = path.resolve(UNYT_DIR, '..');
const ORIGIN = 'holohomes-diagnostics';
const fromCaller = (p: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), p);
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

const name = arg('--name');
if (!name) {
  console.error('usage: npm run diagnose -w unyt -- --name <guest|host|operator> [--data <dir>] [--connection-file <file>] [--out <file>]');
  process.exit(2);
}
const isOperator = name === 'operator';
const agentName = isOperator ? 'holohomes-ops' : name;
const dataDir = fromCaller(arg('--data') ?? path.join(UNYT_DIR, '.devnet', isOperator ? 'node-operator' : `node-${name}`));
const connFile = fromCaller(arg('--connection-file') ?? (isOperator ? path.join(dataDir, 'devnet.json') : path.join(UNYT_DIR, '.devnet', 'devnet.json')));

/** Hashes, keys and addresses are shortened or removed before anything reaches the report. */
const short = (h: string | null | undefined) => (h ? `${h.slice(0, 8)}…` : null);
const HASH = /u[hH]C[A-Za-z0-9_-]{4}[A-Za-z0-9_-]{30,}/g;
const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g;
const scrub = (line: string) =>
  line
    .replace(HASH, h => `${h.slice(0, 8)}…`)
    .replace(IPV4, '<address>')
    .replaceAll(os.homedir(), '~')
    .replace(/\x1b\[[0-9;]*m/g, '')
    .slice(0, 400);
const tryRun = (cmd: string, args: string[]) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).trim();
  } catch {
    return null;
  }
};
const readJson = (f: string) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null);
const errorText = (e: unknown) => scrub(e instanceof Error ? e.message : String(e));

const report: Record<string, unknown> = {
  schema: 'holohomes-diagnostics/1',
  generatedAt: new Date().toISOString(),
  participant: name,
  notice: 'HoloHomes Test diagnostics. Contains no keys, credentials, messages or addresses; agent keys and hashes are shortened.',
};

// ── Versions ───────────────────────────────────────────────────────────────────────────────
const pkg = readJson(path.join(REPO_ROOT, 'package.json'));
const status = tryRun('git', ['-C', REPO_ROOT, 'status', '--porcelain', '--untracked-files=no']);
report.versions = {
  holohomes: pkg?.version ?? null,
  checkoutCommit: tryRun('git', ['-C', REPO_ROOT, 'rev-parse', '--short=12', 'HEAD']),
  checkoutModified: status === null ? null : status.length > 0,
  holochain: tryRun(resolveHolochainBin(), ['--version'])?.replace(/^holochain /, '') ?? null,
  node: process.versions.node,
  unyt: existsSync(path.join(UNYT_DIR, 'vendor', 'VERSION')) ? readFileSync(path.join(UNYT_DIR, 'vendor', 'VERSION'), 'utf8').trim() : null,
  platform: `${os.platform()} ${os.release()} ${os.arch()}`,
  memoryGb: { total: +(os.totalmem() / 1024 ** 3).toFixed(1), free: +(os.freemem() / 1024 ** 3).toFixed(1) },
};

// ── Network membership (public facts the node recorded when it joined) ──────────────────────
const marker = readJson(path.join(dataDir, isOperator ? 'network.json' : 'holohomes-node.json'));
const identity = readJson(identityFile());
report.network = marker
  ? {
      dataDirectory: 'present',
      // The seed names the network (network.json is shared with every participant); it is not a secret.
      networkSeed: marker.networkSeed ?? null,
      happSha256: short(marker.happSha256 ?? marker.holohomes?.happSha256),
      dnaIdentity: marker.dnaIdentity ?? marker.holohomes?.dnaIdentity ?? null,
      canonicalDnaIdentity: identity?.dnaHash ?? null,
      dnaIsCanonical: (marker.dnaIdentity ?? marker.holohomes?.dnaIdentity) === identity?.dnaHash,
    }
  : { dataDirectory: existsSync(dataDir) ? 'present, not joined to a network' : 'not found', looked_in: scrub(dataDir) };

// ── Recent conductor problems ──────────────────────────────────────────────────────────────
const logFile = path.join(dataDir, 'conductor.log');
if (existsSync(logFile)) {
  const st = statSync(logFile);
  // The last 2 MB is plenty for recent errors, and keeps a long-running node's log cheap to read.
  const fd = readFileSync(logFile);
  const tail = fd.subarray(Math.max(0, fd.length - 2 * 1024 * 1024)).toString('utf8').split('\n');
  // Grouped by level, module and message: one repeated warning must not hide a different error.
  const groups = new Map<string, { level: string; module: string; message: string; count: number; first: string; last: string; note?: string }>();
  let problems = 0;
  for (const raw of tail) {
    const line = scrub(raw);
    const m = line.match(/^(\S+)\s+(ERROR|WARN)\s+([\w:]+):\s*(?:\S+\.rs:\d+:\s*)?(.*)$/);
    if (!m) continue;
    problems++;
    const [, at, level, module, rest] = m;
    const message = rest.replace(/\d+/g, 'N').slice(0, 120);
    const key = `${level} ${module} ${message}`;
    const g = groups.get(key) ?? { level, module, message: rest.slice(0, 300), count: 0, first: at, last: at };
    g.count++;
    g.last = at;
    if (/NoPeersForLocation/.test(rest)) g.note = 'normal while this node has no peers yet (just after starting)';
    groups.set(key, g);
  }
  report.conductorLog = {
    sizeMb: +(st.size / 1024 ** 2).toFixed(1),
    lastWrite: st.mtime.toISOString(),
    errorsAndWarningsInTail: problems,
    errors: [...groups.values()].filter(g => g.level === 'ERROR').length,
    groups: [...groups.values()].sort((a, b) => (a.level === b.level ? b.last.localeCompare(a.last) : a.level === 'ERROR' ? -1 : 1)).slice(0, 20),
  };
} else {
  report.conductorLog = { found: false };
}

// ── Live state ─────────────────────────────────────────────────────────────────────────────
interface ConnApp {
  appId: string;
  token: number[];
  cells: { role: string; cellId: [string, string]; capSecret: number[]; signingKey: number[]; keyPair: { publicKey: number[]; privateKey: number[] } }[];
}
const conn = readJson(connFile) as { adminPort: number; appPort: number; agents: Record<string, { pubKey: string; holohomes?: ConnApp; unyt?: ConnApp }> } | null;

async function live() {
  if (!conn) return { conductor: `no connection file (${scrub(connFile)}): is this node started with net:join or net:operator?` };
  const agent = conn.agents[agentName];
  if (!agent) return { conductor: `the connection file has no participant "${agentName}" (it has: ${Object.keys(conn.agents).join(', ')})` };
  const out: Record<string, unknown> = { agent: short(agent.pubKey) };

  let admin: AdminWebsocket;
  try {
    admin = await AdminWebsocket.connect({ url: new URL(`ws://127.0.0.1:${conn.adminPort}`), wsClientOptions: { origin: ORIGIN }, defaultTimeout: 20_000 });
  } catch (e) {
    out.conductor = `not reachable (${errorText(e)}): start the node again with the same command`;
    return out;
  }
  out.conductor = 'running';
  try {
    const apps = await admin.listApps({});
    out.apps = apps
      .filter(a => a.installed_app_id.endsWith(`-${agentName}`))
      .map(a => ({
        app: a.installed_app_id,
        status: a.status.type,
        cells: Object.entries(a.cell_info).flatMap(([role, cells]) =>
          cells.filter(c => c.type === 'provisioned').map(c => ({ role, dna: short(encodeHashToBase64((c.value as { cell_id: CellId }).cell_id[0])) })),
        ),
      }));
    const dnas = apps
      .filter(a => a.installed_app_id.endsWith(`-${agentName}`))
      .flatMap(a => Object.values(a.cell_info).flat())
      .filter(c => c.type === 'provisioned')
      .map(c => (c.value as { cell_id: CellId }).cell_id[0]);
    const sync: Record<string, unknown> = {};
    for (const dna of dnas) {
      const infos = await admin.agentInfo({ dna_hashes: [dna] }).catch(() => [] as string[]);
      const metrics = await admin.dumpNetworkMetrics({ dna_hash: dna, include_dht_summary: false }).catch(() => null);
      const m = metrics ? Object.values(metrics)[0] : null;
      sync[short(encodeHashToBase64(dna))!] = {
        knownPeers: infos.length,
        pendingFetches: m ? Object.keys(m.fetch_state_summary?.pending_requests ?? {}).length : null,
        peersOnBackoff: m ? Object.keys(m.fetch_state_summary?.peers_on_backoff ?? {}).length : null,
        gossipRoundsAccepted: m ? (m.gossip_state_summary?.accepted_rounds ?? []).length : null,
        gossipRoundInitiated: m ? Boolean(m.gossip_state_summary?.initiated_round) : null,
      };
    }
    out.synchronisation = sync;
    const stats = await admin.dumpNetworkStats().catch(() => null);
    out.transport = stats ? { backend: stats.transport_stats.backend, openConnections: stats.transport_stats.connections.length } : null;
  } catch (e) {
    out.adminError = errorText(e);
  } finally {
    await admin.client.close().catch(() => {});
  }

  const closeApp = (ws: AppWebsocket) => (ws.client as unknown as { close: () => Promise<void> }).close().catch(() => {});
  // App calls with this machine's existing credentials: nothing is authorised or written.
  const open = async (app: ConnApp) => {
    for (const cell of app.cells) {
      setSigningCredentials([decodeHashFromBase64(cell.cellId[0]), decodeHashFromBase64(cell.cellId[1])], {
        capSecret: Uint8Array.from(cell.capSecret),
        signingKey: Uint8Array.from(cell.signingKey),
        keyPair: { publicKey: Uint8Array.from(cell.keyPair.publicKey), privateKey: Uint8Array.from(cell.keyPair.privateKey), keyType: 'ed25519' } as never,
      });
    }
    return AppWebsocket.connect({ url: new URL(`ws://127.0.0.1:${conn.appPort}`), token: app.token, wsClientOptions: { origin: ORIGIN }, defaultTimeout: 30_000 });
  };

  if (agent.holohomes) {
    try {
      const ws = await open(agent.holohomes);
      const call = <T>(fn: string, payload: unknown = null) => ws.callZome({ role_name: 'rentals', zome_name: 'rentals', fn_name: fn, payload }) as Promise<T>;
      const trips = (await call<BookingViewWithLifecycle[]>('get_my_bookings')) ?? [];
      const listings = (await call<{ listing_hash: Uint8Array }[]>('get_my_listings')) ?? [];
      const hosted: BookingViewWithLifecycle[] = [];
      for (const l of listings) hosted.push(...((await call<BookingViewWithLifecycle[]>('get_booking_requests_for_listing', l.listing_hash)) ?? []));
      const describe = (as: 'guest' | 'host') => (b: BookingViewWithLifecycle) => ({
        as,
        booking: short(encodeHashToBase64(b.request_hash)),
        status: b.lifecycle?.status ?? null,
        payment: b.lifecycle?.payment_status ?? null,
        escrow: b.lifecycle?.escrow ?? null,
        lastOutcome: b.lifecycle?.last_outcome ?? null,
        synchronising: b.lifecycle?.synchronising ?? null,
        awaitingExecutor: b.lifecycle?.awaiting_executor ?? null,
        executorDelayed: b.lifecycle?.executor_delayed ?? null,
        agreement: short(b.payment?.state.unyt_agreement ?? null),
        nights: b.payment ? Math.round((b.payment.check_out - b.payment.check_in) / 86_400_000_000) : null,
        currencyUnit: b.payment?.terms.unit_index ?? null,
      });
      out.holohomes = { connected: true, listings: listings.length, bookings: [...trips.map(describe('guest')), ...hosted.map(describe('host'))] };
      if (isOperator) {
        // The executor's view: bookings that name it, and what each is waiting for.
        const work = (await call<{ request_hash: Uint8Array; state: { booking_status: string; payment_status: string } }[]>('get_escrow_work').catch(() => null)) ?? null;
        (out.holohomes as Record<string, unknown>).executorWork = work
          ? work.map(w => ({ booking: short(encodeHashToBase64(w.request_hash)), status: w.state.booking_status, payment: w.state.payment_status }))
          : 'unavailable';
      }
      await closeApp(ws);
    } catch (e) {
      out.holohomes = { connected: false, error: errorText(e) };
    }
  }

  if (agent.unyt) {
    try {
      const ws = await open(agent.unyt);
      const unyt = new UnytClient(ws);
      const ledger = await unyt.getLedger();
      const credit = await unyt.getMyCurrentAppliedCreditLimit().catch(() => null);
      const incoming = await unyt.getIncomingRaves().catch(() => null);
      // HHT test credits only: unit 0/1/2 = HHT-GBP/EUR/USD (docs/UNYT_INTEGRATION.md).
      out.wallet = { connected: true, balances: ledger.balance, creditLimits: credit, uncollectedPayouts: incoming ? incoming.length : null, unit: 'HHT test credits (no monetary value)' };
      await closeApp(ws);
    } catch (e) {
      out.wallet = { connected: false, error: errorText(e) };
    }
  } else {
    out.wallet = { connected: false, error: 'no Unyt app for this participant (standalone wallet provisioning is not part of Alpha 1)' };
  }
  return out;
}

report.live = await live();

const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outFile = fromCaller(arg('--out') ?? `holohomes-diagnostics-${name}-${stamp}.json`);
writeFileSync(outFile, JSON.stringify(report, null, 2) + '\n');

const l = report.live as Record<string, unknown>;
const v = report.versions as Record<string, unknown>;
const n = report.network as Record<string, unknown>;
console.log(`HoloHomes diagnostics (${name})`);
console.log(`  HoloHomes ${v.holohomes} (checkout ${v.checkoutCommit}${v.checkoutModified ? ', modified' : ''}), Holochain ${v.holochain}, Unyt ${v.unyt}, Node ${v.node}`);
console.log(`  network: ${n.dataDirectory === 'present' ? `${n.networkSeed}, DNA ${n.dnaIsCanonical ? 'canonical' : 'NOT canonical'}` : n.dataDirectory}`);
console.log(`  conductor: ${l.conductor}`);
if (l.synchronisation) {
  for (const [dna, s] of Object.entries(l.synchronisation as Record<string, { knownPeers: number; pendingFetches: number | null }>)) console.log(`  cell ${dna}: ${s.knownPeers} known peers, ${s.pendingFetches ?? '?'} pending fetches`);
}
const hh = l.holohomes as { connected: boolean; listings?: number; bookings?: { as: string; booking: string; status: string; payment: string }[]; error?: string } | undefined;
if (hh) console.log(`  HoloHomes: ${hh.connected ? `${hh.listings} listing(s), ${hh.bookings!.length} booking(s)` : `not connected: ${hh.error}`}`);
for (const b of hh?.bookings ?? []) console.log(`    ${b.as.padEnd(5)} ${b.booking} ${b.status}${b.payment ? ` / ${b.payment}` : ''}`);
const w = l.wallet as { connected: boolean; balances?: unknown; uncollectedPayouts?: number | null; error?: string } | undefined;
if (w) console.log(`  wallet: ${w.connected ? `connected, balances ${JSON.stringify(w.balances)}, ${w.uncollectedPayouts ?? '?'} uncollected payout(s)` : `not connected: ${w.error}`}`);
const log = report.conductorLog as { errorsAndWarningsInTail?: number; errors?: number; groups?: { level: string; module: string; count: number; note?: string }[] };
if (log.errorsAndWarningsInTail !== undefined) {
  console.log(`  conductor log: ${log.errorsAndWarningsInTail} recent error/warning line(s), ${log.errors} kind(s) of error`);
  for (const g of log.groups!.slice(0, 5)) console.log(`    ${g.level} ${g.module} ×${g.count}${g.note ? ` (${g.note})` : ''}`);
}
const work = (l.holohomes as { executorWork?: unknown[] | string } | undefined)?.executorWork;
if (work !== undefined) console.log(`  executor: ${Array.isArray(work) ? `${work.length} escrow booking(s) name this executor` : work}`);
console.log(`\nWrote ${path.relative(process.env.INIT_CWD ?? process.cwd(), outFile) || outFile}. Read it, then send it to the test supervisor.`);
process.exit(0);
