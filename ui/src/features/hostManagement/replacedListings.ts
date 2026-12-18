/**
 * Tracks properties archived through the replacement-listing flow per host agent
 * so restoring a replaced property shows an explicit safeguard against duplicate listings.
 * Never overrides authoritative listing status from the adapter.
 */
import type { ActionHash, AgentPubKey } from '../../adapters/HoloHomesAdapter';

export type ReplacedListingMeta = {
  replacedByHash: ActionHash;
  replacedByTitle: string;
  archivedAt: number;
};

const STORAGE_PREFIX = 'hh_replaced_listings_v1:';

function storageKey(agent: AgentPubKey): string {
  return `${STORAGE_PREFIX}${agent || 'anonymous'}`;
}

export function loadReplacedListings(
  agent: AgentPubKey,
): Record<ActionHash, ReplacedListingMeta> {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(storageKey(agent));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<ActionHash, ReplacedListingMeta> = {};
    for (const [hash, val] of Object.entries(parsed)) {
      if (
        val &&
        typeof val === 'object' &&
        typeof (val as ReplacedListingMeta).replacedByHash === 'string' &&
        typeof (val as ReplacedListingMeta).replacedByTitle === 'string'
      ) {
        out[hash] = {
          replacedByHash: (val as ReplacedListingMeta).replacedByHash,
          replacedByTitle: (val as ReplacedListingMeta).replacedByTitle,
          archivedAt: Number((val as ReplacedListingMeta).archivedAt) || 0,
        };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function markListingReplaced(
  agent: AgentPubKey,
  oldListingHash: ActionHash,
  meta: ReplacedListingMeta,
): Record<ActionHash, ReplacedListingMeta> {
  const current = loadReplacedListings(agent);
  const next = { ...current, [oldListingHash]: meta };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(storageKey(agent), JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}

export function clearListingReplaced(
  agent: AgentPubKey,
  listingHash: ActionHash,
): Record<ActionHash, ReplacedListingMeta> {
  const current = loadReplacedListings(agent);
  if (!(listingHash in current)) return current;
  const next = { ...current };
  delete next[listingHash];
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(storageKey(agent), JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}
