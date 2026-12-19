import type { MediaTransport, TransportAudit } from './mediaTransport';
import type { MediaManifest } from './publicImage';

/** Calls a function of the `media` DNA's `media` zome. Supplied by the Holochain adapter. */
export type MediaZomeCall = <T>(fn: string, payload: unknown) => Promise<T>;

/** The Holochain `media` DNA transport: chunks and manifests live on the DHT of that DNA. */
export class HolochainMediaTransport implements MediaTransport {
  readonly id = 'holochain-media-dna';
  constructor(private readonly call: MediaZomeCall) {}

  async putChunk(sha256: string, bytes: Uint8Array) {
    const out = await this.call<{ sha256: string; created: boolean }>('put_chunk', { bytes });
    if (out.sha256 !== sha256) throw new Error('The media zome stored different bytes than were sent');
    return { created: out.created };
  }
  async getChunk(sha256: string) {
    const out = await this.call<{ bytes: Uint8Array } | null>('get_chunk', sha256);
    return out ? new Uint8Array(out.bytes) : null;
  }
  async publishManifest(manifest: MediaManifest) {
    const out = await this.call<{ created: boolean }>('publish_manifest', manifest);
    return { created: out.created };
  }
  async getManifest(assetId: string) {
    return this.call<MediaManifest | null>('get_manifest', assetId);
  }
  async audit(assetId: string): Promise<TransportAudit> {
    const a = await this.call<{
      manifest_found: boolean;
      variants: Array<{ name: string; chunks_total: number; chunks_present: number }>;
    }>('audit_asset', assetId);
    return {
      manifestFound: a.manifest_found,
      variants: a.variants.map((v) => ({ name: v.name, chunksTotal: v.chunks_total, chunksPresent: v.chunks_present })),
    };
  }
}
