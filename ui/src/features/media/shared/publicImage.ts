/**
 * `public-image/v1`: the versioned public photograph contract shared with the `media` DNA
 * (dnas/media/zomes/integrity/media_integrity). A photograph is a set of independently encoded
 * variants; each variant is verified on its own, and the asset identity is derived from the
 * variants' digests, never from a caller-supplied label. Provider availability is not part of it.
 *
 * Public, sanitised listing photographs only. Never private arrival details, messages or evidence.
 */
import type { PhotoVariantName, ProcessedPhotoResult } from '../types';

export const MANIFEST_VERSION = 1;
export const MEDIA_KIND_PUBLIC_IMAGE = 'public-image';
/** Fixed chunk size; must equal CHUNK_SIZE in the Rust integrity zome. */
export const CHUNK_SIZE = 192 * 1024;
export const MAX_VARIANT_BYTES = 2 * 1024 * 1024;
export const VARIANT_ORDER: readonly PhotoVariantName[] = ['thumbnail', 'card', 'gallery', 'fullscreen'];
export const MEDIA_REF_PREFIX = 'hhmedia://v1/';

export type MediaVariantRecord = {
  name: PhotoVariantName;
  mime_type: string;
  width: number;
  height: number;
  byte_length: number;
  sha256: string;
  chunks: string[];
};

export type MediaManifest = {
  version: number;
  kind: string;
  asset_id: string;
  variants: MediaVariantRecord[];
};

export class MediaIntegrityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaIntegrityError';
  }
}

const HEX64 = /^[0-9a-f]{64}$/;
export const isSha256Hex = (s: unknown): s is string => typeof s === 'string' && HEX64.test(s);

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function splitChunks(bytes: Uint8Array, chunkSize = CHUNK_SIZE): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = 0; i < bytes.byteLength; i += chunkSize) out.push(bytes.subarray(i, i + chunkSize));
  return out;
}

/** SHA-256 over the canonical variant list (identical to `compute_asset_id` in the zome). */
export async function computeAssetId(
  variants: ReadonlyArray<Pick<MediaVariantRecord, 'name' | 'sha256' | 'byte_length'>>,
): Promise<string> {
  let text = 'hh-media/public-image/v1\n';
  for (const name of VARIANT_ORDER) {
    const v = variants.find((x) => x.name === name);
    if (v) text += `${v.name}:${v.sha256}:${v.byte_length}\n`;
  }
  return sha256Hex(new TextEncoder().encode(text));
}

/** Builds the manifest for a processed photograph, hashing every variant and chunk. */
export async function buildManifest(
  processed: Pick<ProcessedPhotoResult, 'variants'>,
): Promise<{ manifest: MediaManifest; chunks: Map<string, Uint8Array> }> {
  const chunks = new Map<string, Uint8Array>();
  const variants: MediaVariantRecord[] = [];
  for (const name of VARIANT_ORDER) {
    const v = processed.variants[name];
    if (!v) continue;
    if (v.bytes.byteLength === 0 || v.bytes.byteLength > MAX_VARIANT_BYTES) {
      throw new MediaIntegrityError(`The ${name} variant is ${v.bytes.byteLength} bytes; the limit is ${MAX_VARIANT_BYTES}.`);
    }
    const chunkHashes: string[] = [];
    for (const part of splitChunks(v.bytes)) {
      const h = await sha256Hex(part);
      chunks.set(h, part);
      chunkHashes.push(h);
    }
    variants.push({
      name,
      mime_type: v.mimeType,
      width: v.width,
      height: v.height,
      byte_length: v.bytes.byteLength,
      sha256: await sha256Hex(v.bytes),
      chunks: chunkHashes,
    });
  }
  const manifest: MediaManifest = {
    version: MANIFEST_VERSION,
    kind: MEDIA_KIND_PUBLIC_IMAGE,
    asset_id: await computeAssetId(variants),
    variants,
  };
  return { manifest, chunks };
}

/** Structural and identity checks on a manifest received from any provider. Throws on failure. */
export async function verifyManifest(m: MediaManifest, expectedAssetId?: string): Promise<void> {
  if (m.version !== MANIFEST_VERSION) throw new MediaIntegrityError(`Unsupported manifest version ${m.version}`);
  if (m.kind !== MEDIA_KIND_PUBLIC_IMAGE) throw new MediaIntegrityError('Not a public-image manifest');
  if (!m.variants.length || m.variants.length > VARIANT_ORDER.length) throw new MediaIntegrityError('Bad variant count');
  const seen = new Set<string>();
  for (const v of m.variants) {
    if (!VARIANT_ORDER.includes(v.name) || seen.has(v.name)) throw new MediaIntegrityError(`Bad variant ${v.name}`);
    seen.add(v.name);
    if (!isSha256Hex(v.sha256) || v.chunks.some((c) => !isSha256Hex(c))) throw new MediaIntegrityError('Bad digest');
    if (v.byte_length <= 0 || v.byte_length > MAX_VARIANT_BYTES) throw new MediaIntegrityError('Bad length');
    if (v.chunks.length !== Math.ceil(v.byte_length / CHUNK_SIZE)) throw new MediaIntegrityError('Bad chunk count');
  }
  const id = await computeAssetId(m.variants);
  if (id !== m.asset_id) throw new MediaIntegrityError('The asset id does not match the variants');
  if (expectedAssetId && id !== expectedAssetId) throw new MediaIntegrityError('The manifest is for a different asset');
}

/** Reassembles one variant, verifying every chunk and the whole-variant digest. Throws on mismatch. */
export async function assembleVariant(
  v: MediaVariantRecord,
  getChunk: (sha256: string) => Promise<Uint8Array | null>,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  const out = new Uint8Array(v.byte_length);
  let offset = 0;
  for (const h of v.chunks) {
    signal?.throwIfAborted();
    const part = await getChunk(h);
    if (!part) return null;
    if ((await sha256Hex(part)) !== h) throw new MediaIntegrityError(`Chunk ${h.slice(0, 12)} failed verification`);
    if (offset + part.byteLength > out.byteLength) throw new MediaIntegrityError('The chunks exceed the variant length');
    out.set(part, offset);
    offset += part.byteLength;
  }
  if (offset !== v.byte_length) throw new MediaIntegrityError('The chunks do not add up to the variant length');
  if ((await sha256Hex(out)) !== v.sha256) throw new MediaIntegrityError('The variant failed verification');
  return out;
}

export const makeMediaRef = (assetId: string) => `${MEDIA_REF_PREFIX}${assetId}`;
export function parseMediaRef(ref: string): string | null {
  if (!ref.startsWith(MEDIA_REF_PREFIX)) return null;
  const id = ref.slice(MEDIA_REF_PREFIX.length);
  return isSha256Hex(id) ? id : null;
}
export const isLocalRef = (ref: string) => ref.startsWith('local://');
