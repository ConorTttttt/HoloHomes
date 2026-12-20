import { useEffect, useRef, useState } from 'react';
import { Home, ImageOff, RefreshCw } from 'lucide-react';
import { getHoloHomesAdapter, type HoloHomesAdapter } from '../adapters';
import type { PhotoVariantName } from '../features/media/types';
import { sharedPhotoState } from '../features/media/shared/photoState';

/** `local://` (this device) and `hhmedia://` (shared network) references are resolved and verified by the adapter. */
const needsResolution = (ref: string) => ref.startsWith('local://') || ref.startsWith('hhmedia://');

/**
 * Waits between network attempts for a shared photograph that no online peer has served yet. A cold
 * start or a provider restart can take about two minutes to rediscover peers
 * (docs/MEDIA_BENCHMARKS.md, docs/MULTI_PROVIDER_AVAILABILITY.md); after these the page keeps
 * checking quietly (below). The photograph is never replaced by another image.
 */
export const SHARED_PHOTO_RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000, 45_000, 60_000];

/**
 * After the visible attempts, the page keeps checking quietly in the background, bounded: a
 * restarted provider can need minutes before it serves again (docs/MULTI_PROVIDER_AVAILABILITY.md).
 */
export const SHARED_PHOTO_BACKGROUND_RECHECK_MS = 60_000;
export const SHARED_PHOTO_BACKGROUND_RECHECKS = 10;

export { PHOTO_RETRIEVING_AFTER_MS, PHOTO_SLOW_AFTER_MS, PHOTO_UNAVAILABLE_AFTER_MS, sharedPhotoState, type PhotoDisplayState } from '../features/media/shared/photoState';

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
  const [source, setSource] = useState<'cache' | 'network' | 'local' | null>(null);
  const [resolving, setResolving] = useState<boolean>(isLocalRef);
  const [failed, setFailed] = useState(false);
  /** Network attempts made so far for a shared (`hhmedia://`) photograph. */
  const [attempt, setAttempt] = useState(0);
  /** The visible attempts are used up (background re-checks may continue). */
  const [exhausted, setExhausted] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [retryToken, setRetryToken] = useState(0);
  /** Set by Try again: the next read asks the network even after a recent miss. */
  const forceNext = useRef(false);
  const isShared = storageUrl.startsWith('hhmedia://');

  useEffect(() => {
    let active = true;
    let objectUrlToRevoke: string | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let ticker: ReturnType<typeof setInterval> | null = null;
    const startedAt = Date.now();
    setFailed(false);
    setAttempt(0);
    setExhausted(false);
    setElapsed(0);
    setSource(null);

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
    if (isShared) ticker = setInterval(() => active && setElapsed(Date.now() - startedAt), 1_000);
    const stopTicker = () => {
      if (ticker) clearInterval(ticker);
      ticker = null;
    };

    const resolve = () => {
      const force = forceNext.current;
      forceNext.current = false;
      return activeAdapter.resolvePhoto
        ? activeAdapter.resolvePhoto(storageUrl, variant, { force })
        : activeAdapter.resolvePhotoUrl(storageUrl, variant).then((url) => (url ? { url, source: 'local' as const } : null));
    };
    const show = (r: { url: string; source: 'cache' | 'network' | 'local' }) => {
      if (r.url.startsWith('blob:')) objectUrlToRevoke = r.url;
      stopTicker();
      setResolvedUrl(r.url);
      setSource(r.source);
      setResolving(false);
      setFailed(false);
    };
    const discard = (r: { url: string } | null) => {
      if (r && r.url.startsWith('blob:')) URL.revokeObjectURL(r.url);
    };

    const tryOnce = (n: number) => {
      setAttempt(n + 1);
      resolve()
        .then((r) => {
          if (!active) return discard(r);
          if (r) return show(r);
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
      stopTicker();
      setExhausted(true);
      setFailed(true);
      setResolving(false);
      if (isShared) scheduleRecheck(0);
    };
    // Shown as unavailable; a quiet, bounded re-check replaces it with the photo if a holder returns.
    const scheduleRecheck = (k: number) => {
      if (k >= SHARED_PHOTO_BACKGROUND_RECHECKS) return;
      timer = setTimeout(() => {
        if (!active) return;
        resolve()
          .then((r) => {
            if (!active) return discard(r);
            if (!r) return scheduleRecheck(k + 1);
            show(r);
          })
          .catch(() => {
            if (active) scheduleRecheck(k + 1);
          });
      }, SHARED_PHOTO_BACKGROUND_RECHECK_MS);
    };
    tryOnce(0);

    return () => {
      // Obsolete work is cancelled: timers stop, and a read still in flight is ignored when it lands
      // (the storage layer shares it with any new attempt instead of starting a second one).
      active = false;
      if (timer) clearTimeout(timer);
      stopTicker();
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [storageUrl, variant, activeAdapter, isShared, retryToken]);

  const retryButton = (
    <button
      type="button"
      data-testid="photo-retry-btn"
      onClick={(e) => {
        e.stopPropagation();
        forceNext.current = true;
        setRetryToken((t) => t + 1);
      }}
      className="mt-1.5 rounded-full border border-[#D9D1C7] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#FAF7F2]"
    >
      Try again
    </button>
  );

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

  // A shared photograph not shown yet: say what is happening, by time, not an endless shimmer.
  const sharedState = isShared && !resolvedUrl ? sharedPhotoState(elapsed, exhausted) : null;
  if (resolving && sharedState !== 'unavailable') {
    if (sharedState === 'retrieving' || sharedState === 'slow') {
      const slow = sharedState === 'slow';
      return (
        <div
          data-testid="photo-fetching"
          data-photo-state={sharedState}
          data-attempt={attempt}
          role="status"
          aria-label={`Fetching ${alt} from the network`}
          className={`flex flex-col items-center justify-center bg-[#EFECE5] px-3 text-center text-[#6B625C] ${className}`}
        >
          <RefreshCw className="h-5 w-5 animate-spin opacity-60" aria-hidden="true" />
          <span className="mt-1.5 text-xs font-medium text-[#231D1A]">
            {slow ? 'Taking longer than expected' : 'Retrieving this photo from the network…'}
          </span>
          <span className="mt-0.5 text-[11px]">
            {slow ? 'Still looking for someone online who holds it. ' : ''}Attempt {attempt} of {SHARED_PHOTO_RETRY_DELAYS_MS.length + 1}
          </span>
        </div>
      );
    }
    return (
      <div
        data-testid="photo-loading"
        data-photo-state="loading"
        aria-label={`Loading ${alt}`}
        className={`animate-pulse bg-[#EFECE5] ${className}`}
      />
    );
  }

  if (failed || !resolvedUrl) {
    return (
      <div
        data-testid="photo-unavailable"
        data-photo-state="unavailable"
        data-storage-ref={isShared ? storageUrl : undefined}
        className={`flex flex-col items-center justify-center bg-[#F4EFE8] px-3 text-center text-[#6B625C] ${className}`}
        role="img"
        aria-label={`${alt} (image unavailable)`}
      >
        <ImageOff className="h-6 w-6 text-[#B86B21]/70" aria-hidden="true" />
        <span className="mt-1.5 text-xs font-semibold text-[#231D1A]">{isShared ? 'Photo temporarily unavailable' : 'Photo unavailable'}</span>
        {isShared ? (
          <>
            <span className="mt-1 max-w-[260px] text-[11px] leading-snug text-[#6B625C]">
              No one holding this photo is online right now; it is checked again in the background. Booking and messaging still work.
            </span>
            {retryButton}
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
      data-photo-state="shown"
      data-photo-source={source ?? undefined}
      title={source === 'cache' ? 'Shown from this device’s verified copy' : undefined}
      alt={alt}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
