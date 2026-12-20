/**
 * Shared media and escrow payments at the same time, on INDEPENDENT conductors
 * (docs/STANDALONE_MEDIA_VERIFICATION.md, "Media and payment concurrency").
 *
 * Every participant runs the combined bundle (rentals + media roles), so photograph chunks are
 * written and gossiped by the same conductors that carry the booking, the escrow lock and the
 * settlement. The suite measures each financial step without media traffic (MP 1, the baseline),
 * then with the host publishing photographs and the guest retrieving them throughout (MP 2), and
 * with two currencies settling while media flows (MP 3). In every case the ledgers must reconcile
 * exactly and every receiver must hold exactly one receipt for its payout.
 *
 *   HH_HAPP=dist/holo_airbnb_media.happ HH_SEED_ROLES=rentals,media \
 *   HH_MEDIA_FIXTURES=<make-fixtures.py output> HC_TMP=/mnt/... \
 *   node --import tsx --test --test-concurrency=1 --test-timeout=2400000 e2e/media-live/media-payment-concurrency.test.ts
 *
 * Writes <network root>/media-payment-report.json (and HH_NET_REPORT_DIR/media-payment-report.json).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { after, before, test, type TestContext } from 'node:test';
import type { ActionHash } from '@holochain/client';
import { authorisePayment, collectIncoming, sendEscrowSignal, type BookingPaymentView } from '../../unyt/lib/escrow.ts';
import { receiptRave, verifiedHistory } from '../../unyt/lib/recovery.ts';
import type { Participant } from '../../unyt/lib/stack.ts';
import { startExecutorProcess, type ExecutorProcess, type Topology } from '../../unyt/lib/topology.ts';
import { addAmounts, raw, subAmounts, toMicros } from '../../unyt/lib/transactor.ts';
import { DistributedMediaStorage } from '../../ui/src/features/media/shared/distributedMediaStorage.ts';
import { HolochainMediaTransport } from '../../ui/src/features/media/shared/holochainMediaTransport.ts';
import { MemoryVariantCache } from '../../ui/src/features/media/shared/variantCache.ts';
import { MemoryMediaStorage } from '../../ui/src/features/media/mediaStorage.ts';
import type { PhotoVariantName, ProcessedPhotoResult } from '../../ui/src/features/media/types.ts';
import { b64, balances, ctx, DAY, nowMicros, retry, sleep } from '../../unyt/test/live/helpers.ts';
import { hashOf, liveTopology, LONDON, waitFor, writeNetworkReport } from '../../unyt/test/live/network.ts';

const FIXTURES = process.env.HH_MEDIA_FIXTURES;
const HAS_MEDIA = (process.env.HH_SEED_ROLES ?? '').split(',').includes('media');
const skip = !FIXTURES || !HAS_MEDIA ? 'needs HH_HAPP=<combined bundle>, HH_SEED_ROLES=rentals,media and HH_MEDIA_FIXTURES' : false;

let net: Topology;
let executor: ExecutorProcess;
const report: Record<string, unknown> = { scenarios: [] as unknown[] };
const NAMES: PhotoVariantName[] = ['thumbnail', 'card', 'gallery', 'fullscreen'];
type Fx = { variants: Record<PhotoVariantName, { file: string; width: number; height: number; sha256: string }> };

before(async () => {
  if (skip) return;
  net = await liveTopology('media-payment');
  executor = await startExecutorProcess(net, { intervalMs: 1000, log: process.env.VERBOSE ? l => console.log(`  [executor] ${l}`) : undefined });
});
after(async () => {
  if (!net) return;
  try {
    await executor?.stop();
    writeNetworkReport(net, 'media-payment');
    report.memory_peak = net.memoryPeak();
    writeFileSync(path.join(net.root, 'media-payment-report.json'), JSON.stringify(report, null, 2));
    if (process.env.HH_NET_REPORT_DIR) {
      mkdirSync(process.env.HH_NET_REPORT_DIR, { recursive: true });
      writeFileSync(path.join(process.env.HH_NET_REPORT_DIR, 'media-payment-report.json'), JSON.stringify(report, null, 2));
    }
  } finally {
    await net.stop();
  }
});

// ── Media on a participant's own conductor ─────────────────────────────────────────────────

function mediaOf(p: Participant) {
  const local = new MemoryMediaStorage();
  const media = new DistributedMediaStorage({
    local,
    cache: new MemoryVariantCache(64 << 20),
    transport: new HolochainMediaTransport((fn, payload) => p.hh.client.callZome({ role_name: 'media', zome_name: 'media', fn_name: fn, payload }) as never),
  });
  return { local, media };
}

let fixtureCursor = 0;
function nextPhoto(): { result: ProcessedPhotoResult; bytes: number; fullscreenSha: string } {
  const all: Fx[] = JSON.parse(readFileSync(path.join(FIXTURES!, 'fixtures.json'), 'utf8'));
  const fx = all[fixtureCursor++ % all.length];
  const variants = {} as ProcessedPhotoResult['variants'];
  let bytes = 0;
  for (const n of NAMES) {
    const v = fx.variants[n];
    const b = new Uint8Array(readFileSync(path.join(FIXTURES!, v.file)));
    bytes += b.length;
    variants[n] = { variant: n, mimeType: 'image/webp', width: v.width, height: v.height, bytes: b, sizeBytes: b.length, contentHash: v.sha256 };
  }
  // 16 distinct fixtures: MP 2 and MP 3 publish 8 each by default, so every publication is a new asset.
  const result: ProcessedPhotoResult = {
    contentHash: fx.variants.fullscreen.sha256,
    mimeType: 'image/webp',
    originalSizeBytes: 0,
    originalWidth: 3000,
    originalHeight: 2000,
    width: variants.fullscreen.width,
    height: variants.fullscreen.height,
    orientationApplied: 1,
    inspectionBefore: {} as never,
    inspectionAfter: { clean: true, violations: [] },
    variants,
    processingMs: 0,
  };
  return { result, bytes, fullscreenSha: fx.variants.fullscreen.sha256 };
}

interface MediaLoad {
  published: number;
  publishedBytes: number;
  publishMs: number[];
  retrieved: number;
  retrievedBytes: number;
  retrieveMs: number[];
  /** Completion time (epoch ms) of every successful media zome operation: proves the load overlapped each financial step. */
  opTimes: number[];
  /** Full passes over every published photograph by the guest, each with an empty cache (every read reaches the DHT). */
  passes: number;
  errors: string[];
}

/**
 * Until stopped: the host publishes photographs one after another, and the guest retrieves each
 * published one (all four variants) as soon as it can.
 */
function startMediaLoad(host: Participant, guest: Participant, maxPhotos: number) {
  const h = mediaOf(host);
  const load: MediaLoad = { published: 0, publishedBytes: 0, publishMs: [], retrieved: 0, retrievedBytes: 0, retrieveMs: [], opTimes: [], passes: 0, errors: [] };
  const refs: string[] = [];
  let stop = false;
  // Publications are spread out (HH_MP_PUBLISH_GAP_MS) so the host is writing media throughout the booking.
  const gapMs = Number(process.env.HH_MP_PUBLISH_GAP_MS ?? 2000);
  const publisher = (async () => {
    while (!stop && load.published < maxPhotos) {
      const p = nextPhoto();
      const t0 = Date.now();
      try {
        await h.local.storeProcessedPhoto(p.result);
        const r = await h.media.publish(p.result.contentHash);
        load.publishMs.push(Date.now() - t0);
        load.published++;
        load.publishedBytes += p.bytes;
        load.opTimes.push(Date.now());
        refs.push(r.storageUrl);
      } catch (e) {
        load.errors.push(`publish: ${String(e).slice(0, 160)}`);
      }
      const until = Date.now() + gapMs;
      while (!stop && Date.now() < until) await sleep(100);
    }
  })();
  // The guest keeps fetching every published photograph (all variants), pass after pass, until stopped.
  const retriever = (async () => {
    while (!stop) {
      if (!refs.length) {
        await sleep(250);
        continue;
      }
      const g = mediaOf(guest); // a fresh, empty cache for every pass
      for (const ref of [...refs]) {
        if (stop) break;
        const t0 = Date.now();
        let got = 0;
        for (const v of NAMES) {
          const end = Date.now() + 240_000;
          while (!stop && Date.now() < end) {
            const r = await g.media.resolveVariant(ref, v).catch(e => (load.errors.push(`retrieve: ${String(e).slice(0, 120)}`), null));
            if (r?.variant === v) {
              got += r.bytes.byteLength;
              load.opTimes.push(Date.now());
              break;
            }
            await sleep(500);
          }
        }
        if (got === 0) continue;
        load.retrieveMs.push(Date.now() - t0);
        load.retrieved++;
        load.retrievedBytes += got;
      }
      if (!stop) load.passes++;
    }
  })();
  return {
    load,
    stop: async () => {
      stop = true;
      await Promise.all([publisher, retriever]);
      return load;
    },
    // The load must overlap the financial steps, not finish before them.
    waitForFirst: async () => {
      const end = Date.now() + 180_000;
      while (load.published === 0 && Date.now() < end) await sleep(250);
    },
  };
}

/** How many media operations completed inside each financial step's time window. */
function overlap(load: MediaLoad, windows: Windows) {
  return Object.fromEntries(Object.entries(windows).map(([k, [a, b]]) => [k, load.opTimes.filter(x => x >= a && x <= b).length]));
}

// ── The booking under test ─────────────────────────────────────────────────────────────────

const UNIT = { GBP: '0', EUR: '1' } as const;
type Fiat = keyof typeof UNIT;
const listings: Partial<Record<Fiat, ActionHash>> = {};
let nextDay = Math.floor(nowMicros() / DAY) + 40;

async function listing(t: TestContext, fiat: Fiat): Promise<ActionHash> {
  if (listings[fiat]) return listings[fiat]!;
  const l = hashOf(
    await net.host.hh.call('create_listing', {
      title: `Media and payments flat (${fiat})`,
      description: 'Concurrency test listing. HHT test credits only.',
      location: LONDON,
      max_guests: 4,
      currency: fiat,
      cancellation_policy: 'Moderate',
      property_type: 'Apartment',
      nightly_price: 70,
    }),
  );
  await waitFor(t, net, `${fiat} listing reaches the guest`, async () => {
    const r = await net.guest.hh.call<{ matches: { listing_hash: ActionHash }[] }>('search_listings', { center: LONDON, radius_km: 5, method: 'Both' });
    return r.matches.some(m => b64(m.listing_hash) === b64(l)) || null;
  }, 240_000);
  listings[fiat] = l;
  return l;
}

type StepName = 'request_to_host' | 'accept_to_guest_terms' | 'authorise_to_locked' | 'checkout_to_settled' | 'settled_to_reconciled';
type Steps = Partial<Record<StepName, number>>;
type Windows = Partial<Record<StepName, [number, number]>>;
const windowsOf = new WeakMap<Steps, Windows>();

async function timed<T>(steps: Steps, key: StepName, fn: () => Promise<T>): Promise<T> {
  const t0 = Date.now();
  const v = await fn();
  steps[key] = Date.now() - t0;
  if (!windowsOf.has(steps)) windowsOf.set(steps, {});
  windowsOf.get(steps)![key] = [t0, Date.now()];
  return v;
}
const mark = (steps: Steps, key: StepName, t0: number) => {
  steps[key] = Date.now() - t0;
  if (!windowsOf.has(steps)) windowsOf.set(steps, {});
  windowsOf.get(steps)![key] = [t0, Date.now()];
};

async function payView(who: Participant, req: ActionHash, ready: (v: BookingPaymentView) => boolean, what: string, t: TestContext) {
  return (await waitFor(t, net, what, async () => {
    const v = await who.hh.getBookingPayment(req).catch(() => null);
    return v && ready(v) ? v : null;
  }, 300_000)).value;
}

/** Request, accept with escrow, pay and lock; then check out, settle and collect: every step timed. */
async function fullBooking(t: TestContext, fiat: Fiat, label: string) {
  const steps: Steps = {};
  const l = await listing(t, fiat);
  const checkIn = nextDay * DAY;
  nextDay += 3;
  const req = hashOf(
    await retry('request', () => net.guest.hh.call('request_booking', { listing_hash: l, check_in: checkIn, check_out: checkIn + 2 * DAY, guests: 2, message: '' }), 60, 500),
  );
  await timed(steps, 'request_to_host', () => waitFor(t, net, `${label}: request reaches the host`, async () => (await net.host.hh.getBooking(req))?.lifecycle ?? null, 300_000));
  const svc = net.services[fiat];
  const v = await timed(steps, 'accept_to_guest_terms', async () => {
    await retry('accept with escrow', () => net.host.hh.acceptWithEscrow({ request_hash: req, escrow_service_hash: raw(svc.hash) }), 60, 500);
    return payView(net.guest, req, x => !!x.terms, `${label}: terms reach the guest`, t);
  });
  const locked = await timed(steps, 'authorise_to_locked', async () => {
    await authorisePayment(ctx(net.guest), v, svc.service);
    return payView(net.guest, req, x => x.state.payment_status === 'FundsLocked' && !!x.state.unyt_agreement, `${label}: FundsLocked`, t);
  });
  return { req, steps, locked };
}

async function settleAndReconcile(t: TestContext, bookings: { req: ActionHash; steps: Steps; locked: BookingPaymentView }[], label: string) {
  const units = [...new Set(bookings.map(b => String(b.locked.terms.unit_index)))];
  const before: Record<string, Record<string, string>> = {};
  for (const u of units) before[u] = await balances(net, [], u);
  const t0 = Date.now();
  for (const b of bookings) await sendEscrowSignal(ctx(net.guest), b.locked, 'checkout');
  await Promise.all(
    bookings.map(async b => {
      await payView(net.host, b.req, x => x.state.payment_status === 'Settled', `${label}: host sees Settled`, t);
      mark(b.steps, 'checkout_to_settled', t0);
    }),
  );
  const t1 = Date.now();
  // Receivers collect their own payouts (the executor process collects the fee itself).
  for (const u of units) {
    const expected = { guest: '0', host: '0', 'holohomes-ops': '0' };
    for (const b of bookings.filter(x => String(x.locked.terms.unit_index) === u)) {
      expected.guest = addAmounts(expected.guest, b.locked.terms.deposit);
      expected.host = addAmounts(expected.host, b.locked.terms.accommodation);
      expected['holohomes-ops'] = addAmounts(expected['holohomes-ops'], b.locked.terms.service_fee);
    }
    const { value: now } = await waitFor(t, net, `${label} unit ${u}: every receiver collects`, async () => {
      for (const p of [net.guest, net.host]) await collectIncoming(p.unyt).catch(() => null);
      const cur = await balances(net, [], u);
      const ok = (['guest', 'host', 'holohomes-ops'] as const).every(k => toMicros(subAmounts(cur[k], before[u][k])) === toMicros(expected[k]));
      return ok ? cur : null;
    }, 300_000);
    const actual = Object.fromEntries((['guest', 'host', 'holohomes-ops'] as const).map(k => [k, subAmounts(now[k], before[u][k])]));
    t.diagnostic(`media-payment ${label} unit ${u}: expected ${JSON.stringify(expected)} actual ${JSON.stringify(actual)}`);
    for (const k of ['guest', 'host', 'holohomes-ops'] as const) assert.equal(toMicros(actual[k]), toMicros(expected[k]), `${label} unit ${u} ${k}`);
  }
  for (const b of bookings) mark(b.steps, 'settled_to_reconciled', t1);
  // Exactly one settlement run and exactly one receipt per receiver: nothing paid twice under load.
  for (const b of bookings) {
    const v = (await net.ops.hh.getBookingPayment(b.req))!;
    const runs = (await verifiedHistory(ctx(net.ops), v)).filter(h => h.outcome === 'settled');
    assert.equal(runs.length, 1, `${label}: exactly one settlement run`);
    for (const who of [net.guest, net.host, net.ops]) assert.equal(await receiptsFor(who, runs[0].rave), 1, `${label}: ${who.name} holds exactly one receipt`);
  }
}

async function receiptsFor(who: Participant, rave: string): Promise<number> {
  let n = 0;
  let high: number | null = null;
  for (let page = 0; page < 40; page++) {
    const h = (await who.unyt.getHistory(50, high)) as { items: unknown[]; low_boundary: number; end_of_chain: boolean };
    for (const item of h.items) if (receiptRave(item) === rave) n++;
    if (h.end_of_chain || !h.items.length) break;
    high = h.low_boundary;
  }
  return n;
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);
function summarise(load: MediaLoad, wallMs: number) {
  return {
    published: load.published,
    published_mb: +(load.publishedBytes / 1e6).toFixed(2),
    publish_ms_median: median(load.publishMs),
    publish_ms_max: load.publishMs.length ? Math.max(...load.publishMs) : null,
    retrieved: load.retrieved,
    retrieved_mb: +(load.retrievedBytes / 1e6).toFixed(2),
    retrieve_ms_median: median(load.retrieveMs),
    retrieve_ms_max: load.retrieveMs.length ? Math.max(...load.retrieveMs) : null,
    guest_full_passes: load.passes,
    media_ops: load.opTimes.length,
    publish_throughput_kb_s: +(load.publishedBytes / 1e3 / (wallMs / 1000)).toFixed(1),
    errors: load.errors.length,
    first_errors: load.errors.slice(0, 5),
  };
}

// ── MP 1 ───────────────────────────────────────────────────────────────────────────────────

test('MP 1: baseline: one EUR booking from request to reconciled ledgers with no media traffic', { skip }, async t => {
  const b = await fullBooking(t, 'EUR', 'MP1');
  await settleAndReconcile(t, [b], 'MP1');
  (report.scenarios as unknown[]).push({ scenario: 'MP1-baseline', steps: b.steps, memory: net.memory() });
  t.diagnostic(`media-payment MP1 steps ${JSON.stringify(b.steps)}`);
});

// ── MP 2 ───────────────────────────────────────────────────────────────────────────────────

test('MP 2: the same booking while the host publishes photographs and the guest retrieves them throughout: ledgers reconcile exactly, one receipt each', { skip }, async t => {
  const media = startMediaLoad(net.host, net.guest, Number(process.env.HH_MP_PHOTOS ?? 8));
  const w0 = Date.now();
  await media.waitForFirst();
  let b: Awaited<ReturnType<typeof fullBooking>>;
  try {
    b = await fullBooking(t, 'EUR', 'MP2');
    await settleAndReconcile(t, [b], 'MP2');
  } finally {
    const load = await media.stop();
    const s = summarise(load, Date.now() - w0);
    const ov = b! ? overlap(load, windowsOf.get(b.steps) ?? {}) : {};
    (report.scenarios as unknown[]).push({ scenario: 'MP2-booking-under-media-load', steps: b!?.steps, media_ops_during_step: ov, media: s, memory: net.memory() });
    t.diagnostic(`media-payment MP2 steps ${JSON.stringify(b!?.steps)} media_ops_during_step ${JSON.stringify(ov)} media ${JSON.stringify(s)}`);
  }
  const ov = overlap(media.load, windowsOf.get(b!.steps) ?? {});
  for (const k of ['accept_to_guest_terms', 'authorise_to_locked', 'checkout_to_settled'] as const) assert.ok((ov[k] ?? 0) > 0, `media operations completed during ${k}`);
});

// ── MP 3 ───────────────────────────────────────────────────────────────────────────────────

test('MP 3: GBP and EUR bookings settle at the same time while media flows: both currencies reconcile exactly', { skip }, async t => {
  const media = startMediaLoad(net.host, net.guest, Number(process.env.HH_MP_PHOTOS ?? 8));
  const w0 = Date.now();
  await media.waitForFirst();
  let bs: Awaited<ReturnType<typeof fullBooking>>[] = [];
  try {
    bs = await Promise.all([fullBooking(t, 'GBP', 'MP3 GBP'), fullBooking(t, 'EUR', 'MP3 EUR')]);
    await settleAndReconcile(t, bs, 'MP3');
  } finally {
    const load = await media.stop();
    const s = summarise(load, Date.now() - w0);
    const ov = bs.map(b => overlap(load, windowsOf.get(b.steps) ?? {}));
    (report.scenarios as unknown[]).push({ scenario: 'MP3-two-currencies-under-media-load', steps: bs.map(b => b.steps), media_ops_during_step: ov, media: s, memory: net.memory() });
    t.diagnostic(`media-payment MP3 steps ${JSON.stringify(bs.map(b => b.steps))} media_ops_during_step ${JSON.stringify(ov)} media ${JSON.stringify(s)}`);
  }
  for (const b of bs) {
    const ov = overlap(media.load, windowsOf.get(b.steps) ?? {});
    for (const k of ['authorise_to_locked', 'checkout_to_settled'] as const) assert.ok((ov[k] ?? 0) > 0, `media operations completed during ${k}`);
  }
});
