import type { MediaManifest } from './publicImage';

/**
 * A way to move verified public-image objects to and from some shared network. The Holochain `media`
 * DNA is the first implementation; an HTTP provider, MoQ or Media Core transport can implement the
 * same interface without touching React components. Transports are untrusted: callers verify bytes.
 */
export interface MediaTransport {
  readonly id: string;
  /** Idempotent: `created` is false when identical content was already retrievable. */
  putChunk(sha256: string, bytes: Uint8Array, signal?: AbortSignal): Promise<{ created: boolean }>;
  getChunk(sha256: string, signal?: AbortSignal): Promise<Uint8Array | null>;
  /** Fails if any referenced chunk is not retrievable, so a manifest never outruns its bytes. */
  publishManifest(manifest: MediaManifest, signal?: AbortSignal): Promise<{ created: boolean }>;
  getManifest(assetId: string, signal?: AbortSignal): Promise<MediaManifest | null>;
  audit(assetId: string, signal?: AbortSignal): Promise<TransportAudit>;
}

export type TransportAudit = {
  manifestFound: boolean;
  variants: Array<{ name: string; chunksTotal: number; chunksPresent: number }>;
};

/** Availability as the user may be told it. Never `available-remotely` from a local write alone. */
export type MediaAvailability =
  | 'processing'
  | 'stored-locally'
  | 'publishing'
  | 'published'
  | 'replication-pending'
  | 'available-remotely'
  | 'temporarily-unavailable'
  | 'failed';

export const AVAILABILITY_LABEL: Record<MediaAvailability, string> = {
  processing: 'Processing',
  'stored-locally': 'Stored on this device only',
  publishing: 'Publishing to the network',
  published: 'Published (not yet confirmed by another participant)',
  'replication-pending': 'Replication pending',
  'available-remotely': 'Available from the network',
  'temporarily-unavailable': 'Temporarily unavailable',
  failed: 'Failed',
};

/** Pure derivation of the badge from verified facts, so it is testable and cannot over-claim. */
export function deriveAvailability(f: {
  publishing?: boolean;
  failed?: boolean;
  hasLocalCopy: boolean;
  publishedByMe: boolean;
  audit?: TransportAudit | null;
  /** True when the audit was performed by a participant other than the publisher. */
  auditedByOther?: boolean;
  networkReachable?: boolean;
}): MediaAvailability {
  if (f.failed) return 'failed';
  if (f.publishing) return 'publishing';
  const a = f.audit;
  const complete = !!a && a.manifestFound && a.variants.length > 0 && a.variants.every((v) => v.chunksPresent === v.chunksTotal);
  if (complete) return f.auditedByOther || !f.publishedByMe ? 'available-remotely' : 'replication-pending';
  if (f.networkReachable === false) return 'temporarily-unavailable';
  if (a && a.manifestFound) return 'temporarily-unavailable';
  if (f.publishedByMe) return 'published';
  return f.hasLocalCopy ? 'stored-locally' : 'temporarily-unavailable';
}
