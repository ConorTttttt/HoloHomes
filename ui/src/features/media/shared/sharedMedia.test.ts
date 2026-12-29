import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MemoryMediaStorage } from '../mediaStorage';
import type { PhotoVariantName, ProcessedPhotoResult } from '../types';
import { DistributedMediaStorage, variantFallbackOrder } from './distributedMediaStorage';
import { TransferScheduler } from './limits';
import { MemoryMediaNetwork } from './memoryMediaNetwork';
import { deriveAvailability } from './mediaTransport';
import {
  buildManifest,
  CHUNK_SIZE,
  computeAssetId,
  makeMediaRef,
  parseMediaRef,
  sha256Hex,
  verifyManifest,
  type MediaManifest,
} from './publicImage';
import { MemoryVariantCache } from './variantCache';

const NAMES: PhotoVariantName[] = ['thumbnail', 'card', 'gallery', 'fullscreen'];
const SIZES: Record<PhotoVariantName, number> = { thumbnail: 6_000, card: 40_000, gallery: 120_000, fullscreen: CHUNK_SIZE + 90_000 };

function bytesFor(seed: number, n: number): Uint8Array {
  const b = new Uint8Array(n);
  let x = (seed * 2654435761) >>> 0;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    b[i] = x >>> 24;
  }
  return b;
}

/** A processed photograph with real bytes and a real content hash (SHA-256 of the master). */
async function realPhoto(seed: number): Promise<ProcessedPhotoResult> {
  const variants = {} as ProcessedPhotoResult['variants'];
  for (const [i, name] of NAMES.entries()) {
    const bytes = bytesFor(seed * 10 + i, SIZES[name]);
    variants[name] = { variant: name, mimeType: 'image/webp', width: 100 * (i + 1), height: 75 * (i + 1), bytes, sizeBytes: bytes.byteLength, contentHash: await sha256Hex(bytes) };
  }
  return { contentHash: variants.fullscreen.contentHash, mimeType: 'image/webp', originalSizeBytes: 1, originalWidth: 4, originalHeight: 3, width: 400, height: 300, orientationApplied: 1, inspectionBefore: {} as never, inspectionAfter: { clean: true, violations: [] }, variants, processingMs: 1 };
}

const same = (a?: Uint8Array | null, b?: Uint8Array | null) => !!a && !!b && a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);

function participant(net: MemoryMediaNetwork, maxCacheBytes = 64 * 1024 * 1024) {
  const local = new MemoryMediaStorage();
  const cache = new MemoryVariantCache(maxCacheBytes);
  const media = new DistributedMediaStorage({ local, cache, transport: net.connect(), limits: { maxCacheBytes } });
  return { local, cache, media };
}

test('asset identity matches the shared cross-language vector', async () => {
  const v = JSON.parse(readFileSync(new URL('../../../../../dnas/media/test-vectors/public-image-v1.json', import.meta.url), 'utf8'));
  assert.equal(v.chunk_size, CHUNK_SIZE);
  assert.equal(await computeAssetId(v.variants), v.asset_id);
  const thumb = Uint8Array.from({ length: 200 }, (_, i) => i);
  assert.equal(await sha256Hex(thumb), v.variants[0].sha256);
  const card = Uint8Array.from({ length: 300000 }, (_, i) => (i * 7 + 3) % 256);
  assert.equal(await sha256Hex(card), v.variants[1].sha256);
  await verifyManifest({ version: 1, kind: 'public-image', asset_id: v.asset_id, variants: v.variants });
});

test('a host publishes and an independent guest retrieves verified bytes of exactly the requested variant', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  const guest = participant(net);
  const photo = await realPhoto(1);
  await host.local.storeProcessedPhoto(photo);
  const res = await host.media.publish(photo.contentHash);
  assert.match(res.storageUrl, /^hhmedia:\/\/v1\/[0-9a-f]{64}$/);
  assert.equal(res.chunksWritten, 1 + 1 + 1 + 2);
  assert.equal(res.availability, 'replication-pending', 'the publisher alone cannot claim remote availability');

  assert.equal(await guest.local.hasContentHash(photo.contentHash), false, 'the guest has no local copy');
  const getsBefore = net.gets;
  const card = await guest.media.resolveVariant(res.storageUrl, 'card');
  assert.ok(same(card?.bytes, photo.variants.card.bytes));
  assert.equal(card?.source, 'network');
  assert.equal(net.gets - getsBefore, 1, 'a card is one chunk: the fullscreen was not downloaded');
  assert.equal(await guest.media.availability(res.storageUrl), 'available-remotely');

  const warm = await guest.media.resolveVariant(res.storageUrl, 'card');
  assert.equal(warm?.source, 'cache');
  assert.equal(net.gets - getsBefore, 1, 'the warm read made no network request');
  const full = await guest.media.resolveVariant(res.storageUrl, 'fullscreen');
  assert.ok(same(full?.bytes, photo.variants.fullscreen.bytes));
});

test('republishing identical content writes nothing and keeps the same reference', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  const photo = await realPhoto(2);
  await host.local.storeProcessedPhoto(photo);
  const a = await host.media.publish(photo.contentHash);
  const b = await host.media.publish(photo.contentHash);
  assert.equal(a.storageUrl, b.storageUrl);
  assert.equal(b.chunksWritten, 0);
  assert.equal(b.bytesSent, 0);
  const other = participant(net);
  await other.local.storeProcessedPhoto(photo);
  assert.equal((await other.media.publish(photo.contentHash)).chunksWritten, 0, 'another host publishing the same photo shares the chunks');
});

test('bytes that fail verification are never returned or cached; a clean provider still works', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  const guest = participant(net);
  const photo = await realPhoto(3);
  await host.local.storeProcessedPhoto(photo);
  const { storageUrl } = await host.media.publish(photo.contentHash);
  const { manifest } = await buildManifest(photo);
  const target = manifest.variants.find((v) => v.name === 'thumbnail')!.chunks[0];
  const good = net.chunks.get(target)!;
  const bad = new Uint8Array(good);
  bad[0] ^= 0xff;
  net.chunks.set(target, bad);
  const fallback = await guest.media.resolveVariant(storageUrl, 'thumbnail');
  assert.equal(fallback?.variant, 'card', 'the corrupt thumbnail was refused; a verified larger variant was served instead');
  assert.ok(same(fallback?.bytes, photo.variants.card.bytes));
  assert.equal(guest.media.stats.verifyFailures >= 1, true);
  assert.ok(!(await guest.cache.keys()).some((k) => k.endsWith(':thumbnail')), 'nothing unverified was cached');
  net.chunks.set(target, good);
  assert.deepEqual((await guest.media.resolveVariant(storageUrl, 'thumbnail'))?.bytes, photo.variants.thumbnail.bytes);
});

test('a forged manifest from a provider is rejected', async () => {
  const photo = await realPhoto(4);
  const { manifest } = await buildManifest(photo);
  const forged: MediaManifest = JSON.parse(JSON.stringify(manifest));
  forged.variants[0].sha256 = '0'.repeat(64);
  await assert.rejects(() => verifyManifest(forged, manifest.asset_id), /asset id/);
  const wrongAsset = await verifyManifest(manifest, '1'.repeat(64)).catch((e) => e);
  assert.match(String(wrongAsset), /different asset/);
});

test('a corrupted local cache entry is detected, dropped and refetched', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  const guest = participant(net);
  const photo = await realPhoto(5);
  await host.local.storeProcessedPhoto(photo);
  const { storageUrl, assetId } = await host.media.publish(photo.contentHash);
  await guest.media.resolveVariant(storageUrl, 'gallery');
  guest.cache.corrupt(`${assetId}:gallery`);
  const again = await guest.media.resolveVariant(storageUrl, 'gallery');
  assert.ok(same(again?.bytes, photo.variants.gallery.bytes));
  assert.equal(again?.source, 'network');
  assert.equal(guest.media.stats.corruptCacheEntries, 1);
});

test('the cache is bounded and evicts least recently used; it never touches source photographs', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  const guest = participant(net, 100_000);
  const refs: string[] = [];
  for (let i = 0; i < 3; i++) {
    const p = await realPhoto(10 + i);
    await host.local.storeProcessedPhoto(p);
    refs.push((await host.media.publish(p.contentHash)).storageUrl);
  }
  await guest.media.resolveVariant(refs[0], 'card');
  await guest.media.resolveVariant(refs[1], 'card');
  await guest.media.resolveVariant(refs[0], 'card'); // refs[0] is now most recent
  await guest.media.resolveVariant(refs[2], 'card');
  assert.ok((await guest.media.cacheBytes()) <= 100_000);
  const keys = await guest.cache.keys();
  assert.ok(keys.some((k) => k.startsWith(parseMediaRef(refs[2])!)));
  assert.ok(!keys.some((k) => k.startsWith(parseMediaRef(refs[1])!)), 'least recently used was evicted');
  // The host's source photographs live in local storage, not the evictable cache.
  assert.equal(await host.local.hasContentHash((await realPhoto(10)).contentHash), true);
});

test('with the network down, cached photos still display and uncached ones report unavailable', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  const guest = participant(net);
  const photo = await realPhoto(6);
  await host.local.storeProcessedPhoto(photo);
  const { storageUrl } = await host.media.publish(photo.contentHash);
  await guest.media.resolveVariant(storageUrl, 'thumbnail');
  net.online = false;
  assert.equal((await guest.media.resolveVariant(storageUrl, 'thumbnail'))?.source, 'cache');
  await assert.rejects(() => guest.media.resolveVariant(storageUrl, 'fullscreen'));
  assert.equal(await guest.media.availability(storageUrl), 'temporarily-unavailable');
  net.online = true;
  assert.deepEqual((await guest.media.resolveVariant(storageUrl, 'fullscreen'))?.bytes, photo.variants.fullscreen.bytes);
});

test('availability is derived from verified facts and never over-claims', () => {
  const full = { manifestFound: true, variants: [{ name: 'card', chunksTotal: 1, chunksPresent: 1 }] };
  const partial = { manifestFound: true, variants: [{ name: 'card', chunksTotal: 2, chunksPresent: 1 }] };
  assert.equal(deriveAvailability({ hasLocalCopy: true, publishedByMe: false }), 'stored-locally');
  assert.equal(deriveAvailability({ hasLocalCopy: true, publishedByMe: true }), 'published');
  assert.equal(deriveAvailability({ hasLocalCopy: true, publishedByMe: true, audit: full }), 'replication-pending');
  assert.equal(deriveAvailability({ hasLocalCopy: true, publishedByMe: true, audit: full, auditedByOther: true }), 'available-remotely');
  assert.equal(deriveAvailability({ hasLocalCopy: false, publishedByMe: false, audit: full }), 'available-remotely');
  assert.equal(deriveAvailability({ hasLocalCopy: false, publishedByMe: false, audit: partial }), 'temporarily-unavailable');
  assert.equal(deriveAvailability({ hasLocalCopy: true, publishedByMe: true, publishing: true }), 'publishing');
  assert.equal(deriveAvailability({ hasLocalCopy: true, publishedByMe: true, failed: true }), 'failed');
});

test('variant fallback prefers the nearest larger variant, then smaller ones', () => {
  assert.deepEqual(variantFallbackOrder('card'), ['card', 'gallery', 'fullscreen', 'thumbnail']);
  assert.deepEqual(variantFallbackOrder('fullscreen'), ['fullscreen', 'gallery', 'card', 'thumbnail']);
});

test('the transfer scheduler caps concurrency and serves interactive work before background work', async () => {
  const s = new TransferScheduler(2);
  let running = 0;
  let peak = 0;
  const order: string[] = [];
  const job = (name: string) => async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 10));
    running--;
    order.push(name);
  };
  await Promise.all([s.run(job('b1'), 'background'), s.run(job('b2'), 'background'), s.run(job('b3'), 'background'), s.run(job('i1'), 'interactive')]);
  assert.equal(peak, 2);
  assert.ok(order.indexOf('i1') < order.indexOf('b3'), 'interactive ran before the queued background job');
});

test('a listing reference parses only in its versioned form', () => {
  const id = 'a'.repeat(64);
  assert.equal(parseMediaRef(makeMediaRef(id)), id);
  assert.equal(parseMediaRef('local://' + id), null);
  assert.equal(parseMediaRef('hhmedia://v1/not-a-digest'), null);
  assert.equal(parseMediaRef('http://localhost:8080/x.jpg'), null);
});

test('a photo that is not stored here cannot be published, and publication failure is recorded', async () => {
  const net = new MemoryMediaNetwork();
  const host = participant(net);
  await assert.rejects(() => host.media.publish('f'.repeat(64)), /not stored on this device/);
  assert.match(host.media.publicationState('f'.repeat(64)).error ?? '', /not stored/);
});

test('a media read that does not answer gives up after the read timeout (writes are not cut short)', async () => {
  const { HolochainMediaTransport, MediaReadTimeoutError } = await import('./holochainMediaTransport');
  const pending = <T,>() => new Promise<T>(() => undefined);
  let putResolve: ((v: unknown) => void) | null = null;
  const t = new HolochainMediaTransport(
    ((fn: string) => {
      if (fn === 'put_chunk') return new Promise((r) => (putResolve = r));
      return pending();
    }) as never,
    { readTimeoutMs: 20 },
  );
  const t0 = Date.now();
  await assert.rejects(t.getManifest('a'), (e: unknown) => e instanceof MediaReadTimeoutError);
  await assert.rejects(t.getChunk('b'), (e: unknown) => e instanceof MediaReadTimeoutError);
  assert.ok(Date.now() - t0 < 2000);
  const put = t.putChunk('c', new Uint8Array([1]));
  await new Promise((r) => setTimeout(r, 60));
  putResolve!({ sha256: 'c', created: true });
  assert.deepEqual(await put, { created: true }, 'the write waited past the read timeout');
});
