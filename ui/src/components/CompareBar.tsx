import { Scale, X } from 'lucide-react';
import { PhotoImg } from './PhotoImg';
import type { ActionHash, ListingMatch, ListingPhoto } from '../adapters/HoloHomesAdapter';

type CompareBarProps = {
  items: ListingMatch[];
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  onRemove: (hash: ActionHash) => void;
  onClear: () => void;
  onOpenCompare: () => void;
};

export function CompareBar({
  items,
  photosByHash,
  onRemove,
  onClear,
  onOpenCompare,
}: CompareBarProps) {
  if (items.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Compare selected stays"
      className="fixed bottom-[calc(var(--tabbar)+10px)] left-1/2 z-40 w-[calc(100%-1.5rem)] max-w-3xl -translate-x-1/2 rounded-2xl border border-[#2B2320]/15 bg-[#2B2320] px-3.5 py-2.5 text-white shadow-[0_12px_32px_rgba(43,35,32,0.28)] md:bottom-5"
    >
      <div className="flex items-center justify-between gap-3">
        {/* Selected stay thumbnails */}
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto no-scrollbar">
          {items.map((item) => {
            const cover = photosByHash[item.listing_hash]?.[0];
            return (
              <div
                key={item.listing_hash}
                className="flex shrink-0 items-center gap-2 rounded-xl bg-white/10 py-1 pl-1 pr-2"
              >
                <div className="h-7 w-9 shrink-0 overflow-hidden rounded-lg bg-white/15">
                  <PhotoImg
                    storageUrl={cover?.storage_url ?? ''}
                    alt={item.listing.title}
                    className="h-full w-full object-cover"
                  />
                </div>
                <span className="hidden max-w-[110px] truncate text-xs font-medium text-white sm:inline">
                  {item.listing.title}
                </span>
                <button
                  type="button"
                  onClick={() => onRemove(item.listing_hash)}
                  aria-label={`Remove ${item.listing.title} from compare bar`}
                  className="rounded-full p-0.5 text-white/70 hover:bg-white/15 hover:text-white cursor-pointer"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            );
          })}
          {items.length < 3 && (
            <span className="hidden text-[11px] text-white/60 md:inline whitespace-nowrap">
              Add up to {3 - items.length} more
            </span>
          )}
        </div>

        {/* Actions */}
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onClear}
            className="text-xs font-medium text-white/70 hover:text-white cursor-pointer whitespace-nowrap"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={onOpenCompare}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#B86B21] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#9A5718] cursor-pointer whitespace-nowrap tabular-nums"
          >
            <Scale className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Compare stays ({items.length}/3)</span>
          </button>
        </div>
      </div>
    </div>
  );
}
