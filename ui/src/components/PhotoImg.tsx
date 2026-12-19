import { useEffect, useState } from 'react';
import { Home, ImageOff, RefreshCw } from 'lucide-react';
import { getHoloHomesAdapter, type HoloHomesAdapter } from '../adapters';
import type { PhotoVariantName } from '../features/media/types';

/** `local://` (this device) and `hhmedia://` (shared network) references are resolved and verified by the adapter. */
const needsResolution = (ref: string) => ref.startsWith('local://') || ref.startsWith('hhmedia://');

/**
 * Waits between network attempts for a shared photograph that no online peer has served yet. A cold
 * start or a provider restart can take about two minutes to rediscover peers
 * (docs/MEDIA_BENCHMARKS.md, docs/STANDALONE_MEDIA_VERIFICATION.md); after these the photo is shown
 * as unavailable with a manual retry, never replaced by another image.
 */
export const SHARED_PHOTO_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000, 45_000, 60_000];

/**
 * After that, while "Photo unavailable" (with its Try again button) is shown, the page keeps checking
 * quietly in the background, bounded: a restarted provider needs 96-168 s before it serves again
 * (measured, docs/STANDALONE_MEDIA_VERIFICATION.md), longer than the visible attempts above.
 */
export const SHARED_PHOTO_BACKGROUND_RECHECK_MS = 60_000;
export const SHARED_PHOTO_BACKGROUND_RECHECKS = 10;

type PhotoImgProps = {
  storageUrl: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  variant?: PhotoVariantName;
  showUnavailableNotice?: boolean;
  adapter?: HoloHomesAdapter;
};

export function PhotoImg({
  storageUrl,
  alt,
  className = '',
  loading = 'lazy',
  variant = 'card',
  showUnavailableNotice = false,
  adapter,
}: PhotoImgProps) {
  const activeAdapter = adapter ?? getHoloHomesAdapter();
  const isLocalRef = needsResolution(storageUrl);
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() =>
    !storageUrl ? null : isLocalRef ? null : storageUrl,
  );
  const [resolving, setResolving] = useState<boolean>(isLocalRef);
  const [failed, setFailed] = useState(false);
  /** Network attempts made so far for a shared (`hhmedia://`) photograph. */
  const [attempt, setAttempt] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  const isShared = storageUrl.startsWith('hhmedia://');

  useEffect(() => {
    let active = true;
    let objectUrlToRevoke: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setFailed(false);
    setAttempt(0);

    if (!storageUrl) {
      setResolvedUrl(null);
      setResolving(false);
      return;
    }

    if (!needsResolution(storageUrl)) {
      setResolvedUrl(storageUrl);
      setResolving(false);
      return;
    }

    setResolving(true);
    setResolvedUrl(null);

    const tryOnce = (n: number) => {
      setAttempt(n + 1);
      activeAdapter
        .resolvePhotoUrl(storageUrl, variant)
        .then((url) => {
          if (!active) {
            if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
            return;
          }
          if (url) {
            if (url.startsWith('blob:')) objectUrlToRevoke = url;
            setResolvedUrl(url);
            setResolving(false);
            return;
          }
          retryOrGiveUp(n);
        })
        .catch(() => {
          if (active) retryOrGiveUp(n);
        });
    };
    // Only shared photographs can arrive later; a missing local photograph will not.
    const retryOrGiveUp = (n: number) => {
      if (isShared && n < SHARED_PHOTO_RETRY_DELAYS_MS.length) {
        timer = setTimeout(() => active && tryOnce(n + 1), SHARED_PHOTO_RETRY_DELAYS_MS[n]);
        return;
      }
      setFailed(true);
      setResolving(false);
      if (isShared) scheduleRecheck(0);
    };
    // Shown as unavailable; a quiet, bounded re-check replaces it with the photo if a holder returns.
    const scheduleRecheck = (k: number) => {
      if (k >= SHARED_PHOTO_BACKGROUND_RECHECKS) return;
      timer = setTimeout(() => {
        if (!active) return;
        activeAdapter
          .resolvePhotoUrl(storageUrl, variant)
          .then((url) => {
            if (!active) {
              if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
              return;
            }
            if (!url) return scheduleRecheck(k + 1);
            if (url.startsWith('blob:')) objectUrlToRevoke = url;
            setResolvedUrl(url);
            setFailed(false);
          })
          .catch(() => {
            if (active) scheduleRecheck(k + 1);
          });
      }, SHARED_PHOTO_BACKGROUND_RECHECK_MS);
    };
    tryOnce(0);

    return () => {
      active = false;
      if (timer) clearTimeout(timer);
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [storageUrl, variant, activeAdapter, isShared, retryToken]);

  if (!storageUrl) {
    return (
      <div
        data-testid="photo-empty"
        className={`flex flex-col items-center justify-center bg-[#EFECE5] text-[#6B625C] ${className}`}
        role="img"
        aria-label={alt}
      >
        <Home className="h-6 w-6 opacity-50" aria-hidden="true" />
        <span className="mt-1.5 max-w-[85%] truncate px-2 text-xs">{alt}</span>
      </div>
    );
  }

  if (resolving) {
    // After the first unanswered attempt, say what is happening instead of an endless shimmer.
    if (isShared && attempt > 1) {
      return (
        <div
          data-testid="photo-fetching"
          data-attempt={attempt}
          role="status"
          aria-label={`Fetching ${alt} from the network`}
          className={`flex flex-col items-center justify-center bg-[#EFECE5] px-3 text-center text-[#6B625C] ${className}`}
        >
          <RefreshCw className="h-5 w-5 animate-spin opacity-60" aria-hidden="true" />
          <span className="mt-1.5 text-xs font-medium text-[#231D1A]">Finding this photo on the network…</span>
          <span className="mt-0.5 text-[11px]">
            Attempt {attempt} of {SHARED_PHOTO_RETRY_DELAYS_MS.length + 1}
          </span>
        </div>
      );
    }
    return (
      <div
        data-testid="photo-loading"
        aria-label={`Loading ${alt}`}
        className={`animate-pulse bg-[#EFECE5] ${className}`}
      />
    );
  }

  if (failed || !resolvedUrl) {
    return (
      <div
        data-testid="photo-unavailable"
        data-storage-ref={isShared ? storageUrl : undefined}
        className={`flex flex-col items-center justify-center bg-[#F4EFE8] px-3 text-center text-[#6B625C] ${className}`}
        role="img"
        aria-label={`${alt} (image unavailable)`}
      >
        <ImageOff className="h-6 w-6 text-[#B86B21]/70" aria-hidden="true" />
        <span className="mt-1.5 text-xs font-semibold text-[#231D1A]">Photo unavailable</span>
        {isShared ? (
          <>
            <span className="mt-1 max-w-[260px] text-[11px] leading-snug text-[#6B625C]">
              No one holding this photo is online right now. Booking and messaging still work.
            </span>
            <button
              type="button"
              data-testid="photo-retry-btn"
              onClick={(e) => {
                e.stopPropagation();
                setRetryToken((t) => t + 1);
              }}
              className="mt-1.5 rounded-full border border-[#D9D1C7] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#FAF7F2]"
            >
              Try again
            </button>
          </>
        ) : (
          showUnavailableNotice && (
            <span className="mt-1 max-w-[260px] text-[11px] leading-snug text-[#6B625C]">
              This image is stored locally on the host’s device and could not be retrieved here.
            </span>
          )
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      data-storage-ref={isShared ? storageUrl : undefined}
      alt={alt}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
