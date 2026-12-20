import type { MediaStorageCapabilities } from '../types';
import { parseMediaRef } from './publicImage';

/**
 * A listing can carry a local-only reference and, after the host deliberately republishes, a network
 * reference to the same photograph (ListingPhoto entries are append-only). Show each photograph once,
 * preferring the reference other participants can resolve; keep the original order and cover.
 */
export function preferNetworkReferences<T extends { storage_url: string; content_hash: string; sort_order: number; is_cover: boolean }>(photos: T[]): T[] {
  const byHash = new Map<string, T>();
  for (const p of photos) {
    const cur = byHash.get(p.content_hash);
    if (!cur) byHash.set(p.content_hash, p);
    else if (!parseMediaRef(cur.storage_url) && parseMediaRef(p.storage_url)) {
      byHash.set(p.content_hash, { ...p, sort_order: cur.sort_order, is_cover: cur.is_cover || p.is_cover });
    }
  }
  return [...byHash.values()];
}

export function sharedMediaCapabilities(hasNetwork: boolean, role: 'present' | 'absent' | 'incompatible' = hasNetwork ? 'present' : 'absent'): MediaStorageCapabilities {
  if (!hasNetwork && role === 'incompatible') {
    return {
      backendId: 'indexeddb-local-v2',
      crossAgentRetrieval: false,
      crossDeviceRetrieval: false,
      supportsVariants: true,
      durableAcrossBrowserClear: false,
      description:
        'This installation’s shared-photo component is a different version from the community’s, so it is not used: photographs stay in this browser and others cannot see them. Bookings and payments are unaffected, and nothing was reinstalled.',
    };
  }
  return hasNetwork
    ? {
        backendId: 'shared-media-dna-v1',
        crossAgentRetrieval: true,
        crossDeviceRetrieval: true,
        supportsVariants: true,
        durableAcrossBrowserClear: true,
        description:
          'Photographs are published to the shared media network (content-addressed, verified chunks). They stay retrievable while at least one participant or provider holding them is online; this is not a guarantee, and removing a listing reference does not delete copies.',
      }
    : {
        backendId: 'indexeddb-local-v2',
        crossAgentRetrieval: false,
        crossDeviceRetrieval: false,
        supportsVariants: true,
        durableAcrossBrowserClear: false,
        description:
          'This installation has no shared media network, so photographs are stored in this browser only and other participants cannot see them.',
      };
}
