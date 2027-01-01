import { useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ImageOff, Images, Sparkles } from 'lucide-react';
import type { HomesDemoAdapter, ListingPhoto } from '../../adapters/HomesDemoAdapter';
import { PhotoImg } from '../../components/PhotoImg';
import { FullscreenGalleryModal } from './FullscreenGalleryModal';
import { isSampleDemoListing } from './sampleDetection';
import type { PhotoCategory } from './types';

type PropertyGalleryProps = {
  photos: readonly ListingPhoto[];
  listingTitle: string;
  adapter?: HomesDemoAdapter;
};

export function PropertyGallery({ photos, listingTitle, adapter }: PropertyGalleryProps) {
  const [selectedCategory, setSelectedCategory] = useState<PhotoCategory | 'All'>('All');
  const [mobileIdx, setMobileIdx] = useState(0);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const touchStartX = useRef<number | null>(null);

  const isSample = useMemo(() => isSampleDemoListing(photos), [photos]);

  const categories = useMemo(() => {
    const found = new Set<PhotoCategory>();
    for (const p of photos) {
      if (p.category) found.add(p.category);
    }
    return Array.from(found);
  }, [photos]);

  const activePhotos = useMemo(() => {
    if (selectedCategory === 'All') return photos;
    const subset = photos.filter((p) => p.category === selectedCategory);
    return subset.length > 0 ? subset : photos;
  }, [photos, selectedCategory]);

  const tilePhotos = activePhotos.slice(0, 5);
  const safeMobileIdx = Math.min(mobileIdx, Math.max(0, activePhotos.length - 1));
  const activeMobilePhoto = activePhotos[safeMobileIdx];

  const stepMobile = (delta: number) => {
    if (activePhotos.length <= 1) return;
    setMobileIdx((prev) => (prev + delta + activePhotos.length) % activePhotos.length);
  };

  if (photos.length === 0) {
    return (
      <section aria-label="Property gallery" data-testid="property-gallery-empty" className="mb-8">
        <div className="flex h-64 flex-col items-center justify-center rounded-2xl border border-dashed border-[#E8E2D9] bg-[#FAF9F6] px-4 text-center text-[#6B625C]">
          <ImageOff className="h-7 w-7 opacity-60" aria-hidden="true" />
          <p className="mt-2 text-sm font-medium text-[#231D1A]">No photographs uploaded yet</p>
          <p className="mt-1 max-w-md text-xs text-[#6B625C]">
            The host has not added public photographs for this home yet.
          </p>
        </div>
      </section>
    );
  }

  // Adaptive desktop grid geometry based on photo count (1, 2, 3, 4, or 5+)
  const desktopGridClass =
    tilePhotos.length === 1
      ? 'md:grid-cols-1 md:h-[420px]'
      : tilePhotos.length === 2
        ? 'md:grid-cols-2 md:h-[420px]'
        : tilePhotos.length === 3
          ? 'md:grid-cols-4 md:grid-rows-2 md:h-[420px]'
          : tilePhotos.length === 4
            ? 'md:grid-cols-4 md:grid-rows-2 md:h-[420px]'
            : 'md:grid-cols-4 md:grid-rows-2 md:h-[440px]';

  const tileSpanClass = (idx: number, total: number): string => {
    if (total === 1) return 'md:col-span-1';
    if (total === 2) return 'md:col-span-1';
    if (total === 3) {
      return idx === 0 ? 'md:col-span-2 md:row-span-2' : 'md:col-span-2 md:row-span-1';
    }
    if (total === 4) {
      if (idx === 0) return 'md:col-span-2 md:row-span-2';
      if (idx === 1) return 'md:col-span-2 md:row-span-1';
      return 'md:col-span-1 md:row-span-1';
    }
    return idx === 0 ? 'md:col-span-2 md:row-span-2' : 'md:col-span-1 md:row-span-1';
  };

  return (
    <section aria-label="Property gallery" data-testid="property-gallery" className="relative mb-5 flex flex-col gap-3 md:mb-8">
      {/* Top Bar: Room Filter Pills + Sample Notice */}
      {(categories.length >= 2 || isSample) && (
        <div className="order-1 flex flex-wrap items-center justify-between gap-2 md:order-none">
          {categories.length >= 2 ? (
            <div
              role="tablist"
              aria-label="Filter photos by room"
              data-testid="gallery-room-filters"
              className="no-scrollbar -mx-4 flex items-center gap-1.5 overflow-x-auto px-4 max-md:[&>button]:shrink-0 max-md:[&>button]:py-1.5 md:mx-0 md:flex-wrap md:px-0"
            >
              <button
                type="button"
                role="tab"
                aria-selected={selectedCategory === 'All'}
                onClick={() => {
                  setSelectedCategory('All');
                  setMobileIdx(0);
                }}
                className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                  selectedCategory === 'All'
                    ? 'border-[#2B2320] bg-[#2B2320] text-white'
                    : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
                }`}
              >
                All photos ({photos.length})
              </button>
              {categories.map((cat) => {
                const count = photos.filter((p) => p.category === cat).length;
                return (
                  <button
                    key={cat}
                    type="button"
                    role="tab"
                    aria-selected={selectedCategory === cat}
                    onClick={() => {
                      setSelectedCategory(cat);
                      setMobileIdx(0);
                    }}
                    className={`rounded-full border px-3 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                      selectedCategory === cat
                        ? 'border-[#2B2320] bg-[#2B2320] text-white'
                        : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:bg-[#F4EDE4]'
                    }`}
                  >
                    {cat} ({count})
                  </button>
                );
              })}
            </div>
          ) : (
            <div />
          )}

          {isSample && (
            <span
              data-testid="sample-listing-photos-badge"
              className="inline-flex items-center gap-1.5 rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2.5 py-1 text-[11px] font-medium text-[#6B625C]"
            >
              <Sparkles className="h-3 w-3 text-[#B86B21]" aria-hidden="true" />
              <span>Sample listing photos (demo preview)</span>
            </span>
          )}
        </div>
      )}

      {/* Mobile Swipe Carousel (< md) */}
      <div
        data-testid="property-gallery-mobile"
        className="relative -mx-4 aspect-[5/4] overflow-hidden bg-[#EFECE5] sm:-mx-6 md:hidden"
        onTouchStart={(e) => {
          touchStartX.current = e.touches[0]?.clientX ?? null;
        }}
        onTouchEnd={(e) => {
          if (touchStartX.current === null) return;
          const endX = e.changedTouches[0]?.clientX ?? touchStartX.current;
          const diff = touchStartX.current - endX;
          touchStartX.current = null;
          if (Math.abs(diff) > 35) {
            stepMobile(diff > 0 ? 1 : -1);
          }
        }}
      >
        {activeMobilePhoto && (
          <button
            type="button"
            onClick={() => setLightboxIdx(safeMobileIdx)}
            aria-label={`Open photo ${safeMobileIdx + 1} fullscreen`}
            className="block h-full w-full cursor-pointer"
          >
            <PhotoImg
              storageUrl={activeMobilePhoto.storage_url}
              alt={activeMobilePhoto.caption || listingTitle}
              variant="gallery"
              loading="eager"
              showUnavailableNotice
              adapter={adapter}
              className="h-full w-full object-cover"
            />
          </button>
        )}

        {activePhotos.length > 1 && (
          <>
            <button
              type="button"
              onClick={() => stepMobile(-1)}
              aria-label="Previous gallery photo"
              data-testid="mobile-gallery-prev"
              className="absolute left-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#231D1A] shadow-md cursor-pointer"
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => stepMobile(1)}
              aria-label="Next gallery photo"
              data-testid="mobile-gallery-next"
              className="absolute right-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-[#231D1A] shadow-md cursor-pointer"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </>
        )}

        <div className="pointer-events-none absolute bottom-3 left-3 flex items-center gap-1.5">
          {activeMobilePhoto?.category && (
            <span className="rounded-full bg-black/55 px-2.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-xs">
              {activeMobilePhoto.category}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => setLightboxIdx(safeMobileIdx)}
          data-testid="mobile-gallery-counter"
          className="absolute bottom-3 right-3 inline-flex items-center gap-1.5 rounded-xl bg-white/95 px-3 py-1.5 text-xs font-semibold text-[#231D1A] shadow-md cursor-pointer"
        >
          <Images className="h-3.5 w-3.5" aria-hidden="true" />
          <span className="tabular-nums">
            {safeMobileIdx + 1} / {activePhotos.length}
          </span>
        </button>
      </div>

      {/* Desktop Adaptive Bento Mosaic (md+) */}
      <div className="relative hidden md:block">
        <div
          data-testid={`gallery-grid-count-${tilePhotos.length}`}
          className={`grid gap-2.5 overflow-hidden rounded-2xl ${desktopGridClass}`}
        >
          {tilePhotos.map((photo, idx) => (
            <button
              key={`${photo.content_hash}-${idx}`}
              type="button"
              onClick={() => setLightboxIdx(idx)}
              aria-label={`Open photo ${idx + 1}: ${photo.caption || listingTitle}`}
              className={`group relative h-full w-full overflow-hidden bg-[#EFECE5] text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-[#B86B21] ${tileSpanClass(
                idx,
                tilePhotos.length,
              )}`}
            >
              <PhotoImg
                storageUrl={photo.storage_url}
                alt={photo.caption || listingTitle}
                loading={idx === 0 ? 'eager' : 'lazy'}
                variant={idx === 0 ? 'gallery' : 'card'}
                showUnavailableNotice={idx === 0}
                adapter={adapter}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
              />
              {photo.category && (
                <span className="pointer-events-none absolute left-3 top-3 rounded-full bg-black/50 px-2.5 py-0.5 text-[11px] font-medium text-white opacity-95 backdrop-blur-xs">
                  {photo.category}
                </span>
              )}
              <div className="pointer-events-none absolute inset-0 bg-black/0 transition-colors group-hover:bg-black/10" />
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() => setLightboxIdx(0)}
          data-testid="show-all-photos-btn"
          className="absolute bottom-4 right-4 inline-flex items-center gap-2 rounded-xl border border-[#2B2320]/15 bg-white/95 px-3.5 py-2 text-xs font-semibold text-[#231D1A] shadow-md backdrop-blur-sm hover:bg-white cursor-pointer"
        >
          <Images className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            Show all {activePhotos.length} {activePhotos.length === 1 ? 'photo' : 'photos'}
          </span>
        </button>
      </div>

      {/* Active slide caption on mobile / cover caption on desktop */}
      {activeMobilePhoto?.caption && (
        <p className="text-xs text-[#6B625C] md:hidden">
          {activeMobilePhoto.caption}
        </p>
      )}
      {activePhotos[0]?.caption && (
        <p className="hidden text-xs text-[#6B625C] md:block">
          Cover caption: <span className="font-medium text-[#231D1A]">{activePhotos[0].caption}</span>
        </p>
      )}

      {lightboxIdx !== null && (
        <FullscreenGalleryModal
          photos={activePhotos}
          initialIndex={lightboxIdx}
          listingTitle={listingTitle}
          adapter={adapter}
          onClose={() => setLightboxIdx(null)}
        />
      )}
    </section>
  );
}
