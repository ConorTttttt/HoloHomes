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
  /** Graceful stop (SIGTERM, then SIGKILL), waiting until every process has exited. */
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

/** Stops processes in reverse start order: SIGTERM, then SIGKILL, waiting for each to exit. */
async function stopAll(children: ChildProcess[], graceful = true) {
  for (const child of [...children].reverse()) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    // A frozen process cannot act on SIGTERM; thaw it first.
    child.kill('SIGCONT');
    if (graceful) {
      child.kill('SIGTERM');
      if (await exited(child, 10_000)) continue;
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

  const admin = await connectAdmin(adminPort);
  // A restarted conductor restores the app interfaces it had; reuse the one on the wanted port.
  const restored = opts.appPort ? (await admin.listAppInterfaces()).find(i => i.port === opts.appPort) : undefined;
  const appPort = restored?.port ?? (await admin.attachAppInterface({ allowed_origins: '*', ...(opts.appPort ? { port: opts.appPort } : {}) })).port;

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
    // Wait for each process to really exit: a restart on the same data directory must not open
    // the databases while the old conductor still holds them ("database is locked").
    async stop() {
      await closeAdmin();
      await stopAll(children);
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
