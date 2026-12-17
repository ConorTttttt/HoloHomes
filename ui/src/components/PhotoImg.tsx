import { useEffect, useState } from 'react';
import { Home } from 'lucide-react';
import { getHoloHomesAdapter, type HoloHomesAdapter } from '../adapters';

type PhotoImgProps = {
  storageUrl: string;
  alt: string;
  className?: string;
  loading?: 'lazy' | 'eager';
  adapter?: HoloHomesAdapter;
};

export function PhotoImg({
  storageUrl,
  alt,
  className = '',
  loading = 'lazy',
  adapter,
}: PhotoImgProps) {
  const activeAdapter = adapter ?? getHoloHomesAdapter();
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() =>
    storageUrl.startsWith('local://') ? null : storageUrl,
  );
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    let objectUrlToRevoke: string | null = null;
    setFailed(false);

    if (!storageUrl.startsWith('local://')) {
      setResolvedUrl(storageUrl);
      return;
    }

    activeAdapter
      .resolvePhotoUrl(storageUrl)
      .then((url) => {
        if (!active) {
          if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }
        if (url && url.startsWith('blob:')) {
          objectUrlToRevoke = url;
        }
        setResolvedUrl(url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });

    return () => {
      active = false;
      if (objectUrlToRevoke) {
        URL.revokeObjectURL(objectUrlToRevoke);
      }
    };
  }, [storageUrl, activeAdapter]);

  if (failed || !resolvedUrl) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#EFECE5] text-[#6B625C] ${className}`}
        role="img"
        aria-label={alt}
      >
        <Home className="h-6 w-6 opacity-50" aria-hidden="true" />
        <span className="mt-1.5 max-w-[85%] truncate px-2 text-xs">{alt}</span>
      </div>
    );
  }

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      loading={loading}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
}
