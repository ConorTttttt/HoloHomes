/**
 * Read scheduling when holders are unreachable (docs/MEDIA_BENCHMARKS.md, "Failure experience"):
 * one manifest read per asset, a short negative cache for failed reads that Try again bypasses, manifest
 * reads on their own bounded lane, and the time-based states the guest sees.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MemoryMediaStorage } from '../mediaStorage';
import { DistributedMediaStorage } from './distributedMediaStorage';
import type { MediaTransport } from './mediaTransport';
import { MemoryMediaNetwork } from './memoryMediaNetwork';
import { PHOTO_RETRIEVING_AFTER_MS, PHOTO_SLOW_AFTER_MS, PHOTO_UNAVAILABLE_AFTER_MS, sharedPhotoState } from './photoState';
import { makeMediaRef } from './publicImage';
import { MemoryVariantCache } from './variantCache';

const ASSET = 'a'.repeat(64);
const REF = makeMediaRef(ASSET);

/** A transport whose manifest reads are counted and, optionally, held until released. */
function countingTransport(base: MediaTransport, hold = false) {
  const calls = { manifest: 0 };
  const waiting: Array<() => void> = [];
  const t: MediaTransport = {
    ...base,
    id: 'counting',
    async getManifest(id, signal) {
      calls.manifest++;
      if (hold) await new Promise<void>((r) => waiting.push(r));
      return base.getManifest(id, signal);
    },
  };
  return { t, calls, release: () => waiting.splice(0).forEach((r) => r()), waiting };
}

function storage(transport: MediaTransport, now: () => number, limits = {}) {
  return new DistributedMediaStorage({ local: new MemoryMediaStorage(), cache: new MemoryVariantCache(1 << 20), transport, now, limits });
}

test('a quick miss is not remembered: a photograph still propagating is found on the next read', async () => {
  const net = new MemoryMediaNetwork();
  const { t, calls } = countingTransport(net.connect());
  const media = storage(t, () => 0, { negativeCacheMs: 10_000 });
  assert.equal(await media.resolveVariant(REF, 'card'), null);
  assert.equal(await media.resolveVariant(REF, 'card'), null);
  assert.equal(calls.manifest, 2, 'each automatic read asks again');
  assert.equal(media.recentlyUnavailable(REF), false);
  assert.equal(media.stats.negativeCacheHits, 0);
});

test('a failed read is remembered briefly: automatic reads skip the network, Try again (force) asks again', async () => {
  const net = new MemoryMediaNetwork();
  net.online = false;
  const { t, calls } = countingTransport(net.connect());
  let clock = 1_000;
  const media = storage(t, () => clock, { negativeCacheMs: 10_000 });

  await assert.rejects(media.resolveVariant(REF, 'card'), /unreachable/);
  assert.equal(calls.manifest, 1);
  assert.equal(media.recentlyUnavailable(REF), true);
  // Other tiles and variants of the same photograph within the window: no new request.
  assert.equal(await media.resolveVariant(REF, 'gallery'), null);
  assert.equal(await media.resolveVariant(REF, 'card'), null);
  assert.equal(calls.manifest, 1);
  assert.equal(media.stats.negativeCacheHits, 2);
  // A person's Try again is not answered from the negative cache.
  await assert.rejects(media.resolveVariant(REF, 'card', { force: true }), /unreachable/);
  assert.equal(calls.manifest, 2);
  // After the window an automatic read asks again.
  clock += 10_001;
  assert.equal(media.recentlyUnavailable(REF), false);
  await assert.rejects(media.resolveVariant(REF, 'card'), /unreachable/);
  assert.equal(calls.manifest, 3);
});

test('an unreachable network (a read that fails) is remembered the same way, and the error still surfaces', async () => {
  const net = new MemoryMediaNetwork();
  net.online = false;
  const { t, calls } = countingTransport(net.connect());
  const media = storage(t, () => 0);
  await assert.rejects(media.resolveVariant(REF, 'card'), /unreachable/);
  assert.equal(await media.resolveVariant(REF, 'card'), null);
  assert.equal(calls.manifest, 1);
});

test('concurrent reads of different variants of one photograph share a single manifest read', async () => {
  const net = new MemoryMediaNetwork();
  const { t, calls, release, waiting } = countingTransport(net.connect(), true);
  const media = storage(t, () => 0);
  const reads = (['thumbnail', 'card', 'gallery', 'fullscreen'] as const).map((v) => media.resolveVariant(REF, v));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(waiting.length, 1);
  release();
  assert.deepEqual(await Promise.all(reads), [null, null, null, null]);
  assert.equal(calls.manifest, 1);
});

test('manifest reads have their own bounded lane: blocked reads never occupy the chunk-transfer lane', async () => {
  const net = new MemoryMediaNetwork();
  const { t, release, waiting } = countingTransport(net.connect(), true);
  const media = storage(t, () => 0, { maxConcurrentManifestReads: 4, maxConcurrentTransfers: 2 });
  const reads = Array.from({ length: 6 }, (_, i) => media.resolveVariant(makeMediaRef(String(i).repeat(64)), 'card'));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(media.manifestScheduler.inFlight, 4, 'bounded parallel manifest reads');
  assert.equal(waiting.length, 4);
  assert.equal(media.scheduler.inFlight, 0, 'chunk lane is free for photographs that are available');
  release();
  await new Promise((r) => setTimeout(r, 10));
  release();
  await Promise.all(reads);
  assert.equal(media.manifestScheduler.inFlight, 0);
});

test('visible states start within seconds and do not wait for a read to time out', () => {
  assert.equal(sharedPhotoState(0, false), 'loading');
  assert.equal(sharedPhotoState(PHOTO_RETRIEVING_AFTER_MS, false), 'retrieving');
  assert.equal(sharedPhotoState(PHOTO_SLOW_AFTER_MS, false), 'slow');
  assert.equal(sharedPhotoState(PHOTO_UNAVAILABLE_AFTER_MS, false), 'unavailable');
  assert.equal(sharedPhotoState(500, true), 'unavailable');
  assert.ok(PHOTO_RETRIEVING_AFTER_MS <= 5_000, 'initial feedback within 5 s (engineering target)');
  assert.ok(PHOTO_UNAVAILABLE_AFTER_MS < 60_000, 'a guest learns a photo is unavailable in under a minute');
});
