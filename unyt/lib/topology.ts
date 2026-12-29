/**
 * Node only: a HoloHomes + Unyt test network of INDEPENDENT conductors.
 *
 *   bootstrap   one kitsune2-bootstrap-srv: peer discovery and the iroh relay. It stores no
 *               application data; it is the only thing the conductors share.
 *   executor    conductor 1: unyt-admin (the Unyt network's progenitor) and holohomes-ops (the
 *               escrow executor and fee receiver, which publishes the EscrowServices)
 *   host        conductor 2: the host's Unyt and HoloHomes cells
 *   guest       conductor 3: the guest's Unyt and HoloHomes cells
 *   (more)      `addNode` starts another conductor for another participant (e.g. a second guest)
 *
 * Each conductor is its own `holochain` process with its own data directory, lair keystore,
 * agent keys and app installations. Nothing is read from another conductor's storage: what one
 * participant sees of another's actions arrived over the network (publish and gossip). Both
 * hApps are installed with a per-network seed, so these cells cannot meet any other network's,
 * even through a shared bootstrap server.
 *
 * Compare `stack.ts`, which runs every agent on ONE conductor (where a network read that finds no
 * remote peer returns nothing; see docs/KNOWN_LIMITATIONS.md). The test process holds each
 * participant's client connections, as each participant's UI would; it shares no state between
 * them beyond the websocket clients.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeHashToBase64, getSigningCredentials, type AgentPubKey, type CellId } from '@holochain/client';
import {
  cellIdForRole,
  connectApp,
  firstAnswer,
  installApp,
  rssMb,
  startBootstrap,
  startLocalConductor,
  type BootstrapServer,
  type LocalConductor,
} from './conductor.ts';
import { ESCROW_TEMPLATE_V2_TITLE, HH_ROLE, HoloHomesClient, type EscrowService } from './escrow.ts';
import { holohomesTemplate, UNYT_DIR, UNYT_HAPP } from './library.ts';
import { HHT_UNITS, setupTestNetwork, type EscrowFiat, type NetworkSetup } from './network.ts';
import { DEPOSIT_NIGHTS, HOLOHOMES_HAPP, retry, SERVICE_FEE, sleep, type Participant } from './stack.ts';
import { b64, UnytClient, type B64 } from './transactor.ts';

export type UnytOnly = Omit<Participant, 'hh'>;

export interface NetNode {
  /** The conductor's name, also its data directory's name. */
  name: string;
  dataDir: string;
  conductor: LocalConductor;
  participants: Participant[];
  /** Agents with only a Unyt cell here (the progenitor). */
  unytOnly: UnytOnly[];
  state: 'online' | 'stopped' | 'paused';
  /**
   * The last `startNode`'s stages in ms from its launch (docs/RESTART_RECOVERY.md): the
   * conductor's own start-up, then `apps` (installed apps listed), `appSockets` (every app
   * websocket reconnected), `ownUrl` (the transport knows its own address), `cells` (every
   * cell answers a zome call) and `fullArc` (every local agent declares its full arc again).
   */
  lastStart?: { launchedAt: number; ready: number; admin: number; appInterface: number; apps: number; appSockets: number; ownUrl: number; cells: number; unanswered: number; fullArc: number };
}

export interface Measurement {
  what: string;
  ms: number;
  at: string;
}

export interface MemorySample {
  /** MB per process (conductors by name, plus `bootstrap` and `test-process`). */
  processes: Record<string, number>;
  conductors_total_mb: number;
  total_mb: number;
}

export interface TopologyOptions {
  /** A directory for this network: one sub-directory per conductor. */
  root: string;
  /** Default: a fresh random seed, so every run is its own network. */
  networkSeed?: string;
  /** Each agent's credit limit in every HHT unit. */
  creditLimit?: string;
  log?: (msg: string) => void;
  /** The bootstrap server's listen address (default loopback only). */
  bootstrapListen?: string;
}

export interface Topology {
  root: string;
  networkSeed: string;
  bootstrap: BootstrapServer;
  nodes: Map<string, NetNode>;
  unytDnaHash: B64;
  /** The HoloHomes DNA hash the cells run under (the hApp's, modified by the network seed). */
  holohomesDnaHash: B64;
  network: NetworkSetup;
  progenitor: UnytOnly;
  ops: Participant;
  host: Participant;
  guest: Participant;
  codeTemplate: B64;
  serviceHash: B64;
  service: EscrowService;
  services: Record<EscrowFiat, { hash: B64; service: EscrowService }>;
  /** Propagation and recovery timings observed so far (see `observe`). */
  measurements: Measurement[];
  nodeOf(p: Participant | UnytOnly): NetNode;
  /** Starts a new conductor `nodeName` with one new participant on it. */
  addNode(nodeName: string, participantName: string): Promise<Participant>;
  /** Graceful stop: the node is offline until `startNode`. */
  stopNode(nodeName: string): Promise<void>;
  /** SIGKILL: the node crashed; `startNode` brings it back on its persisted data. */
  crashNode(nodeName: string): Promise<void>;
  /** Starts a stopped node again on the same data directory, keystore and ports, and reconnects its clients. */
  startNode(nodeName: string): Promise<number>;
  /** SIGSTOP / SIGCONT: the node drops off the network without a clean disconnect, then returns. */
  pauseNode(nodeName: string): void;
  resumeNode(nodeName: string): void;
  /** Resident memory of every process now. */
  memory(): MemorySample;
  /** The largest total and per-process memory seen by the sampler. */
  memoryPeak(): MemorySample;
  /** A devnet.json-compatible connection file for one node's agents (the UI and executor read it). */
  writeConnectionFile(nodeName: string, file: string): Promise<void>;
  stop(): Promise<void>;
}

export const DEFAULT_NETWORK_CREDIT_LIMIT = '5000';
const UNYT_ROLE = 'alliance';

/**
 * Polls `check` every `intervalMs` until it returns a truthy value, and reports how long that
 * took. Completion is always decided by observed state; there is no fixed wait.
 */
export async function observe<T>(
  what: string,
  check: () => Promise<T | null | undefined | false>,
  opts: { timeoutMs?: number; intervalMs?: number; record?: Measurement[] } = {},
): Promise<{ value: T; ms: number }> {
  const timeout = opts.timeoutMs ?? 120_000;
  const interval = opts.intervalMs ?? 200;
  const t0 = Date.now();
  let last: unknown = null;
  for (;;) {
    try {
      const v = await check();
      if (v) {
        const ms = Date.now() - t0;
        opts.record?.push({ what, ms, at: new Date().toISOString() });
        return { value: v, ms };
      }
    } catch (e) {
      last = e;
    }
    if (Date.now() - t0 > timeout) {
      throw new Error(`timed out after ${timeout} ms waiting for ${what}${last ? `: ${String((last as Error)?.message ?? last)}` : ''}`);
    }
    await sleep(interval);
  }
}

function cgroupMemoryPeakMb(): number | null {
  try {
    const line = readFileSync('/proc/self/cgroup', 'utf8').trim().split('\n').find(l => l.startsWith('0::'));
    if (!line) return null;
    const peak = readFileSync(path.join('/sys/fs/cgroup', line.slice(3), 'memory.peak'), 'utf8').trim();
    return Math.round(Number(peak) / 1024 / 1024);
  } catch {
    return null;
  }
}
export { cgroupMemoryPeakMb };

export async function startTopology(opts: TopologyOptions): Promise<Topology> {
  const log = opts.log ?? (() => {});
  const networkSeed = opts.networkSeed ?? `holohomes-test-${randomBytes(8).toString('hex')}`;
  mkdirSync(opts.root, { recursive: true });
  const bootstrap = await startBootstrap(opts.bootstrapListen);
  log(`bootstrap and relay ${bootstrap.url}; network seed ${networkSeed}`);
  const nodes = new Map<string, NetNode>();
  const measurements: Measurement[] = [];

  const launch = async (name: string, ports?: { adminPort: number; appPort: number }) => {
    const dataDir = path.join(opts.root, name);
    // HOLOHOMES_ZERO_ARC_NODES=guest,host: those conductors hold no DHT data (docs/NETWORK_RELIABILITY.md).
    const zeroArc = (process.env.HOLOHOMES_ZERO_ARC_NODES ?? '').split(',').map(s => s.trim()).filter(Boolean);
    return startLocalConductor({
      dataDir,
      bootstrapUrl: bootstrap.url,
      logFile: path.join(dataDir, 'conductor.log'),
      targetArcFactor: zeroArc.includes(name) ? 0 : 1,
      ...(ports ?? {}),
    });
  };
  const newNode = async (name: string) => {
    if (nodes.has(name)) throw new Error(`there is already a conductor named ${name}`);
    const node: NetNode = { name, dataDir: path.join(opts.root, name), conductor: await launch(name), participants: [], unytOnly: [], state: 'online' };
    nodes.set(name, node);
    log(`conductor ${name}: pid ${node.conductor.pid}, admin :${node.conductor.adminPort}, app :${node.conductor.appPort}`);
    return node;
  };

  // Memory sampler: per-process peaks and the peak of the sum, every second.
  const peak: MemorySample = { processes: {}, conductors_total_mb: 0, total_mb: 0 };
  const sample = (): MemorySample => {
    const processes: Record<string, number> = {};
    for (const n of nodes.values()) {
      const mb = rssMb(n.conductor.pid);
      if (mb !== null && n.state !== 'stopped') processes[n.name] = mb;
    }
    const conductors = Object.values(processes).reduce((a, b) => a + b, 0);
    const boot = rssMb(bootstrap.pid);
    if (boot !== null) processes.bootstrap = boot;
    processes['test-process'] = Math.round(process.memoryUsage().rss / 1024 / 1024);
    const total = Object.values(processes).reduce((a, b) => a + b, 0);
    return { processes, conductors_total_mb: conductors, total_mb: total };
  };
  const sampler = setInterval(() => {
    const s = sample();
    for (const [k, v] of Object.entries(s.processes)) peak.processes[k] = Math.max(peak.processes[k] ?? 0, v);
    peak.conductors_total_mb = Math.max(peak.conductors_total_mb, s.conductors_total_mb);
    peak.total_mb = Math.max(peak.total_mb, s.total_mb);
  }, 1000);
  sampler.unref();

  try {
    // Three conductor processes, started side by side.
    const [exNode, hostNode, guestNode] = await Promise.all(['executor', 'host', 'guest'].map(newNode));

    // The progenitor creates the Unyt network on the executor's conductor.
    const progKey = await exNode.conductor.admin.generateAgentPubKey();
    const unytProps = { [UNYT_ROLE]: { progenitor_pubkey: b64(progKey) } };
    const unytInfo = await installApp(exNode.conductor.admin, {
      appId: 'unyt-admin',
      happPath: UNYT_HAPP,
      agentKey: progKey,
      roleProperties: unytProps,
      networkSeed,
    });
    const unytDnaHash = b64(cellIdForRole(unytInfo, UNYT_ROLE)[0]);
    const progenitor: UnytOnly = {
      name: 'unyt-admin',
      key: progKey,
      unyt: new UnytClient(await connectApp(exNode.conductor.admin, exNode.conductor.appPort, 'unyt-admin')),
    };
    await progenitor.unyt.init();
    exNode.unytOnly.push(progenitor);
    const network = await setupTestNetwork(progenitor.unyt, { creditLimit: opts.creditLimit ?? DEFAULT_NETWORK_CREDIT_LIMIT, pricingOracle: null });
    log(`Unyt network up on conductor executor: DNA ${unytDnaHash}, global definition ${network.globalDefinition}`);

    const joinUnyt = async (node: NetNode, name: string, key: AgentPubKey) => {
      await installApp(node.conductor.admin, { appId: `unyt-${name}`, happPath: UNYT_HAPP, agentKey: key, roleProperties: unytProps, networkSeed });
      const unyt = new UnytClient(await connectApp(node.conductor.admin, node.conductor.appPort, `unyt-${name}`));
      await retry(`${name} joins Unyt`, () => unyt.init(), 120, 500);
      // The global definition was written on another conductor: it arrives over the network.
      const t0 = Date.now();
      await retry(`${name} sees the global definition`, () => unyt.getCurrentGlobalDefinition(), 240, 250);
      if (node !== exNode) measurements.push({ what: `global definition reaches ${name} (after its Unyt cell started)`, ms: Date.now() - t0, at: new Date().toISOString() });
      await retry(`${name} credit check`, () => unyt.initiateCreditCheck(), 120, 500);
      return unyt;
    };
    let holohomesDnaHash = '' as B64;
    const addParticipantOn = async (node: NetNode, name: string): Promise<Participant> => {
      const key = await node.conductor.admin.generateAgentPubKey();
      const unyt = await joinUnyt(node, name, key);
      const info = await installApp(node.conductor.admin, {
        appId: `holohomes-${name}`,
        happPath: HOLOHOMES_HAPP,
        agentKey: key,
        networkSeed,
        // A combined bundle (HH_HAPP=dist/holo_airbnb_media.happ) also seeds its media role: HH_SEED_ROLES=rentals,media.
        seedRoles: process.env.HH_SEED_ROLES ? process.env.HH_SEED_ROLES.split(',').map(r => r.trim()).filter(Boolean) : [HH_ROLE],
      });
      holohomesDnaHash = b64(cellIdForRole(info, HH_ROLE)[0]);
      const hh = new HoloHomesClient(await connectApp(node.conductor.admin, node.conductor.appPort, `holohomes-${name}`));
      const p: Participant = { name, key, unyt, hh };
      node.participants.push(p);
      log(`${name} on conductor ${node.name}: ${b64(key)}; memory MB ${JSON.stringify(sample().processes)}`);
      return p;
    };

    // One conductor at a time: installing compiles the Unyt and HoloHomes wasm in that conductor,
    // and three compilations at once briefly need several GB (see docs/MULTI_CONDUCTOR_TESTING.md).
    const ops = await addParticipantOn(exNode, 'holohomes-ops');
    const host = await addParticipantOn(hostNode, 'host');
    const guest = await addParticipantOn(guestNode, 'guest');

    // The executor authors the escrow template (Unyt) and its services (HoloHomes).
    const template = holohomesTemplate(ESCROW_TEMPLATE_V2_TITLE);
    const codeTemplate = b64(await retry('publish escrow template', () => ops.unyt.createCodeTemplate(template.codeTemplate), 60, 1000));
    const services = {} as Topology['services'];
    for (const unit of HHT_UNITS) {
      const service: EscrowService = {
        name: `HoloHomes Test escrow in ${unit.currency} (trusted test executor)`,
        unyt_dna_hash: unytDnaHash,
        code_template: codeTemplate,
        global_definition: network.globalDefinition,
        currency: unit.currency,
        unit_index: Number(unit.index),
        fee_receiver: ops.key,
        service_fee: SERVICE_FEE,
        deposit_nights: DEPOSIT_NIGHTS,
        test_network: true,
        // Booking agreements v2: this DNA only accepts v2 terms, which need a v2 service.
        escrow_version: 2,
      };
      const record = (await retry(`publish ${unit.currency} escrow service`, () => ops.hh.publishEscrowService(service), 60, 1000)) as {
        signed_action: { hashed: { hash: Uint8Array } };
      };
      services[unit.fiat] = { hash: b64(record.signed_action.hashed.hash), service };
    }
    // The services were written on the executor's conductor; the host and guest see them only
    // once they have arrived over the network.
    for (const p of [host, guest]) {
      await observe(
        `escrow services reach ${p.name}`,
        async () => (await p.hh.getEscrowServices()).filter(s => s.service.code_template === codeTemplate).length === HHT_UNITS.length,
        { timeoutMs: 180_000, intervalMs: 250, record: measurements },
      );
    }
    log(`escrow template ${codeTemplate}; services ${HHT_UNITS.map(u => `${u.currency} ${services[u.fiat].hash}`).join(', ')}`);

    const reconnect = async (node: NetNode, t0 = Date.now()) => {
      const { admin, appPort } = node.conductor;
      await admin.listApps({});
      const apps = Date.now() - t0;
      for (const u of node.unytOnly) u.unyt = new UnytClient(await connectApp(admin, appPort, u.name === 'unyt-admin' ? 'unyt-admin' : `unyt-${u.name}`));
      for (const p of node.participants) {
        p.unyt = new UnytClient(await connectApp(admin, appPort, `unyt-${p.name}`));
        p.hh = new HoloHomesClient(await connectApp(admin, appPort, `holohomes-${p.name}`));
      }
      const appSockets = Date.now() - t0;
      // Hold the first network reads until the transport knows its own address: requests sent
      // before then are dropped and only fail at the 60 s request timeout (RESTART_RECOVERY.md).
      const own = await node.conductor.awaitOwnTransportUrl();
      const ownUrl = Date.now() - t0;
      if (!own.url) log(`${node.name}: own transport URL not known after ${own.ms} ms; reading anyway`);
      // The conductor accepts connections before every cell has started: wait until each answers.
      // Overlapping probes (firstAnswer): one lost request must not hold the start-up for 60 s.
      const lost: string[] = [];
      const ready = async (label: string, probe: () => Promise<unknown>) => {
        const r = process.env.HOLOHOMES_WARMUP === '0'
          ? { ...(await retry(label, probe, 120, 250).then(() => ({ answered: true }))), unanswered: 0 }
          : await firstAnswer(probe, { everyMs: 3_000, maxMs: 120_000 });
        if (!r.answered) throw new Error(`${label}: no answer in 120 s`);
        if (r.unanswered > 0) lost.push(`${label} (${r.unanswered})`);
      };
      for (const u of node.unytOnly) await ready(`${u.name} Unyt cell ready`, () => u.unyt.getLedger());
      for (const p of node.participants) {
        await ready(`${p.name} Unyt cell ready`, () => p.unyt.getLedger());
        await ready(`${p.name} HoloHomes cell ready`, () => p.hh.getEscrowServices());
      }
      if (lost.length) log(`${node.name}: readiness probes still unanswered when another answered: ${lost.join(', ')}`);
      const cells = Date.now() - t0;
      // Then, bounded, until the node is an authority again: its reads no longer go out over the
      // network while early requests can still be lost (RESTART_RECOVERY.md, section 3.2).
      const arc = process.env.HOLOHOMES_WARMUP === '0' ? null : await node.conductor.awaitOwnFullArc({ timeoutMs: 30_000 });
      if (process.env.HOLOHOMES_WARMUP !== '0' && arc === null) log(`${node.name}: full arc not declared within 30 s; continuing`);
      return { apps, appSockets, ownUrl, cells, unanswered: lost.length, fullArc: Date.now() - t0 };
    };
    const get = (name: string) => {
      const n = nodes.get(name);
      if (!n) throw new Error(`no conductor named ${name}`);
      return n;
    };

    const topology: Topology = {
      root: opts.root,
      networkSeed,
      bootstrap,
      nodes,
      unytDnaHash,
      get holohomesDnaHash() {
        return holohomesDnaHash;
      },
      network,
      progenitor,
      ops,
      host,
      guest,
      codeTemplate,
      serviceHash: services.GBP.hash,
      service: services.GBP.service,
      services,
      measurements,
      nodeOf(p) {
        for (const n of nodes.values()) if (n.participants.some(x => x === p) || n.unytOnly.some(x => x === p)) return n;
        throw new Error(`${p.name} is on no conductor of this network`);
      },
      async addNode(nodeName, participantName) {
        const node = await newNode(nodeName);
        const p = await addParticipantOn(node, participantName);
        await observe(
          `escrow services reach ${participantName}`,
          async () => (await p.hh.getEscrowServices()).filter(s => s.service.code_template === codeTemplate).length === HHT_UNITS.length,
          { timeoutMs: 180_000, intervalMs: 250, record: measurements },
        );
        return p;
      },
      async stopNode(nodeName) {
        const node = get(nodeName);
        await node.conductor.stop();
        node.state = 'stopped';
        log(`conductor ${nodeName} stopped`);
      },
      async crashNode(nodeName) {
        const node = get(nodeName);
        await node.conductor.crash();
        node.state = 'stopped';
        log(`conductor ${nodeName} crashed (SIGKILL)`);
      },
      async startNode(nodeName) {
        const node = get(nodeName);
        if (node.state !== 'stopped') throw new Error(`conductor ${nodeName} is ${node.state}`);
        const t = Date.now();
        node.conductor = await launch(nodeName, { adminPort: node.conductor.adminPort, appPort: node.conductor.appPort });
        const stages = await reconnect(node, t);
        node.lastStart = { launchedAt: t, ...node.conductor.startup, ...stages };
        node.state = 'online';
        const ms = Date.now() - t;
        measurements.push({ what: `conductor ${nodeName} restart until its cells answer`, ms, at: new Date().toISOString() });
        log(`conductor ${nodeName} restarted on its persisted data in ${ms} ms (pid ${node.conductor.pid})`);
        return ms;
      },
      pauseNode(nodeName) {
        const node = get(nodeName);
        node.conductor.pause();
        node.state = 'paused';
        log(`conductor ${nodeName} frozen (SIGSTOP)`);
      },
      resumeNode(nodeName) {
        const node = get(nodeName);
        node.conductor.resume();
        node.state = 'online';
        log(`conductor ${nodeName} thawed (SIGCONT)`);
      },
      memory: sample,
      memoryPeak: () => structuredClone(peak),
      async writeConnectionFile(nodeName, file) {
        writeFileSync(file, JSON.stringify(await connectionFile(topology, get(nodeName)), null, 2), { mode: 0o600 });
      },
      async stop() {
        clearInterval(sampler);
        for (const n of [...nodes.values()].reverse()) {
          try {
            await n.conductor.stop();
          } catch (e) {
            log(`stopping ${n.name}: ${String(e)}`);
          }
          n.state = 'stopped';
        }
        await bootstrap.stop();
      },
    };
    return topology;
  } catch (e) {
    clearInterval(sampler);
    for (const n of nodes.values()) await n.conductor.stop().catch(() => {});
    await bootstrap.stop();
    throw e;
  }
}

/**
 * The connection file `devnet/executor.ts` and the dev UI (`?devnet=<agent>`) read: one node's
 * ports and its agents' app tokens and zome-call signing keys (the same shape `devnet.ts` writes).
 * Test networks only: it contains signing keys.
 */
export async function connectionFile(
  t: Pick<Topology, 'unytDnaHash' | 'network' | 'codeTemplate' | 'services' | 'ops' | 'networkSeed'>,
  node: NetNode,
) {
  const admin = node.conductor.admin;
  const apps = await admin.listApps({});
  const agents: Record<string, unknown> = {};
  for (const p of [...node.unytOnly, ...node.participants]) {
    const entry: Record<string, unknown> = { pubKey: b64(p.key) };
    const appIds = p.name === 'unyt-admin' ? ['unyt-admin'] : [`unyt-${p.name}`, `holohomes-${p.name}`];
    for (const appId of appIds) {
      const info = apps.find(a => a.installed_app_id === appId);
      if (!info) continue;
      const { token } = await admin.issueAppAuthenticationToken({ installed_app_id: appId, single_use: false, expiry_seconds: 0 });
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
      entry[appId.startsWith('unyt-') ? 'unyt' : 'holohomes'] = { appId, token, cells };
    }
    agents[p.name] = entry;
  }
  return {
    warning: 'Local test network only. HHT has no monetary value. Contains test signing keys: never commit or share.',
    adminPort: node.conductor.adminPort,
    appPort: node.conductor.appPort,
    network: {
      name: 'HoloHomes Test',
      networkSeed: t.networkSeed,
      currencies: HHT_UNITS.map(u => ({ symbol: u.currency, fiat: u.fiat, index: u.index, name: u.definition.unit_name, testOnly: true })),
      unytDnaHash: t.unytDnaHash,
      globalDefinition: t.network.globalDefinition,
      codeTemplate: t.codeTemplate,
      escrowServices: Object.fromEntries(Object.entries(t.services).map(([fiat, s]) => [fiat, s.hash])),
      executor: b64(t.ops.key),
    },
    agents,
  };
}

/** The executor (`devnet/executor.ts`) as its own OS process, attached to the executor conductor only. */
export interface ExecutorProcess {
  pid: number | undefined;
  /** Every line it printed. */
  lines: string[];
  /** Resolves with the first line (since `from`) matching `re`. */
  waitFor(re: RegExp, opts?: { timeoutMs?: number; from?: number }): Promise<string>;
  /** Graceful stop (SIGTERM). */
  stop(): Promise<void>;
  /** SIGKILL: the executor process crashed. */
  kill(): Promise<void>;
  exited: boolean;
}

export async function startExecutorProcess(
  t: Topology,
  opts: { intervalMs?: number; log?: (line: string) => void; connectionFile?: string; startupTimeoutMs?: number } = {},
): Promise<ExecutorProcess> {
  const file = opts.connectionFile ?? path.join(t.root, 'executor', 'devnet.json');
  await t.writeConnectionFile('executor', file);
  const child: ChildProcess = spawn(process.execPath, [path.join(UNYT_DIR, 'devnet', 'executor.ts'), '--devnet', file], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOLOHOMES_EXECUTOR_INTERVAL_MS: String(opts.intervalMs ?? 1000) },
  });
  const lines: string[] = [];
  const waiters: { re: RegExp; from: number; resolve: (l: string) => void }[] = [];
  let buffer = '';
  const onData = (chunk: Buffer) => {
    buffer += chunk.toString();
    let i;
    while ((i = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, i);
      buffer = buffer.slice(i + 1);
      lines.push(line);
      opts.log?.(line);
      for (const w of [...waiters]) {
        if (lines.length - 1 >= w.from && w.re.test(line)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(line);
        }
      }
    }
  };
  child.stdout?.on('data', onData);
  child.stderr?.on('data', onData);
  const proc: ExecutorProcess = {
    pid: child.pid,
    lines,
    exited: false,
    waitFor(re, o = {}) {
      const from = o.from ?? 0;
      const found = lines.slice(from).find(l => re.test(l));
      if (found) return Promise.resolve(found);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`executor never printed ${re}; last lines:\n${lines.slice(-15).join('\n')}`)), o.timeoutMs ?? 120_000);
        waiters.push({ re, from, resolve: l => (clearTimeout(timer), resolve(l)) });
      });
    },
    async stop() {
      if (proc.exited) return;
      child.kill('SIGTERM');
      await new Promise(r => (child.exitCode !== null || child.signalCode !== null ? r(null) : child.once('exit', r)));
    },
    async kill() {
      if (proc.exited) return;
      child.kill('SIGKILL');
      await new Promise(r => (child.exitCode !== null || child.signalCode !== null ? r(null) : child.once('exit', r)));
    },
  };
  child.once('exit', () => (proc.exited = true));
  try {
    await proc.waitFor(/startup recovery pass/, { timeoutMs: opts.startupTimeoutMs ?? 120_000 });
  } catch (e) {
    // Never leave an executor running behind a failed start: two loops on one key would compete.
    await proc.kill();
    throw e;
  }
  return proc;
}
