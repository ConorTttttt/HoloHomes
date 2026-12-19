import { useEffect, useState } from 'react';
import { Home, ImageOff } from 'lucide-react';
import { getHoloHomesAdapter, type HoloHomesAdapter } from '../adapters';
import type { PhotoVariantName } from '../features/media/types';

/** `local://` (this device) and `hhmedia://` (shared network) references are resolved and verified by the adapter. */
const needsResolution = (ref: string) => ref.startsWith('local://') || ref.startsWith('hhmedia://');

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

  useEffect(() => {
    let active = true;
    let objectUrlToRevoke: string | null = null;
    setFailed(false);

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

    activeAdapter
      .resolvePhotoUrl(storageUrl, variant)
      .then((url) => {
        if (!active) {
          if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }
        if (url && url.startsWith('blob:')) {
          objectUrlToRevoke = url;
        }
        setResolvedUrl(url);
        setResolving(false);
      })
      .catch(() => {
        if (active) {
          setFailed(true);
          setResolving(false);
        }
      });

    return () => {
      active = false;
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [storageUrl, variant, activeAdapter]);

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
        className={`flex flex-col items-center justify-center bg-[#F4EFE8] px-3 text-center text-[#6B625C] ${className}`}
        role="img"
        aria-label={`${alt} (image unavailable)`}
      >
        <ImageOff className="h-6 w-6 text-[#B86B21]/70" aria-hidden="true" />
        <span className="mt-1.5 text-xs font-semibold text-[#231D1A]">Photo unavailable</span>
        {showUnavailableNotice && (
          <span className="mt-1 max-w-[260px] text-[11px] leading-snug text-[#6B625C]">
            This image is stored locally on the host’s device and could not be retrieved here.
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      loading={loading}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
