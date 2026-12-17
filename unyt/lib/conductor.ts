/**
 * Node-only: runs a private local Holochain network (one `kitsune2-bootstrap-srv` and one
 * `holochain` conductor) and installs hApps on it through the admin websocket.
 *
 * Nothing here talks to public infrastructure: the conductor's bootstrap and relay URLs both
 * point at the local bootstrap server, which also runs the iroh relay.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
  stop(): Promise<void>;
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
  /** Fixed admin port, so a restarted conductor is reachable at the same address. */
  adminPort?: number;
  /** Write conductor logs here instead of discarding them. */
  logFile?: string;
  /** Re-use an already running bootstrap server. */
  bootstrapUrl?: string;
  /** Fixed app interface port (e.g. for the UI); a free one otherwise. */
  appPort?: number;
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

export async function startLocalConductor(opts: StartOptions): Promise<LocalConductor> {
  const bin = resolveHolochainBin();
  const version = checkHolochainVersion(bin);
  console.log(`[conductor] using ${bin} (${version})`);
  mkdirSync(opts.dataDir, { recursive: true });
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
  const configPath = path.join(opts.dataDir, 'conductor-config.yaml');
  writeFileSync(
    configPath,
    [
      `data_root_path: ${path.join(opts.dataDir, 'data')}`,
      'keystore:',
      '  type: lair_server_in_proc',
      `  lair_root: ${path.join(opts.dataDir, 'ks')}`,
      'admin_interfaces:',
      '- driver:',
      '    type: websocket',
      `    port: ${adminPort}`,
      "    allowed_origins: '*'",
      'network:',
      `  bootstrap_url: ${bootstrapUrl}`,
      `  relay_url: ${bootstrapUrl}`,
      '  target_arc_factor: 1',
      // The local relay is plain http on 127.0.0.1; kitsune2 refuses that unless told otherwise.
      '  advanced:',
      '    irohTransport:',
      '      relayAllowPlainText: true',
      '',
    ].join('\n'),
  );

  const conductor = spawn(bin, ['--piped', '-c', configPath], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, RUST_LOG: process.env.RUST_LOG ?? 'warn', WASM_LOG: process.env.WASM_LOG ?? 'warn' },
  });
  children.push(conductor);
  conductor.stdin?.write('devnet-passphrase\n');
  conductor.stdin?.end();
  if (opts.logFile) {
    const { createWriteStream } = await import('node:fs');
    const log = createWriteStream(opts.logFile, { flags: 'a' });
    conductor.stdout?.pipe(log);
    conductor.stderr?.pipe(log);
  }
  await waitForLine(conductor, /Conductor ready\./, 'holochain');

  const admin = await connectAdmin(adminPort);
  const appPort = (await admin.attachAppInterface({ allowed_origins: '*', ...(opts.appPort ? { port: opts.appPort } : {}) })).port;

  return {
    adminPort,
    appPort,
    bootstrapUrl,
    admin,
    async stop() {
      try {
        await admin.client.close();
      } catch {
        /* already closed */
      }
      for (const child of children.reverse()) {
        if (child.exitCode === null) {
          child.kill('SIGTERM');
          await new Promise(r => setTimeout(r, 300));
          if (child.exitCode === null) child.kill('SIGKILL');
        }
      }
    },
  };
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
  networkSeed?: string;
}

export async function installApp(admin: AdminWebsocket, opts: InstallOptions): Promise<AppInfo> {
  const existing = (await admin.listApps({})).find(app => app.installed_app_id === opts.appId);
  if (existing) return existing;
  const roles_settings: Record<string, { type: 'provisioned'; value: { modifiers: { properties?: unknown; network_seed?: string } } }> = {};
  for (const [role, properties] of Object.entries(opts.roleProperties ?? {})) {
    roles_settings[role] = {
      type: 'provisioned',
      value: { modifiers: { properties, ...(opts.networkSeed ? { network_seed: opts.networkSeed } : {}) } },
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
