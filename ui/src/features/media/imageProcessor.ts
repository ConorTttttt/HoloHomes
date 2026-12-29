import {
  computeTargetDimensions,
  inspectImageMetadata,
  stripJpegMetadataBytes,
  stripPngMetadataBytes,
  verifyCleanImageBytes,
} from './metadataInspector';
import {
  MAX_CONCURRENT_PROCESSING,
  MAX_INPUT_DIMENSION,
  MAX_INPUT_FILE_BYTES,
  MAX_INPUT_PIXELS,
  MIN_VALID_DIMENSION,
  VARIANT_MAX_DIMENSIONS,
  VARIANT_QUALITY,
  type PhotoProcessingStage,
  type PhotoVariantName,
  type ProcessedPhotoResult,
  type ProcessedVariant,
} from './types';

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

let workerSingleton: Worker | null = null;
let workerFailed = false;
let nextRequestId = 1;

type PendingWorkerReq = {
  resolve: (result: ProcessedPhotoResult) => void;
  reject: (err: Error) => void;
};
const pendingWorkerReqs = new Map<number, PendingWorkerReq>();

function getImageWorker(): Worker | null {
  if (workerFailed) return null;
  if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return null;
  if (workerSingleton) return workerSingleton;
  try {
    const w = new Worker(new URL('./imageProcessor.worker.ts', import.meta.url), {
      type: 'module',
    });
    w.onmessage = (event: MessageEvent<{ id: number; ok: true; result: ProcessedPhotoResult } | { id: number; ok: false; error: string }>) => {
      const msg = event.data;
      const pending = pendingWorkerReqs.get(msg.id);
      if (!pending) return;
      pendingWorkerReqs.delete(msg.id);
      if (msg.ok) pending.resolve(msg.result);
      else pending.reject(new Error(msg.error));
    };
    w.onerror = () => {
      workerFailed = true;
      workerSingleton = null;
      for (const [, p] of pendingWorkerReqs) {
        p.reject(new Error('WORKER_UNAVAILABLE'));
      }
      pendingWorkerReqs.clear();
    };
    workerSingleton = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

async function encodeCanvasVariantMainThread(
  source: ImageBitmap | HTMLImageElement,
  srcWidth: number,
  srcHeight: number,
  variant: PhotoVariantName,
): Promise<ProcessedVariant> {
  const { width, height } = computeTargetDimensions(
    srcWidth,
    srcHeight,
    VARIANT_MAX_DIMENSIONS[variant],
  );
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Browser canvas context is unavailable for image processing.');
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, width, height);

  const encodeBlob = (type: 'image/webp' | 'image/jpeg') =>
    new Promise<Blob | null>((resolve) =>
      canvas.toBlob((blob) => resolve(blob), type, VARIANT_QUALITY[variant]),
    );

  let blob = await encodeBlob('image/webp');
  if (!blob || blob.type !== 'image/webp') {
    blob = await encodeBlob('image/jpeg');
  }
  if (!blob) {
    throw new Error('Failed to encode processed photograph.');
  }
  let bytes: Uint8Array = new Uint8Array(await blob.arrayBuffer());
  const actualMime =
    blob.type === 'image/webp' ? 'image/webp' : blob.type === 'image/png' ? 'image/png' : 'image/jpeg';

  if (actualMime === 'image/jpeg') bytes = new Uint8Array(stripJpegMetadataBytes(bytes));
  if (actualMime === 'image/png') bytes = new Uint8Array(stripPngMetadataBytes(bytes));
  const check = verifyCleanImageBytes(bytes);
  if (!check.clean) {
    throw new Error(`Metadata verification failed (${check.violations.join(', ')})`);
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

async function processOnMainThread(
  bytes: Uint8Array,
  mimeType: string,
  fileName: string,
  onProgress?: (stage: PhotoProcessingStage, progress: number) => void,
): Promise<ProcessedPhotoResult> {
  const started = performance.now();
  onProgress?.('validating', 15);

  if (bytes.byteLength === 0) {
    throw new Error('This file is empty and cannot be uploaded.');
  }
  if (bytes.byteLength > MAX_INPUT_FILE_BYTES) {
    throw new Error(
      `This image is ${(bytes.byteLength / (1024 * 1024)).toFixed(1)} MB. Please choose a file under 25 MB.`,
    );
  }

  const inspectionBefore = inspectImageMetadata(bytes, mimeType, fileName);
  if (inspectionBefore.format === 'heic') {
    throw new Error(
      'HEIC/HEIF photos are not supported directly by this browser. Export or convert to JPEG, PNG, or WebP (on iPhone, choose Settings → Camera → Formats → Most Compatible).',
    );
  }
  if (inspectionBefore.format === 'svg' || inspectionBefore.format === 'unknown') {
    throw new Error('Unsupported or invalid image file. Upload a valid JPEG, PNG, or WebP photograph.');
  }

  onProgress?.('stripping-metadata', 35);
  const exactCopy = new Uint8Array(bytes.byteLength);
  exactCopy.set(bytes);
  const inputBlob = new Blob([exactCopy.buffer], {
    type:
      inspectionBefore.format === 'png'
        ? 'image/png'
        : inspectionBefore.format === 'webp'
          ? 'image/webp'
          : 'image/jpeg',
  });

  let bitmap: ImageBitmap | null = null;
  let imgEl: HTMLImageElement | null = null;
  let objectUrl: string | null = null;
  try {
    if (typeof createImageBitmap === 'function') {
      bitmap = await createImageBitmap(inputBlob, { imageOrientation: 'from-image' });
    } else {
      objectUrl = URL.createObjectURL(inputBlob);
      imgEl = await new Promise<HTMLImageElement>((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Could not decode image file.'));
        img.src = objectUrl!;
      });
    }

    const srcWidth = bitmap ? bitmap.width : imgEl!.naturalWidth;
    const srcHeight = bitmap ? bitmap.height : imgEl!.naturalHeight;
    if (srcWidth < MIN_VALID_DIMENSION || srcHeight < MIN_VALID_DIMENSION) {
      throw new Error(
        `Image dimensions (${srcWidth}×${srcHeight}) are too small. Photographs must be at least ${MIN_VALID_DIMENSION}×${MIN_VALID_DIMENSION} pixels.`,
      );
    }
    if (
      srcWidth > MAX_INPUT_DIMENSION ||
      srcHeight > MAX_INPUT_DIMENSION ||
      srcWidth * srcHeight > MAX_INPUT_PIXELS
    ) {
      throw new Error(
        `Image dimensions (${srcWidth}×${srcHeight}) exceed the safe browser limit (${MAX_INPUT_DIMENSION} px per edge / 64 MP).`,
      );
    }

    const source = (bitmap ?? imgEl)!;
    onProgress?.('optimising', 60);
    const fullscreen = await encodeCanvasVariantMainThread(source, srcWidth, srcHeight, 'fullscreen');
    const gallery = await encodeCanvasVariantMainThread(source, srcWidth, srcHeight, 'gallery');
    const card = await encodeCanvasVariantMainThread(source, srcWidth, srcHeight, 'card');
    const thumbnail = await encodeCanvasVariantMainThread(source, srcWidth, srcHeight, 'thumbnail');

    onProgress?.('hashing', 85);
    const inspectionAfter = verifyCleanImageBytes(fullscreen.bytes);
    if (!inspectionAfter.clean) {
      throw new Error(
        `Processed photograph still contains disallowed metadata: ${inspectionAfter.violations.join(', ')}`,
      );
    }

    return {
      contentHash: fullscreen.contentHash,
      mimeType: fullscreen.mimeType,
      originalSizeBytes: bytes.byteLength,
      originalWidth: srcWidth,
      originalHeight: srcHeight,
      width: fullscreen.width,
      height: fullscreen.height,
      orientationApplied: inspectionBefore.orientation,
      inspectionBefore,
      inspectionAfter,
      variants: { fullscreen, gallery, card, thumbnail },
      processingMs: Math.round(performance.now() - started),
    };
  } finally {
    bitmap?.close();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }
}

export async function processPhotoFile(
  file: File,
  onProgress?: (stage: PhotoProcessingStage, progress: number) => void,
): Promise<ProcessedPhotoResult> {
  onProgress?.('validating', 10);
  if (file.size === 0) {
    throw new Error('This file is empty and cannot be uploaded.');
  }
  if (file.size > MAX_INPUT_FILE_BYTES) {
    throw new Error(
      `This image is ${(file.size / (1024 * 1024)).toFixed(1)} MB. Please choose a file under 25 MB.`,
    );
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const preInspect = inspectImageMetadata(bytes, file.type, file.name);
  if (preInspect.format === 'heic') {
    throw new Error(
      'HEIC/HEIF photos are not supported directly by this browser. Export or convert to JPEG, PNG, or WebP (on iPhone, choose Settings → Camera → Formats → Most Compatible).',
    );
  }
  if (preInspect.format === 'svg' || preInspect.format === 'unknown') {
    throw new Error('Unsupported or invalid image file. Upload a valid JPEG, PNG, or WebP photograph.');
  }

  const worker = getImageWorker();
  if (worker) {
    onProgress?.('stripping-metadata', 35);
    try {
      const id = nextRequestId++;
      const copyBuffer = buffer.slice(0);
      const result = await new Promise<ProcessedPhotoResult>((resolve, reject) => {
        pendingWorkerReqs.set(id, { resolve, reject });
        worker.postMessage(
          { id, bytes: copyBuffer, mimeType: file.type, fileName: file.name },
          [copyBuffer],
        );
      });
      onProgress?.('hashing', 88);
      return result;
    } catch (err) {
      if (!(err instanceof Error && err.message === 'WORKER_UNAVAILABLE')) {
        throw err;
      }
    }
  }

  return processOnMainThread(bytes, file.type, file.name, onProgress);
}

/**
 * Processes selected files with bounded concurrency (`MAX_CONCURRENT_PROCESSING = 2`)
 * so large multi-photo uploads keep the UI responsive.
 */
export async function processPhotoQueue<T>(
  files: readonly File[],
  handler: (file: File, index: number) => Promise<T>,
): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(files.length);
  let cursor = 0;

  const runNext = async (): Promise<void> => {
    while (cursor < files.length) {
      const idx = cursor++;
      const file = files[idx]!;
      try {
        const value = await handler(file, idx);
        results[idx] = { status: 'fulfilled', value };
      } catch (reason) {
        results[idx] = { status: 'rejected', reason };
      }
    }
  };

  const workers = Array.from({ length: Math.min(MAX_CONCURRENT_PROCESSING, files.length) }, () =>
    runNext(),
  );
  await Promise.all(workers);
  return results;
}
