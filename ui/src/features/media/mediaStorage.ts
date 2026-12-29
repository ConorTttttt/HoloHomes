import {
  PHOTO_CATEGORIES,
  VARIANT_MAX_DIMENSIONS,
  type MediaStorage,
  type MediaStorageCapabilities,
  type PhotoCategory,
  type PhotoVariantName,
  type ProcessedPhotoResult,
  type StoredMediaMetadata,
  type StoredMediaRecord,
} from './types';

const DB_NAME = 'holohomes-photo-storage';
const DB_VERSION = 2;
const STORE_LEGACY_PHOTOS = 'photos';
const STORE_VARIANTS = 'variants';
const STORE_METADATA = 'metadata';

const LOCAL_CATEGORY_KEY_PREFIX = 'holohomes.photo-categories.v1';

type LegacyStoredPhoto = {
  contentHash: string;
  blob: Blob;
};

type VariantRecord = {
  key: string; // `${contentHash}:${variant}`
  contentHash: string;
  variant: PhotoVariantName;
  mimeType: string;
  width: number;
  height: number;
  blob: Blob;
};

const VARIANT_FALLBACK_ORDER: Record<PhotoVariantName, readonly PhotoVariantName[]> = {
  thumbnail: ['thumbnail', 'card', 'gallery', 'fullscreen'],
  card: ['card', 'gallery', 'fullscreen', 'thumbnail'],
  gallery: ['gallery', 'fullscreen', 'card', 'thumbnail'],
  fullscreen: ['fullscreen', 'gallery', 'card', 'thumbnail'],
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function openMediaDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_LEGACY_PHOTOS)) {
        db.createObjectStore(STORE_LEGACY_PHOTOS, { keyPath: 'contentHash' });
      }
      if (!db.objectStoreNames.contains(STORE_VARIANTS)) {
        db.createObjectStore(STORE_VARIANTS, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_METADATA)) {
        db.createObjectStore(STORE_METADATA, { keyPath: 'contentHash' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
}

function reqResult<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function buildMetadataFromProcessed(
  processed: ProcessedPhotoResult,
  temporary: boolean,
): StoredMediaMetadata {
  return {
    contentHash: processed.contentHash,
    mimeType: processed.mimeType,
    width: processed.width,
    height: processed.height,
    originalSizeBytes: processed.originalSizeBytes,
    optimisedSizeBytes: processed.variants.fullscreen.sizeBytes,
    thumbnailSizeBytes: processed.variants.thumbnail.sizeBytes,
    createdAt: Date.now(),
    temporary,
    variants: {
      thumbnail: {
        width: processed.variants.thumbnail.width,
        height: processed.variants.thumbnail.height,
        sizeBytes: processed.variants.thumbnail.sizeBytes,
        mimeType: processed.variants.thumbnail.mimeType,
      },
      card: {
        width: processed.variants.card.width,
        height: processed.variants.card.height,
        sizeBytes: processed.variants.card.sizeBytes,
        mimeType: processed.variants.card.mimeType,
      },
      gallery: {
        width: processed.variants.gallery.width,
        height: processed.variants.gallery.height,
        sizeBytes: processed.variants.gallery.sizeBytes,
        mimeType: processed.variants.gallery.mimeType,
      },
      fullscreen: {
        width: processed.variants.fullscreen.width,
        height: processed.variants.fullscreen.height,
        sizeBytes: processed.variants.fullscreen.sizeBytes,
        mimeType: processed.variants.fullscreen.mimeType,
      },
    },
  };
}

export class IndexedDbMediaStorage implements MediaStorage {
  readonly capabilities: MediaStorageCapabilities = {
    backendId: 'indexeddb-local-v2',
    crossAgentRetrieval: false,
    crossDeviceRetrieval: false,
    supportsVariants: true,
    durableAcrossBrowserClear: false,
    description:
      'Stored locally in this browser profile (IndexedDB). Optimised variants are cached by SHA-256 hash; the Holochain DHT currently stores only content hashes and references until decentralised blob replication is added.',
  };

  async storeProcessedPhoto(
    processed: ProcessedPhotoResult,
    options?: { temporary?: boolean },
  ): Promise<StoredMediaRecord> {
    const db = await openMediaDatabase();
    try {
      const existingMeta = await reqResult<StoredMediaMetadata | undefined>(
        db.transaction(STORE_METADATA, 'readonly').objectStore(STORE_METADATA).get(processed.contentHash),
      );
      const isTemporary = existingMeta && !existingMeta.temporary ? false : Boolean(options?.temporary);
      const metadata = buildMetadataFromProcessed(processed, isTemporary);

      const tx = db.transaction([STORE_LEGACY_PHOTOS, STORE_VARIANTS, STORE_METADATA], 'readwrite');
      const fullVariant = processed.variants.fullscreen;
      const fullBuf = new Uint8Array(fullVariant.bytes.byteLength);
      fullBuf.set(fullVariant.bytes);
      const masterBlob = new Blob([fullBuf.buffer], { type: fullVariant.mimeType });
      tx.objectStore(STORE_LEGACY_PHOTOS).put({
        contentHash: processed.contentHash,
        blob: masterBlob,
      } satisfies LegacyStoredPhoto);

      const variantStore = tx.objectStore(STORE_VARIANTS);
      for (const variantName of ['thumbnail', 'card', 'gallery', 'fullscreen'] as const) {
        const v = processed.variants[variantName];
        const buf = new Uint8Array(v.bytes.byteLength);
        buf.set(v.bytes);
        variantStore.put({
          key: `${processed.contentHash}:${variantName}`,
          contentHash: processed.contentHash,
          variant: variantName,
          mimeType: v.mimeType,
          width: v.width,
          height: v.height,
          blob: new Blob([buf.buffer], { type: v.mimeType }),
        } satisfies VariantRecord);
      }

      tx.objectStore(STORE_METADATA).put(metadata);
      await txDone(tx);

      return {
        storageUrl: `local://${processed.contentHash}`,
        contentHash: processed.contentHash,
        metadata,
      };
    } finally {
      db.close();
    }
  }

  async storeRawFile(file: Blob): Promise<{ storageUrl: string; contentHash: string }> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentHash = await sha256Hex(bytes);
    const db = await openMediaDatabase();
    try {
      const tx = db.transaction(STORE_LEGACY_PHOTOS, 'readwrite');
      tx.objectStore(STORE_LEGACY_PHOTOS).put({
        contentHash,
        blob: file,
      } satisfies LegacyStoredPhoto);
      await txDone(tx);
    } finally {
      db.close();
    }
    return {
      storageUrl: `local://${contentHash}`,
      contentHash,
    };
  }

  async markPublished(contentHashes: readonly string[]): Promise<void> {
    if (contentHashes.length === 0) return;
    const db = await openMediaDatabase();
    try {
      const tx = db.transaction(STORE_METADATA, 'readwrite');
      const store = tx.objectStore(STORE_METADATA);
      for (const hash of contentHashes) {
        const meta = await reqResult<StoredMediaMetadata | undefined>(store.get(hash));
        if (meta && meta.temporary) {
          store.put({ ...meta, temporary: false });
        }
      }
      await txDone(tx);
    } finally {
      db.close();
    }
  }

  async deleteTemporary(contentHashes: readonly string[]): Promise<number> {
    if (contentHashes.length === 0) return 0;
    const db = await openMediaDatabase();
    let deleted = 0;
    try {
      const tx = db.transaction([STORE_LEGACY_PHOTOS, STORE_VARIANTS, STORE_METADATA], 'readwrite');
      const metaStore = tx.objectStore(STORE_METADATA);
      const photoStore = tx.objectStore(STORE_LEGACY_PHOTOS);
      const variantStore = tx.objectStore(STORE_VARIANTS);

      for (const hash of new Set(contentHashes)) {
        const meta = await reqResult<StoredMediaMetadata | undefined>(metaStore.get(hash));
        if (!meta?.temporary) continue;
        metaStore.delete(hash);
        photoStore.delete(hash);
        for (const variantName of ['thumbnail', 'card', 'gallery', 'fullscreen'] as const) {
          variantStore.delete(`${hash}:${variantName}`);
        }
        deleted += 1;
      }
      await txDone(tx);
      return deleted;
    } finally {
      db.close();
    }
  }

  async resolveVariantUrl(
    storageUrl: string,
    variant: PhotoVariantName = 'card',
  ): Promise<string | null> {
    if (!storageUrl.startsWith('local://')) {
      return storageUrl;
    }
    const contentHash = storageUrl.slice('local://'.length);
    const db = await openMediaDatabase();
    try {
      const tx = db.transaction([STORE_VARIANTS, STORE_LEGACY_PHOTOS], 'readonly');
      const variantStore = tx.objectStore(STORE_VARIANTS);
      for (const candidate of VARIANT_FALLBACK_ORDER[variant]) {
        const rec = await reqResult<VariantRecord | undefined>(
          variantStore.get(`${contentHash}:${candidate}`),
        );
        if (rec?.blob) {
          return URL.createObjectURL(rec.blob);
        }
      }
      const legacy = await reqResult<LegacyStoredPhoto | undefined>(
        tx.objectStore(STORE_LEGACY_PHOTOS).get(contentHash),
      );
      return legacy?.blob ? URL.createObjectURL(legacy.blob) : null;
    } finally {
      db.close();
    }
  }

  async getMetadata(contentHash: string): Promise<StoredMediaMetadata | null> {
    const db = await openMediaDatabase();
    try {
      const tx = db.transaction(STORE_METADATA, 'readonly');
      const meta = await reqResult<StoredMediaMetadata | undefined>(
        tx.objectStore(STORE_METADATA).get(contentHash),
      );
      return meta ?? null;
    } finally {
      db.close();
    }
  }

  async getVariantBytes(
    contentHash: string,
    variant: PhotoVariantName = 'fullscreen',
  ): Promise<Uint8Array | null> {
    const db = await openMediaDatabase();
    try {
      const tx = db.transaction([STORE_VARIANTS, STORE_LEGACY_PHOTOS], 'readonly');
      const variantStore = tx.objectStore(STORE_VARIANTS);
      for (const candidate of VARIANT_FALLBACK_ORDER[variant]) {
        const rec = await reqResult<VariantRecord | undefined>(
          variantStore.get(`${contentHash}:${candidate}`),
        );
        if (rec?.blob) {
          return new Uint8Array(await rec.blob.arrayBuffer());
        }
      }
      const legacy = await reqResult<LegacyStoredPhoto | undefined>(
        tx.objectStore(STORE_LEGACY_PHOTOS).get(contentHash),
      );
      return legacy?.blob ? new Uint8Array(await legacy.blob.arrayBuffer()) : null;
    } finally {
      db.close();
    }
  }

  async hasContentHash(contentHash: string): Promise<boolean> {
    const db = await openMediaDatabase();
    try {
      const tx = db.transaction([STORE_METADATA, STORE_LEGACY_PHOTOS], 'readonly');
      const meta = await reqResult<StoredMediaMetadata | undefined>(
        tx.objectStore(STORE_METADATA).get(contentHash),
      );
      if (meta) return true;
      const legacy = await reqResult<LegacyStoredPhoto | undefined>(
        tx.objectStore(STORE_LEGACY_PHOTOS).get(contentHash),
      );
      return Boolean(legacy);
    } finally {
      db.close();
    }
  }
}

/**
 * In-memory MediaStorage implementation for unit tests & non-IndexedDB environments.
 */
export class MemoryMediaStorage implements MediaStorage {
  readonly capabilities: MediaStorageCapabilities = {
    backendId: 'memory-test-storage',
    crossAgentRetrieval: false,
    crossDeviceRetrieval: false,
    supportsVariants: true,
    durableAcrossBrowserClear: false,
    description: 'In-memory media storage for deterministic automated tests.',
  };

  private readonly metadataMap = new Map<string, StoredMediaMetadata>();
  private readonly variantMap = new Map<string, Uint8Array>();

  async storeProcessedPhoto(
    processed: ProcessedPhotoResult,
    options?: { temporary?: boolean },
  ): Promise<StoredMediaRecord> {
    const existing = this.metadataMap.get(processed.contentHash);
    const temporary = existing && !existing.temporary ? false : Boolean(options?.temporary);
    const metadata = buildMetadataFromProcessed(processed, temporary);
    this.metadataMap.set(processed.contentHash, metadata);
    for (const variantName of ['thumbnail', 'card', 'gallery', 'fullscreen'] as const) {
      this.variantMap.set(
        `${processed.contentHash}:${variantName}`,
        new Uint8Array(processed.variants[variantName].bytes),
      );
    }
    return {
      storageUrl: `local://${processed.contentHash}`,
      contentHash: processed.contentHash,
      metadata,
    };
  }

  async storeRawFile(file: Blob): Promise<{ storageUrl: string; contentHash: string }> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const contentHash = await sha256Hex(bytes);
    const now = Date.now();
    this.metadataMap.set(contentHash, {
      contentHash,
      mimeType: file.type || 'image/jpeg',
      width: 0,
      height: 0,
      originalSizeBytes: bytes.byteLength,
      optimisedSizeBytes: bytes.byteLength,
      thumbnailSizeBytes: bytes.byteLength,
      createdAt: now,
      temporary: false,
      variants: {
        thumbnail: { width: VARIANT_MAX_DIMENSIONS.thumbnail, height: 0, sizeBytes: bytes.byteLength, mimeType: file.type || 'image/jpeg' },
        card: { width: VARIANT_MAX_DIMENSIONS.card, height: 0, sizeBytes: bytes.byteLength, mimeType: file.type || 'image/jpeg' },
        gallery: { width: VARIANT_MAX_DIMENSIONS.gallery, height: 0, sizeBytes: bytes.byteLength, mimeType: file.type || 'image/jpeg' },
        fullscreen: { width: VARIANT_MAX_DIMENSIONS.fullscreen, height: 0, sizeBytes: bytes.byteLength, mimeType: file.type || 'image/jpeg' },
      },
    });
    this.variantMap.set(`${contentHash}:fullscreen`, bytes);
    return { storageUrl: `local://${contentHash}`, contentHash };
  }

  async markPublished(contentHashes: readonly string[]): Promise<void> {
    for (const hash of contentHashes) {
      const meta = this.metadataMap.get(hash);
      if (meta?.temporary) {
        this.metadataMap.set(hash, { ...meta, temporary: false });
      }
    }
  }

  async deleteTemporary(contentHashes: readonly string[]): Promise<number> {
    let deleted = 0;
    for (const hash of new Set(contentHashes)) {
      const meta = this.metadataMap.get(hash);
      if (!meta?.temporary) continue;
      this.metadataMap.delete(hash);
      for (const variantName of ['thumbnail', 'card', 'gallery', 'fullscreen'] as const) {
        this.variantMap.delete(`${hash}:${variantName}`);
      }
      deleted += 1;
    }
    return deleted;
  }

  async resolveVariantUrl(
    storageUrl: string,
    variant: PhotoVariantName = 'card',
  ): Promise<string | null> {
    if (!storageUrl.startsWith('local://')) return storageUrl;
    const hash = storageUrl.slice('local://'.length);
    for (const candidate of VARIANT_FALLBACK_ORDER[variant]) {
      const bytes = this.variantMap.get(`${hash}:${candidate}`);
      if (bytes) {
        return `memory://${hash}?variant=${candidate}`;
      }
    }
    return null;
  }

  async getMetadata(contentHash: string): Promise<StoredMediaMetadata | null> {
    return this.metadataMap.get(contentHash) ?? null;
  }

  async getVariantBytes(
    contentHash: string,
    variant: PhotoVariantName = 'fullscreen',
  ): Promise<Uint8Array | null> {
    for (const candidate of VARIANT_FALLBACK_ORDER[variant]) {
      const bytes = this.variantMap.get(`${contentHash}:${candidate}`);
      if (bytes) return bytes;
    }
    return null;
  }

  async hasContentHash(contentHash: string): Promise<boolean> {
    return this.metadataMap.has(contentHash);
  }
}

export const defaultMediaStorage: MediaStorage = new IndexedDbMediaStorage();

/**
 * Local-only room category preferences for Holochain live mode (where the current `ListingPhoto`
 * DHT entry schema does not include `category`). Only stores opaque `contentHash → PhotoCategory`.
 */
export function loadLocalPhotoCategoryMap(agent: string): Record<string, PhotoCategory> {
  if (typeof localStorage === 'undefined' || !agent) return {};
  try {
    const raw = localStorage.getItem(`${LOCAL_CATEGORY_KEY_PREFIX}:${agent}`);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    const validSet = new Set<string>(PHOTO_CATEGORIES);
    const out: Record<string, PhotoCategory> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (validSet.has(v)) out[k] = v as PhotoCategory;
    }
    return out;
  } catch {
    return {};
  }
}

export function saveLocalPhotoCategories(
  agent: string,
  entries: Record<string, PhotoCategory | undefined>,
): void {
  if (typeof localStorage === 'undefined' || !agent) return;
  try {
    const current = loadLocalPhotoCategoryMap(agent);
    let changed = false;
    for (const [hash, cat] of Object.entries(entries)) {
      if (cat && current[hash] !== cat) {
        current[hash] = cat;
        changed = true;
      }
    }
    if (changed) {
      localStorage.setItem(`${LOCAL_CATEGORY_KEY_PREFIX}:${agent}`, JSON.stringify(current));
    }
  } catch {
    // ignore storage quota errors
  }
}
