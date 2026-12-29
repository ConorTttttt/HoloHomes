/**
 * Why does the first photograph retrieval after a media provider restart take ~2 minutes?
 * (docs/STANDALONE_MEDIA_VERIFICATION.md, "Provider restart delay").
 *
 * Independent conductor processes on one local bootstrap/relay server: a host publishes a photograph,
 * a full-arc provider replicates it, the host goes offline, the provider restarts on the same data
 * directory, and a brand-new guest joins at once. Every second the probe records, separately:
 *   - the provider's own view of itself (agent info, storage arc);
 *   - the guest's view of the provider (agent info known? which address? which arc?);
 *   - each retrieval attempt: how long the zome call blocked, and what it returned;
 * so peer discovery, arc availability, request timeouts and retrieval can be told apart.
 *
 *   HOLOHOMES_MEDIA_LIVE_DIR=/mnt/holochain/hh-tmp/<new> HH_MEDIA_FIXTURES=<make-fixtures.py dir> \
 *   HH_MEDIA_HAPP=dist/holo_airbnb_media.happ HOLOCHAIN_BIN=... \
 *   node --import tsx e2e/media-live/restart-probe.ts [label]
 *
 * Network settings come from the environment exactly as for every HoloHomes conductor (NETWORK_DEFAULTS
 * in unyt/lib/conductor.ts), so a variant is run by setting e.g. HOLOHOMES_GOSSIP_INITIATE_MS.
 * Writes <dir>/restart-probe.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppWebsocket } from '@holochain/client';
import {
  agentInfoRefresh,
  bootstrapPollMaxMs,
  connectApp,
  gossipConfig,
  installApp,
  minPublishIntervalMs,
  requestTimeoutS,
  startBootstrap,
  startLocalConductor,
  type LocalConductor,
} from '../../unyt/lib/conductor.ts';
import { DistributedMediaStorage } from '../../ui/src/features/media/shared/distributedMediaStorage.ts';
import { HolochainMediaTransport } from '../../ui/src/features/media/shared/holochainMediaTransport.ts';
import { MemoryVariantCache } from '../../ui/src/features/media/shared/variantCache.ts';
import { MemoryMediaStorage } from '../../ui/src/features/media/mediaStorage.ts';
import { parseMediaRef } from '../../ui/src/features/media/shared/publicImage.ts';
import type { PhotoVariantName, ProcessedPhotoResult } from '../../ui/src/features/media/types.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const RUN = process.env.HOLOHOMES_MEDIA_LIVE_DIR!;
if (!RUN) throw new Error('set HOLOHOMES_MEDIA_LIVE_DIR to a NEW directory');
if (existsSync(path.join(RUN, 'restart-probe.json'))) throw new Error(`${RUN} was already used`);
mkdirSync(RUN, { recursive: true });
const HAPP = process.env.HH_MEDIA_HAPP ?? path.join(ROOT, 'dist/holo_airbnb_media.happ');
const FIXTURES = process.env.HH_MEDIA_FIXTURES!;
const LABEL = process.argv[2] ?? 'defaults';
const TRIALS = Number(process.env.HH_PROBE_TRIALS ?? 2);
const RUN_ID = Date.now();
// Each trial is its own network: a later trial must not find an earlier trial's stopped nodes.
let SEED = '';
const NAMES: PhotoVariantName[] = ['thumbnail', 'card', 'gallery', 'fullscreen'];
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
process.on('unhandledRejection', (e) => console.log('[unhandled rejection, ignored]', String(e).slice(0, 200)));

type Fx = { variants: Record<PhotoVariantName, { file: string; width: number; height: number; sha256: string }> };
const fixtures: Fx[] = JSON.parse(readFileSync(path.join(FIXTURES, 'fixtures.json'), 'utf8'));
function processed(fx: Fx): ProcessedPhotoResult {
  const variants = {} as ProcessedPhotoResult['variants'];
  for (const n of NAMES) {
    const v = fx.variants[n];
    const bytes = new Uint8Array(readFileSync(path.join(FIXTURES, v.file)));
    variants[n] = { variant: n, mimeType: 'image/webp', width: v.width, height: v.height, bytes, sizeBytes: bytes.length, contentHash: v.sha256 };
  }
  return { contentHash: fx.variants.fullscreen.sha256, mimeType: 'image/webp', originalSizeBytes: 0, originalWidth: 3000, originalHeight: 2000, width: variants.fullscreen.width, height: variants.fullscreen.height, orientationApplied: 1, inspectionBefore: {} as never, inspectionAfter: { clean: true, violations: [] }, variants, processingMs: 0 };
}

type Node = { name: string; conductor: LocalConductor; app: AppWebsocket; agent: Uint8Array; media: DistributedMediaStorage; transport: HolochainMediaTransport; local: MemoryMediaStorage; dna: Uint8Array };
async function boot(name: string, bootstrapUrl: string, dirName = name): Promise<Node> {
  const conductor = await startLocalConductor({ dataDir: path.join(RUN, dirName), bootstrapUrl, logFile: path.join(RUN, `${dirName}.log`) });
  const existing = (await conductor.admin.listApps({})).find((a) => a.installed_app_id === 'probe');
  const agent = existing ? existing.agent_pub_key : await conductor.admin.generateAgentPubKey();
  const info = existing ?? (await installApp(conductor.admin, { appId: 'probe', happPath: HAPP, agentKey: agent, networkSeed: SEED, seedRoles: ['media', 'rentals'] }));
  const app = await connectApp(conductor.admin, conductor.appPort, 'probe');
  const cell = info.cell_info.media.find((c) => c.type === 'provisioned')!;
  const dna = (cell as { value: { cell_id: [Uint8Array, Uint8Array] } }).value.cell_id[0];
  const local = new MemoryMediaStorage();
  const readTimeoutMs = process.env.HH_MEDIA_READ_TIMEOUT_MS !== undefined ? Number(process.env.HH_MEDIA_READ_TIMEOUT_MS) : undefined;
  const transport = new HolochainMediaTransport((fn, p) => app.callZome({ role_name: 'media', zome_name: 'media', fn_name: fn, payload: p }) as never, { readTimeoutMs });
  const media = new DistributedMediaStorage({ local, cache: new MemoryVariantCache(64 << 20), transport });
  return { name, conductor, app, agent, media, transport, local, dna };
}

/** kitsune2 agent id = the 32 core bytes of the Holochain agent key, base64url. */
const kitsuneId = (agent: Uint8Array) => Buffer.from(agent.slice(3, 35)).toString('base64url');

/** What `observer`'s conductor currently believes about `subject` on the media space. */
async function viewOf(observer: Node, subject: Uint8Array) {
  const id = kitsuneId(subject);
  try {
    const infos = await observer.conductor.admin.agentInfo({ dna_hashes: [observer.dna] });
    for (const s of infos) {
      const outer = JSON.parse(s);
      const inner = typeof outer.agentInfo === 'string' ? JSON.parse(outer.agentInfo) : outer.agentInfo ?? outer;
      if (inner.agent === id) return { known: true, url: inner.url ?? null, storageArc: inner.storageArc ?? null, createdAt: inner.createdAt, peers: infos.length };
    }
    return { known: false, peers: infos.length };
  } catch (e) {
    return { known: false, error: String(e).slice(0, 120) };
  }
}

const results: Record<string, unknown> = {
  label: LABEL,
  startedAt: new Date().toISOString(),
  mediaReadTimeoutMs: process.env.HH_MEDIA_READ_TIMEOUT_MS ?? 'MEDIA_READ_TIMEOUT_MS (30000)',
  settings: { requestTimeoutS: requestTimeoutS() ?? 60, minPublishIntervalMs: minPublishIntervalMs(), agentInfoRefresh: agentInfoRefresh(), bootstrapPollMaxMs: bootstrapPollMaxMs(), gossip: gossipConfig() ?? 'holochain default (120 s + 10 s jitter)' },
  trials: [] as unknown[],
};
const save = () => writeFileSync(path.join(RUN, 'restart-probe.json'), JSON.stringify(results, null, 2));

const bootstrap = await startBootstrap();
const nodes: Node[] = [];
try {
  for (let t = 0; t < TRIALS; t++) {
    SEED = `restart-probe-${RUN_ID}-${t + 1}`;
    const trial: Record<string, unknown> = { trial: t + 1, seed: SEED, timeline: [] as unknown[], attempts: [] as unknown[] };
    (results.trials as unknown[]).push(trial);
    const host = await boot(`host-${t}`, bootstrap.url);
    nodes.push(host);
    const provider = await boot(`provider-${t}`, bootstrap.url);
    nodes.push(provider);
    // Host publishes one photograph; the provider fetches it (and so holds every chunk).
    const fx = fixtures[t % fixtures.length];
    const stored = await host.local.storeProcessedPhoto(processed(fx));
    let pub: Awaited<ReturnType<typeof host.media.publish>> | null = null;
    for (let i = 0; !pub; i++) {
      pub = await host.media.publish(stored.contentHash).catch((e) => {
        if (i >= 5) throw e;
        return null;
      });
      if (!pub) await sleep(5000);
    }
    const assetId = parseMediaRef(pub.storageUrl)!;
    const t0r = Date.now();
    for (;;) {
      const r = await provider.media.resolveVariant(pub.storageUrl, 'fullscreen').catch(() => null);
      if (r?.variant === 'fullscreen') break;
      if (Date.now() - t0r > 300_000) throw new Error('provider never replicated the photograph');
      await sleep(2000);
    }
    trial.providerReplicatedMs = Date.now() - t0r;
    await host.conductor.stop();
    nodes.splice(nodes.indexOf(host), 1);

    // Restart the provider on the same data directory, then a brand-new guest joins at once.
    await provider.conductor.stop();
    nodes.splice(nodes.indexOf(provider), 1);
    const T0 = Date.now();
    const at = () => Date.now() - T0;
    const provider2 = await boot(`provider-${t}`, bootstrap.url);
    nodes.push(provider2);
    trial.providerBackMs = at();
    const guest = await boot(`guest-${t}`, bootstrap.url);
    nodes.push(guest);
    trial.guestInstalledMs = at();

    let done = false;
    const watch = (async () => {
      while (!done) {
        const self = await viewOf(provider2, provider2.agent);
        const seen = await viewOf(guest, provider2.agent);
        (trial.timeline as unknown[]).push({ ms: at(), providerSelf: self, guestSeesProvider: seen });
        if (seen.known && trial.guestKnowsProviderMs === undefined) trial.guestKnowsProviderMs = at();
        if (seen.known && Array.isArray(seen.storageArc) && trial.guestSeesProviderArcMs === undefined) trial.guestSeesProviderArcMs = at();
        if (Array.isArray(self.storageArc) && trial.providerAnnouncesArcMs === undefined) trial.providerAnnouncesArcMs = at();
        await sleep(1000);
      }
    })();

    // Retrieval: a manifest lookup, then the bytes; each zome call's own blocking time is recorded.
    for (;;) {
      const a0 = Date.now();
      let manifestFound = false;
      let error: string | null = null;
      try {
        // Through the same transport the UI uses (with its bounded read timeout, MEDIA_READ_TIMEOUT_MS).
        manifestFound = (await guest.transport.getManifest(assetId)) !== null;
      } catch (e) {
        error = String(e).slice(0, 160);
      }
      (trial.attempts as unknown[]).push({ startMs: a0 - T0, blockedMs: Date.now() - a0, manifestFound, error });
      if (manifestFound) {
        trial.manifestMs = at();
        break;
      }
      if (at() > 420_000) break;
      await sleep(1000);
    }
    if (trial.manifestMs !== undefined) {
      const b0 = Date.now();
      const r = await guest.media.resolveVariant(pub.storageUrl, 'fullscreen').catch((e) => (trial.fetchError = String(e), null));
      trial.bytesBlockedMs = Date.now() - b0;
      trial.firstRetrievalMs = at();
      trial.verified = r?.variant === 'fullscreen' && createHash('sha256').update(r.bytes).digest('hex') === fx.variants.fullscreen.sha256;
    }
    done = true;
    await watch;
    console.log(JSON.stringify({ trial: t + 1, ...Object.fromEntries(Object.entries(trial).filter(([k]) => !['timeline', 'attempts'].includes(k))), attempts: (trial.attempts as unknown[]).length }));
    save();
    await guest.conductor.stop();
    await provider2.conductor.stop();
    nodes.length = 0;
  }
  results.finishedAt = new Date().toISOString();
  save();
} finally {
  for (const n of nodes) await n.conductor.stop().catch(() => {});
  await bootstrap.stop();
}
process.exit(0);
