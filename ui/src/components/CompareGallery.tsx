import { useRef } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { PhotoImg } from './PhotoImg';
import type { ListingPhoto } from '../adapters/HoloHomesAdapter';

export function CompareGallery({
  title,
  photos,
  index,
  select,
}: {
  title: string;
  photos: ListingPhoto[];
  index: number;
  select: (next: number) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const start = useRef<[number, number] | null>(null);
  const count = photos.length;
  if (!count) return <p className="p-4">No photos available</p>;
  const current = index % count;
  const move = (step: number) => select((current + step + count) % count);
  const control = 'absolute top-1/2 -translate-y-1/2 rounded-full bg-white/95 p-1.5 text-[#231D1A] shadow-sm';
  function gallery(full: boolean) {
    return (
      <div
        role="group"
        aria-label={title + ' photos'}
        className="relative h-full touch-pan-y"
        onTouchStart={(e) => {
          const t = e.touches[0];
          start.current = e.touches.length === 1 ? [t.clientX, t.clientY] : null;
        }}
        onTouchEnd={(e) => {
          if (!start.current) return;
          const [x, y] = start.current;
          start.current = null;
          const dx = e.changedTouches[0].clientX - x;
          if (Math.abs(dx) > Math.max(35, Math.abs(e.changedTouches[0].clientY - y))) move(dx < 0 ? 1 : -1);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            move(e.key === 'ArrowRight' ? 1 : -1);
          }
        }}
      >
        <button
          className="h-full w-full"
          aria-label={(full ? 'Close fullscreen ' : 'View fullscreen ') + title}
          onClick={() => (full ? dialog.current?.close() : dialog.current?.showModal())}
        >
          <PhotoImg
            key={current}
            storageUrl={photos[current].storage_url}
            alt={title}
            variant={full ? 'fullscreen' : 'card'}
            className={'h-full w-full ' + (full ? 'object-contain' : 'object-cover')}
          />
          {full && <X className="absolute right-4 top-4 rounded-full bg-black/60 text-white" />}
        </button>
        {count > 1 && (
          <>
            <button className={control + ' left-1'} aria-label="Previous photo" onClick={() => move(-1)}>
              <ChevronLeft size={20} />
            </button>
            <button className={control + ' right-1'} aria-label="Next photo" onClick={() => move(1)}>
              <ChevronRight size={20} />
            </button>
          </>
        )}
        <span
          aria-live="polite"
          className="pointer-events-none absolute bottom-2 left-2 rounded-full bg-black/75 px-2 py-1 text-white"
        >
          {current + 1} / {count}
        </span>
      </div>
    );
  }
  return (
    <>
      {gallery(false)}
      <dialog
        ref={dialog}
        aria-label={title}
        className="fixed inset-0 m-auto h-dvh max-h-none w-screen max-w-none bg-black"
      >
        {gallery(true)}
      </dialog>
    </>
  );
}
