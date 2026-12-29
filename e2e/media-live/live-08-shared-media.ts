/**
 * live-08: shared property photographs across genuinely independent Holochain conductors.
 *
 * Every participant is its own `holochain` OS process with its own data directory, keystore and agent,
 * meeting only through a local bootstrap server. The code under test is the shipped client layer
 * (ui/src/features/media/shared) driving the packed holo_airbnb_media.happ over real app websockets.
 * No storage directory, process or browser profile is shared between participants.
 *
 *   HOLOHOMES_MEDIA_LIVE_DIR=/mnt/holochain/hh-tmp/media-live-<new> \
 *   HOLOCHAIN_BIN=~/unyt-tools/holochain-0.7.1/bin/holochain \
 *   node --import tsx e2e/media-live/live-08-shared-media.ts
 *
 * Needs `npm run build:happ` (workdir-media/holo_airbnb_media.happ), kitsune2-bootstrap-srv on PATH and
 * fixtures from make-fixtures.py (generated here when absent). Heavy: run under a 6 GB cap, alone.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppWebsocket } from '@holochain/client';
import { connectApp, installApp, startBootstrap, startLocalConductor, type BootstrapServer, type LocalConductor } from '../../unyt/lib/conductor.ts';
import { DistributedMediaStorage } from '../../ui/src/features/media/shared/distributedMediaStorage.ts';
import { HolochainMediaTransport } from '../../ui/src/features/media/shared/holochainMediaTransport.ts';
import { MemoryVariantCache } from '../../ui/src/features/media/shared/variantCache.ts';
import { MemoryMediaStorage } from '../../ui/src/features/media/mediaStorage.ts';
import { parseMediaRef, sha256Hex } from '../../ui/src/features/media/shared/publicImage.ts';
import type { PhotoVariantName, ProcessedPhotoResult } from '../../ui/src/features/media/types.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const RUN = process.env.HOLOHOMES_MEDIA_LIVE_DIR;
if (!RUN) throw new Error('set HOLOHOMES_MEDIA_LIVE_DIR to a NEW directory');
if (existsSync(path.join(RUN, 'results.json'))) throw new Error(`${RUN} was already used: give each run a new directory`);
mkdirSync(RUN, { recursive: true });
const HAPP = process.env.HH_MEDIA_HAPP ?? path.join(ROOT, 'workdir-media/holo_airbnb_media.happ');
const FIXTURES = process.env.HH_MEDIA_FIXTURES ?? path.join(RUN, 'fixtures');
const SEED = `media-live-${Date.now()}`;
const APP_ID = 'media-live';
const NAMES: PhotoVariantName[] = ['thumbnail', 'card', 'gallery', 'fullscreen'];
const results: Record<string, unknown> = { startedAt: new Date().toISOString(), steps: [] as unknown[] };
const steps = results.steps as Array<{ step: string; ok: boolean; detail?: unknown }>;
let failures = 0;

function check(step: string, ok: boolean, detail?: unknown) {
  steps.push({ step, ok, detail });
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail !== undefined ? '  ' + JSON.stringify(detail) : ''}`);
}
const ms = async <T>(fn: () => Promise<T>): Promise<[T, number]> => {
  const t = performance.now();
  const v = await fn();
  return [v, Math.round(performance.now() - t)];
};
process.on('unhandledRejection', (e) => console.log('[unhandled rejection, ignored]', String(e).slice(0, 200)));
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));

type Fx = { index: number; variants: Record<PhotoVariantName, { file: string; width: number; height: number; bytes: number; sha256: string }> };
if (!existsSync(path.join(FIXTURES, 'fixtures.json'))) execFileSync('python3', [path.join(HERE, 'make-fixtures.py'), FIXTURES, '16'], { stdio: 'inherit' });
const fixtures: Fx[] = JSON.parse(readFileSync(path.join(FIXTURES, 'fixtures.json'), 'utf8'));

function processedFrom(fx: Fx): ProcessedPhotoResult {
  const variants = {} as ProcessedPhotoResult['variants'];
  for (const n of NAMES) {
    const v = fx.variants[n];
    const bytes = new Uint8Array(readFileSync(path.join(FIXTURES, v.file)));
    variants[n] = { variant: n, mimeType: 'image/webp', width: v.width, height: v.height, bytes, sizeBytes: bytes.length, contentHash: v.sha256 };
  }
  return { contentHash: fx.variants.fullscreen.sha256, mimeType: 'image/webp', originalSizeBytes: 0, originalWidth: 3000, originalHeight: 2000, width: variants.fullscreen.width, height: variants.fullscreen.height, orientationApplied: 1, inspectionBefore: {} as never, inspectionAfter: { clean: true, violations: [] }, variants, processingMs: 0 };
}

type Participant = {
  name: string;
  dir: string;
  conductor: LocalConductor;
  app: AppWebsocket;
  media: DistributedMediaStorage;
  local: MemoryMediaStorage;
  zome: <T>(role: 'media' | 'rentals', zome: string, fn: string, payload?: unknown) => Promise<T>;
};

async function boot(name: string, bootstrap: BootstrapServer, dirName = name): Promise<Participant> {
  const dir = path.join(RUN, dirName);
  const conductor = await startLocalConductor({ dataDir: dir, bootstrapUrl: bootstrap.url, logFile: path.join(RUN, `${dirName}.log`) });
  const agentKey = await conductor.admin.generateAgentPubKey();
  await installApp(conductor.admin, { appId: APP_ID, happPath: HAPP, agentKey, networkSeed: SEED, seedRoles: ['media', 'rentals'] });
  const app = await connectApp(conductor.admin, conductor.appPort, APP_ID);
  const zome = <T,>(role: 'media' | 'rentals', z: string, fn: string, payload: unknown = null) => app.callZome({ role_name: role, zome_name: z, fn_name: fn, payload }) as Promise<T>;
  const local = new MemoryMediaStorage();
  const media = new DistributedMediaStorage({ local, cache: new MemoryVariantCache(64 * 1024 * 1024), transport: new HolochainMediaTransport((fn, p) => zome('media', 'media', fn, p)) });
  return { name, dir, conductor, app, media, local, zome };
}

/** Retries a retrieval until it verifies or the deadline passes: DHT propagation is eventual. */
async function fetchVariant(p: Participant, ref: string, v: PhotoVariantName, deadlineMs = 240_000) {
  const end = Date.now() + deadlineMs;
  let last: unknown;
  while (Date.now() < end) {
    try {
      const r = await p.media.resolveVariant(ref, v);
      // A verified neighbouring variant may be served while the requested one propagates; the suite waits for the exact one.
      if (r && r.variant === v) return r;
    } catch (e) {
      last = e;
    }
    await sleep(2000);
  }
  const assetId = parseMediaRef(ref)!;
  const audit = await p.zome('media', 'media', 'audit_asset', assetId).catch((e) => String(e));
  throw new Error(`could not retrieve ${v} within ${deadlineMs} ms${last ? `: ${last}` : ''}; audit from ${p.name}: ${JSON.stringify(audit)}; stats ${JSON.stringify(p.media.stats)}`);
}

/** The published bytes must be a decodable image with no GPS, camera, owner or timestamp metadata. */
function privacyScan(files: string[]): { clean: boolean; offenders: string[] } {
  const out = execFileSync('python3', ['-I', '-c', `
import sys, json
from PIL import Image
bad=[]
for f in sys.argv[1:]:
    raw=open(f,'rb').read()
    im=Image.open(f); im.load()
    ex=im.getexif()
    markers=[m for m in (b'EXIF',b'XMP ',b'ICCP',b'SecretCam',b'SERIAL',b'Jane Owner',b'GPS') if m in raw]
    if len(ex)>0 or 'xmp' in im.info or 'exif' in im.info or markers: bad.append([f,markers,len(ex)])
print(json.dumps(bad))`, ...files], { encoding: 'utf8' });
  const offenders = JSON.parse(out) as unknown[];
  return { clean: offenders.length === 0, offenders: offenders.map(String) };
}

async function main() {
  const bootstrap = await startBootstrap();
  const peers: Participant[] = [];
  try {
    check('positive control: the hApp bundle exists', existsSync(HAPP), HAPP);
    const host = await boot('host', bootstrap);
    const guestA = await boot('guestA', bootstrap);
    const provider = await boot('provider', bootstrap);
    peers.push(host, guestA, provider);
    const pids = new Set([host.conductor.pid, guestA.conductor.pid, provider.conductor.pid]);
    check('three independent conductor processes with separate data directories', pids.size === 3 && new Set([host.dir, guestA.dir, provider.dir]).size === 3, { pids: [...pids] });
    await sleep(8000); // let the three agents discover each other through the bootstrap

    // ---- Host publishes listings of 1, 5 and 10 photographs (bench) -------------------------------------
    const published: Array<{ fx: Fx; ref: string; contentHash: string }> = [];
    const bench: Record<string, unknown> = {};
    // Interactive latency of an unrelated rentals call, idle vs during publication.
    const probe = async () => (await ms(() => host.zome('rentals', 'rentals', 'get_my_listings')))[1];
    const idle: number[] = [];
    for (let i = 0; i < 5; i++) idle.push(await probe());
    let cursor = 0;
    for (const count of [1, 5, 10]) {
      const batch = fixtures.slice(cursor, cursor + count);
      const during: number[] = [];
      let publishing = true;
      const prober = (async () => {
        while (publishing) {
          during.push(await probe());
          await sleep(250);
        }
      })();
      const [res, dur] = await ms(async () => {
        const out: Array<{ fx: Fx; ref: string; contentHash: string; bytesSent: number; chunks: number }> = [];
        for (const fx of batch) {
          const p = processedFrom(fx);
          await host.local.storeProcessedPhoto(p);
          const r = await host.media.publish(p.contentHash);
          out.push({ fx, ref: r.storageUrl, contentHash: p.contentHash, bytesSent: r.bytesSent, chunks: r.chunksWritten });
        }
        return out;
      });
      publishing = false;
      await prober;
      published.push(...res);
      bench[`publish_${count}_photos`] = { ms: dur, bytesSent: res.reduce((n, r) => n + r.bytesSent, 0), chunksWritten: res.reduce((n, r) => n + r.chunks, 0), concurrentCallMsMedian: during.sort((a, b) => a - b)[Math.floor(during.length / 2)] ?? null, concurrentCallMsMax: Math.max(0, ...during), samples: during.length };
      cursor += count;
    }
    results.bench = { ...bench, rentalsCallIdleMsMedian: idle.sort((a, b) => a - b)[2] };
    check('host published 1 + 5 + 10 photographs', published.length === 16, bench);
    const demo = published.slice(1, 6); // the 5-photo listing is the acceptance listing
    check('the references are versioned network references, not local paths', demo.every((d) => !!parseMediaRef(d.ref)), demo.map((d) => d.ref.slice(0, 30)));
    const hostState = await host.media.availability(demo[0].ref);
    check('the publisher alone is never reported as available remotely', hostState === 'replication-pending' || hostState === 'published', { hostState });

    // ---- Guest A retrieves, with no local copy and an empty cache ---------------------------------------
    check('positive control: guest A holds none of the bytes locally', !(await guestA.local.hasContentHash(demo[0].contentHash)) && (await guestA.media.cacheBytes()) === 0);
    check('positive control: guest A is a different process and agent from the host', guestA.conductor.pid !== host.conductor.pid && guestA.dir !== host.dir);
    const [thumb, thumbMs] = await ms(() => fetchVariant(guestA, demo[0].ref, 'thumbnail'));
    check('guest A retrieved a verified thumbnail from the network', thumb.source === 'network' && (await sha256Hex(thumb.bytes)) === demo[0].fx.variants.thumbnail.sha256, { ms: thumbMs });
    const [, galleryColdMs] = await ms(() => fetchVariant(guestA, demo[0].ref, 'gallery'));
    const [warm, warmMs] = await ms(() => guestA.media.resolveVariant(demo[0].ref, 'gallery'));
    check('a warm read is served from the verified cache', warm?.source === 'cache', { coldGalleryMs: galleryColdMs, warmMs });
    const before = guestA.media.stats.bytesFetched;
    let allMatch = true;
    for (const d of demo) {
      const r = await fetchVariant(guestA, d.ref, 'card');
      allMatch &&= (await sha256Hex(r.bytes)) === d.fx.variants.card.sha256;
    }
    check('guest A retrieved all five cards, each matching the published hash', allMatch, { cardBytes: guestA.media.stats.bytesFetched - before });
    check('a card view did not download fullscreen bytes', guestA.media.stats.bytesFetched < demo[0].fx.variants.fullscreen.bytes, { bytesFetched: guestA.media.stats.bytesFetched });
    check('guest A can now confirm remote availability', (await guestA.media.availability(demo[0].ref)) !== 'failed');
    results.guestA = { thumbnailMs: thumbMs, coldGalleryMs: galleryColdMs, warmGalleryMs: warmMs, stats: guestA.media.stats };

    // ---- Replication: let ops reach the provider, then the host and guest A go away ---------------------
    const [, replMs] = await ms(() => sleep(30_000));
    results.replicationSettleMs = replMs;
    await host.conductor.stop();
    await guestA.conductor.stop();
    check('the original host and the first guest are stopped', true);
    peers.length = 0;
    peers.push(provider);

    // ---- Guest B: brand-new process, brand-new storage, empty cache; only the provider remains ---------
    const guestB = await boot('guestB', bootstrap);
    peers.push(guestB);
    check('guest B is a new process with an empty cache', (await guestB.media.cacheBytes()) === 0 && !pids.has(guestB.conductor.pid));
    const files: string[] = [];
    const [bTotal, bMs] = await ms(async () => {
      let bytes = 0;
      for (const d of demo) {
        for (const n of ['card', 'fullscreen'] as const) {
          const r = await fetchVariant(guestB, d.ref, n);
          const ok = (await sha256Hex(r.bytes)) === d.fx.variants[n].sha256;
          if (!ok) throw new Error(`hash mismatch for ${n}`);
          bytes += r.bytes.length;
          const f = path.join(RUN, `guestB-${d.fx.index}-${n}.webp`);
          writeFileSync(f, r.bytes);
          files.push(f);
        }
      }
      return bytes;
    });
    check('with the host offline, guest B retrieved all photographs from the provider; every hash verified', true, { bytes: bTotal, ms: bMs });
    const scan = privacyScan(files);
    check('privacy: the retrieved images decode and carry no EXIF/GPS/XMP/camera/owner data', scan.clean, scan.offenders);
    results.guestB = { bytes: bTotal, ms: bMs, stats: guestB.media.stats };
    await guestB.conductor.stop();
    peers.pop();

    // ---- Provider restart --------------------------------------------------------------------------------
    await provider.conductor.stop();
    const provider2 = await boot('provider', bootstrap, 'provider'); // same data directory
    peers.length = 0;
    peers.push(provider2);
    check('the provider restarted with the same data directory', provider2.dir === provider.dir);
    await sleep(45_000); // peers learn a restarted conductor's new address within the 30 s bootstrap poll (docs/NETWORK_RELIABILITY.md)
    const guestB2 = await boot('guestB2', bootstrap);
    peers.push(guestB2);
    const [r2, restartMs] = await ms(() => fetchVariant(guestB2, demo[2].ref, 'fullscreen', 240_000));
    results.afterProviderRestartFirstRetrievalMs = restartMs;
    check('after the provider restarted, a fresh participant still retrieves verified bytes', (await sha256Hex(r2.bytes)) === demo[2].fx.variants.fullscreen.sha256);
    await guestB2.conductor.stop();
    peers.pop();

    // ---- Temporary provider failure and recovery ----------------------------------------------------------
    await provider2.conductor.stop();
    peers.length = 0;
    const guestC = await boot('guestC', bootstrap);
    peers.push(guestC);
    let unavailable = false;
    try {
      const r = await guestC.media.resolveVariant(demo[3].ref, 'card');
      unavailable = r === null;
    } catch {
      unavailable = true;
    }
    check('with every provider offline the photograph is honestly unavailable (no guarantee is claimed)', unavailable);
    check('and it is not reported as available remotely', (await guestC.media.availability(demo[3].ref)) !== 'available-remotely');
    const provider3 = await boot('provider', bootstrap, 'provider');
    peers.push(provider3);
    const r3 = await fetchVariant(guestC, demo[3].ref, 'card', 240_000);
    check('after the provider recovered, retrieval works again', (await sha256Hex(r3.bytes)) === demo[3].fx.variants.card.sha256);
  } finally {
    for (const p of peers) await p.conductor.stop().catch(() => {});
    await bootstrap.stop().catch(() => {});
  }
}

main()
  .catch((e) => {
    check('suite completed without an unexpected error', false, String(e?.stack ?? e));
  })
  .finally(() => {
    results.passed = steps.filter((s) => s.ok).length;
    results.failed = failures;
    results.finishedAt = new Date().toISOString();
    writeFileSync(path.join(RUN, 'results.json'), JSON.stringify(results, null, 1));
    console.log(`\n${results.passed} passed, ${failures} failed -> ${path.join(RUN, 'results.json')}`);
    process.exit(failures ? 1 : 0);
  });
