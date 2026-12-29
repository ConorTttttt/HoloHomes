/**
 * Two independent media providers: failover and recovery (docs/MULTI_PROVIDER_AVAILABILITY.md).
 *
 * Every node is its own `holochain` process with its own data directory, keystore and agent, meeting
 * only through a local bootstrap/relay server. Providers install the provider hApp
 * (holo_airbnb_media_provider.happ: the media DNA only), so they hold no rentals cell (no listings,
 * bookings, messages or arrival information) and no Unyt cell (no executor authority).
 *
 * Per trial, on a fresh network seed:
 *    1. the host publishes photographs;
 *    2. provider A holds every verified variant (full arc, read locally);
 *    3. provider B does too;
 *    4. the host disconnects (clean stop);
 *    5. an empty-cache guest retrieves every photograph;
 *    6. provider A disconnects abruptly (SIGKILL: a lost network, not a clean stop);
 *    7. a second empty-cache guest retrieves every photograph from what remains (B);
 *    8. provider A restarts on its data directory;
 *    9. provider B disconnects (clean stop) once A declares its full arc again (bounded wait);
 *   10. a third empty-cache guest retrieves every photograph (from A), proving recovery.
 * Each guest is new so that nothing is served from its own cache or arc; it waits for its own
 * transport address first, as the launcher does (RESTART_RECOVERY.md).
 *
 *   HOLOHOMES_MEDIA_LIVE_DIR=/mnt/holochain/hh-tmp/<new> HOLOCHAIN_BIN=... \
 *   [MP_TRIALS=5] [MP_PHOTOS=3] node --import tsx e2e/media-live/multi-provider.ts
 *
 * Writes <dir>/multi-provider.json. Heavy (up to five conductors): run alone, under a 6 GB cap.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppWebsocket } from '@holochain/client';
import {
  agentInfoRefresh,
  bootstrapPollMaxMs,
  connectApp,
  installApp,
  kitsuneAgentIdOf,
  minPublishIntervalMs,
  parseAgentInfo,
  requestTimeoutS,
  rssMb,
  startBootstrap,
  startLocalConductor,
  type BootstrapServer,
  type LocalConductor,
  type ParsedAgentInfo,
} from '../../unyt/lib/conductor.ts';
import { DistributedMediaStorage } from '../../ui/src/features/media/shared/distributedMediaStorage.ts';
import { HolochainMediaTransport } from '../../ui/src/features/media/shared/holochainMediaTransport.ts';
import { MemoryVariantCache } from '../../ui/src/features/media/shared/variantCache.ts';
import { MemoryMediaStorage } from '../../ui/src/features/media/mediaStorage.ts';
import { sha256Hex } from '../../ui/src/features/media/shared/publicImage.ts';
import type { PhotoVariantName, ProcessedPhotoResult } from '../../ui/src/features/media/types.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const RUN = process.env.HOLOHOMES_MEDIA_LIVE_DIR;
if (!RUN) throw new Error('set HOLOHOMES_MEDIA_LIVE_DIR to a NEW directory');
if (existsSync(path.join(RUN, 'multi-provider.json'))) throw new Error(`${RUN} was already used: give each run a new directory`);
mkdirSync(RUN, { recursive: true });
const HAPP = process.env.HH_MEDIA_HAPP ?? path.join(ROOT, 'dist/holo_airbnb_media.happ');
const PROVIDER_HAPP = process.env.HH_MEDIA_PROVIDER_HAPP ?? path.join(ROOT, 'dist/holo_airbnb_media_provider.happ');
const FIXTURES = process.env.HH_MEDIA_FIXTURES ?? path.join(RUN, 'fixtures');
const TRIALS = Number(process.env.MP_TRIALS ?? 5);
const PHOTOS = Number(process.env.MP_PHOTOS ?? 3);
const RETRIEVE_DEADLINE_MS = 180_000;
const NAMES: PhotoVariantName[] = ['thumbnail', 'card', 'gallery', 'fullscreen'];
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
process.on('unhandledRejection', (e) => console.log('[unhandled rejection, ignored]', String(e).slice(0, 200)));

type Fx = { variants: Record<PhotoVariantName, { file: string; width: number; height: number; sha256: string }> };
if (!existsSync(path.join(FIXTURES, 'fixtures.json'))) execFileSync('python3', [path.join(HERE, 'make-fixtures.py'), FIXTURES, String(Math.max(PHOTOS, 4))], { stdio: 'inherit' });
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

type Node = {
  name: string;
  dir: string;
  conductor: LocalConductor;
  app: AppWebsocket;
  agent: Uint8Array;
  roles: string[];
  media: DistributedMediaStorage;
  local: MemoryMediaStorage;
};

let SEED = '';
const live = new Set<Node>();
let memPeak = 0;
const sampler = setInterval(() => {
  const total = [...live].reduce((a, n) => a + (rssMb(n.conductor.pid) ?? 0), 0);
  memPeak = Math.max(memPeak, total);
}, 1000);
sampler.unref();

async function boot(name: string, bootstrap: BootstrapServer, provider: boolean): Promise<Node> {
  const dir = path.join(RUN!, SEED, name);
  const conductor = await startLocalConductor({ dataDir: dir, bootstrapUrl: bootstrap.url, logFile: path.join(dir + '.log') });
  const existing = (await conductor.admin.listApps({})).find((a) => a.installed_app_id === 'media');
  const agent = existing ? existing.agent_pub_key : await conductor.admin.generateAgentPubKey();
  const info =
    existing ??
    (await installApp(conductor.admin, {
      appId: 'media',
      happPath: provider ? PROVIDER_HAPP : HAPP,
      agentKey: agent,
      networkSeed: SEED,
      seedRoles: provider ? ['media'] : ['media', 'rentals'],
    }));
  const app = await connectApp(conductor.admin, conductor.appPort, 'media');
  const local = new MemoryMediaStorage();
  const transport = new HolochainMediaTransport((fn, p) => app.callZome({ role_name: 'media', zome_name: 'media', fn_name: fn, payload: p }) as never);
  const media = new DistributedMediaStorage({ local, cache: new MemoryVariantCache(64 << 20), transport });
  const node = { name, dir, conductor, app, agent, roles: Object.keys(info.cell_info), media, local };
  live.add(node);
  return node;
}
async function stop(n: Node, how: 'stop' | 'crash') {
  live.delete(n);
  await (how === 'crash' ? n.conductor.crash() : n.conductor.stop());
}

async function ownInfo(n: Node): Promise<ParsedAgentInfo | null> {
  const me = kitsuneAgentIdOf(n.agent);
  const infos = (await n.conductor.admin.agentInfo({ dna_hashes: null }).catch(() => [])).map(parseAgentInfo);
  return infos.filter((i): i is ParsedAgentInfo => !!i && i.agent === me && !i.tombstone && !!i.url && i.createdAtMs >= n.conductor.spawnedAt - 1_000).sort((a, b) => b.createdAtMs - a.createdAtMs)[0] ?? null;
}
const isFull = (arc: unknown) => Array.isArray(arc) && arc[0] === 0 && arc[1] === 0xffffffff;
async function untilFullArc(n: Node, deadlineMs: number): Promise<number | null> {
  const t0 = Date.now();
  while (Date.now() - t0 < deadlineMs) {
    if (isFull((await ownInfo(n))?.storageArc)) return Date.now() - t0;
    await sleep(500);
  }
  return null;
}

type Published = { ref: string; fx: Fx };
/** Every photograph, every variant, verified (the storage layer checks each chunk and the whole). */
async function retrieveAll(n: Node, photos: Published[], variants: PhotoVariantName[], deadlineMs = RETRIEVE_DEADLINE_MS) {
  const t0 = Date.now();
  const attempts: { ms: number; blockedMs: number; ok: boolean; error?: string }[] = [];
  const firstByPhoto: number[] = [];
  for (const p of photos) {
    for (const v of variants) {
      for (;;) {
        const a0 = Date.now();
        let ok = false;
        let error: string | undefined;
        try {
          const r = await n.media.resolveVariant(p.ref, v, { force: true });
          ok = !!r && r.variant === v && (await sha256Hex(r.bytes)) === p.fx.variants[v].sha256;
        } catch (e) {
          error = String(e).slice(0, 160);
        }
        attempts.push({ ms: a0 - t0, blockedMs: Date.now() - a0, ok, ...(error ? { error } : {}) });
        if (ok) break;
        if (Date.now() - t0 > deadlineMs) return { ok: false, ms: Date.now() - t0, firstByPhoto, attempts };
        await sleep(1000);
      }
    }
    firstByPhoto.push(Date.now() - t0);
  }
  return { ok: true, ms: Date.now() - t0, firstByPhoto, attempts };
}

/** A brand-new participant: waits for its own address (as the launcher does), then retrieves. */
async function freshGuest(name: string, bootstrap: BootstrapServer, photos: Published[]) {
  const b0 = Date.now();
  const g = await boot(name, bootstrap, false);
  const own = await g.conductor.awaitOwnTransportUrl();
  const readyMs = Date.now() - b0;
  const r = await retrieveAll(g, photos, ['card', 'gallery']);
  return { node: g, bootToReadyMs: readyMs, ownUrlMs: own.ms, ...r, stats: { ...g.media.stats } };
}

const results: Record<string, unknown> = {
  startedAt: new Date().toISOString(),
  photos: PHOTOS,
  settings: { requestTimeoutS: requestTimeoutS() ?? 60, minPublishIntervalMs: minPublishIntervalMs(), agentInfoRefresh: agentInfoRefresh(), bootstrapPollMaxMs: bootstrapPollMaxMs(), mediaReadTimeoutMs: 30_000 },
  trials: [] as unknown[],
};
const save = () => writeFileSync(path.join(RUN, 'multi-provider.json'), JSON.stringify({ ...results, memoryPeakMb: memPeak }, null, 2));
let failures = 0;

const bootstrap = await startBootstrap();
try {
  for (let t = 0; t < TRIALS; t++) {
    SEED = `multi-provider-${Date.now()}-${t + 1}`;
    const trial: Record<string, unknown> = { trial: t + 1, seed: SEED, steps: {} as Record<string, unknown>, checks: [] as unknown[] };
    (results.trials as unknown[]).push(trial);
    const steps = trial.steps as Record<string, unknown>;
    const check = (what: string, ok: boolean, detail?: unknown) => {
      (trial.checks as unknown[]).push({ what, ok, detail });
      if (!ok) failures++;
      console.log(`[trial ${t + 1}] ${ok ? 'PASS' : 'FAIL'} ${what}${detail !== undefined ? ' ' + JSON.stringify(detail).slice(0, 300) : ''}`);
    };

    const host = await boot('host', bootstrap, false);
    const A = await boot('providerA', bootstrap, true);
    const B = await boot('providerB', bootstrap, true);
    check('three independent processes and data directories', new Set([host, A, B].map((n) => n.conductor.pid)).size === 3 && new Set([host, A, B].map((n) => n.dir)).size === 3);
    check('providers hold only the media cell: no rentals (private data) and no Unyt (executor authority)', A.roles.join() === 'media' && B.roles.join() === 'media', { A: A.roles, B: B.roles });
    check('independent identities', new Set([host, A, B].map((n) => Buffer.from(n.agent).toString('hex'))).size === 3);

    // 1. Publish.
    const p0 = Date.now();
    const photos: Published[] = [];
    for (let i = 0; i < PHOTOS; i++) {
      const fx = fixtures[(t * PHOTOS + i) % fixtures.length];
      const stored = await host.local.storeProcessedPhoto(processed(fx));
      let pub: { storageUrl: string } | null = null;
      for (let k = 0; !pub; k++) {
        pub = await host.media.publish(stored.contentHash).catch((e) => {
          if (k >= 5) throw e;
          return null;
        });
        if (!pub) await sleep(3000);
      }
      photos.push({ ref: pub.storageUrl, fx });
    }
    steps['1_publish_ms'] = Date.now() - p0;

    // 2-3. Each provider holds every verified variant: once its arc is full it is an authority and
    // reads only its own store (holochain_cascade full-arc short-circuit), so a verified read is
    // proof that it holds the bytes.
    for (const [key, P] of [['2_providerA', A], ['3_providerB', B]] as const) {
      const r0 = Date.now();
      const arcMs = await untilFullArc(P, 180_000);
      const r = await retrieveAll(P, photos, NAMES, 300_000);
      steps[key] = { fullArcMs: arcMs, holdsAllMs: Date.now() - r0, ok: r.ok && arcMs !== null };
      check(`${P.name} holds every verified variant of ${PHOTOS} photographs`, r.ok && arcMs !== null, steps[key]);
    }
    // Make sure the host's publishing is complete before it leaves.
    await sleep(2000);

    // 4. Host disconnects.
    await stop(host, 'stop');

    // 5. Empty-cache guest.
    const g1 = await freshGuest('guest1', bootstrap, photos);
    steps['5_guest1'] = { ...g1, node: undefined, attempts: g1.attempts.length, slowAttempts: g1.attempts.filter((a) => a.blockedMs > 5_000) };
    check('5. host offline: an empty-cache guest retrieves every photograph, verified', g1.ok, { ms: g1.ms });
    await stop(g1.node, 'stop');

    // 6. Provider A drops off the network without a clean stop.
    await stop(A, 'crash');
    const failAt = Date.now();

    // 7. Failover to B.
    const g2 = await freshGuest('guest2', bootstrap, photos);
    steps['7_guest2_failover'] = { ...g2, node: undefined, sinceProviderLossMs: Date.now() - failAt, attempts: g2.attempts.length, slowAttempts: g2.attempts.filter((a) => a.blockedMs > 5_000) };
    check('7. provider A lost: a new guest retrieves every photograph through provider B', g2.ok, { ms: g2.ms, firstPhotoMs: g2.firstByPhoto[0] });
    await stop(g2.node, 'stop');

    // 8. Provider A restarts on its own data directory.
    const a0 = Date.now();
    const A2 = await boot('providerA', bootstrap, true);
    const ownA = await A2.conductor.awaitOwnTransportUrl();
    const arcA = await untilFullArc(A2, 180_000);
    steps['8_providerA_restart'] = { bootMs: Date.now() - a0, ownUrlMs: ownA.ms, fullArcAfterBootMs: arcA };
    check('8. provider A restarted and declares its full arc again', arcA !== null, steps['8_providerA_restart']);

    // 9. Provider B leaves cleanly.
    await stop(B, 'stop');

    // 10. Recovery: only the restarted A holds the photographs now.
    const g3 = await freshGuest('guest3', bootstrap, photos);
    steps['10_guest3_recovery'] = { ...g3, node: undefined, attempts: g3.attempts.length, slowAttempts: g3.attempts.filter((a) => a.blockedMs > 5_000) };
    check('10. only the restarted provider A online: a new guest retrieves every photograph', g3.ok, { ms: g3.ms });
    await stop(g3.node, 'stop');
    await stop(A2, 'stop');
    trial.memoryPeakMb = memPeak;
    save();
  }
} finally {
  for (const n of [...live]) await n.conductor.stop().catch(() => {});
  await bootstrap.stop();
  results.finishedAt = new Date().toISOString();
  results.failures = failures;
  save();
}
console.log(`multi-provider: ${failures} failed checks; report ${path.join(RUN, 'multi-provider.json')}`);
process.exit(failures ? 1 : 0);
