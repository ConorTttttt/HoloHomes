/**
 * Distributed public-photo storage. Composes (a) the participant's local MediaStorage (source of the
 * host's own photographs), (b) a bounded verified variant cache, and (c) a MediaTransport to the
 * shared network. React components talk to this through the adapter, never to a transport.
 *
 * Rules: nothing is displayed unless its SHA-256 matched the authenticated manifest; a local write is
 * never reported as remote availability; reads fetch only the variant asked for.
 */
import type { MediaStorage, PhotoVariantName } from '../types';
import { DEFAULT_SHARED_MEDIA_LIMITS, TransferScheduler, type SharedMediaLimits } from './limits';
import type { MediaAvailability, MediaTransport, TransportAudit } from './mediaTransport';
import { deriveAvailability } from './mediaTransport';
import {
  assembleVariant,
  buildManifest,
  isLocalRef,
  makeMediaRef,
  MediaIntegrityError,
  parseMediaRef,
  verifyManifest,
  VARIANT_ORDER,
  type MediaManifest,
  type MediaVariantRecord,
} from './publicImage';
import { sha256Hex } from './publicImage';
import type { VariantCache } from './variantCache';

export type PublishProgress = { stage: 'hashing' | 'uploading' | 'manifest' | 'verifying' | 'done'; done: number; total: number };

export type PublishResult = {
  storageUrl: string;
  assetId: string;
  chunksWritten: number;
  chunksAlreadyPresent: number;
  bytesSent: number;
  availability: MediaAvailability;
};

export type ResolvedVariant = {
  bytes: Uint8Array;
  mimeType: string;
  variant: PhotoVariantName;
  source: 'cache' | 'network' | 'local';
};

export type DistributedMediaOptions = {
  local: MediaStorage;
  cache: VariantCache;
  transport: MediaTransport | null;
  limits?: Partial<SharedMediaLimits>;
};

/** Order to try when the exact variant is absent: nearest at-or-above first, then smaller. */
export function variantFallbackOrder(wanted: PhotoVariantName): PhotoVariantName[] {
  const i = VARIANT_ORDER.indexOf(wanted);
  return [...VARIANT_ORDER.slice(i), ...VARIANT_ORDER.slice(0, i).reverse()];
}

export class DistributedMediaStorage {
  readonly limits: SharedMediaLimits;
  readonly scheduler: TransferScheduler;
  private readonly local: MediaStorage;
  private readonly cache: VariantCache;
  private transport: MediaTransport | null;
  private readonly manifests = new Map<string, MediaManifest>();
  private readonly inflight = new Map<string, Promise<ResolvedVariant | null>>();
  private readonly published = new Set<string>();
  private readonly publishing = new Set<string>();
  private readonly failed = new Map<string, string>();
  stats = { chunkFetches: 0, bytesFetched: 0, cacheHits: 0, corruptCacheEntries: 0, verifyFailures: 0 };

  constructor(opts: DistributedMediaOptions) {
    this.local = opts.local;
    this.cache = opts.cache;
    this.transport = opts.transport;
    this.limits = { ...DEFAULT_SHARED_MEDIA_LIMITS, ...opts.limits };
    this.scheduler = new TransferScheduler(this.limits.maxConcurrentTransfers);
  }

  get hasTransport() {
    return this.transport !== null;
  }
  setTransport(t: MediaTransport | null) {
    this.transport = t;
  }

  /** Publishes the photograph held locally under `contentHash`. Idempotent and resumable. */
  async publish(contentHash: string, onProgress?: (p: PublishProgress) => void, signal?: AbortSignal): Promise<PublishResult> {
    const transport = this.requireTransport();
    this.publishing.add(contentHash);
    this.failed.delete(contentHash);
    try {
      onProgress?.({ stage: 'hashing', done: 0, total: 1 });
      const variants: Record<string, { bytes: Uint8Array; mimeType: string; width: number; height: number }> = {};
      const meta = await this.local.getMetadata(contentHash);
      if (!meta) throw new MediaIntegrityError('This photograph is not stored on this device, so it cannot be published from here.');
      for (const name of VARIANT_ORDER) {
        const bytes = await this.local.getVariantBytes(contentHash, name);
        const m = meta.variants[name];
        if (bytes && m) variants[name] = { bytes, mimeType: m.mimeType, width: m.width, height: m.height };
      }
      // Publishing the verified published bytes only: refuse if the stored master is not the one named.
      const { manifest, chunks } = await buildManifest({ variants: variants as never });
      const master = manifest.variants.find((v) => v.name === 'fullscreen');
      if (master && master.sha256 !== contentHash) {
        throw new MediaIntegrityError('The stored photograph does not match its content hash; refusing to publish it.');
      }
      const all = [...chunks.entries()];
      let written = 0;
      let present = 0;
      let bytesSent = 0;
      let done = 0;
      await Promise.all(
        all.map(([sha, bytes]) =>
          this.scheduler.run(async () => {
            signal?.throwIfAborted();
            const r = await transport.putChunk(sha, bytes, signal);
            if (r.created) {
              written++;
              bytesSent += bytes.byteLength;
            } else present++;
            onProgress?.({ stage: 'uploading', done: ++done, total: all.length });
          }, 'background'),
        ),
      );
      onProgress?.({ stage: 'manifest', done: 0, total: 1 });
      await transport.publishManifest(manifest, signal);
      this.manifests.set(manifest.asset_id, manifest);
      this.published.add(manifest.asset_id);
      // Keep verified copies of the host's own variants so its own pages never wait on the network.
      for (const v of manifest.variants) {
        const src = variants[v.name];
        await this.cache.put(`${manifest.asset_id}:${v.name}`, { bytes: src.bytes, mimeType: v.mime_type, sha256: v.sha256 });
      }
      onProgress?.({ stage: 'verifying', done: 0, total: 1 });
      const availability = await this.availability(makeMediaRef(manifest.asset_id));
      onProgress?.({ stage: 'done', done: 1, total: 1 });
      return { storageUrl: makeMediaRef(manifest.asset_id), assetId: manifest.asset_id, chunksWritten: written, chunksAlreadyPresent: present, bytesSent, availability };
    } catch (e) {
      this.failed.set(contentHash, e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      this.publishing.delete(contentHash);
    }
  }

  /** The verified bytes of one variant (cache, then network), or null when currently unavailable. */
  async resolveVariant(ref: string, wanted: PhotoVariantName = 'card', signal?: AbortSignal): Promise<ResolvedVariant | null> {
    if (isLocalRef(ref)) {
      const bytes = await this.local.getVariantBytes(ref.slice('local://'.length), wanted);
      if (!bytes) return null;
      const meta = await this.local.getMetadata(ref.slice('local://'.length));
      return { bytes, mimeType: meta?.variants[wanted]?.mimeType ?? 'image/webp', variant: wanted, source: 'local' };
    }
    const assetId = parseMediaRef(ref);
    if (!assetId) return null;
    const key = `${assetId}:${wanted}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const p = this.resolveRemote(assetId, wanted, signal).finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  private async resolveRemote(assetId: string, wanted: PhotoVariantName, signal?: AbortSignal): Promise<ResolvedVariant | null> {
    // A verified cached copy of the requested variant (or, offline, any variant of this asset).
    const fromCache = await this.readCache(assetId, wanted);
    if (fromCache) return fromCache;
    if (!this.transport) return null;
    let manifest = this.manifests.get(assetId) ?? null;
    if (!manifest) {
      manifest = await this.scheduledGetManifest(assetId, signal);
      if (!manifest) return null;
      await verifyManifest(manifest, assetId);
      this.manifests.set(assetId, manifest);
    }
    const names = variantFallbackOrder(wanted);
    for (const name of names) {
      const v = manifest.variants.find((x) => x.name === name);
      if (!v) continue;
      const cached = name === wanted ? null : await this.readCache(assetId, name, true);
      if (cached) return cached;
      const bytes = await this.fetchVariant(v, signal);
      if (bytes) {
        await this.cache.put(`${assetId}:${name}`, { bytes, mimeType: v.mime_type, sha256: v.sha256 });
        return { bytes, mimeType: v.mime_type, variant: name, source: 'network' };
      }
    }
    return null;
  }

  private async scheduledGetManifest(assetId: string, signal?: AbortSignal) {
    return this.scheduler.run(() => this.transport!.getManifest(assetId, signal));
  }

  private async fetchVariant(v: MediaVariantRecord, signal?: AbortSignal): Promise<Uint8Array | null> {
    try {
      return await assembleVariant(
        v,
        (sha) =>
          this.scheduler.run(async () => {
            const b = await this.transport!.getChunk(sha, signal);
            if (b) {
              this.stats.chunkFetches++;
              this.stats.bytesFetched += b.byteLength;
            }
            return b;
          }),
        signal,
      );
    } catch (e) {
      if (e instanceof MediaIntegrityError) {
        this.stats.verifyFailures++;
        return null; // never render unverified bytes; another provider may still serve it
      }
      throw e;
    }
  }

  private async readCache(assetId: string, name: PhotoVariantName, strict = false): Promise<ResolvedVariant | null> {
    const key = `${assetId}:${name}`;
    const hit = await this.cache.get(key);
    if (!hit) return null;
    if ((await sha256Hex(hit.bytes)) !== hit.sha256) {
      this.stats.corruptCacheEntries++;
      await this.cache.delete(key);
      return null;
    }
    // A cache entry also has to agree with the authenticated manifest when we know it.
    const m = this.manifests.get(assetId)?.variants.find((v) => v.name === name);
    if (m && m.sha256 !== hit.sha256) {
      await this.cache.delete(key);
      return null;
    }
    this.stats.cacheHits++;
    void strict;
    return { bytes: hit.bytes, mimeType: hit.mimeType, variant: name, source: 'cache' };
  }

  async resolveVariantUrl(ref: string, wanted: PhotoVariantName = 'card', signal?: AbortSignal): Promise<string | null> {
    const r = await this.resolveVariant(ref, wanted, signal);
    if (!r) return null;
    const copy = new Uint8Array(r.bytes.byteLength);
    copy.set(r.bytes);
    return URL.createObjectURL(new Blob([copy.buffer], { type: r.mimeType }));
  }

  /** Honest availability for a reference, from what this participant can actually verify now. */
  async availability(ref: string, ctx: { auditedByOther?: boolean } = {}): Promise<MediaAvailability> {
    if (isLocalRef(ref)) {
      return deriveAvailability({ hasLocalCopy: await this.local.hasContentHash(ref.slice('local://'.length)), publishedByMe: false });
    }
    const assetId = parseMediaRef(ref);
    if (!assetId) return 'failed';
    let audit: TransportAudit | null = null;
    let reachable = !!this.transport;
    if (this.transport) {
      try {
        audit = await this.transport.audit(assetId);
      } catch {
        reachable = false;
      }
    }
    return deriveAvailability({
      publishing: false,
      hasLocalCopy: !!(await this.cache.get(`${assetId}:card`)),
      publishedByMe: this.published.has(assetId),
      audit,
      auditedByOther: ctx.auditedByOther,
      networkReachable: reachable,
    });
  }

  /** Local-only state of an in-flight or failed publication, for the host's manager. */
  publicationState(contentHash: string): { publishing: boolean; error?: string } {
    return { publishing: this.publishing.has(contentHash), error: this.failed.get(contentHash) };
  }

  async cacheBytes() {
    return this.cache.totalBytes();
  }
  async clearCache() {
    this.manifests.clear();
    await this.cache.clear();
  }
  /** Drops one cached asset (e.g. after a listing removed its reference). Source photos are untouched. */
  async removeCached(ref: string) {
    const id = parseMediaRef(ref);
    if (!id) return;
    for (const n of VARIANT_ORDER) await this.cache.delete(`${id}:${n}`);
    this.manifests.delete(id);
  }

  private requireTransport(): MediaTransport {
    if (!this.transport) throw new Error('Shared media is not available: this installation has no media network cell.');
    return this.transport;
  }
}
