/**
 * Node-only: runs a private local Holochain network (one `kitsune2-bootstrap-srv` and one
 * `holochain` conductor) and installs hApps on it through the admin websocket.
 *
 * Nothing here talks to public infrastructure: the conductor's bootstrap and relay URLs both
 * point at the local bootstrap server, which also runs the iroh relay.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AdminWebsocket,
  AppWebsocket,
  type AgentPubKey,
  type AppInfo,
  type CellId,
} from '@holochain/client';

export interface LocalConductor {
  adminPort: number;
  appPort: number;
  bootstrapUrl: string;
  admin: AdminWebsocket;
  /** The conductor process id (for resource monitoring in tests). */
  pid: number | undefined;
  /** Graceful stop (SIGINT by default, see `conductorStopSignal`; SIGKILL after 15 s), waiting until every process has exited. */
  stop(): Promise<void>;
  /** Fault injection: kills the conductor with SIGKILL (no shutdown), as a crash or power loss would. */
  crash(): Promise<void>;
  /**
   * Fault injection: freezes (SIGSTOP) or thaws (SIGCONT) the conductor process. A frozen
   * conductor answers nobody, so to its peers it is a node whose network dropped without a clean
   * disconnect; on thawing it reconnects and catches up.
   */
  pause(): void;
  resume(): void;
  /**
   * Start-up stages in ms from spawning the conductor process (docs/RESTART_RECOVERY.md):
   * `ready` = "Conductor ready." (databases and in-process keystore open), `admin` = admin
   * websocket connected, `appInterface` = app interface attached or restored.
   */
  startup: { ready: number; admin: number; appInterface: number };
  /** Date.now() just before the conductor process was spawned. */
  spawnedAt: number;
  /**
   * Waits (bounded) until this conductor's transport knows its own relay address, which
   * `ownTransportUrl` reports. Network requests sent before then are dropped by the transport
   * without an error and only fail at the request timeout (docs/RESTART_RECOVERY.md,
   * section 3.1), so a caller holds its first network reads until this resolves.
   */
  awaitOwnTransportUrl(opts?: { timeoutMs?: number; intervalMs?: number }): Promise<OwnTransportWait>;
  /**
   * Waits (bounded) until every local agent declares its full storage arc again in an agent info
   * signed since this start (`ownFullArc`). Until then the node is no authority and all its reads
   * go to the network, where a restarted node's early requests can be lost (RESTART_RECOVERY.md,
   * section 3.2). Returns null on timeout: with no other holder online the arc may stay empty.
   */
  awaitOwnFullArc(opts?: { timeoutMs?: number; intervalMs?: number }): Promise<number | null>;
}

export interface OwnTransportWait {
  /** The node's own URL, or null if it was not known within the bound. */
  url: string | null;
  /** How long the wait took, in ms. */
  ms: number;
}

/** kitsune2's agent id for a Holochain agent key: its 32 core bytes, base64url, no padding. */
export function kitsuneAgentIdOf(agentPubKey: Uint8Array): string {
  return Buffer.from(agentPubKey.slice(3, 35)).toString('base64url');
}

/** One agent info as `AdminWebsocket.agentInfo` returns it (a JSON string), the parts used here. */
export interface ParsedAgentInfo {
  agent: string;
  url: string | null;
  createdAtMs: number;
  tombstone: boolean;
  storageArc: unknown;
}

export function parseAgentInfo(raw: string): ParsedAgentInfo | null {
  try {
    const outer = JSON.parse(raw) as { agentInfo: string };
    const i = JSON.parse(outer.agentInfo) as {
      agent: string;
      url?: string | null;
      createdAt?: string | number;
      isTombstone?: boolean;
      storageArc?: unknown;
    };
    return {
      agent: i.agent,
      url: i.url ?? null,
      // kitsune2 serialises timestamps as a string of microseconds.
      createdAtMs: Math.floor(Number(i.createdAt ?? 0) / 1000),
      tombstone: !!i.isTombstone,
      storageArc: i.storageArc ?? null,
    };
  } catch {
    return null;
  }
}

/**
 * The URL a local agent currently publishes, counting only agent infos signed since `sinceMs`:
 * the conductor's peer store keeps the agent infos of its previous run, whose address died with
 * that process (the iroh transport takes a new key, so a new URL, on every start).
 */
export function ownTransportUrl(infos: ParsedAgentInfo[], localAgents: Set<string>, sinceMs: number): string | null {
  // One second of slack for timestamp rounding; a previous run's infos are older than its stop.
  const fresh = infos.filter(i => localAgents.has(i.agent) && !i.tombstone && i.url && i.createdAtMs >= sinceMs - 1_000);
  fresh.sort((a, b) => b.createdAtMs - a.createdAtMs);
  return fresh[0]?.url ?? null;
}

export interface FirstAnswer<T> {
  /** True if a probe answered within the bound. */
  answered: boolean;
  value: T | undefined;
  /** ms until the first probe answered (or until the bound). */
  ms: number;
  /** Probes started. */
  attempts: number;
  /** Probes still unanswered when one answered: requests the network lost or delayed. */
  unanswered: number;
}

/**
 * Network warm-up after a conductor start (docs/RESTART_RECOVERY.md, "Warm-up"). On the three-node
 * test network a restarted node's first request can be lost even after its own address is known:
 * it then blocks for the whole 60 s request timeout while the peer is healthy. So a cheap read is
 * started every `everyMs` WITHOUT waiting for the last one, and the first that answers ends the
 * warm-up; a probe that fails fast (a cell still starting) is retried after `retryAfterErrorMs`.
 * Only for reads: an abandoned probe finishes (or times out) on its own and is ignored.
 */
export async function firstAnswer<T>(
  probe: () => Promise<T>,
  { everyMs = 3_000, maxMs = 45_000, retryAfterErrorMs = 250 }: { everyMs?: number; maxMs?: number; retryAfterErrorMs?: number } = {},
): Promise<FirstAnswer<T>> {
  const t0 = Date.now();
  let attempts = 0;
  let failed = 0;
  return new Promise(resolve => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (answered: boolean, value: T | undefined) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      // Pending = started, not failed, and not the one that answered.
      resolve({ answered, value, ms: Date.now() - t0, attempts, unanswered: attempts - failed - (answered ? 1 : 0) });
    };
    const schedule = (ms: number) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(fire, Math.max(0, Math.min(ms, maxMs - (Date.now() - t0))));
    };
    const fire = () => {
      if (done) return;
      if (Date.now() - t0 >= maxMs) return finish(false, undefined);
      attempts++;
      probe().then(
        v => finish(true, v),
        () => {
          if (done) return;
          failed++;
          schedule(retryAfterErrorMs);
        },
      );
      schedule(everyMs);
    };
    fire();
  });
}

/** kitsune2 serialises a full arc as [0, u32::MAX] (and an empty one as null). */
export const isFullArc = (arc: unknown) => Array.isArray(arc) && arc.length === 2 && arc[0] === 0 && arc[1] === 0xffffffff;

/** True when every local agent's newest agent info since `sinceMs` declares a full arc. */
export function ownFullArc(infos: ParsedAgentInfo[], localAgents: Set<string>, sinceMs: number): boolean {
  if (localAgents.size === 0) return false;
  for (const agent of localAgents) {
    // An agent joins every space (DNA) it has a cell in: all of its fresh infos must be full.
    const fresh = infos.filter(i => i.agent === agent && !i.tombstone && i.createdAtMs >= sinceMs - 1_000);
    if (fresh.length === 0 || !fresh.every(i => isFullArc(i.storageArc))) return false;
  }
  return true;
}

/** Polls until `ownFullArc`; returns the ms it took, or null after `timeoutMs`. */
export async function awaitOwnFullArc(
  admin: Pick<AdminWebsocket, 'agentInfo' | 'listApps'>,
  sinceMs: number,
  { timeoutMs = 30_000, intervalMs = 250 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<number | null> {
  const t0 = Date.now();
  for (;;) {
    try {
      const apps = await admin.listApps({});
      if (apps.length === 0) return null;
      const local = new Set(apps.map(a => kitsuneAgentIdOf(a.agent_pub_key)));
      const infos = (await admin.agentInfo({ dna_hashes: null })).map(parseAgentInfo).filter((x): x is ParsedAgentInfo => !!x);
      if (ownFullArc(infos, local, sinceMs)) return Date.now() - t0;
    } catch {
      /* try again */
    }
    if (Date.now() - t0 >= timeoutMs) return null;
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

/** Polls the admin API until a local agent publishes a URL signed since `sinceMs` (bounded). */
export async function awaitOwnTransportUrl(
  admin: Pick<AdminWebsocket, 'agentInfo' | 'listApps'>,
  sinceMs: number,
  { timeoutMs = 15_000, intervalMs = 200 }: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<OwnTransportWait> {
  const t0 = Date.now();
  for (;;) {
    try {
      const apps = await admin.listApps({});
      // A conductor with no agents has no network to wait for.
      if (apps.length === 0) return { url: null, ms: Date.now() - t0 };
      const local = new Set(apps.map(a => kitsuneAgentIdOf(a.agent_pub_key)));
      const infos = (await admin.agentInfo({ dna_hashes: null }))
        .map(parseAgentInfo)
        .filter((x): x is ParsedAgentInfo => !!x);
      const url = ownTransportUrl(infos, local, sinceMs);
      if (url) return { url, ms: Date.now() - t0 };
    } catch {
      /* admin interface still starting: try again */
    }
    if (Date.now() - t0 >= timeoutMs) return { url: null, ms: Date.now() - t0 };
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

/**
 * The longest interval between a conductor's polls of the bootstrap server: how long, at most,
 * before its peers learn a restarted conductor's new address (docs/MULTI_CONDUCTOR_TESTING.md,
 * "Restarts"). 30 s on HoloHomes test networks; `HOLOHOMES_BOOTSTRAP_POLL_MAX_MS=300000` restores
 * the Holochain 0.7.1 default.
 */
/**
 * HoloHomes test-network defaults for Holochain network settings, chosen from the reconnection
 * measurements in docs/NETWORK_RELIABILITY.md. An unset variable takes the HoloHomes value;
 * the value `default` takes Holochain's own default (the setting is left out of the config).
 */
export const NETWORK_DEFAULTS = {
  // Measured: 15 s and 30 s cut restart catch-up to ~16 s and ~31 s, but turned 45 s outages
  // into unresponsive-peer quarantines (up to 89 s). Holochain's 60 s is kept.
  HOLOHOMES_REQUEST_TIMEOUT_S: 'default',
  HOLOHOMES_MIN_PUBLISH_INTERVAL_MS: '20000',
  HOLOHOMES_AGENT_INFO_REFRESH_MS: '15000',
  HOLOHOMES_BOOTSTRAP_POLL_MAX_MS: '10000',
} as const;
function networkSetting(name: keyof typeof NETWORK_DEFAULTS): string | null {
  const raw = process.env[name];
  const v = raw === undefined || raw === '' ? NETWORK_DEFAULTS[name] : raw;
  return v === 'default' ? null : v;
}

export function bootstrapPollMaxMs(): number {
  // Holochain's own default backoff ceiling is 5 minutes.
  const raw = networkSetting('HOLOHOMES_BOOTSTRAP_POLL_MAX_MS') ?? '300000';
  const ms = Number(raw);
  // kitsune2's minimum backoff is 5 s; the maximum cannot be lower.
  if (!Number.isInteger(ms) || ms < 5_000 || ms > 3_600_000) throw new Error(`HOLOHOMES_BOOTSTRAP_POLL_MAX_MS must be a whole number of ms from 5000 to 3600000 (got ${raw})`);
  return ms;
}

/**
 * kitsune2 gossip initiation on HoloHomes test networks (docs/NETWORK_RELIABILITY.md). Unset: the
 * Holochain 0.7.1 defaults (a round every 120 s plus up to 10 s jitter). A node that missed
 * publishes while unreachable, and is itself an authority (full arc), sees them only through
 * gossip, so this interval bounds its catch-up. Every node of one network must use the same value:
 * the accept-side rate limit is derived from it.
 */
export function gossipConfig(): { initiateIntervalMs: number; initiateJitterMs: number } | null {
  const raw = process.env.HOLOHOMES_GOSSIP_INITIATE_MS;
  if (raw === undefined || raw === '') return null;
  const ms = Number(raw);
  const jitter = Number(process.env.HOLOHOMES_GOSSIP_JITTER_MS ?? Math.round(ms / 10));
  if (!Number.isInteger(ms) || ms < 1_000 || ms > 600_000) throw new Error(`HOLOHOMES_GOSSIP_INITIATE_MS must be a whole number of ms from 1000 to 600000 (got ${raw})`);
  if (!Number.isInteger(jitter) || jitter < 0 || jitter > ms) throw new Error(`HOLOHOMES_GOSSIP_JITTER_MS must be from 0 to the initiate interval (got ${jitter})`);
  return { initiateIntervalMs: ms, initiateJitterMs: jitter };
}

/**
 * How often a node re-signs and republishes its own agent info (docs/NETWORK_RELIABILITY.md).
 *
 * When a connection to a peer drops, kitsune2 0.5.1 marks that peer's address unresponsive and
 * leaves it out of publish, gossip and fetch. Holochain clears the mark only once it holds agent
 * info for that address signed AFTER the mark. Agent info lives 20 minutes and by default is
 * re-signed only when it is within 5 minutes of expiry, so a peer that went quiet once could stay
 * excluded for up to about 15 minutes after it came back. With a refresh interval R, a node
 * re-signs about every R ms (checked every R/4), so the mark clears within about R plus one
 * bootstrap poll. Default 15000 (NETWORK_DEFAULTS). The cost is one agent-info publish to the
 * bootstrap server per agent per R.
 */
export function agentInfoRefresh(): { reSignFreqMs: number; reSignExpireTimeMs: number } | null {
  const raw = networkSetting('HOLOHOMES_AGENT_INFO_REFRESH_MS');
  if (raw === null) return null;
  const ms = Number(raw);
  // Agent info lifetime in kitsune2 0.5.1 (core_space.rs): 20 minutes.
  const lifetime = 20 * 60_000;
  if (!Number.isInteger(ms) || ms < 10_000 || ms > 15 * 60_000) throw new Error(`HOLOHOMES_AGENT_INFO_REFRESH_MS must be a whole number of ms from 10000 to 900000 (got ${raw})`);
  return { reSignFreqMs: Math.max(2_500, Math.round(ms / 4)), reSignExpireTimeMs: lifetime - ms };
}

/**
 * Holochain's `tuning_params.min_publish_interval` (docs/NETWORK_RELIABILITY.md): an author does
 * not re-send an op that still lacks validation receipts within this long of its previous publish.
 * The default, 5 minutes, holds back what a returning peer missed until gossip delivers it. Default 20000
 * (NETWORK_DEFAULTS).
 */
export function minPublishIntervalMs(): number | null {
  const raw = networkSetting('HOLOHOMES_MIN_PUBLISH_INTERVAL_MS');
  if (raw === null) return null;
  const ms = Number(raw);
  if (!Number.isInteger(ms) || ms < 5_000 || ms > 3_600_000) throw new Error(`HOLOHOMES_MIN_PUBLISH_INTERVAL_MS must be a whole number of ms from 5000 to 3600000 (got ${raw})`);
  return ms;
}

/**
 * Holochain's `network.request_timeout_s` (docs/NETWORK_RELIABILITY.md): how long a network request
 * (a get, a must_get in validation) waits for its answer. Default 60 s. Right after a restart,
 * before the node knows its relay address, requests can be lost; each then holds up its zome call
 * or the validation of incoming records for the full timeout. Default: Holochain's 60 s (NETWORK_DEFAULTS).
 */
export function requestTimeoutS(): number | null {
  const raw = networkSetting('HOLOHOMES_REQUEST_TIMEOUT_S');
  if (raw === null) return null;
  const s = Number(raw);
  if (!Number.isInteger(s) || s < 5 || s > 600) throw new Error(`HOLOHOMES_REQUEST_TIMEOUT_S must be a whole number of seconds from 5 to 600 (got ${raw})`);
  return s;
}

/** A local `kitsune2-bootstrap-srv`, which is also the network's iroh relay. */
export interface BootstrapServer {
  url: string;
  pid: number | undefined;
  stop(): Promise<void>;
  /** Fault injection: freeze and thaw the bootstrap and relay server. */
  pause(): void;
  resume(): void;
}

const ORIGIN = 'holohomes-unyt-devnet';

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      srv.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject()));
    });
  });
}

function waitForLine(child: ChildProcess, pattern: RegExp, what: string, ms = 60_000): Promise<RegExpMatchArray> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => reject(new Error(`${what} did not start within ${ms} ms`)), ms);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString();
      const match = buffer.match(pattern);
      if (match) {
        clearTimeout(timer);
        resolve(match);
      }
      if (buffer.length > 200_000) buffer = buffer.slice(-100_000);
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`${what} exited with code ${code} before it was ready:\n${buffer.slice(-4000)}`));
    });
  });
}

export interface StartOptions {
  /** Directory for the conductor's databases and keystore. Reused if it exists. */
  dataDir: string;
  /** Optional explicit conductor binary path (overrides resolveHolochainBin). */
  holochainBin?: string;
  /** Optional separate directory for conductor databases (defaults to <dataDir>/data). */
  conductorDataDir?: string;
  /** Optional separate directory for the in-proc lair keystore (defaults to <dataDir>/ks). */
  keystoreDir?: string;
  /**
   * Optional keystore passphrase piped over stdin to `holochain --piped`.
   * Defaults to `'devnet-passphrase'` for local devnet/test callers only; packaged desktop
   * callers always supply an OS-keyring or user-entered passphrase.
   */
  keystorePassphrase?: string;
  /** Optional callback fired if the conductor process exits. */
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  /** Fixed admin port, so a restarted conductor is reachable at the same address. */
  adminPort?: number;
  /** Write conductor logs here instead of discarding them. */
  logFile?: string;
  /** Re-use an already running bootstrap server. */
  bootstrapUrl?: string;
  /** Fixed app interface port (e.g. for the UI); a free one otherwise. */
  appPort?: number;
  /**
   * 1 (default): the node stores and serves its share of the DHT (a full arc on small networks).
   * 0: a zero-arc node, which holds no DHT data and reads everything from the network.
   */
  targetArcFactor?: 0 | 1;
}

/**
 * The released Unyt DNA is built with hdk 0.7.1, whose `init` capability grant a 0.7.0
 * conductor cannot deserialize ("missing field `access`"), so the conductor must be >= 0.7.1.
 * Set HOLOCHAIN_BIN to choose the binary; otherwise resolves project-local `.tools/holochain-0.7.1`,
 * host `~/unyt-tools/holochain-0.7.1` / `~/holochain-0.7.1`, or `holochain` on PATH.
 */
function isCompatibleHolochainBin(bin: string): boolean {
  try {
    const out = execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
    const match = /holochain (\d+)\.(\d+)\.(\d+)/.exec(out);
    if (!match) return false;
    const [maj, min, patch] = match.slice(1).map(Number);
    return maj === 0 && min === 7 && patch >= 1;
  } catch {
    return false;
  }
}

export function resolveHolochainBin(): string {
  if (process.env.HOLOCHAIN_BIN) return process.env.HOLOCHAIN_BIN;
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
  const home = os.homedir();
  const candidates = [
    path.join(repoRoot, '.tools', 'holochain-0.7.1', 'bin', 'holochain'),
    path.join(home, 'unyt-tools', 'holochain-0.7.1', 'bin', 'holochain'),
    path.join(home, 'holochain-0.7.1', 'bin', 'holochain'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && isCompatibleHolochainBin(candidate)) {
      return candidate;
    }
  }
  return 'holochain';
}

export const HOLOCHAIN_BIN = resolveHolochainBin();

export function checkHolochainVersion(bin = HOLOCHAIN_BIN): string {
  const out = execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim();
  const match = /holochain (\d+)\.(\d+)\.(\d+)/.exec(out);
  if (!match) throw new Error(`could not read the version of ${bin}: ${out}`);
  const [maj, min, patch] = match.slice(1).map(Number);
  if (maj !== 0 || min !== 7 || patch < 1) {
    throw new Error(
      `${bin} is ${out}; the Unyt hApp needs a Holochain 0.7.x conductor at 0.7.1 or later. ` +
        'Run `bash scripts/install-holochain-0.7.1.sh` or set HOLOCHAIN_BIN to a 0.7.1+ binary.',
    );
  }
  return out;
}

/** Waits until `child` has exited, or `ms` has passed (false). */
function exited(child: ChildProcess, ms: number): Promise<boolean> {
  return child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve(true)
    : new Promise<boolean>(resolve => {
        const timer = setTimeout(() => resolve(false), ms);
        child.once('exit', () => {
          clearTimeout(timer);
          resolve(true);
        });
      });
}

/**
 * The signal that stops a conductor gracefully (docs/RESTART_RECOVERY.md, "Stop signal"). The
 * holochain 0.7.1 binary shuts down cleanly only on SIGINT (`tokio::signal::ctrl_c`); SIGTERM ends
 * the process at once. Measured on the three-node test network (5 restarts each): after SIGTERM
 * stops, peers marked the dead addresses unresponsive (5 marks) and the restarted host's first
 * reads stalled 48-116 s in every trial; after SIGINT stops, no marks. A tombstone for the old
 * address was NOT observed at the peers within 2-3 s of either kind of stop, so the difference is
 * not a tombstone. `HOLOHOMES_CONDUCTOR_STOP_SIGNAL=SIGTERM` restores the old behaviour.
 */
export function conductorStopSignal(): NodeJS.Signals {
  const raw = process.env.HOLOHOMES_CONDUCTOR_STOP_SIGNAL;
  if (raw === undefined || raw === '' || raw === 'SIGINT') return 'SIGINT';
  if (raw === 'SIGTERM') return 'SIGTERM';
  throw new Error(`HOLOHOMES_CONDUCTOR_STOP_SIGNAL must be SIGINT or SIGTERM (got ${raw})`);
}

/** Stops processes in reverse start order (SIGTERM, or the signal mapped for one), then SIGKILL, waiting for each to exit. */
async function stopAll(children: ChildProcess[], graceful = true, signals: Map<ChildProcess, NodeJS.Signals> = new Map()) {
  for (const child of [...children].reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    // A frozen process cannot act on a stop signal; thaw it first.
    child.kill('SIGCONT');
    if (graceful) {
      child.kill(signals.get(child) ?? 'SIGTERM');
      // A clean conductor shutdown broadcasts its cells' tombstones first: allow it a little longer.
      if (await exited(child, signals.has(child) ? 15_000 : 10_000)) continue;
    }
    child.kill('SIGKILL');
    if (!(await exited(child, 10_000))) throw new Error(`process ${child.pid} did not exit after SIGKILL`);
  }
}

/**
 * Starts a bootstrap and relay server. `listen` defaults to loopback only; use `0.0.0.0:<port>`
 * to serve conductors on other machines (see docs/NETWORK_TOPOLOGY.md).
 */
export async function startBootstrap(listen = '127.0.0.1:0'): Promise<BootstrapServer> {
  const child = spawn('kitsune2-bootstrap-srv', ['--listen', listen], { stdio: ['ignore', 'pipe', 'pipe'] });
  const [, addr] = await waitForLine(child, /#kitsune2_bootstrap_srv#listening#([0-9.:]+)#/, 'kitsune2-bootstrap-srv');
  // Keep reading its output so a chatty server never blocks on a full pipe.
  child.stdout?.resume();
  child.stderr?.resume();
  return {
    url: `http://${addr}`,
    pid: child.pid,
    stop: () => stopAll([child]),
    pause: () => void child.kill('SIGSTOP'),
    resume: () => void child.kill('SIGCONT'),
  };
}

export async function startLocalConductor(opts: StartOptions): Promise<LocalConductor> {
  const bin = opts.holochainBin ?? resolveHolochainBin();
  const version = checkHolochainVersion(bin);
  console.log(`[conductor] using ${bin} (${version})`);
  const conductorDataDir = opts.conductorDataDir ?? path.join(opts.dataDir, 'data');
  const keystoreDir = opts.keystoreDir ?? path.join(opts.dataDir, 'ks');
  mkdirSync(opts.dataDir, { recursive: true });
  mkdirSync(conductorDataDir, { recursive: true });
  mkdirSync(keystoreDir, { recursive: true });
  const children: ChildProcess[] = [];

  let bootstrapUrl = opts.bootstrapUrl;
  if (!bootstrapUrl) {
    const bootstrap = spawn('kitsune2-bootstrap-srv', ['--listen', '127.0.0.1:0'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(bootstrap);
    const [, addr] = await waitForLine(
      bootstrap,
      /#kitsune2_bootstrap_srv#listening#([0-9.:]+)#/,
      'kitsune2-bootstrap-srv',
    );
    bootstrapUrl = `http://${addr}`;
  }

  const adminPort = opts.adminPort ?? (await freePort());
  const gossip = gossipConfig();
  const refresh = agentInfoRefresh();
  const minPublish = minPublishIntervalMs();
  const requestTimeout = requestTimeoutS();
  const configPath = path.join(opts.dataDir, 'conductor-config.yaml');
  writeFileSync(
    configPath,
    [
      `data_root_path: ${conductorDataDir}`,
      'keystore:',
      '  type: lair_server_in_proc',
      `  lair_root: ${keystoreDir}`,
      'admin_interfaces:',
      '- driver:',
      '    type: websocket',
      `    port: ${adminPort}`,
      "    allowed_origins: '*'",
      // ConductorTuningParams denies unknown fields and requires disable_self_validation.
      ...(minPublish ? ['tuning_params:', `  min_publish_interval: { secs: ${Math.floor(minPublish / 1000)}, nanos: ${(minPublish % 1000) * 1_000_000} }`, '  disable_self_validation: false'] : []),
      'network:',
      `  bootstrap_url: ${bootstrapUrl}`,
      `  relay_url: ${bootstrapUrl}`,
      `  target_arc_factor: ${opts.targetArcFactor ?? 1}`,
      ...(requestTimeout ? [`  request_timeout_s: ${requestTimeout}`] : []),
      // The local relay is plain http on 127.0.0.1; kitsune2 refuses that unless told otherwise.
      '  advanced:',
      '    irohTransport:',
      '      relayAllowPlainText: true',
      // A restarted conductor comes back under a new network identity (kitsune2_transport_iroh
      // 0.5 does not keep it), and its peers find the new address through the bootstrap server.
      // They poll it with a backoff that grows to 5 minutes by default, so a restarted participant
      // could stay unreachable that long. Test networks poll at most this often instead.
      '    coreBootstrap:',
      `      backoffMaxMs: ${bootstrapPollMaxMs()}`,
      ...(refresh ? ['    coreSpace:', `      reSignFreqMs: ${refresh.reSignFreqMs}`, `      reSignExpireTimeMs: ${refresh.reSignExpireTimeMs}`] : []),
      ...(gossip ? ['    k2Gossip:', `      initiateIntervalMs: ${gossip.initiateIntervalMs}`, `      initiateJitterMs: ${gossip.initiateJitterMs}`] : []),
      '',
    ].join('\n'),
  );

  const spawnedAt = Date.now();
  const conductor = spawn(bin, ['--piped', '-c', configPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      ...process.env,
      RUST_LOG: process.env.RUST_LOG ?? 'warn',
      WASM_LOG: process.env.WASM_LOG ?? 'warn',
      // glibc gives each busy thread its own malloc arena; across a conductor's many runtime
      // threads that held ~2 GB RSS per conductor with one participant, against ~1.1 GB with two
      // arenas (measured, docs/MULTI_CONDUCTOR_TESTING.md). Test and devnet conductors only.
      MALLOC_ARENA_MAX: process.env.MALLOC_ARENA_MAX ?? '2',
    },
  });
  children.push(conductor);
  if (opts.onExit) {
    conductor.once('exit', (code, signal) => opts.onExit?.(code, signal));
  }
  conductor.stdin?.write(`${opts.keystorePassphrase ?? 'devnet-passphrase'}\n`);
  conductor.stdin?.end();
  if (opts.logFile) {
    const { createWriteStream } = await import('node:fs');
    const log = createWriteStream(opts.logFile, { flags: 'a' });
    conductor.stdout?.pipe(log);
    conductor.stderr?.pipe(log);
  }
  await waitForLine(conductor, /Conductor ready\./, 'holochain');
  const readyMs = Date.now() - spawnedAt;

  const admin = await connectAdmin(adminPort);
  const adminMs = Date.now() - spawnedAt;
  // A restarted conductor restores the app interfaces it had; reuse the one on the wanted port.
  const restored = opts.appPort ? (await admin.listAppInterfaces()).find(i => i.port === opts.appPort) : undefined;
  const appPort = restored?.port ?? (await admin.attachAppInterface({ allowed_origins: '*', ...(opts.appPort ? { port: opts.appPort } : {}) })).port;

  const appInterfaceMs = Date.now() - spawnedAt;

  let adminClosed = false;
  const closeAdmin = async () => {
    if (adminClosed) return;
    adminClosed = true;
    // close() waits for the socket's close event, which never comes if the socket is already gone.
    try {
      await Promise.race([admin.client.close(), new Promise<void>(r => setTimeout(r, 2_000).unref())]);
    } catch {
      /* already closed */
    }
  };
  return {
    adminPort,
    appPort,
    bootstrapUrl,
    admin,
    pid: conductor.pid,
    startup: { ready: readyMs, admin: adminMs, appInterface: appInterfaceMs },
    spawnedAt,
    // HOLOHOMES_AWAIT_OWN_URL=0 skips the wait (to measure what it saves).
    awaitOwnTransportUrl: async opts =>
      process.env.HOLOHOMES_AWAIT_OWN_URL === '0' ? { url: null, ms: 0 } : awaitOwnTransportUrl(admin, spawnedAt, opts),
    awaitOwnFullArc: opts => awaitOwnFullArc(admin, spawnedAt, opts),
    // Wait for each process to really exit: a restart on the same data directory must not open
    // the databases while the old conductor still holds them ("database is locked").
    async stop() {
      await closeAdmin();
      await stopAll(children, true, new Map([[conductor, conductorStopSignal()]]));
    },
    async crash() {
      await stopAll([conductor], false);
      await closeAdmin();
      await stopAll(children);
    },
    pause: () => void conductor.kill('SIGSTOP'),
    resume: () => void conductor.kill('SIGCONT'),
  };
}

/** Resident memory of a process in MB, from /proc (Linux), or null if it is gone. */
export function rssMb(pid: number | undefined): number | null {
  if (!pid) return null;
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const kb = /VmRSS:\s+(\d+)\s+kB/.exec(status)?.[1];
    return kb ? Math.round(Number(kb) / 1024) : null;
  } catch {
    return null;
  }
}

export async function connectAdmin(adminPort: number): Promise<AdminWebsocket> {
  return AdminWebsocket.connect({
    url: new URL(`ws://127.0.0.1:${adminPort}`),
    wsClientOptions: { origin: ORIGIN },
    defaultTimeout: 120_000,
  });
}

export interface InstallOptions {
  appId: string;
  happPath: string;
  agentKey: AgentPubKey;
  /** Per-role DNA properties, e.g. `{ alliance: { progenitor_pubkey } }`. */
  roleProperties?: Record<string, unknown>;
  /**
   * A network seed for every role in `roleProperties` and in `seedRoles`. It changes the DNA hash
   * the cells run under (not the hApp's code), so only agents installed with the same seed meet.
   */
  networkSeed?: string;
  seedRoles?: string[];
}

export async function installApp(admin: AdminWebsocket, opts: InstallOptions): Promise<AppInfo> {
  const existing = (await admin.listApps({})).find(app => app.installed_app_id === opts.appId);
  if (existing) return existing;
  const roles_settings: Record<string, { type: 'provisioned'; value: { modifiers: { properties?: unknown; network_seed?: string } } }> = {};
  const roles = new Set([...Object.keys(opts.roleProperties ?? {}), ...(opts.networkSeed ? (opts.seedRoles ?? []) : [])]);
  for (const role of roles) {
    const properties = opts.roleProperties?.[role];
    roles_settings[role] = {
      type: 'provisioned',
      value: { modifiers: { ...(properties !== undefined ? { properties } : {}), ...(opts.networkSeed ? { network_seed: opts.networkSeed } : {}) } },
    };
  }
  const info = await admin.installApp({
    source: { type: 'path', value: opts.happPath },
    installed_app_id: opts.appId,
    agent_key: opts.agentKey,
    roles_settings: Object.keys(roles_settings).length ? roles_settings : undefined,
  });
  await admin.enableApp({ installed_app_id: opts.appId });
  return info;
}

export function cellIdForRole(info: AppInfo, role: string): CellId {
  const cells = info.cell_info[role];
  const provisioned = cells?.find(c => c.type === 'provisioned');
  if (!provisioned || provisioned.type !== 'provisioned') {
    throw new Error(`app ${info.installed_app_id} has no provisioned cell for role ${role}`);
  }
  return provisioned.value.cell_id;
}

/** An app websocket for `appId`, with signing credentials authorised for every cell of the app. */
export async function connectApp(admin: AdminWebsocket, appPort: number, appId: string): Promise<AppWebsocket> {
  const info = (await admin.listApps({})).find(app => app.installed_app_id === appId);
  if (!info) throw new Error(`app ${appId} is not installed`);
  for (const cells of Object.values(info.cell_info)) {
    for (const cell of cells) {
      if (cell.type === 'provisioned') await admin.authorizeSigningCredentials(cell.value.cell_id);
    }
  }
  const { token } = await admin.issueAppAuthenticationToken({
    installed_app_id: appId,
    single_use: false,
    expiry_seconds: 0,
  });
  return AppWebsocket.connect({
    url: new URL(`ws://127.0.0.1:${appPort}`),
    token,
    wsClientOptions: { origin: ORIGIN },
    defaultTimeout: 180_000,
  });
}
