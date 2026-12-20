import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Eye,
  GripVertical,
  ImagePlus,
  Info,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react';
import type { HoloHomesAdapter, ListingPhoto } from '../../adapters/HoloHomesAdapter';
import { PhotoImg } from '../../components/PhotoImg';
import { FullscreenGalleryModal } from './FullscreenGalleryModal';
import { AVAILABILITY_LABEL, type MediaAvailability } from './shared/mediaTransport';
import { evaluatePhotoGuidance } from './photoGuidance';
import { sanitizeDefaultCaption } from './metadataInspector';
import {
  MAX_LISTING_PHOTOS,
  PHOTO_CATEGORIES,
  type PhotoCategory,
  type PhotoQueueItem,
} from './types';

export type DraftListingPhoto = {
  id: string;
  storageUrl: string;
  contentHash: string;
  caption: string;
  category?: PhotoCategory;
  width?: number;
  height?: number;
  originalSizeBytes?: number;
  optimisedSizeBytes?: number;
  isCover: boolean;
  isExisting?: boolean;
  privacyStripped?: boolean;
};

type SamplePhoto = {
  url: string;
  caption: string;
  category?: PhotoCategory;
};

type HostPhotoManagerProps = {
  adapter: HoloHomesAdapter;
  photos: DraftListingPhoto[];
  onChange: (next: DraftListingPhoto[]) => void;
  onTempUploaded?: (contentHash: string) => void;
  isMockMode: boolean;
  samplePhotos: readonly SamplePhoto[];
  listingTitle: string;
  onToast: (message: string, isError?: boolean) => void;
  showDevDetails?: boolean;
};

export function HostPhotoManager({
  adapter,
  photos,
  onChange,
  onTempUploaded,
  isMockMode,
  samplePhotos,
  listingTitle,
  onToast,
  showDevDetails = false,
}: HostPhotoManagerProps) {
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [dragPhotoId, setDragPhotoId] = useState<string | null>(null);
  const [queue, setQueue] = useState<PhotoQueueItem[]>([]);
  const failedFilesRef = useRef<Map<string, File>>(new Map());
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [replaceTargetId, setReplaceTargetId] = useState<string | null>(null);
  const [overflowNotice, setOverflowNotice] = useState<string | null>(null);
  const [duplicateNotice, setDuplicateNotice] = useState<string | null>(null);
  const [previewIdx, setPreviewIdx] = useState<number | null>(null);

  const capabilities = adapter.getMediaStorageCapabilities?.();
  const supportsReplace = typeof adapter.replaceListingPhotos === 'function';
  const guidanceItems = evaluatePhotoGuidance(
    photos.map((p) => ({
      is_cover: p.isCover,
      category: p.category,
      width: p.width,
      height: p.height,
    })),
  );

  const updateQueueItem = (queueId: string, patch: Partial<PhotoQueueItem>) => {
    setQueue((prev) => prev.map((item) => (item.queueId === queueId ? { ...item, ...patch } : item)));
  };

  const processSingleFile = async (
    file: File,
    queueId: string,
    targetReplaceId?: string,
  ): Promise<DraftListingPhoto | null> => {
    updateQueueItem(queueId, { stage: 'validating', progress: 12, error: undefined, canRetry: false });
    const { processPhotoFile } = await import('./imageProcessor');

    const processed = await processPhotoFile(file, (stage, progress) => {
      updateQueueItem(queueId, { stage, progress });
    });

    updateQueueItem(queueId, { stage: 'storing', progress: 92 });
    const stored = adapter.storeProcessedPhoto
      ? await adapter.storeProcessedPhoto(processed, { temporary: true })
      : await adapter.storePhoto(file);

    onTempUploaded?.(stored.contentHash);

    const isDuplicate = photos.some(
      (p) => p.contentHash === stored.contentHash && p.id !== targetReplaceId,
    );
    if (isDuplicate) {
      updateQueueItem(queueId, {
        stage: 'done',
        progress: 100,
        duplicateOfHash: stored.contentHash,
      });
      setDuplicateNotice(
        `"${file.name}" matches an image already in your gallery (content hash ${stored.contentHash.slice(0, 10)}…).`,
      );
      return null;
    }

    updateQueueItem(queueId, { stage: 'done', progress: 100 });
    failedFilesRef.current.delete(queueId);

    return {
      id: `${stored.contentHash}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      storageUrl: stored.storageUrl,
      contentHash: stored.contentHash,
      // Explicitly never populate public caption from original filename
      caption: sanitizeDefaultCaption(),
      width: processed.width,
      height: processed.height,
      originalSizeBytes: processed.originalSizeBytes,
      optimisedSizeBytes: processed.variants.fullscreen.sizeBytes,
      isCover: false,
      isExisting: false,
      privacyStripped: true,
    };
  };

  const handleFilesSelected = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    setOverflowNotice(null);
    setDuplicateNotice(null);

    const remainingSlots = Math.max(0, MAX_LISTING_PHOTOS - photos.length);
    const allFiles = Array.from(fileList);
    if (remainingSlots === 0) {
      setOverflowNotice(
        `This listing already has the maximum of ${MAX_LISTING_PHOTOS} photographs. Remove or replace an existing image before adding more.`,
      );
      return;
    }

    const acceptedFiles = allFiles.slice(0, remainingSlots);
    const skippedCount = allFiles.length - acceptedFiles.length;
    if (skippedCount > 0) {
      setOverflowNotice(
        `Listings are limited to ${MAX_LISTING_PHOTOS} photographs. Added ${acceptedFiles.length} image(s); ${skippedCount} extra file(s) were not added.`,
      );
    }

    const newQueueItems: PhotoQueueItem[] = acceptedFiles.map((file, idx) => {
      const queueId = `q-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`;
      failedFilesRef.current.set(queueId, file);
      return {
        queueId,
        fileName: file.name,
        stage: 'queued',
        progress: 0,
      };
    });
    setQueue((prev) => [...newQueueItems, ...prev].slice(0, 12));

    const { processPhotoQueue } = await import('./imageProcessor');
    const addedDrafts: DraftListingPhoto[] = [];

    const settled = await processPhotoQueue(acceptedFiles, async (file, index) => {
      const qId = newQueueItems[index]!.queueId;
      try {
        const draft = await processSingleFile(file, qId);
        if (draft) addedDrafts.push(draft);
        return draft;
      } catch (err) {
        const msg = err instanceof Error ? err.message : `Could not process ${file.name}.`;
        updateQueueItem(qId, { stage: 'error', progress: 0, error: msg, canRetry: true });
        throw err;
      }
    });

    if (addedDrafts.length > 0) {
      const merged = [...photos];
      for (const draft of addedDrafts) {
        if (!merged.some((p) => p.contentHash === draft.contentHash)) {
          draft.isCover = merged.length === 0;
          merged.push(draft);
        }
      }
      onChange(merged);
      onToast(`Optimised and added ${addedDrafts.length} ${addedDrafts.length === 1 ? 'photo' : 'photos'}.`);
    }

    const failures = settled.filter((r) => r.status === 'rejected').length;
    if (failures > 0 && addedDrafts.length === 0) {
      onToast(`${failures} image(s) could not be processed. Review details below.`, true);
    }
  };

  const handleRetryQueueItem = async (item: PhotoQueueItem) => {
    const file = failedFilesRef.current.get(item.queueId);
    if (!file) return;
    if (photos.length >= MAX_LISTING_PHOTOS) {
      setOverflowNotice(`Remove a photo before retrying (${MAX_LISTING_PHOTOS} max).`);
      return;
    }
    try {
      const draft = await processSingleFile(file, item.queueId);
      if (draft) {
        const next = [...photos, { ...draft, isCover: photos.length === 0 }];
        onChange(next);
        onToast('Photo processed and added.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Retry failed.';
      updateQueueItem(item.queueId, { stage: 'error', progress: 0, error: msg, canRetry: true });
    }
  };

  const handleReplacePhotoSelected = async (fileList: FileList | null) => {
    const file = fileList?.[0];
    const targetId = replaceTargetId;
    setReplaceTargetId(null);
    if (!file || !targetId) return;

    const queueId = `rep-${Date.now()}`;
    failedFilesRef.current.set(queueId, file);
    setQueue((prev) =>
      [
        { queueId, fileName: file.name, stage: 'queued' as const, progress: 0 },
        ...prev,
      ].slice(0, 12),
    );

    try {
      const replacement = await processSingleFile(file, queueId, targetId);
      if (!replacement) return;
      onChange(
        photos.map((p) =>
          p.id === targetId
            ? {
                ...replacement,
                caption: p.caption,
                category: p.category,
                isCover: p.isCover,
              }
            : p,
        ),
      );
      onToast('Replaced photograph cleanly.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not replace photo.';
      updateQueueItem(queueId, { stage: 'error', progress: 0, error: msg, canRetry: true });
      onToast(msg, true);
    }
  };

  const movePhoto = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= photos.length) return;
    const copy = [...photos];
    const [moved] = copy.splice(index, 1);
    copy.splice(target, 0, moved!);
    onChange(copy);
  };

  const handleDropOnPhoto = (targetId: string) => {
    if (!dragPhotoId || dragPhotoId === targetId) return;
    const fromIdx = photos.findIndex((p) => p.id === dragPhotoId);
    const toIdx = photos.findIndex((p) => p.id === targetId);
    setDragPhotoId(null);
    if (fromIdx < 0 || toIdx < 0) return;
    const copy = [...photos];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved!);
    onChange(copy);
  };

  const handleRemovePhoto = (id: string) => {
    const next = photos.filter((p) => p.id !== id);
    if (next.length > 0 && !next.some((p) => p.isCover)) {
      next[0] = { ...next[0]!, isCover: true };
    }
    onChange(next);
  };

  const handleSetCover = (id: string) => {
    onChange(photos.map((p) => ({ ...p, isCover: p.id === id })));
  };

  const handleAddSamplePhoto = (sample: SamplePhoto) => {
    if (photos.length >= MAX_LISTING_PHOTOS) {
      setOverflowNotice(`Listings are limited to ${MAX_LISTING_PHOTOS} photographs.`);
      return;
    }
    const nextHash = `stock_${sample.url.slice(-20)}`;
    if (photos.some((p) => p.storageUrl === sample.url)) {
      setDuplicateNotice(`Sample photo "${sample.caption}" is already in the gallery.`);
      return;
    }
    onChange([
      ...photos,
      {
        id: `sample-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        storageUrl: sample.url,
        contentHash: nextHash,
        caption: sample.caption,
        category: sample.category,
        isCover: photos.length === 0,
        isExisting: false,
      },
    ]);
  };

  const previewListingPhotos: ListingPhoto[] = photos.map((p, idx) => ({
    listing_hash: 'preview',
    storage_url: p.storageUrl,
    content_hash: p.contentHash,
    caption: p.caption,
    sort_order: idx,
    is_cover: p.isCover,
    category: p.category,
    width: p.width,
    height: p.height,
  }));

  return (
    <div className="space-y-4" data-testid="host-photo-manager">
      {/* Privacy Protection Notice */}
      <div
        data-testid="media-privacy-notice"
        className="flex items-start gap-2.5 rounded-xl border border-[#1F6E4A]/30 bg-[#F3FAF6] px-3.5 py-2.5 text-xs text-[#1F4E37]"
      >
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
        <div className="space-y-0.5 leading-relaxed">
          <div className="font-semibold text-[#18422E]">
            Automatic local metadata privacy protection
          </div>
          <p>
            GPS coordinates, EXIF location tags, camera serials, timestamps, embedded thumbnails,
            XMP, and IPTC metadata are stripped locally in your browser before storage. File names
            never become public captions. Visible details inside photos (house numbers, street signs,
            documents, key safes) can still identify a property—avoid capturing them in public photos.
          </p>
        </div>
      </div>

      {/* Honest storage scope: browser-only, or shared without a retention guarantee */}
      {capabilities && (
        <div
          data-testid="media-storage-scope-notice"
          className="flex items-start gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2 text-[11px] text-[#6B625C]"
        >
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
          <span>{capabilities.description}</span>
        </div>
      )}

      {!supportsReplace && photos.some((p) => p.isExisting) && (
        <div
          data-testid="live-immutable-photo-notice"
          className="flex items-start gap-2 rounded-xl border border-[#F59E0B]/40 bg-[#FFFBEB] px-3.5 py-2 text-[11px] text-[#92400E]"
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B45309]" aria-hidden="true" />
          <span>
            Previously published photographs on this Holochain conductor cannot be removed or
            reordered until the backend photo replacement mutation is added. You can still upload
            additional photographs (up to {MAX_LISTING_PHOTOS}) and set local room categories.
          </span>
        </div>
      )}

      {supportsReplace && photos.some((p) => p.storageUrl.startsWith('hhmedia://')) && (
        <p
          data-testid="gallery-removal-notice"
          className="rounded-xl border border-[#E8E2D9] bg-[#FAF7F2] px-3.5 py-2 text-[11px] leading-snug text-[#6B625C]"
        >
          Removing or replacing a shared photo takes it out of this listing for everyone. It does not delete
          copies already shared on the network: anyone who holds the photo can still have it.
        </p>
      )}

      {/* Drag-and-drop Uploader */}
      <div
        data-testid="photo-dropzone"
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingFiles(true);
        }}
        onDragLeave={() => setIsDraggingFiles(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingFiles(false);
          void handleFilesSelected(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center justify-center rounded-2xl border-2 border-dashed p-6 text-center transition-colors ${
          isDraggingFiles
            ? 'border-[#B86B21] bg-[#F4EDE4]'
            : 'border-[#E8E2D9] bg-[#FAF9F6]'
        }`}
      >
        <ImagePlus className="h-7 w-7 text-[#6B625C]" aria-hidden="true" />
        <p className="mt-2 text-sm font-semibold text-[#231D1A]">
          Drop up to {MAX_LISTING_PHOTOS} photos here ({photos.length}/{MAX_LISTING_PHOTOS})
        </p>
        <p className="mt-0.5 text-xs text-[#6B625C]">
          Supports JPEG, PNG, and WebP (max 25 MB each). Automatically resized up to 2400 px for crisp
          gallery and fast card thumbnails.
        </p>
        <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513]">
          <span>Choose files</span>
          <input
            type="file"
            data-testid="photo-file-input"
            accept="image/jpeg,image/png,image/webp,.heic,.heif"
            multiple
            onChange={(e) => {
              void handleFilesSelected(e.target.files);
              e.target.value = '';
            }}
            className="sr-only"
          />
        </label>
      </div>

      {/* Hidden input for individual Replace action */}
      <input
        ref={replaceInputRef}
        type="file"
        data-testid="photo-replace-input"
        accept="image/jpeg,image/png,image/webp,.heic,.heif"
        onChange={(e) => {
          void handleReplacePhotoSelected(e.target.files);
          e.target.value = '';
        }}
        className="sr-only"
      />

      {/* Explicit Overflow / Duplicate Notices */}
      {overflowNotice && (
        <div
          role="alert"
          data-testid="photo-limit-warning"
          className="flex items-start gap-2 rounded-xl border border-[#F59E0B]/50 bg-[#FFFBEB] px-3.5 py-2.5 text-xs text-[#92400E]"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#B45309]" aria-hidden="true" />
          <span>{overflowNotice}</span>
        </div>
      )}

      {duplicateNotice && (
        <div
          role="status"
          data-testid="duplicate-photo-notice"
          className="flex items-start gap-2 rounded-xl border border-[#C7D2FE] bg-[#EEF2FF] px-3.5 py-2.5 text-xs text-[#3730A3]"
        >
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{duplicateNotice}</span>
        </div>
      )}

      {/* Per-image Processing Queue */}
      {queue.length > 0 && (
        <div data-testid="photo-processing-queue" className="space-y-1.5 rounded-xl border border-[#E8E2D9] bg-white p-3">
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#6B625C]">
            <span>Image processing status</span>
            <button
              type="button"
              onClick={() => setQueue([])}
              className="text-[#B86B21] hover:underline cursor-pointer"
            >
              Clear list
            </button>
          </div>
          {queue.map((item) => (
            <div
              key={item.queueId}
              data-testid={`queue-item-${item.stage}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#FAF9F6] px-2.5 py-1.5 text-xs"
            >
              <div className="flex items-center gap-2 min-w-0">
                {item.stage === 'done' ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                ) : item.stage === 'error' ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#C83E37]" aria-hidden="true" />
                ) : (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#B86B21]" aria-hidden="true" />
                )}
                <span className="truncate font-medium text-[#231D1A]">{item.fileName}</span>
                {item.error && <span className="text-[#C83E37]">{item.error}</span>}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {item.stage !== 'done' && item.stage !== 'error' && (
                  <span className="text-[11px] text-[#6B625C] tabular-nums">{item.progress}%</span>
                )}
                {item.stage === 'error' && item.canRetry && (
                  <button
                    type="button"
                    data-testid="retry-failed-photo-btn"
                    onClick={() => void handleRetryQueueItem(item)}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>Retry</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Optional Photography Guidance (never blocks publishing) */}
      <div
        data-testid="photo-quality-guidance"
        className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-2"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#231D1A]">
            <Sparkles className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            <span>Optional photography tips</span>
          </div>
          {photos.length > 0 && (
            <button
              type="button"
              data-testid="host-preview-gallery-btn"
              onClick={() => setPreviewIdx(0)}
              className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
            >
              <Eye className="h-3 w-3" aria-hidden="true" />
              <span>Fullscreen preview</span>
            </button>
          )}
        </div>
        <ul className="space-y-1 text-[11px] text-[#6B625C]">
          {guidanceItems.map((item) => (
            <li key={item.id} className="flex items-start gap-1.5">
              <span
                className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                  item.severity === 'privacy' ? 'bg-[#1F6E4A]' : 'bg-[#B86B21]'
                }`}
                aria-hidden="true"
              />
              <span>{item.message}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Managed Photo Cards with Reorder, Cover, Category, Caption, Replace, Remove */}
      {photos.length > 0 && (
        <div data-testid="host-photo-list" className="space-y-2.5">
          {photos.map((photo, index) => {
            const canEditOrRemove = supportsReplace || !photo.isExisting;
            return (
              <div
                key={photo.id}
                data-testid={`managed-photo-${index}`}
                draggable={canEditOrRemove}
                onDragStart={() => setDragPhotoId(photo.id)}
                onDragOver={(e) => {
                  if (dragPhotoId && canEditOrRemove) e.preventDefault();
                }}
                onDrop={() => {
                  if (canEditOrRemove) handleDropOnPhoto(photo.id);
                }}
                className={`flex flex-col gap-2.5 rounded-xl border p-3 sm:flex-row sm:items-center ${
                  photo.isCover
                    ? 'border-[#B86B21]/60 bg-[#FFFDF9]'
                    : 'border-[#E8E2D9] bg-white'
                }`}
              >
                <div className="flex items-center gap-2 shrink-0">
                  {canEditOrRemove && (
                    <span
                      title="Drag to reorder"
                      className="hidden sm:inline-flex text-[#9B9189] cursor-grab"
                      aria-hidden="true"
                    >
                      <GripVertical className="h-4 w-4" />
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setPreviewIdx(index)}
                    aria-label={`Preview photo ${index + 1} fullscreen`}
                    className="relative h-16 w-24 shrink-0 overflow-hidden rounded-lg bg-[#EFECE5] cursor-pointer"
                  >
                    <PhotoImg
                      storageUrl={photo.storageUrl}
                      alt={photo.caption || `Property photo ${index + 1}`}
                      variant="thumbnail"
                      adapter={adapter}
                      className="h-full w-full object-cover"
                    />
                    {photo.isCover && (
                      <span
                        data-testid="cover-photo-badge"
                        className="absolute left-1 top-1 rounded bg-[#B86B21] px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-white"
                      >
                        Cover
                      </span>
                    )}
                  </button>
                </div>

                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label={`Room category for photo ${index + 1}`}
                      value={photo.category ?? ''}
                      onChange={(e) => {
                        const val = e.target.value as PhotoCategory | '';
                        onChange(
                          photos.map((p) =>
                            p.id === photo.id ? { ...p, category: val || undefined } : p,
                          ),
                        );
                      }}
                      className="rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-xs font-medium text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                    >
                      <option value="">Room / area (optional)</option>
                      {PHOTO_CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </select>

                    {photo.width && photo.height && (
                      <span className="text-[11px] text-[#6B625C] tabular-nums">
                        {photo.width}×{photo.height} px
                        {photo.optimisedSizeBytes
                          ? ` · ${Math.round(photo.optimisedSizeBytes / 1024)} KB`
                          : ''}
                      </span>
                    )}
                    {photo.privacyStripped && (
                      <span className="rounded-full bg-[#F3FAF6] px-2 py-0.5 text-[10px] font-semibold text-[#1F6E4A]">
                        Metadata stripped
                      </span>
                    )}
                  </div>

                  <input
                    type="text"
                    value={photo.caption}
                    onChange={(e) =>
                      onChange(
                        photos.map((p) =>
                          p.id === photo.id ? { ...p, caption: e.target.value } : p,
                        ),
                      )
                    }
                    aria-label="Photo caption"
                    placeholder="Optional caption (never populated from filename)"
                    className="w-full rounded-lg border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1.5 text-xs text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
                  />

                  {showDevDetails && (
                    <div className="truncate font-mono text-[10px] text-[#6B625C]">
                      {photo.storageUrl}
                    </div>
                  )}
                </div>

                {/* Accessible Actions */}
                <div className="flex flex-wrap items-center gap-1 shrink-0">
                  {canEditOrRemove && (
                    <>
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => movePhoto(index, -1)}
                        aria-label={`Move photo ${index + 1} left`}
                        data-testid={`move-photo-left-${index}`}
                        className="rounded-lg border border-[#E8E2D9] p-1.5 text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        disabled={index === photos.length - 1}
                        onClick={() => movePhoto(index, 1)}
                        aria-label={`Move photo ${index + 1} right`}
                        data-testid={`move-photo-right-${index}`}
                        className="rounded-lg border border-[#E8E2D9] p-1.5 text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-35 cursor-pointer"
                      >
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    disabled={!supportsReplace && Boolean(photo.isExisting)}
                    onClick={() => handleSetCover(photo.id)}
                    aria-label={photo.isCover ? 'Current cover photo' : `Set photo ${index + 1} as cover photo`}
                    data-testid={`set-cover-btn-${index}`}
                    className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                      photo.isCover
                        ? 'bg-[#B86B21] text-white'
                        : 'border border-[#E8E2D9] text-[#6B625C] hover:text-[#231D1A]'
                    }`}
                  >
                    <Star className="h-3 w-3" aria-hidden="true" />
                    <span>{photo.isCover ? 'Cover' : 'Set cover'}</span>
                  </button>

                  {adapter.publishPhoto && (
                    <PhotoNetworkControl
                      adapter={adapter}
                      index={index}
                      storageUrl={photo.storageUrl}
                      contentHash={photo.contentHash}
                      onPublished={(storageUrl) =>
                        onChange(photos.map((x) => (x.id === photo.id ? { ...x, storageUrl, isExisting: false } : x)))
                      }
                      onToast={onToast}
                    />
                  )}

                  {canEditOrRemove && (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setReplaceTargetId(photo.id);
                          replaceInputRef.current?.click();
                        }}
                        aria-label={`Replace photo ${index + 1}`}
                        data-testid={`replace-photo-btn-${index}`}
                        className="rounded-lg border border-[#E8E2D9] px-2.5 py-1.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
                      >
                        Replace
                      </button>

                      <button
                        type="button"
                        onClick={() => handleRemovePhoto(photo.id)}
                        aria-label={`Remove photo ${index + 1}`}
                        data-testid={`remove-photo-btn-${index}`}
                        className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#FDF2F1] hover:text-[#C83E37] cursor-pointer"
                      >
                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Mock-Only Quick Editorial Sample Photos */}
      {isMockMode && (
        <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#6B625C]">
              Sample demo photos (mock preview only)
            </span>
          </div>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {samplePhotos.map((sample) => (
              <button
                key={sample.url}
                type="button"
                onClick={() => handleAddSamplePhoto(sample)}
                className="group relative aspect-[4/3] overflow-hidden rounded-xl border border-[#E8E2D9] cursor-pointer"
              >
                <PhotoImg
                  storageUrl={sample.url}
                  alt={sample.caption}
                  variant="thumbnail"
                  className="h-full w-full object-cover transition-transform group-hover:scale-105"
                />
                <span className="absolute inset-x-0 bottom-0 bg-black/55 py-0.5 text-[10px] font-semibold text-white">
                  + Sample ({sample.category ?? 'Room'})
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {previewIdx !== null && photos.length > 0 && (
        <FullscreenGalleryModal
          photos={previewListingPhotos}
          initialIndex={previewIdx}
          listingTitle={listingTitle || 'Property preview'}
          adapter={adapter}
          onClose={() => setPreviewIdx(null)}
        />
      )}
    </div>
  );
}

/**
 * Honest network state for one photograph, plus the host's deliberate "publish" action for a photograph
 * that so far exists only on this device. Nothing is published without this click or saving the listing.
 */
function PhotoNetworkControl({
  adapter,
  index,
  storageUrl,
  contentHash,
  onPublished,
  onToast,
}: {
  adapter: HoloHomesAdapter;
  index: number;
  storageUrl: string;
  contentHash: string;
  onPublished: (storageUrl: string) => void;
  onToast?: (message: string) => void;
}) {
  const [state, setState] = useState<MediaAvailability | null>(null);
  const [busy, setBusy] = useState(false);
  const isLocal = storageUrl.startsWith('local://');

  useEffect(() => {
    let active = true;
    adapter
      .getPhotoAvailability?.(storageUrl)
      .then((a) => active && setState(a))
      .catch(() => active && setState('temporarily-unavailable'));
    return () => {
      active = false;
    };
  }, [adapter, storageUrl]);

  const publish = async () => {
    setBusy(true);
    try {
      const r = await adapter.publishPhoto!(contentHash);
      setState(r.availability);
      onPublished(r.storageUrl);
      onToast?.('Photo published to the network. Save the listing to record it.');
    } catch (e) {
      setState('failed');
      onToast?.(e instanceof Error ? e.message : 'Publishing failed.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-2 text-[11px]" data-testid={`photo-network-${index}`}>
      {state && (
        <span data-testid={`photo-availability-${index}`} data-state={state} className="text-[#6B625C]">
          {AVAILABILITY_LABEL[state]}
        </span>
      )}
      {isLocal && (
        <button
          type="button"
          disabled={busy}
          onClick={publish}
          data-testid={`publish-photo-btn-${index}`}
          className="rounded-lg border border-[#E8E2D9] px-2.5 py-1.5 font-semibold text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-50 cursor-pointer"
        >
          {busy ? 'Publishing…' : 'Publish to network'}
        </button>
      )}
    </span>
  );
}
