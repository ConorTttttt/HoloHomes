/**
 * Public property photography types, backend extension proposals, and MediaStorage contract.
 *
 * Strictly scoped to PUBLIC listing photographs only. Never store private arrival photos,
 * access codes, ID documents, or dispute evidence through these types or storage adapters.
 */

export const PHOTO_CATEGORIES = [
  'Exterior',
  'Living room',
  'Bedroom',
  'Kitchen',
  'Bathroom',
  'Dining area',
  'Garden',
  'Balcony',
  'Workspace',
  'Amenities',
  'Accessibility',
  'Other',
] as const;

export type PhotoCategory = (typeof PHOTO_CATEGORIES)[number];

export type PhotoVariantName = 'thumbnail' | 'card' | 'gallery' | 'fullscreen';

export const VARIANT_MAX_DIMENSIONS: Record<PhotoVariantName, number> = {
  thumbnail: 480,
  card: 960,
  gallery: 1600,
  fullscreen: 2400,
};

export const VARIANT_QUALITY: Record<PhotoVariantName, number> = {
  thumbnail: 0.78,
  card: 0.82,
  gallery: 0.85,
  fullscreen: 0.88,
};

export const MAX_LISTING_PHOTOS = 10;
export const MAX_INPUT_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB
export const MAX_INPUT_DIMENSION = 12_000;
export const MAX_INPUT_PIXELS = 64_000_000; // 64 MP
export const MIN_VALID_DIMENSION = 32;
export const LOW_RES_WARNING_DIMENSION = 800;
export const MAX_CONCURRENT_PROCESSING = 2;

export type ImageFormat = 'jpeg' | 'png' | 'webp' | 'heic' | 'svg' | 'unknown';

export type ExifOrientation = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type MetadataInspectionReport = {
  format: ImageFormat;
  width: number | null;
  height: number | null;
  orientation: ExifOrientation;
  hasExif: boolean;
  hasGps: boolean;
  hasXmp: boolean;
  hasIptc: boolean;
  hasComments: boolean;
  hasEmbeddedThumbnail: boolean;
  hasDeviceInfo: boolean;
  hasTimestamp: boolean;
  hasPngMetadata: boolean;
  hasWebpMetadata: boolean;
  removedMarkers: string[];
};

export type ProcessedVariant = {
  variant: PhotoVariantName;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  bytes: Uint8Array;
  sizeBytes: number;
  contentHash: string;
};

export type ProcessedPhotoResult = {
  contentHash: string;
  mimeType: 'image/webp' | 'image/jpeg' | 'image/png';
  originalSizeBytes: number;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  orientationApplied: ExifOrientation;
  inspectionBefore: MetadataInspectionReport;
  inspectionAfter: { clean: boolean; violations: string[] };
  variants: Record<PhotoVariantName, ProcessedVariant>;
  processingMs: number;
};

export type StoredMediaMetadata = {
  contentHash: string;
  mimeType: string;
  width: number;
  height: number;
  originalSizeBytes: number;
  optimisedSizeBytes: number;
  thumbnailSizeBytes: number;
  createdAt: number;
  temporary?: boolean;
  variants: Record<PhotoVariantName, { width: number; height: number; sizeBytes: number; mimeType: string }>;
};

export type StoredMediaRecord = {
  storageUrl: string;
  contentHash: string;
  metadata: StoredMediaMetadata;
};

export type MediaStorageCapabilities = {
  backendId: string;
  crossAgentRetrieval: boolean;
  crossDeviceRetrieval: boolean;
  supportsVariants: boolean;
  durableAcrossBrowserClear: boolean;
  description: string;
};

/**
 * Storage abstraction separating React components from IndexedDB / future Holochain CAS /
 * optional external media providers.
 */
export interface MediaStorage {
  readonly capabilities: MediaStorageCapabilities;
  storeProcessedPhoto(
    processed: ProcessedPhotoResult,
    options?: { temporary?: boolean },
  ): Promise<StoredMediaRecord>;
  storeRawFile(file: Blob): Promise<{ storageUrl: string; contentHash: string }>;
  markPublished(contentHashes: readonly string[]): Promise<void>;
  deleteTemporary(contentHashes: readonly string[]): Promise<number>;
  resolveVariantUrl(storageUrl: string, variant?: PhotoVariantName): Promise<string | null>;
  getMetadata(contentHash: string): Promise<StoredMediaMetadata | null>;
  getVariantBytes(contentHash: string, variant?: PhotoVariantName): Promise<Uint8Array | null>;
  hasContentHash(contentHash: string): Promise<boolean>;
}

export type PhotoProcessingStage =
  | 'queued'
  | 'validating'
  | 'stripping-metadata'
  | 'optimising'
  | 'hashing'
  | 'storing'
  | 'done'
  | 'error';

export type PhotoQueueItem = {
  queueId: string;
  fileName: string;
  stage: PhotoProcessingStage;
  progress: number;
  error?: string;
  duplicateOfHash?: string;
  canRetry?: boolean;
};

/**
 * Typed backend interface proposal for Claude when extending the `rentals` zome and
 * introducing decentralised chunked blob storage (`docs/MEDIA_STORAGE_ARCHITECTURE.md`).
 */
export type BackendListingPhotoV2Proposal = {
  listing_hash: string;
  storage_url: string;
  content_hash: string;
  caption: string;
  sort_order: number;
  is_cover: boolean;
  category?: PhotoCategory;
  width?: number;
  height?: number;
  variants?: Partial<Record<PhotoVariantName, string>>;
};

export type BackendMediaBlobManifestProposal = {
  root_hash: string;
  mime_type: string;
  total_bytes: number;
  chunk_size: number;
  chunk_hashes: string[];
  width: number;
  height: number;
};

export type BackendPhotoMutationsProposal = {
  replaceListingPhotos(
    listingHash: string,
    photos: Omit<BackendListingPhotoV2Proposal, 'listing_hash'>[],
  ): Promise<BackendListingPhotoV2Proposal[]>;
  deleteListingPhoto(listingHash: string, contentHash: string): Promise<void>;
  storeMediaBlobManifest(manifest: BackendMediaBlobManifestProposal): Promise<string>;
  storeMediaChunk(bytes: Uint8Array): Promise<string>;
  getMediaChunk(chunkHash: string): Promise<Uint8Array | null>;
};
