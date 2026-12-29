import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, EyeOff, Loader2, ShieldCheck, X } from 'lucide-react';
import { PhotoImg } from '../../components/PhotoImg';
import type { ListingView } from '../../adapters/HoloHomesAdapter';
import type { ReplacedListingMeta } from './replacedListings';

type HidePropertyModalProps = {
  listing: ListingView | null;
  coverUrl: string;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
};

/**
 * Explicit confirmation dialog shown when switching a visible property OFF.
 * Pressing Escape, clicking outside, or selecting Cancel preserves current visibility.
 */
export function HidePropertyModal({
  listing,
  coverUrl,
  submitting,
  onCancel,
  onConfirm,
}: HidePropertyModalProps) {
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!listing) return;
    cancelBtnRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) {
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [listing, submitting, onCancel]);

  if (!listing) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="hide-property-modal-title"
      data-testid="hide-property-modal"
      className="fixed inset-0 z-[70] flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="w-full max-w-lg rounded-t-3xl border border-[#E8E2D9] bg-white p-6 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
              <EyeOff className="h-4.5 w-4.5" aria-hidden="true" />
            </span>
            <h2
              id="hide-property-modal-title"
              className="font-editorial text-xl font-semibold text-[#231D1A]"
            >
              Hide your property?
            </h2>
          </div>

          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            aria-label="Close hide property confirmation"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] disabled:opacity-50 cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        {/* Property identity preview */}
        <div className="mt-4 flex items-center gap-3.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3">
          <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-[#EFECE5]">
            <PhotoImg
              storageUrl={coverUrl}
              alt={listing.listing.title}
              className="h-full w-full object-cover"
            />
          </div>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-[#231D1A]">
              {listing.listing.title}
            </p>
            {listing.listing.extras?.neighborhood && (
              <p className="truncate text-xs text-[#6B625C]">
                {listing.listing.extras.neighborhood}
              </p>
            )}
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-[#231D1A]">
          Your property will no longer appear in search results or on the marketplace map.
        </p>

        <ul className="mt-3 space-y-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-4 py-3 text-xs leading-relaxed text-[#231D1A]">
          <li className="flex items-start gap-2">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#B86B21]" aria-hidden="true" />
            <span>Guests cannot make new booking requests.</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1F6E4A]" aria-hidden="true" />
            <span>Existing reservations and escrow agreements will remain unaffected.</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1F6E4A]" aria-hidden="true" />
            <span>Reviews, prices and property details will be preserved.</span>
          </li>
          <li className="flex items-start gap-2">
            <span className="mt-1 h-1.5 w-1.5 shrink-0 rounded-full bg-[#1F6E4A]" aria-hidden="true" />
            <span>The property can be made visible again at any time.</span>
          </li>
        </ul>

        <p className="mt-3 flex items-start gap-2 text-[11px] leading-relaxed text-[#6B625C]">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6B625C]" aria-hidden="true" />
          <span>
            Hiding updates your listing status so peers exclude it from discovery; previously
            published Holochain records remain in network history and updates may take a brief
            moment to propagate.
          </span>
        </p>

        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button
            ref={cancelBtnRef}
            type="button"
            disabled={submitting}
            data-testid="cancel-hide-property"
            onClick={onCancel}
            className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2.5 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submitting}
            data-testid="confirm-hide-property"
            onClick={() => void onConfirm()}
            className="inline-flex items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer"
          >
            {submitting && (
              <Loader2
                className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
            <span>Hide property</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

type RestoreReplacedPropertyModalProps = {
  target: { item: ListingView; info: ReplacedListingMeta } | null;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => Promise<void> | void;
};

/**
 * Safeguard modal shown when restoring a property that was archived because a replacement
 * listing was published at a new location.
 */
export function RestoreReplacedPropertyModal({
  target,
  submitting,
  onCancel,
  onConfirm,
}: RestoreReplacedPropertyModalProps) {
  useEffect(() => {
    if (!target) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [target, submitting, onCancel]);

  if (!target) return null;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="restore-replaced-title"
      data-testid="restore-replaced-modal"
      className="fixed inset-0 z-[70] flex items-end justify-center bg-[#2B2320]/45 backdrop-blur-[2px] sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-t-3xl border border-[#E8E2D9] bg-white p-6 shadow-2xl sm:rounded-2xl">
        <div className="flex items-start gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FEF3C7] text-[#B45309]">
            <AlertTriangle className="h-4.5 w-4.5" aria-hidden="true" />
          </span>
          <div>
            <h2
              id="restore-replaced-title"
              className="font-editorial text-lg font-semibold text-[#231D1A]"
            >
              Restore a replaced property?
            </h2>
            <p className="mt-1.5 text-xs leading-relaxed text-[#6B625C]">
              <strong className="text-[#231D1A]">{target.item.listing.title}</strong> was
              archived when you published its replacement listing{' '}
              <strong className="text-[#231D1A]">“{target.info.replacedByTitle}”</strong>.
              Making it visible again will let guests discover and book both listings separately.
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button
            type="button"
            disabled={submitting}
            data-testid="cancel-restore-replaced"
            onClick={onCancel}
            className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-50 cursor-pointer"
          >
            Keep hidden
          </button>
          <button
            type="button"
            disabled={submitting}
            data-testid="confirm-restore-replaced"
            onClick={() => void onConfirm()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1F6E4A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#18583B] disabled:opacity-60 cursor-pointer"
          >
            {submitting && (
              <Loader2
                className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
            <span>Make visible anyway</span>
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
