import {
  computeTargetDimensions,
  inspectImageMetadata,
  stripJpegMetadataBytes,
  stripPngMetadataBytes,
  verifyCleanImageBytes,
} from './metadataInspector';
import {
  MAX_INPUT_DIMENSION,
  MAX_INPUT_FILE_BYTES,
  MAX_INPUT_PIXELS,
  MIN_VALID_DIMENSION,
  VARIANT_MAX_DIMENSIONS,
  VARIANT_QUALITY,
  type PhotoVariantName,
  type ProcessedPhotoResult,
  type ProcessedVariant,
} from './types';

type WorkerRequest = {
  id: number;
  bytes: ArrayBuffer;
  mimeType: string;
  fileName: string;
};

type WorkerResponse =
  | { id: number; ok: true; result: ProcessedPhotoResult }
  | { id: number; ok: false; error: string };

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function encodeBitmapVariant(
  bitmap: ImageBitmap,
  variant: PhotoVariantName,
  preferWebp: boolean,
): Promise<ProcessedVariant> {
  const { width, height } = computeTargetDimensions(
    bitmap.width,
    bitmap.height,
    VARIANT_MAX_DIMENSIONS[variant],
  );
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas context is unavailable for image processing.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);

  const mime: 'image/webp' | 'image/jpeg' = preferWebp ? 'image/webp' : 'image/jpeg';
  let blob = await canvas.convertToBlob({ type: mime, quality: VARIANT_QUALITY[variant] });
  if (blob.type !== mime && mime === 'image/webp') {
    blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: VARIANT_QUALITY[variant] });
  }
  let bytes: Uint8Array = new Uint8Array(await blob.arrayBuffer());
  const actualMime =
    blob.type === 'image/webp' ? 'image/webp' : blob.type === 'image/png' ? 'image/png' : 'image/jpeg';

  if (actualMime === 'image/jpeg') {
    bytes = new Uint8Array(stripJpegMetadataBytes(bytes));
  } else if (actualMime === 'image/png') {
    bytes = new Uint8Array(stripPngMetadataBytes(bytes));
  }
  const cleanCheck = verifyCleanImageBytes(bytes);
  if (!cleanCheck.clean) {
    throw new Error(`Metadata verification failed (${cleanCheck.violations.join(', ')})`);
  }

  const contentHash = await sha256Hex(bytes);
  return {
    variant,
    mimeType: actualMime,
    width,
    height,
    bytes,
    sizeBytes: bytes.byteLength,
    contentHash,
  };
}

async function processInWorker(req: WorkerRequest): Promise<ProcessedPhotoResult> {
  const started = performance.now();
  const inputBytes = new Uint8Array(req.bytes);
  if (inputBytes.byteLength === 0) {
    throw new Error('This file is empty and cannot be uploaded.');
  }
  if (inputBytes.byteLength > MAX_INPUT_FILE_BYTES) {
    throw new Error(
      `This image is ${(inputBytes.byteLength / (1024 * 1024)).toFixed(1)} MB. Please choose a file under 25 MB.`,
    );
  }

  const inspectionBefore = inspectImageMetadata(inputBytes, req.mimeType, req.fileName);
  if (inspectionBefore.format === 'heic') {
    throw new Error(
      'HEIC/HEIF photos are not supported directly by this browser. Export or convert to JPEG, PNG, or WebP (on iPhone, choose Settings → Camera → Formats → Most Compatible).',
    );
  }
  if (inspectionBefore.format === 'svg' || inspectionBefore.format === 'unknown') {
    throw new Error('Unsupported or invalid image file. Upload a valid JPEG, PNG, or WebP photograph.');
  }

  const inputBlob = new Blob([req.bytes], {
    type:
      inspectionBefore.format === 'png'
        ? 'image/png'
        : inspectionBefore.format === 'webp'
          ? 'image/webp'
          : 'image/jpeg',
  });

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(inputBlob, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Could not decode this image file. It may be corrupted or in an unsupported encoding.');
  }

  try {
    const width = bitmap.width;
    const height = bitmap.height;
    if (width < MIN_VALID_DIMENSION || height < MIN_VALID_DIMENSION) {
      throw new Error(
        `Image dimensions (${width}×${height}) are too small. Photographs must be at least ${MIN_VALID_DIMENSION}×${MIN_VALID_DIMENSION} pixels.`,
      );
    }
    if (width > MAX_INPUT_DIMENSION || height > MAX_INPUT_DIMENSION || width * height > MAX_INPUT_PIXELS) {
      throw new Error(
        `Image dimensions (${width}×${height}) exceed the safe browser limit (${MAX_INPUT_DIMENSION} px per edge / 64 MP).`,
      );
    }

    const preferWebp = true;
    const fullscreen = await encodeBitmapVariant(bitmap, 'fullscreen', preferWebp);
    const gallery = await encodeBitmapVariant(bitmap, 'gallery', preferWebp);
    const card = await encodeBitmapVariant(bitmap, 'card', preferWebp);
    const thumbnail = await encodeBitmapVariant(bitmap, 'thumbnail', preferWebp);

    const inspectionAfter = verifyCleanImageBytes(fullscreen.bytes);
    if (!inspectionAfter.clean) {
      throw new Error(`Processed photograph still contains disallowed metadata: ${inspectionAfter.violations.join(', ')}`);
    }

    return {
      contentHash: fullscreen.contentHash,
      mimeType: fullscreen.mimeType,
      originalSizeBytes: inputBytes.byteLength,
      originalWidth: width,
      originalHeight: height,
      width: fullscreen.width,
      height: fullscreen.height,
      orientationApplied: inspectionBefore.orientation,
      inspectionBefore,
      inspectionAfter,
      variants: { fullscreen, gallery, card, thumbnail },
      processingMs: Math.round(performance.now() - started),
    };
  } finally {
    bitmap.close();
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    const result = await processInWorker(req);
    const transferables = [
      result.variants.fullscreen.bytes.buffer,
      result.variants.gallery.bytes.buffer,
      result.variants.card.bytes.buffer,
      result.variants.thumbnail.bytes.buffer,
    ];
    const response: WorkerResponse = { id: req.id, ok: true, result };
    (self as unknown as { postMessage: (msg: WorkerResponse, transfer: Transferable[]) => void }).postMessage(
      response,
      transferables,
    );
  } catch (err) {
    const response: WorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Image processing failed.',
    };
    self.postMessage(response);
  }
};
