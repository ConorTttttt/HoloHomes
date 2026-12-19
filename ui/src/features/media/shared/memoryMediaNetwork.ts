import type { MediaTransport, TransportAudit } from './mediaTransport';
import { verifyManifest, sha256Hex, type MediaManifest } from './publicImage';

/**
 * An in-process stand-in for the shared network, used ONLY by the mock adapter and unit tests.
 * Several `MemoryMediaNetwork.connect()` handles share one store, modelling independent participants.
 * It enforces the same rules as the zome (verified chunks, manifest only once chunks exist) but proves
 * nothing about real replication: acceptance uses the live conductor suite instead.
 */
export class MemoryMediaNetwork {
  readonly chunks = new Map<string, Uint8Array>();
  readonly manifests = new Map<string, MediaManifest>();
  online = true;
  puts = 0;
  gets = 0;
  connect(): MediaTransport {
    const net = this;
    const need = () => {
      if (!net.online) throw new Error('The network is unreachable');
    };
    return {
      id: 'memory-network',
      async putChunk(sha, bytes) {
        need();
        if ((await sha256Hex(bytes)) !== sha) throw new Error('Chunk bytes do not match their digest');
        net.puts++;
        const created = !net.chunks.has(sha);
        if (created) net.chunks.set(sha, new Uint8Array(bytes));
        return { created };
      },
      async getChunk(sha) {
        need();
        net.gets++;
        const c = net.chunks.get(sha);
        return c ? new Uint8Array(c) : null;
      },
      async publishManifest(m) {
        need();
        await verifyManifest(m);
        for (const v of m.variants) for (const c of v.chunks) if (!net.chunks.has(c)) throw new Error(`chunk ${c} is not retrievable yet`);
        const created = !net.manifests.has(m.asset_id);
        net.manifests.set(m.asset_id, m);
        return { created };
      },
      async getManifest(id) {
        need();
        return net.manifests.get(id) ?? null;
      },
      async audit(id): Promise<TransportAudit> {
        need();
        const m = net.manifests.get(id);
        if (!m) return { manifestFound: false, variants: [] };
        return {
          manifestFound: true,
          variants: m.variants.map((v) => ({ name: v.name, chunksTotal: v.chunks.length, chunksPresent: v.chunks.filter((c) => net.chunks.has(c)).length })),
        };
      },
    };
  }
}
