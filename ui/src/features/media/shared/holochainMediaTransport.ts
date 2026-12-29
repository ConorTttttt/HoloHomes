import type { MediaTransport, TransportAudit } from './mediaTransport';
import type { MediaManifest } from './publicImage';

/** Calls a function of the `media` DNA's `media` zome. Supplied by the Holochain adapter. */
export type MediaZomeCall = <T>(fn: string, payload: unknown) => Promise<T>;

/**
 * How long one read (manifest, chunk, audit) may wait before the caller treats it as "not found yet"
 * and retries later. Measured (docs/STANDALONE_MEDIA_VERIFICATION.md, "Provider restart delay"): right
 * after a provider restart a guest's first read can block for the whole client timeout (120-180 s)
 * on peers that are offline, and so miss the provider becoming available again. The conductor's own
 * network request timeout (60 s) is unchanged; only the caller stops waiting.
 */
export const MEDIA_READ_TIMEOUT_MS = 30_000;

export class MediaReadTimeoutError extends Error {
  constructor(fn: string, ms: number) {
    super(`media ${fn} did not answer within ${ms} ms`);
    this.name = 'MediaReadTimeoutError';
  }
}

/** The Holochain `media` DNA transport: chunks and manifests live on the DHT of that DNA. */
export class HolochainMediaTransport implements MediaTransport {
  readonly id = 'holochain-media-dna';
  private readonly readTimeoutMs: number;
  constructor(
    private readonly call: MediaZomeCall,
    opts: { readTimeoutMs?: number } = {},
  ) {
    this.readTimeoutMs = opts.readTimeoutMs ?? MEDIA_READ_TIMEOUT_MS;
  }

  /** A read that gives up waiting after `readTimeoutMs` (writes are never cut short). */
  private read<T>(fn: string, payload: unknown): Promise<T> {
    const ms = this.readTimeoutMs;
    if (!(ms > 0)) return this.call<T>(fn, payload);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new MediaReadTimeoutError(fn, ms)), ms);
    });
    const call = this.call<T>(fn, payload);
    call.catch(() => undefined); // a late failure after the timeout is not unhandled
    return Promise.race([call, timeout]).finally(() => clearTimeout(timer));
  }

  async putChunk(sha256: string, bytes: Uint8Array) {
    const out = await this.call<{ sha256: string; created: boolean }>('put_chunk', { bytes });
    if (out.sha256 !== sha256) throw new Error('The media zome stored different bytes than were sent');
    return { created: out.created };
  }
  async getChunk(sha256: string) {
    const out = await this.read<{ bytes: Uint8Array } | null>('get_chunk', sha256);
    return out ? new Uint8Array(out.bytes) : null;
  }
  async publishManifest(manifest: MediaManifest) {
    const out = await this.call<{ created: boolean }>('publish_manifest', manifest);
    return { created: out.created };
  }
  async getManifest(assetId: string) {
    return this.read<MediaManifest | null>('get_manifest', assetId);
  }
  async audit(assetId: string): Promise<TransportAudit> {
    const a = await this.read<{
      manifest_found: boolean;
      variants: Array<{ name: string; chunks_total: number; chunks_present: number }>;
    }>('audit_asset', assetId);
    return {
      manifestFound: a.manifest_found,
      variants: a.variants.map((v) => ({ name: v.name, chunksTotal: v.chunks_total, chunksPresent: v.chunks_present })),
    };
  }
}
