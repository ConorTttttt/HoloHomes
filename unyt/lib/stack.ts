/**
 * A complete local HoloHomes + Unyt test network on one conductor (Node only):
 *
 *   unyt-admin     progenitor of the "HoloHomes Test" Unyt network (HHT, credit, fees)
 *   holohomes-ops  the escrow executor and fee receiver; authors the escrow code template
 *                  and publishes the EscrowService on HoloHomes
 *   host, guest    ordinary participants (more can be added)
 *
 * Every participant runs both hApps under ONE agent key, so a HoloHomes identity and its Unyt
 * account are the same key; that is what lets HoloHomes terms name Unyt receivers directly.
 * Nothing here is a server or a custodian: each agent signs its own actions on its own chain.
 */
import path from 'node:path';
import type { AgentPubKey } from '@holochain/client';
import { cellIdForRole, connectApp, installApp, startLocalConductor, type LocalConductor } from './conductor.ts';
import { ESCROW_TEMPLATE_V2_TITLE, HoloHomesClient, type EscrowService } from './escrow.ts';
import { holohomesTemplate, UNYT_DIR, UNYT_HAPP } from './library.ts';
import { HHT_UNITS, setupTestNetwork, type EscrowFiat, type NetworkSetup } from './network.ts';
import { b64, UnytClient, type B64 } from './transactor.ts';

/**
 * The HoloHomes hApp every test participant installs: workdir/holo_airbnb.happ (npm run build:happ),
 * or HH_HAPP, e.g. dist/holo_airbnb.happ from npm run build:canonical (CI tests the canonical artefact).
 */
export const HOLOHOMES_HAPP = process.env.HH_HAPP ? path.resolve(process.env.HH_HAPP) : path.resolve(UNYT_DIR, '..', 'workdir', 'holo_airbnb.happ');
export const SERVICE_FEE = '5';
export const DEPOSIT_NIGHTS = 1;
export const CREDIT_LIMIT = '1000';

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/** Retries through DHT propagation delays; anything still failing after `tries` is real. */
export async function retry<T>(what: string, fn: () => Promise<T>, tries = 30, delay = 1500): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (e) {
      last = e;
      await sleep(delay);
    }
  }
  throw new Error(`${what} kept failing: ${String((last as Error)?.message ?? last)}`);
}

/** Polls until `check` returns a truthy value. */
export async function until<T>(what: string, check: () => Promise<T | null | undefined | false>, tries = 40, delay = 1500): Promise<T> {
  let last: unknown = null;
  for (let i = 0; i < tries; i++) {
    try {
      const v = await check();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${what}${last ? `: ${String((last as Error)?.message ?? last)}` : ''}`);
}

export interface Participant {
  name: string;
  key: AgentPubKey;
  unyt: UnytClient;
  hh: HoloHomesClient;
}

export interface Stack {
  conductor: LocalConductor;
  unytDnaHash: B64;
  network: NetworkSetup;
  progenitor: Omit<Participant, 'hh'>;
  /** The network's pricing oracle (Unyt only). DEMO: prices HOT as a stand-in for HoloFuel. */
  oracle: Omit<Participant, 'hh'>;
  ops: Participant;
  host: Participant;
  guest: Participant;
  codeTemplate: B64;
  /** The GBP escrow service (the example listings are priced in GBP). */
  serviceHash: B64;
  service: EscrowService;
  /** One escrow service per listing currency, each settling in that currency's HHT unit. */
  services: Record<EscrowFiat, { hash: B64; service: EscrowService }>;
  /**
   * Adds an agent with its own Unyt and HoloHomes cells. `holohomesHapp` installs another build of
   * the HoloHomes hApp for it (e.g. an older coordinator); it joins the same network only if its
   * DNA hash is the same.
   */
  addParticipant(name: string, opts?: { holohomesHapp?: string }): Promise<Participant>;
  /**
   * Disables a participant's apps and stops tracking it, to free conductor memory in long suites
   * (each participant runs a Unyt and a HoloHomes cell). Its chain stays on disk and what it
   * published stays on the DHT; it is not reconnected by `restart()`.
   */
  retire(p: Participant): Promise<void>;
  /**
   * Stops the conductor process and starts a new one on the same data directory, keystore and
   * ports, then reconnects every participant's clients. A genuine process restart: everything
   * the participants see afterwards comes from persisted chains and the DHT.
   */
  restart(): Promise<void>;
  stop(): Promise<void>;
}

export interface StackOptions {
  dataDir: string;
  adminPort?: number;
  appPort?: number;
  log?: (msg: string) => void;
}

export async function startStack(opts: StackOptions): Promise<Stack> {
  const log = opts.log ?? (() => {});
  const conductor = await startLocalConductor({
    dataDir: opts.dataDir,
    adminPort: opts.adminPort,
    appPort: opts.appPort,
    logFile: path.join(opts.dataDir, 'conductor.log'),
  });
  try {
    const admin = conductor.admin;
    const progKey = await admin.generateAgentPubKey();
    const oracleKey = await admin.generateAgentPubKey();
    const unytProps = { alliance: { progenitor_pubkey: b64(progKey) } };

    const unytInfo = await installApp(admin, { appId: 'unyt-admin', happPath: UNYT_HAPP, agentKey: progKey, roleProperties: unytProps });
    const unytDnaHash = b64(cellIdForRole(unytInfo, 'alliance')[0]);
    const progenitor = { name: 'unyt-admin', key: progKey, unyt: new UnytClient(await connectApp(admin, conductor.appPort, 'unyt-admin')) };
    await progenitor.unyt.init();
    const network = await setupTestNetwork(progenitor.unyt, { creditLimit: CREDIT_LIMIT, pricingOracle: oracleKey });
    log(`Unyt network up: DNA ${unytDnaHash}, global definition ${network.globalDefinition}`);

    // The conductor participants join through; `restart()` replaces it.
    let live = conductor;
    const joinUnyt = async (name: string, key: Uint8Array) => {
      await installApp(live.admin, { appId: `unyt-${name}`, happPath: UNYT_HAPP, agentKey: key, roleProperties: unytProps });
      const unyt = new UnytClient(await connectApp(live.admin, live.appPort, `unyt-${name}`));
      await retry(`${name} joins Unyt`, () => unyt.init());
      await retry(`${name} sees the global definition`, () => unyt.getCurrentGlobalDefinition());
      await retry(`${name} credit check`, () => unyt.initiateCreditCheck());
      log(`${name}: ${b64(key)}`);
      return unyt;
    };
    const participants: Participant[] = [];
    const addParticipant = async (name: string, opts: { holohomesHapp?: string } = {}): Promise<Participant> => {
      const key = await live.admin.generateAgentPubKey();
      const unyt = await joinUnyt(name, key);
      await installApp(live.admin, { appId: `holohomes-${name}`, happPath: opts.holohomesHapp ?? HOLOHOMES_HAPP, agentKey: key });
      const hh = new HoloHomesClient(await connectApp(live.admin, live.appPort, `holohomes-${name}`));
      const p = { name, key, unyt, hh };
      participants.push(p);
      return p;
    };

    const oracle = { name: 'price-oracle', key: oracleKey, unyt: await joinUnyt('price-oracle', oracleKey) };
    const ops = await addParticipant('holohomes-ops');
    const host = await addParticipant('host');
    const guest = await addParticipant('guest');

    // The escrow template is authored by the executor, not the progenitor: once the progenitor
    // authors a template only the progenitor may create agreements from it.
    const template = holohomesTemplate(ESCROW_TEMPLATE_V2_TITLE);
    const codeTemplate = b64(await retry('publish escrow template', () => ops.unyt.createCodeTemplate(template.codeTemplate)));
    const services = {} as Stack['services'];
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
      const record = (await ops.hh.publishEscrowService(service)) as { signed_action: { hashed: { hash: Uint8Array } } };
      services[unit.fiat] = { hash: b64(record.signed_action.hashed.hash), service };
    }
    const { hash: serviceHash, service } = services.GBP;
    log(`escrow template ${codeTemplate}; EscrowServices ${HHT_UNITS.map(u => `${u.currency} ${services[u.fiat].hash}`).join(', ')}`);

    const stack: Stack = {
      conductor,
      unytDnaHash,
      network,
      progenitor,
      oracle,
      ops,
      host,
      guest,
      codeTemplate,
      serviceHash,
      service,
      services,
      addParticipant,
      async retire(p) {
        const i = participants.indexOf(p);
        if (i < 0 || p === stack.ops || p === stack.host || p === stack.guest) return;
        participants.splice(i, 1);
        for (const app of [`unyt-${p.name}`, `holohomes-${p.name}`]) {
          await live.admin.disableApp({ installed_app_id: app });
        }
      },
      async restart() {
        const { adminPort, appPort } = stack.conductor;
        await stack.conductor.stop();
        stack.conductor = await startLocalConductor({
          dataDir: opts.dataDir,
          adminPort,
          appPort,
          logFile: path.join(opts.dataDir, 'conductor.log'),
        });
        live = stack.conductor;
        const a = stack.conductor.admin;
        // The progenitor's app is `unyt-admin` (its name); every other Unyt app is `unyt-<name>`.
        stack.progenitor.unyt = new UnytClient(await connectApp(a, appPort, 'unyt-admin'));
        stack.oracle.unyt = new UnytClient(await connectApp(a, appPort, `unyt-${stack.oracle.name}`));
        for (const p of participants) {
          p.unyt = new UnytClient(await connectApp(a, appPort, `unyt-${p.name}`));
          p.hh = new HoloHomesClient(await connectApp(a, appPort, `holohomes-${p.name}`));
        }
        // The conductor accepts connections before every cell has started ("CellNotRunning",
        // transient "database is locked"): wait until each participant's cells answer.
        await retry('progenitor cell ready', () => stack.progenitor.unyt.getLedger(), 40, 500);
        for (const p of participants) {
          await retry(`${p.name} Unyt cell ready`, () => p.unyt.getLedger(), 40, 500);
          await retry(`${p.name} HoloHomes cell ready`, () => p.hh.getEscrowServices(), 40, 500);
        }
        log(`conductor restarted on admin :${adminPort}, app :${appPort} with persisted data`);
      },
      stop: () => stack.conductor.stop(),
    };
    return stack;
  } catch (e) {
    await conductor.stop();
    throw e;
  }
}
