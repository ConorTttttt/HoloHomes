/**
 * One machine's part of a HoloHomes Test network spread over several machines
 * (docs/NETWORK_TOPOLOGY.md). Each machine runs its own Holochain 0.7.1 conductor, with its own
 * storage, keystore and agent; they meet through one bootstrap and relay server.
 *
 * Operator (one machine: bootstrap/relay server, Unyt progenitor, escrow executor):
 *
 *   node devnet/network-node.ts operator --public-url http://<operator-ip>:47300 \
 *     [--listen 0.0.0.0:47300] [--seed <network seed>] [--data <dir>] [--no-executor] \
 *     [--happ dist/holo_airbnb.happ] [--manifest dist/holohomes-manifest.json]
 *
 *   Installs only a canonical hApp (docs/RELEASE_PROCESS.md): its sha256 must equal the build
 *   manifest's, and the manifest's DNA must be release/dna-identity.json's. --allow-unverified-happ
 *   skips this, for a private experiment with a locally built hApp.
 *
 *   Writes <data>/network.json: the PUBLIC description of the network (bootstrap URL, network
 *   seed, DNA hashes, hApp checksum and version, Unyt network, escrow services, executor key). No
 *   keys or secrets: give it to every participant. Also writes <data>/devnet.json, the operator's
 *   own connection file.
 *
 * Participant (host or guest, one per machine; several on one machine with different --data):
 *
 *   node devnet/network-node.ts join --network network.json --name host \
 *     [--data <dir>] [--connection-file unyt/.devnet/devnet.json] [--example-listing] [--happ <file>]
 *
 *   Refuses, before installing anything, unless its HoloHomes hApp has the network's sha256 (every
 *   peer runs the same canonical hApp); then refuses unless the installed HoloHomes and Unyt DNA
 *   hashes equal the network's. Writes the connection file the dev UI reads, so on that machine
 *   `npm run dev -w ui` and http://localhost:5173/?devnet=<name> act as this participant.
 *
 * Optional shared media (docs/MEDIA_PROVIDER_GUIDE.md): the operator's --media-dist <dist> (the
 * canonical build directory, with media-manifest.json) advertises a `media` block in network.json and
 * creates a media-only provider app under its own agent key (never the executor's), which serves
 * photographs only with --media-provider.
 * Participants then install the combined rentals+media hApp; a network without the block is unchanged.
 *
 *   node devnet/network-node.ts media-provider --network network.json --media-dist dist [--data <dir>] [--name <id>]
 *
 *   An independent always-on media provider: its own conductor and key, the media DNA only (no
 *   rentals cell, so no listings, bookings, messages or arrival information), and writes
 *   <data>/media-provider-status.json (readiness, known peers, storage) every 30 s.
 *
 * Restarting either command with the same --data reuses its conductor, keys and apps. A data directory
 * holding a network of another hApp build (another DNA, or a network.json from before canonical
 * builds) is refused and left untouched: start the new build's network with a new --data directory
 * (docs/DNA_VERSIONING.md).
 * Test network only: HHT test credits have no monetary value, and the connection files hold this
 * machine's zome-call signing keys (never share them; network.json holds none).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { encodeHashToBase64, getSigningCredentials, type AgentPubKey, type AppInfo, type CellId } from '@holochain/client';
import { cellIdForRole, connectApp, installApp, startBootstrap, startLocalConductor, type BootstrapServer, type LocalConductor } from '../lib/conductor.ts';
import { ESCROW_TEMPLATE_V2_TITLE, HH_ROLE, HoloHomesClient, type EscrowService } from '../lib/escrow.ts';
import { executorLoop } from '../lib/executor-loop.ts';
import { holohomesTemplate, UNYT_DIR, UNYT_HAPP } from '../lib/library.ts';
import { HHT_UNITS, setupTestNetwork } from '../lib/network.ts';
import { DEPOSIT_NIGHTS, HOLOHOMES_HAPP, retry, SERVICE_FEE } from '../lib/stack.ts';
import { DEFAULT_NETWORK_CREDIT_LIMIT } from '../lib/topology.ts';
import { b64, UnytClient, type B64 } from '../lib/transactor.ts';
import { identityFile } from '../../scripts/dna-identity.mjs';
import { installMediaProvider, mediaProviderStatus, readMediaArtefacts, type NetworkMediaDescriptor } from '../lib/media-network.ts';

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

/** network.json format. 1 (Alpha 1 rehearsal) had no hApp identity; it is refused, not upgraded. */
const DESCRIPTOR_SCHEMA = 2;

/** The public description of a network: what a participant needs to join, and nothing secret. */
export interface NetworkDescriptor {
  schema?: number;
  name: string;
  warning: string;
  bootstrapUrl: string;
  networkSeed: string;
  /** The HoloHomes cell DNA hash on this network: the DNA identity modified by the network seed. */
  holohomesDnaHash: B64;
  /** The hApp every peer installs: checksum, the DNA identity (no seed), version and build configuration. */
  holohomes?: { happSha256: string; dnaIdentity: B64 | null; version: string | null; buildConfig: string | null; verified: boolean };
  unyt: { dnaHash: B64; progenitor: B64; globalDefinition: B64; codeTemplate: B64 };
  escrowServices: Record<string, B64>;
  executor: B64;
  creditLimit: string;
  currencies: { symbol: string; fiat: string; index: string; testOnly: true }[];
  /** Optional shared photographs (absent: the network has no media role; nothing else changes). */
  media?: NetworkMediaDescriptor;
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

const sha256File = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const REPO_ROOT = path.resolve(UNYT_DIR, '..');

/**
 * The HoloHomes hApp this node installs (--happ, default workdir/holo_airbnb.happ) and, when a build
 * manifest accompanies it (--manifest, or holohomes-manifest.json beside the hApp, or dist/), the
 * manifest's identity. A manifest that does not describe this hApp is always refused.
 */
function holohomesRelease() {
  const happ = fromCaller(arg('--happ') ?? HOLOHOMES_HAPP);
  if (!existsSync(happ)) throw new Error(`no HoloHomes hApp at ${happ}: use --happ with the distributed holo_airbnb.happ`);
  const sha256 = sha256File(happ);
  const candidates = arg('--manifest') ? [fromCaller(arg('--manifest')!)] : [path.join(path.dirname(happ), 'holohomes-manifest.json'), path.join(REPO_ROOT, 'dist', 'holohomes-manifest.json')];
  const manifestFile = candidates.find(f => existsSync(f));
  if (arg('--manifest') && !manifestFile) throw new Error(`no build manifest at ${candidates[0]}`);
  let manifest: { application: { version: string }; dna: { hash: B64 }; happ: { sha256: string }; buildConfig: { id: string } } | null = null;
  if (manifestFile) {
    const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
    if (m.happ?.sha256 === sha256) manifest = m;
    else if (arg('--manifest') || path.dirname(manifestFile) === path.dirname(happ)) {
      throw new Error(`the hApp ${happ} (sha256 ${sha256}) is not the one its build manifest ${manifestFile} describes (sha256 ${m.happ?.sha256}). Use the hApp distributed with that manifest.`);
    }
  }
  return { happ, sha256, manifest, manifestFile: manifest ? manifestFile! : null };
}

/** The operator installs only a canonical hApp: described by a manifest whose DNA is release/dna-identity.json's. */
function requireCanonical(release: ReturnType<typeof holohomesRelease>) {
  if (flag('--allow-unverified-happ')) {
    log(`WARNING: --allow-unverified-happ: hApp ${release.sha256} is not checked against a canonical build manifest`);
    return false;
  }
  if (!release.manifest) {
    throw new Error(
      `the hApp ${release.happ} (sha256 ${release.sha256}) has no matching build manifest. Build it with \`npm run build:canonical\` and use dist/holo_airbnb.happ, ` +
        'or pass --happ and --manifest for distributed artefacts (--allow-unverified-happ for a private experiment).',
    );
  }
  const canonical = JSON.parse(readFileSync(identityFile(), 'utf8')).dnaHash as B64;
  if (release.manifest.dna.hash !== canonical) {
    throw new Error(`the hApp's DNA ${release.manifest.dna.hash} is not the canonical HoloHomes DNA ${canonical} (release/dna-identity.json); see docs/DNA_VERSIONING.md`);
  }
  return true;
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
  const release = holohomesRelease();
  const verified = requireCanonical(release);
  // Refuse a data directory of another network before starting anything in it.
  if (existsSync(descriptorFile)) {
    const persisted: NetworkDescriptor = JSON.parse(readFileSync(descriptorFile, 'utf8'));
    if (!persisted.holohomes || (persisted.schema ?? 1) < DESCRIPTOR_SCHEMA) {
      throw new Error(
        `${dataDir} holds a network created before canonical builds (HoloHomes DNA ${persisted.holohomesDnaHash}, no hApp checksum). ` +
          'It is left untouched. Start the network for this build with a new --data directory (docs/DNA_VERSIONING.md).',
      );
    }
    if (persisted.holohomes.happSha256 !== release.sha256) {
      throw new Error(
        `${dataDir} holds a network of another HoloHomes hApp (sha256 ${persisted.holohomes.happSha256}, DNA ${persisted.holohomes.dnaIdentity}); ` +
          `this hApp is ${release.sha256}${release.manifest ? ` (DNA ${release.manifest.dna.hash})` : ''}. The data is left untouched. ` +
          'Use the hApp that network was created with, or a new --data directory for a new network (docs/DNA_VERSIONING.md).',
      );
    }
    if (arg('--seed') && arg('--seed') !== persisted.networkSeed) {
      throw new Error(`${dataDir} holds the network with seed ${persisted.networkSeed}; --seed ${arg('--seed')} would be another network. Use a new --data directory for it.`);
    }
  }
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
    const hhInfo = await installApp(admin, { appId: 'holohomes-holohomes-ops', happPath: release.happ, agentKey: ops.key, networkSeed, seedRoles: [HH_ROLE] });
    const opsHh = new HoloHomesClient(await connectApp(admin, conductor.appPort, 'holohomes-holohomes-ops'));
    const codeTemplate = b64(await retry('publish escrow template', () => opsUnyt.createCodeTemplate(holohomesTemplate(ESCROW_TEMPLATE_V2_TITLE).codeTemplate), 60, 1000));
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
        // Booking agreements v2: this DNA only accepts v2 terms, which need a v2 service.
        escrow_version: 2,
      };
      const record = (await opsHh.publishEscrowService(service)) as { signed_action: { hashed: { hash: Uint8Array } } };
      escrowServices[unit.fiat] = b64(record.signed_action.hashed.hash);
    }
    network = {
      schema: DESCRIPTOR_SCHEMA,
      name: 'HoloHomes Test',
      warning: 'Test network. HHT credits have no monetary value. The executor is a trusted test service.',
      bootstrapUrl: publicUrl,
      networkSeed,
      holohomesDnaHash: b64(cellIdForRole(hhInfo, HH_ROLE)[0]),
      holohomes: {
        happSha256: release.sha256,
        dnaIdentity: release.manifest?.dna.hash ?? null,
        version: release.manifest?.application.version ?? null,
        buildConfig: release.manifest?.buildConfig.id ?? null,
        verified,
      },
      unyt: { dnaHash: unytDnaHash, progenitor: b64(prog.key), globalDefinition: setup.globalDefinition, codeTemplate },
      escrowServices,
      executor: b64(ops.key),
      creditLimit,
      currencies: HHT_UNITS.map(u => ({ symbol: u.currency, fiat: u.fiat, index: u.index, testOnly: true as const })),
    };
    writeFileSync(descriptorFile, JSON.stringify(network, null, 2));
  }

  // Optional shared media: a media-only provider app under its own key (never the executor's), on this
  // network's seed. Its seeded DNA hash is what participants' media cells must have.
  const mediaDist = arg('--media-dist');
  if (mediaDist) {
    const media = readMediaArtefacts(fromCaller(mediaDist));
    if (network.holohomes?.dnaIdentity && media.rentalsDnaIdentity !== network.holohomes.dnaIdentity) {
      throw new Error(`the combined hApp's rentals DNA ${media.rentalsDnaIdentity} is not this network's HoloHomes DNA ${network.holohomes.dnaIdentity}; media not enabled`);
    }
    if (network.media && (network.media.happSha256 !== media.combinedSha256 || network.media.dnaIdentity !== media.dnaIdentity)) {
      throw new Error(`this network already advertises media hApp ${network.media.happSha256} (DNA ${network.media.dnaIdentity}); ${mediaDist} holds ${media.combinedSha256} (DNA ${media.dnaIdentity}). The data is left untouched.`);
    }
    const provider = await installMediaProvider(admin, { appId: 'media-provider-operator', providerHapp: media.providerHapp, networkSeed: network.networkSeed });
    if (network.media && network.media.dnaHash !== provider.dnaHash) {
      throw new Error(`the operator's media provider cell ${provider.dnaHash} is not the network's media DNA ${network.media.dnaHash}`);
    }
    if (!network.media) {
      network.media = {
        schema: 1,
        roleName: 'media',
        required: false,
        experimental: true,
        dnaIdentity: media.dnaIdentity,
        dnaHash: provider.dnaHash,
        happSha256: media.combinedSha256,
        providerHappSha256: media.providerSha256,
      };
      writeFileSync(descriptorFile, JSON.stringify(network, null, 2));
    }
    // The operator's own media cell exists to derive the seeded DNA hash. It serves photographs only
    // with --media-provider (optional participation); otherwise it stays installed but disabled.
    if (flag('--media-provider')) {
      await admin.enableApp({ installed_app_id: 'media-provider-operator' });
      await connectApp(admin, conductor.appPort, 'media-provider-operator');
    } else {
      await admin.disableApp({ installed_app_id: 'media-provider-operator' });
    }
    log(`shared media enabled (EXPERIMENTAL): media DNA ${network.media.dnaIdentity} (on this network ${network.media.dnaHash}); combined hApp sha256 ${network.media.happSha256}; operator media provider ${flag('--media-provider') ? `ON (${b64(provider.info.agent_pub_key)})` : 'off (pass --media-provider to serve photographs)'}`);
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
  log(`  network seed ${network.networkSeed}; HoloHomes DNA ${network.holohomes!.dnaIdentity ?? '(unverified)'} (on this network ${network.holohomesDnaHash}); Unyt DNA ${network.unyt.dnaHash}`);
  log(`  HoloHomes hApp sha256 ${network.holohomes!.happSha256}${network.holohomes!.version ? `, version ${network.holohomes!.version}` : ''}`);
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
  // Refuse, before starting or installing anything, a network description without hApp identity or a different hApp.
  if (!network.holohomes || (network.schema ?? 1) < DESCRIPTOR_SCHEMA) {
    throw new Error(`${descriptorPath} describes a network created before canonical builds (HoloHomes DNA ${network.holohomesDnaHash}). Ask the operator for the current network.json.`);
  }
  const release = holohomesRelease();
  // Which network a participant data directory belongs to, written on its first join and checked before
  // its conductor starts, so a directory of another network or build is refused without being opened.
  const markerFile = path.join(dataDir, 'holohomes-node.json');
  const marker = { schema: 1, name, networkSeed: network.networkSeed, bootstrapUrl: network.bootstrapUrl, happSha256: network.holohomes.happSha256, dnaIdentity: network.holohomes.dnaIdentity };
  if (existsSync(markerFile)) {
    const m = JSON.parse(readFileSync(markerFile, 'utf8')) as typeof marker;
    if (m.networkSeed !== marker.networkSeed || m.happSha256 !== marker.happSha256 || m.name !== name) {
      throw new Error(
        `${dataDir} belongs to ${m.name} on another network or build (seed ${m.networkSeed}, hApp ${m.happSha256}); this network is seed ${marker.networkSeed}, hApp ${marker.happSha256}. ` +
          'It is left untouched: use a new --data directory.',
      );
    }
  } else if (existsSync(path.join(dataDir, 'conductor'))) {
    throw new Error(
      `${dataDir} holds a conductor from before canonical builds (no holohomes-node.json), so its network cannot be checked without opening it. ` +
        'It is left untouched: use a new --data directory (docs/DNA_VERSIONING.md).',
    );
  }
  if (release.sha256 !== network.holohomes.happSha256) {
    const mine = release.manifest ? `version ${release.manifest.application.version}, DNA ${release.manifest.dna.hash}` : 'no build manifest';
    const theirs = `version ${network.holohomes.version ?? 'unknown'}, DNA ${network.holohomes.dnaIdentity ?? 'unknown'}`;
    throw new Error(
      `this machine's HoloHomes hApp is not the network's: sha256 ${release.sha256} (${mine}); the network runs ${network.holohomes.happSha256} (${theirs}). ` +
        'Nothing was installed. Use the holo_airbnb.happ distributed for this network (check it with npm run verify:artefacts).',
    );
  }
  log(`joining ${network.name} through ${network.bootstrapUrl} as ${name}`);
  const conductor = await startLocalConductor({ dataDir: path.join(dataDir, 'conductor'), bootstrapUrl: network.bootstrapUrl, logFile: path.join(dataDir, 'conductor.log') });
  const abort = new AbortController();
  await stayUp(conductor, null, abort);
  const admin = conductor.admin;
  const { key } = await agentFor(conductor, `holohomes-${name}`);
  const unytProps = { [UNYT_ROLE]: { progenitor_pubkey: network.unyt.progenitor } };
  const unytInfo = await installApp(admin, { appId: `unyt-${name}`, happPath: UNYT_HAPP, agentKey: key, roleProperties: unytProps, networkSeed: network.networkSeed });
  const hhInfo = await installApp(admin, { appId: `holohomes-${name}`, happPath: release.happ, agentKey: key, networkSeed: network.networkSeed, seedRoles: [HH_ROLE] });
  const unytDna = b64(cellIdForRole(unytInfo, UNYT_ROLE)[0]);
  const hhDna = b64(cellIdForRole(hhInfo, HH_ROLE)[0]);
  if (unytDna !== network.unyt.dnaHash || hhDna !== network.holohomesDnaHash) {
    await conductor.stop();
    throw new Error(
      `this node's installed apps do not match the network: HoloHomes ${hhDna} (network ${network.holohomesDnaHash}), Unyt ${unytDna} (network ${network.unyt.dnaHash}). ` +
        `Either the network description is not the operator's, or ${dataDir} holds apps installed for another network or build (use a new --data directory), ` +
        'or the Unyt hApp differs (use unyt/vendor/unyt.happ from npm run fetch -w unyt).',
    );
  }
  // Every HoloHomes and Unyt app in this conductor must be on this network, not only the two just named.
  const foreign = (await admin.listApps({})).filter(a => {
    const role = a.installed_app_id.startsWith('holohomes-') ? HH_ROLE : a.installed_app_id.startsWith('unyt-') ? UNYT_ROLE : null;
    if (!role || !a.cell_info[role]) return false;
    if (a.installed_app_id === `holohomes-${name}` || a.installed_app_id === `unyt-${name}`) return false;
    return b64(cellIdForRole(a, role)[0]) !== (role === HH_ROLE ? network.holohomesDnaHash : network.unyt.dnaHash);
  });
  if (foreign.length) {
    await conductor.stop();
    throw new Error(`this node's conductor also holds apps of another network (${foreign.map(a => a.installed_app_id).join(', ')}). Use a new --data directory for this network.`);
  }
  writeFileSync(markerFile, JSON.stringify(marker, null, 2));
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
      const gbpService = (await hh.getEscrowServices()).find(
        s => s.service.code_template === network.unyt.codeTemplate && b64(s.executor) === network.executor && s.service.currency === 'HHT-GBP',
      );
      const eurService = (await hh.getEscrowServices()).find(
        s => s.service.code_template === network.unyt.codeTemplate && b64(s.executor) === network.executor && s.service.currency === 'HHT-EUR',
      );
      const hashOfRec = (r: unknown) => (r as { signed_action: { hashed: { hash: Uint8Array } } }).signed_action.hashed.hash;
      const samples: {
        title: string;
        description: string;
        location: { lat: number; lng: number };
        currency: string;
        nightly: number;
        cleaning: number;
        policy: 'Flexible' | 'Moderate' | 'Strict';
        payment: 'Escrow' | 'NoEscrow';
        deposit: string;
        acceptance: 'Manual' | 'Automatic';
        service: Uint8Array | null;
        promoTitle?: string;
        promoPercent?: number;
      }[] = [
        {
          title: 'Oxford Terrace · Escrow & Deposit (Moderate)',
          description: 'Escrow required with refundable HHT-GBP deposit (24 h inspection) and host-paid service fee. Test credits only.',
          location: { lat: 51.752, lng: -1.2577 },
          currency: 'GBP',
          nightly: 125,
          cleaning: 25,
          policy: 'Moderate',
          payment: 'Escrow',
          deposit: '125',
          acceptance: 'Manual',
          service: gbpService?.service_hash ?? null,
        },
        {
          title: 'Camden Studio · No Escrow',
          description: 'Arranged directly without Unyt escrow or deposit. Demonstrates NoEscrow booking policy.',
          location: { lat: 51.539, lng: -0.1426 },
          currency: 'GBP',
          nightly: 60,
          cleaning: 0,
          policy: 'Flexible',
          payment: 'NoEscrow',
          deposit: '0',
          acceptance: 'Manual',
          service: null,
        },
        {
          title: 'Bath Georgian Flat · Flexible & Refundable Deposit',
          description: 'Flexible cancellation (full refund up to 24 h before arrival) with refundable deposit held for 24 h inspection.',
          location: { lat: 51.3811, lng: -2.359 },
          currency: 'GBP',
          nightly: 95,
          cleaning: 15,
          policy: 'Flexible',
          payment: 'Escrow',
          deposit: '100',
          acceptance: 'Manual',
          service: gbpService?.service_hash ?? null,
        },
        {
          title: 'Edinburgh Loft · Late/Strict Cancellation Policy',
          description: 'Strict cancellation policy demonstrating late-cancellation partial host compensation and cleaning fee refund.',
          location: { lat: 55.9533, lng: -3.1883 },
          currency: 'GBP',
          nightly: 140,
          cleaning: 30,
          policy: 'Strict',
          payment: 'Escrow',
          deposit: '150',
          acceptance: 'Manual',
          service: gbpService?.service_hash ?? null,
        },
        {
          title: 'Shoreditch Loft · Instant Booking (Auto-Accept)',
          description: 'Automatic acceptance enabled when this sample host is online. Paid in HHT-GBP escrow.',
          location: { lat: 51.5245, lng: -0.0786 },
          currency: 'GBP',
          nightly: 110,
          cleaning: 20,
          policy: 'Flexible',
          payment: 'Escrow',
          deposit: '80',
          acceptance: 'Automatic',
          service: gbpService?.service_hash ?? null,
        },
        {
          title: 'Bristol Harbourside · Public Promotion WELCOME15',
          description: 'Active public promotion code WELCOME15 (15% off accommodation). Personalised private offers can also be sent from Messages.',
          location: { lat: 51.4488, lng: -2.6033 },
          currency: 'GBP',
          nightly: 100,
          cleaning: 20,
          policy: 'Flexible',
          payment: 'Escrow',
          deposit: '75',
          acceptance: 'Manual',
          service: gbpService?.service_hash ?? null,
          promoTitle: 'WELCOME15',
          promoPercent: 15,
        },
        {
          title: 'Dublin Quay Suite · EUR Personalised Offer Ready',
          description: 'HHT-EUR escrow listing ready for private personalised offers sent via encrypted enquiry conversation.',
          location: { lat: 53.3498, lng: -6.2603 },
          currency: 'EUR',
          nightly: 120,
          cleaning: 25,
          policy: 'Moderate',
          payment: 'Escrow',
          deposit: '120',
          acceptance: 'Manual',
          service: eurService?.service_hash ?? null,
        },
      ];
      for (const s of samples) {
        const listingHash = hashOfRec(
          await hh.call('create_listing', {
            title: s.title,
            description: s.description,
            location: s.location,
            max_guests: 4,
            nightly_price: s.nightly,
            cleaning_fee: s.cleaning,
            currency: s.currency,
            cancellation_policy: s.policy,
            property_type: 'Apartment',
            host_name: name,
          }),
        );
        await hh.call('set_booking_policy', {
          listing_hash: listingHash,
          time_zone: 'Europe/London',
          check_in_minutes: 15 * 60,
          check_out_minutes: 11 * 60,
          payment: s.payment,
          security_deposit: s.deposit,
          cancellation_policy: s.policy,
          acceptance: s.acceptance,
          conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 30, max_guests: 4 },
          escrow_service: s.service,
          inspection_hours: 24,
        });
        if (s.promoTitle && s.promoPercent) {
          await hh.call('publish_promotion', {
            host: key,
            recipient: null,
            listings: [listingHash],
            discount: { Percent: s.promoPercent },
            stay_from: null,
            stay_until: null,
            min_nights: 1,
            expires_at: (Date.now() + 90 * 86_400_000) * 1000,
            max_redemptions: 100,
            nonce: `demo-${s.promoTitle}`,
            title: s.promoTitle,
          });
        }
      }
      log(`created ${samples.length} Alpha 1.4 sample v2 listings with booking policies and public promotion WELCOME15`);
    }
  }
  writePrivate(connFile, await connectionFile(conductor, network, [{ name, key, apps: [`holohomes-${name}`, `unyt-${name}`] }]));
  log(`connection file for this machine's UI: ${connFile}`);
  log(`UI: npm run dev -w ui, then http://localhost:5173/?devnet=${name}. Ctrl-C to stop this node.`);
  await new Promise(() => {});
}

/** An independent always-on media availability provider (docs/MEDIA_PROVIDER_GUIDE.md). */
async function mediaProvider() {
  const descriptorPath = arg('--network');
  const mediaDist = arg('--media-dist');
  if (!descriptorPath || !mediaDist) throw new Error('usage: network-node.ts media-provider --network <network.json> --media-dist <dist> [--data <dir>] [--name <id>]');
  const name = arg('--name') ?? 'provider';
  if (!/^[a-z0-9-]+$/.test(name)) throw new Error('choose a provider name of lowercase letters, digits and dashes');
  const network: NetworkDescriptor = JSON.parse(readFileSync(fromCaller(descriptorPath), 'utf8'));
  if (!network.media) throw new Error(`${descriptorPath} does not advertise shared media (no "media" block): nothing to provide`);
  const media = readMediaArtefacts(fromCaller(mediaDist));
  if (media.providerSha256 !== network.media.providerHappSha256 || media.dnaIdentity !== network.media.dnaIdentity) {
    throw new Error(`this machine's media provider hApp (sha256 ${media.providerSha256}, DNA ${media.dnaIdentity}) is not the network's (${network.media.providerHappSha256}, DNA ${network.media.dnaIdentity}). Nothing was installed.`);
  }
  const dataDir = fromCaller(arg('--data') ?? path.join(UNYT_DIR, '.devnet', `media-${name}`));
  const markerFile = path.join(dataDir, 'holohomes-media-provider.json');
  const marker = { schema: 1, name, networkSeed: network.networkSeed, bootstrapUrl: network.bootstrapUrl, mediaDnaHash: network.media.dnaHash };
  if (existsSync(markerFile)) {
    const m = JSON.parse(readFileSync(markerFile, 'utf8')) as typeof marker;
    if (m.networkSeed !== marker.networkSeed || m.mediaDnaHash !== marker.mediaDnaHash) {
      throw new Error(`${dataDir} belongs to a media provider of another network (seed ${m.networkSeed}, media DNA ${m.mediaDnaHash}). It is left untouched: use a new --data directory.`);
    }
  } else if (existsSync(path.join(dataDir, 'conductor'))) {
    throw new Error(`${dataDir} holds a conductor without a provider marker; it is left untouched: use a new --data directory.`);
  }
  const conductor = await startLocalConductor({ dataDir: path.join(dataDir, 'conductor'), bootstrapUrl: network.bootstrapUrl, logFile: path.join(dataDir, 'conductor.log') });
  const abort = new AbortController();
  await stayUp(conductor, null, abort);
  const appId = `media-provider-${name}`;
  const provider = await installMediaProvider(conductor.admin, { appId, providerHapp: media.providerHapp, networkSeed: network.networkSeed });
  if (provider.dnaHash !== network.media.dnaHash) {
    await conductor.stop();
    throw new Error(`the provider's media cell ${provider.dnaHash} is not the network's media DNA ${network.media.dnaHash}`);
  }
  writeFileSync(markerFile, JSON.stringify(marker, null, 2));
  const ws = await connectApp(conductor.admin, conductor.appPort, appId);
  log(`media provider ${appId} (${b64(provider.info.agent_pub_key)}) on ${network.name}, media DNA ${provider.dnaHash}`);
  const statusFile = path.join(dataDir, 'media-provider-status.json');
  for (;;) {
    try {
      const st = await mediaProviderStatus(conductor.admin, conductor.appPort, appId, ws);
      writeFileSync(statusFile, JSON.stringify(st, null, 2));
      log(`status: ${st.ready ? 'READY' : 'not ready'}; cell ${st.cellReady ? 'answers' : 'not answering'}; known peers ${st.knownPeers ?? '?'}; media DHT ${st.storage ? `${(st.storage.dhtBytesOnDisk / 1e6).toFixed(1)} MB on disk` : 'unknown'}`);
    } catch (e) {
      log(`status check failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    await new Promise(r => setTimeout(r, Number(process.env.HH_MEDIA_PROVIDER_STATUS_MS ?? 30_000)));
  }
}

if (mode === 'operator' || mode === 'join' || mode === 'media-provider') {
  try {
    await (mode === 'operator' ? operator() : mode === 'join' ? join() : mediaProvider());
  } catch (e) {
    // A refusal (wrong hApp, another network's data) is a message for the person running the node.
    console.error(`[${mode}] REFUSED: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
} else {
  console.error('usage: node devnet/network-node.ts operator --public-url http://<ip>:<port> [...] | join --network <network.json> --name <name> [...] | media-provider --network <network.json> --media-dist <dist> [...]');
  process.exit(2);
}
