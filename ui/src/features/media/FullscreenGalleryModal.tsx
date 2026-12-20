import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { HoloHomesAdapter, ListingPhoto } from '../../adapters/HoloHomesAdapter';
import { PhotoImg } from '../../components/PhotoImg';
import type { PhotoCategory } from './types';

type FullscreenGalleryModalProps = {
  photos: readonly ListingPhoto[];
  initialIndex: number;
  listingTitle: string;
  adapter?: HoloHomesAdapter;
  onClose: () => void;
};

export function FullscreenGalleryModal({
  photos,
  initialIndex,
  listingTitle,
  adapter,
  onClose,
}: FullscreenGalleryModalProps) {
  const [selectedCategory, setSelectedCategory] = useState<PhotoCategory | 'All'>('All');
  const [zoomed, setZoomed] = useState(false);
  const touchStartX = useRef<number | null>(null);

  const categories = useMemo(() => {
    const found = new Set<PhotoCategory>();
    for (const p of photos) {
      if (p.category) found.add(p.category);
    }
    return Array.from(found);
  }, [photos]);

  const filteredPhotos = useMemo(() => {
    if (selectedCategory === 'All') return photos;
    const subset = photos.filter((p) => p.category === selectedCategory);
    return subset.length > 0 ? subset : photos;
  }, [photos, selectedCategory]);

  const [activeIdx, setActiveIdx] = useState(() =>
    Math.min(Math.max(0, initialIndex), Math.max(0, photos.length - 1)),
  );

  useEffect(() => {
    setActiveIdx(Math.min(Math.max(0, initialIndex), Math.max(0, photos.length - 1)));
  }, [initialIndex, photos.length]);

  useEffect(() => {
    if (activeIdx >= filteredPhotos.length) {
      setActiveIdx(0);
    }
  }, [activeIdx, filteredPhotos.length]);

  useEffect(() => {
    setZoomed(false);
  }, [activeIdx, selectedCategory]);

  const goPrev = () => {
    if (filteredPhotos.length <= 1) return;
    setActiveIdx((prev) => (prev - 1 + filteredPhotos.length) % filteredPhotos.length);
  };

  const goNext = () => {
    if (filteredPhotos.length <= 1) return;
    setActiveIdx((prev) => (prev + 1) % filteredPhotos.length);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') goNext();
      if (e.key === 'ArrowLeft') goPrev();
      if (e.key === '+' || e.key === '=') setZoomed(true);
      if (e.key === '-') setZoomed(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const current = filteredPhotos[activeIdx];
  if (!current || typeof document === 'undefined') return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Full-screen photo viewer"
      data-testid="fullscreen-gallery-modal"
      className="fixed inset-0 z-[70] flex flex-col bg-[#1B1614]/96 text-white"
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-3">
          <span
            data-testid="fullscreen-photo-counter"
            className="text-sm font-semibold tabular-nums text-white/90"
          >
            {activeIdx + 1} / {filteredPhotos.length}
          </span>
          {current.category && (
            <span className="rounded-full bg-white/12 px-2.5 py-0.5 text-xs font-medium text-white/90">
              {current.category}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="fullscreen-zoom-btn"
            onClick={() => setZoomed((z) => !z)}
            aria-pressed={zoomed}
            aria-label={zoomed ? 'Reset zoom' : 'Zoom in'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
          >
            {zoomed ? (
              <ZoomOut className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ZoomIn className="h-4 w-4" aria-hidden="true" />
            )}
            <span>{zoomed ? '1× Fit' : '2× Zoom'}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close photo viewer"
            data-testid="close-fullscreen-gallery"
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3.5 py-2 text-xs font-semibold text-white hover:bg-white/20 cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>
      </div>

      {/* Room Filter Bar when categories exist */}
      {categories.length >= 2 && (
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/10 px-4 py-2 sm:justify-center sm:px-6">
          <button
            type="button"
            onClick={() => {
              setSelectedCategory('All');
              setActiveIdx(0);
            }}
            className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
              selectedCategory === 'All'
                ? 'bg-white text-[#231D1A]'
                : 'bg-white/10 text-white/80 hover:bg-white/20'
            }`}
          >
            All ({photos.length})
          </button>
          {categories.map((cat) => {
            const count = photos.filter((p) => p.category === cat).length;
            return (
              <button
                key={cat}
                type="button"
                onClick={() => {
                  setSelectedCategory(cat);
                  setActiveIdx(0);
                }}
                className={`shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  selectedCategory === cat
                    ? 'bg-white text-[#231D1A]'
                    : 'bg-white/10 text-white/80 hover:bg-white/20'
                }`}
              >
                {cat} ({count})
              </button>
            );
          })}
        </div>
      )}

      {/* Main Viewport */}
      <div
        className="relative flex flex-1 flex-col items-center justify-center overflow-hidden px-3 py-4 sm:px-16"
        onTouchStart={(e) => {
          touchStartX.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          if (touchStartX.current === null || zoomed) return;
          const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
          const delta = touchStartX.current - endX;
          touchStartX.current = null;
          if (Math.abs(delta) > 40) {
            if (delta > 0) goNext();
            else goPrev();
          }
        }}
      >
        <div
          data-testid="fullscreen-photo-main"
          className={`flex max-h-[68vh] w-full max-w-5xl items-center justify-center ${
            zoomed ? 'overflow-auto' : 'overflow-hidden'
          }`}
          onDoubleClick={() => setZoomed((z) => !z)}
        >
          <PhotoImg
            // A new photo remounts: the previous photo's (revoked) object URL is never shown under the next caption.
            key={current.storage_url}
            storageUrl={current.storage_url}
            alt={current.caption || listingTitle}
            loading="eager"
            variant="fullscreen"
            showUnavailableNotice
            adapter={adapter}
            className={`rounded-2xl shadow-2xl transition-transform duration-200 ${
              zoomed
                ? 'max-h-none w-auto scale-150 cursor-zoom-out object-contain'
                : 'max-h-[62vh] sm:max-h-[66vh] w-full max-w-full cursor-zoom-in object-contain'
            }`}
          />
        </div>

        <p
          data-testid="fullscreen-photo-caption"
          className="mt-3 min-h-[1.25rem] max-w-2xl px-4 text-center text-sm text-white/85"
        >
          {current.caption || (current.category ? `${current.category} photograph` : '')}
        </p>

        {filteredPhotos.length > 1 && (
          <>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Previous photo"
              data-testid="fullscreen-prev-btn"
              className="mt-2 rounded-full bg-white/15 p-3 text-white hover:bg-white/25 sm:mt-0 sm:absolute sm:left-4 sm:top-1/2 sm:-translate-y-1/2 cursor-pointer"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Next photo"
              data-testid="fullscreen-next-btn"
              className="mt-2 rounded-full bg-white/15 p-3 text-white hover:bg-white/25 sm:mt-0 sm:absolute sm:right-4 sm:top-1/2 sm:-translate-y-1/2 cursor-pointer"
            >
              <ChevronRight className="h-5 w-5" aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      {/* Bottom Thumbnail Strip */}
      {filteredPhotos.length > 1 && (
        <div
          aria-label="Gallery thumbnails"
          className="flex items-center gap-2 overflow-x-auto border-t border-white/10 px-4 py-3 sm:justify-center"
        >
          {filteredPhotos.map((photo, idx) => (
            <button
              key={`${photo.content_hash}-${idx}`}
              type="button"
              onClick={() => setActiveIdx(idx)}
              aria-label={`View photo ${idx + 1}${photo.category ? ` (${photo.category})` : ''}`}
              aria-current={idx === activeIdx ? 'true' : undefined}
              className={`relative h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 transition-all cursor-pointer ${
                idx === activeIdx
                  ? 'border-white ring-2 ring-[#B86B21]'
                  : 'border-transparent opacity-60 hover:opacity-95'
              }`}
            >
              <PhotoImg
                storageUrl={photo.storage_url}
                alt={photo.caption || listingTitle}
                variant="thumbnail"
                loading="lazy"
                adapter={adapter}
                className="h-full w-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>,
    document.body,
  );
}
