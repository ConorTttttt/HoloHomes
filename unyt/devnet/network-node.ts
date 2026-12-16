/**
 * One machine's part of a HoloHomes Test network spread over several machines
 * (docs/NETWORK_TOPOLOGY.md). Each machine runs its own Holochain 0.7.1 conductor, with its own
 * storage, keystore and agent; they meet through one bootstrap and relay server.
 *
 * Operator (one machine: bootstrap/relay server, Unyt progenitor, escrow executor):
 *
 *   node devnet/network-node.ts operator --public-url http://<operator-ip>:47300 \
 *     [--listen 0.0.0.0:47300] [--seed <network seed>] [--data <dir>] [--no-executor]
 *
 *   Writes <data>/network.json: the PUBLIC description of the network (bootstrap URL, network
 *   seed, DNA hashes, Unyt network, escrow services, executor key). No keys or secrets: give it to
 *   every participant. Also writes <data>/devnet.json, the operator's own connection file.
 *
 * Participant (host or guest, one per machine; several on one machine with different --data):
 *
 *   node devnet/network-node.ts join --network network.json --name host \
 *     [--data <dir>] [--connection-file unyt/.devnet/devnet.json] [--example-listing]
 *
 *   Refuses to join unless its HoloHomes and Unyt DNA hashes equal the network's (every peer must
 *   run the same packed hApp). Writes the connection file the dev UI reads, so on that machine
 *   `npm run dev -w ui` and http://localhost:5173/?devnet=<name> act as this participant.
 *
 * Restarting either command with the same --data reuses its conductor, keys and apps.
 * Test network only: HHT test credits have no monetary value, and the connection files hold this
 * machine's zome-call signing keys (never share them; network.json holds none).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeHashToBase64, getSigningCredentials, type AgentPubKey, type AppInfo, type CellId } from '@holochain/client';
import { cellIdForRole, connectApp, installApp, startBootstrap, startLocalConductor, type BootstrapServer, type LocalConductor } from '../lib/conductor.ts';
import { HH_ROLE, HoloHomesClient, type EscrowService } from '../lib/escrow.ts';
import { executorLoop } from '../lib/executor-loop.ts';
import { holohomesTemplate, UNYT_DIR, UNYT_HAPP } from '../lib/library.ts';
import { HHT_UNITS, setupTestNetwork } from '../lib/network.ts';
import { DEPOSIT_NIGHTS, HOLOHOMES_HAPP, retry, SERVICE_FEE } from '../lib/stack.ts';
import { DEFAULT_NETWORK_CREDIT_LIMIT } from '../lib/topology.ts';
import { b64, UnytClient, type B64 } from '../lib/transactor.ts';

const UNYT_ROLE = 'alliance';

/**
 * A path typed on the command line, relative to where it was typed. `npm run net:join -w unyt`
 * runs this script in unyt/, but npm passes the directory the command was typed in as INIT_CWD.
 */
const fromCaller = (p: string) => path.resolve(process.env.INIT_CWD ?? process.cwd(), p);
const [mode] = process.argv.slice(2);
const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(name);
const log = (m: string) => console.log(`[${mode ?? 'node'}] ${m}`);

/** The public description of a network: what a participant needs to join, and nothing secret. */
export interface NetworkDescriptor {
  name: string;
  warning: string;
  bootstrapUrl: string;
  networkSeed: string;
  holohomesDnaHash: B64;
  unyt: { dnaHash: B64; progenitor: B64; globalDefinition: B64; codeTemplate: B64 };
  escrowServices: Record<string, B64>;
  executor: B64;
  creditLimit: string;
  currencies: { symbol: string; fiat: string; index: string; testOnly: true }[];
}

async function connectionFile(conductor: LocalConductor, network: NetworkDescriptor, agents: { name: string; key: AgentPubKey; apps: string[] }[]) {
  const admin = conductor.admin;
  const installed = await admin.listApps({});
  const out: Record<string, unknown> = {};
  for (const a of agents) {
    const entry: Record<string, unknown> = { pubKey: b64(a.key) };
    for (const appId of a.apps) {
      const info = installed.find(x => x.installed_app_id === appId);
      if (!info) continue;
      const { token } = await admin.issueAppAuthenticationToken({ installed_app_id: appId, single_use: false, expiry_seconds: 0 });
      const cells = [];
      for (const [role, list] of Object.entries(info.cell_info)) {
        for (const cell of list) {
          if (cell.type !== 'provisioned') continue;
          const cellId: CellId = cell.value.cell_id;
          const creds = getSigningCredentials(cellId);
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
    out[a.name] = entry;
  }
  return {
    warning: 'HoloHomes Test network. HHT has no monetary value. Contains this machine’s test signing keys: never commit or share.',
    adminPort: conductor.adminPort,
    appPort: conductor.appPort,
    network: {
      name: network.name,
      networkSeed: network.networkSeed,
      currencies: network.currencies,
      unytDnaHash: network.unyt.dnaHash,
      globalDefinition: network.unyt.globalDefinition,
      codeTemplate: network.unyt.codeTemplate,
      escrowServices: network.escrowServices,
      executor: network.executor,
    },
    agents: out,
  };
}

const writePrivate = (file: string, data: unknown) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
};

/** The agent of an installed app, or a new key. */
async function agentFor(conductor: LocalConductor, appId: string): Promise<{ key: AgentPubKey; existing: AppInfo | undefined }> {
  const existing = (await conductor.admin.listApps({})).find(a => a.installed_app_id === appId);
  return { key: existing ? existing.agent_pub_key : await conductor.admin.generateAgentPubKey(), existing };
}

async function stayUp(conductor: LocalConductor, bootstrap: BootstrapServer | null, abort: AbortController) {
  const shutdown = async () => {
    abort.abort();
    log('stopping…');
    await conductor.stop();
    await bootstrap?.stop();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function operator() {
  const dataDir = fromCaller(arg('--data') ?? path.join(UNYT_DIR, '.devnet', 'node-operator'));
  const listen = arg('--listen') ?? '0.0.0.0:47300';
  const publicUrl = arg('--public-url');
  if (!publicUrl) {
    throw new Error('--public-url http://<this machine’s address reachable by the others>:<port> is required: peers reach this node through the relay URL it advertises');
  }
  const descriptorFile = path.join(dataDir, 'network.json');
  const bootstrap = await startBootstrap(listen);
  log(`bootstrap and relay listening on ${bootstrap.url}; advertised as ${publicUrl}`);
  // The conductor advertises the relay URL it is configured with; others must be able to reach it.
  const conductor = await startLocalConductor({ dataDir: path.join(dataDir, 'conductor'), bootstrapUrl: publicUrl, logFile: path.join(dataDir, 'conductor.log') });
  const abort = new AbortController();
  await stayUp(conductor, bootstrap, abort);
  const admin = conductor.admin;

  let network: NetworkDescriptor;
  const prog = await agentFor(conductor, 'unyt-admin');
  if (prog.existing && existsSync(descriptorFile)) {
    network = JSON.parse(readFileSync(descriptorFile, 'utf8'));
    if (network.bootstrapUrl !== publicUrl) throw new Error(`this operator's network uses ${network.bootstrapUrl}; restart with that --public-url`);
    log('restarting an existing network from its persisted data');
  } else {
    const networkSeed = arg('--seed') ?? `holohomes-test-${Date.now().toString(36)}`;
    const unytProps = { [UNYT_ROLE]: { progenitor_pubkey: b64(prog.key) } };
    const unytInfo = await installApp(admin, { appId: 'unyt-admin', happPath: UNYT_HAPP, agentKey: prog.key, roleProperties: unytProps, networkSeed });
    const progenitor = new UnytClient(await connectApp(admin, conductor.appPort, 'unyt-admin'));
    await progenitor.init();
    const creditLimit = arg('--credit-limit') ?? DEFAULT_NETWORK_CREDIT_LIMIT;
    const setup = await setupTestNetwork(progenitor, { creditLimit, pricingOracle: null });
    const ops = await agentFor(conductor, 'holohomes-holohomes-ops');
    await installApp(admin, { appId: 'unyt-holohomes-ops', happPath: UNYT_HAPP, agentKey: ops.key, roleProperties: unytProps, networkSeed });
    const opsUnyt = new UnytClient(await connectApp(admin, conductor.appPort, 'unyt-holohomes-ops'));
    await retry('executor joins Unyt', () => opsUnyt.init(), 120, 500);
    await retry('executor sees the global definition', () => opsUnyt.getCurrentGlobalDefinition(), 120, 500);
    await retry('executor credit check', () => opsUnyt.initiateCreditCheck(), 120, 500);
    const hhInfo = await installApp(admin, { appId: 'holohomes-holohomes-ops', happPath: HOLOHOMES_HAPP, agentKey: ops.key, networkSeed, seedRoles: [HH_ROLE] });
    const opsHh = new HoloHomesClient(await connectApp(admin, conductor.appPort, 'holohomes-holohomes-ops'));
    const codeTemplate = b64(await retry('publish escrow template', () => opsUnyt.createCodeTemplate(holohomesTemplate('holohomes_booking_escrow').codeTemplate), 60, 1000));
    const unytDnaHash = b64(cellIdForRole(unytInfo, UNYT_ROLE)[0]);
    const escrowServices: Record<string, B64> = {};
    for (const unit of HHT_UNITS) {
      const service: EscrowService = {
        name: `HoloHomes Test escrow in ${unit.currency} (trusted test executor)`,
        unyt_dna_hash: unytDnaHash,
        code_template: codeTemplate,
        global_definition: setup.globalDefinition,
        currency: unit.currency,
        unit_index: Number(unit.index),
        fee_receiver: ops.key,
        service_fee: SERVICE_FEE,
        deposit_nights: DEPOSIT_NIGHTS,
        test_network: true,
      };
      const record = (await opsHh.publishEscrowService(service)) as { signed_action: { hashed: { hash: Uint8Array } } };
      escrowServices[unit.fiat] = b64(record.signed_action.hashed.hash);
    }
    network = {
      name: 'HoloHomes Test',
      warning: 'Test network. HHT credits have no monetary value. The executor is a trusted test service.',
      bootstrapUrl: publicUrl,
      networkSeed,
      holohomesDnaHash: b64(cellIdForRole(hhInfo, HH_ROLE)[0]),
      unyt: { dnaHash: unytDnaHash, progenitor: b64(prog.key), globalDefinition: setup.globalDefinition, codeTemplate },
      escrowServices,
      executor: b64(ops.key),
      creditLimit,
      currencies: HHT_UNITS.map(u => ({ symbol: u.currency, fiat: u.fiat, index: u.index, testOnly: true as const })),
    };
    writeFileSync(descriptorFile, JSON.stringify(network, null, 2));
  }

  // Connect (and authorise signing) for this process, then write the operator's connection file.
  const opsKey = (await agentFor(conductor, 'holohomes-holohomes-ops')).key;
  const opsHh = new HoloHomesClient(await connectApp(admin, conductor.appPort, 'holohomes-holohomes-ops'));
  const opsUnyt = new UnytClient(await connectApp(admin, conductor.appPort, 'unyt-holohomes-ops'));
  await connectApp(admin, conductor.appPort, 'unyt-admin');
  const connFile = path.join(dataDir, 'devnet.json');
  writePrivate(
    connFile,
    await connectionFile(conductor, network, [
      { name: 'unyt-admin', key: prog.key, apps: ['unyt-admin'] },
      { name: 'holohomes-ops', key: opsKey, apps: ['holohomes-holohomes-ops', 'unyt-holohomes-ops'] },
    ]),
  );
  log(`network ready. Give participants ${descriptorFile} (no secrets).`);
  log(`  network seed ${network.networkSeed}; HoloHomes DNA ${network.holohomesDnaHash}; Unyt DNA ${network.unyt.dnaHash}`);
  log(`  executor connection file: ${connFile}`);
  if (flag('--no-executor')) {
    log(`no executor running: run it with  npm run executor -w unyt -- --devnet ${connFile}`);
    await new Promise(() => {});
  }
  const services = await opsHh.getEscrowServices();
  const view = services.find(s => s.service.code_template === network.unyt.codeTemplate && b64(s.executor) === network.executor);
  if (!view) throw new Error('the escrow services are not visible on the operator; is the data directory from another network?');
  log('test executor running (holohomes-ops). Ctrl-C to stop.');
  await executorLoop({ hh: opsHh, unyt: opsUnyt, service: view.service, log }, { signal: abort.signal });
}

async function join() {
  const descriptorPath = arg('--network');
  const name = arg('--name');
  if (!descriptorPath || !name) throw new Error('usage: network-node.ts join --network <network.json> --name <host|guest|...>');
  if (!/^[a-z0-9-]+$/.test(name) || name === 'holohomes-ops' || name === 'admin') throw new Error('choose a participant name of lowercase letters, digits and dashes');
  const network: NetworkDescriptor = JSON.parse(readFileSync(fromCaller(descriptorPath), 'utf8'));
  const dataDir = fromCaller(arg('--data') ?? path.join(UNYT_DIR, '.devnet', `node-${name}`));
  const connFile = fromCaller(arg('--connection-file') ?? path.join(UNYT_DIR, '.devnet', 'devnet.json'));
  log(`joining ${network.name} through ${network.bootstrapUrl} as ${name}`);
  const conductor = await startLocalConductor({ dataDir: path.join(dataDir, 'conductor'), bootstrapUrl: network.bootstrapUrl, logFile: path.join(dataDir, 'conductor.log') });
  const abort = new AbortController();
  await stayUp(conductor, null, abort);
  const admin = conductor.admin;
  const { key } = await agentFor(conductor, `holohomes-${name}`);
  const unytProps = { [UNYT_ROLE]: { progenitor_pubkey: network.unyt.progenitor } };
  const unytInfo = await installApp(admin, { appId: `unyt-${name}`, happPath: UNYT_HAPP, agentKey: key, roleProperties: unytProps, networkSeed: network.networkSeed });
  const hhInfo = await installApp(admin, { appId: `holohomes-${name}`, happPath: HOLOHOMES_HAPP, agentKey: key, networkSeed: network.networkSeed, seedRoles: [HH_ROLE] });
  const unytDna = b64(cellIdForRole(unytInfo, UNYT_ROLE)[0]);
  const hhDna = b64(cellIdForRole(hhInfo, HH_ROLE)[0]);
  if (unytDna !== network.unyt.dnaHash || hhDna !== network.holohomesDnaHash) {
    await conductor.stop();
    throw new Error(
      `this machine's hApps do not match the network: HoloHomes ${hhDna} (network ${network.holohomesDnaHash}), Unyt ${unytDna} (network ${network.unyt.dnaHash}). ` +
        'Use the same packed workdir/holo_airbnb.happ and unyt/vendor/unyt.happ as the operator.',
    );
  }
  const unyt = new UnytClient(await connectApp(admin, conductor.appPort, `unyt-${name}`));
  const hh = new HoloHomesClient(await connectApp(admin, conductor.appPort, `holohomes-${name}`));
  const t0 = Date.now();
  await retry('Unyt cell starts', () => unyt.init(), 120, 500);
  log('waiting for the network’s global definition (arrives from the operator over the network)…');
  await retry('global definition arrives', () => unyt.getCurrentGlobalDefinition(), 600, 1000);
  await retry('credit check', () => unyt.initiateCreditCheck(), 120, 1000);
  log('waiting for the escrow services…');
  await retry(
    'escrow services arrive',
    async () => {
      const seen = (await hh.getEscrowServices()).filter(s => s.service.code_template === network.unyt.codeTemplate && b64(s.executor) === network.executor);
      if (seen.length < HHT_UNITS.length) throw new Error(`${seen.length} of ${HHT_UNITS.length} escrow services visible`);
    },
    600,
    1000,
  );
  log(`joined in ${Math.round((Date.now() - t0) / 1000)} s as ${b64(key)}`);
  if (flag('--example-listing')) {
    const mine = await hh.call<unknown[]>('get_my_listings');
    if (!mine.length) {
      await hh.call('create_listing', {
        title: `Example listing by ${name}`,
        description: 'A HoloHomes Test listing. £50 per night, paid in HHT-GBP test credits through a Unyt Smart Agreement.',
        location: { lat: 51.752, lng: -1.2577 },
        max_guests: 4,
        nightly_price: 50,
        currency: 'GBP',
        cancellation_policy: 'Flexible',
        property_type: 'Cottage',
        host_name: name,
      });
      log('created an example listing near Oxford (GBP 50/night)');
    }
  }
  writePrivate(connFile, await connectionFile(conductor, network, [{ name, key, apps: [`holohomes-${name}`, `unyt-${name}`] }]));
  log(`connection file for this machine's UI: ${connFile}`);
  log(`UI: npm run dev -w ui, then http://localhost:5173/?devnet=${name}. Ctrl-C to stop this node.`);
  await new Promise(() => {});
}

if (mode === 'operator') await operator();
else if (mode === 'join') await join();
else {
  console.error('usage: node devnet/network-node.ts operator --public-url http://<ip>:<port> [...] | join --network <network.json> --name <name> [...]');
  process.exit(2);
}
