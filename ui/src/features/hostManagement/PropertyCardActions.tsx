import { useEffect, useRef, useState } from 'react';
import {
  Calendar,
  CalendarCheck2,
  ChevronRight,
  Eye,
  Lock,
  MapPin,
  MoreVertical,
  Pencil,
  Tag,
} from 'lucide-react';
import type { ActionHash } from '../../adapters/HoloHomesAdapter';

type PropertyCardActionsProps = {
  listingHash: ActionHash;
  listingTitle: string;
  pricingSummary: string;
  reservationCount: number;
  onEditProperty: () => void;
  onManagePricing: () => void;
  onCheckInArrival: () => void;
  onPreviewAsGuest: () => void;
  onManageAvailability: () => void;
  onViewReservations: () => void;
  onReplaceLocation: () => void;
};

/**
 * Organised property management actions avoiding card overcrowding:
 * - Prominent Pricing & offers strip + primary actions (`Edit property`, `Check-in & arrival`, `Preview as guest`)
 * - Accessible overflow menu (`Manage availability`, `View reservations`, `Replace at new location`)
 */
export function PropertyCardActions({
  listingHash,
  listingTitle,
  pricingSummary,
  reservationCount,
  onEditProperty,
  onManagePricing,
  onCheckInArrival,
  onPreviewAsGuest,
  onManageAvailability,
  onViewReservations,
  onReplaceLocation,
}: PropertyCardActionsProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setMenuOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleEscape);
    };
  }, [menuOpen]);

  return (
    <div className="mt-4 space-y-2.5">
      {/* Highlighted Pricing & offers bar */}
      <button
        type="button"
        data-testid={`manage-pricing-${listingHash}`}
        onClick={onManagePricing}
        className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#B86B21]/40 bg-[#F4EDE4]/70 px-4 py-2.5 text-left transition-colors hover:bg-[#F4EDE4] cursor-pointer"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Tag className="h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-[#231D1A]">
              Manage pricing &amp; offers
            </span>
            <span className="block truncate text-[11px] text-[#6B625C]">
              {pricingSummary}
            </span>
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
      </button>

      {/* Check-in & arrival quick action */}
      <button
        type="button"
        data-testid={`manage-arrival-${listingHash}`}
        onClick={onCheckInArrival}
        className="flex w-full items-center justify-between gap-3 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-4 py-2.5 text-left transition-colors hover:bg-[#F4EDE4] cursor-pointer"
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <Lock className="h-4 w-4 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-[#231D1A]">
              Check-in &amp; arrival
            </span>
            <span className="block truncate text-[11px] text-[#6B625C]">
              Private address, parking &amp; access codes
            </span>
          </span>
        </span>
        <ChevronRight className="h-4 w-4 shrink-0 text-[#6B625C]" aria-hidden="true" />
      </button>

      {/* Primary footer actions + overflow menu */}
      <div className="flex items-center justify-between gap-2 pt-1.5 md:flex-wrap md:border-t md:border-[#F0EAE1]">
        <div className="flex flex-1 items-center gap-2 md:flex-none md:flex-wrap">
          <button
            type="button"
            data-testid={`edit-property-${listingHash}`}
            onClick={onEditProperty}
            className="inline-flex items-center min-h-11 flex-1 justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs md:min-h-0 md:flex-none font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
          >
            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Edit<span className="sr-only md:not-sr-only"> property</span></span>
          </button>

          <button
            type="button"
            data-testid={`preview-as-guest-${listingHash}`}
            onClick={onPreviewAsGuest}
            className="inline-flex items-center min-h-11 flex-1 justify-center gap-1.5 whitespace-nowrap rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs md:min-h-0 md:flex-none font-semibold text-[#B86B21] hover:bg-[#F4EDE4] hover:text-[#9A5718] cursor-pointer"
          >
            <Eye className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Preview<span className="sr-only md:not-sr-only"> as guest</span></span>
          </button>
        </div>

        {/* Accessible overflow menu */}
        <div className="relative" ref={menuContainerRef}>
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label={`More actions for ${listingTitle}`}
            data-testid={`property-more-actions-${listingHash}`}
            onClick={() => setMenuOpen((prev) => !prev)}
            className="inline-flex items-center min-h-11 min-w-11 justify-center gap-1 rounded-xl border border-[#E8E2D9] bg-white px-2.5 py-2 md:min-h-0 text-xs font-semibold text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <MoreVertical className="h-3.5 w-3.5" aria-hidden="true" />
            <span className="sr-only sm:not-sr-only">More</span>
          </button>

          {menuOpen && (
            <div
              role="menu"
              aria-label={`Property actions for ${listingTitle}`}
              data-testid={`property-more-menu-${listingHash}`}
              className="absolute right-0 bottom-full z-30 mb-1.5 w-56 rounded-xl border border-[#E8E2D9] bg-white p-1.5 shadow-[0_12px_32px_rgba(35,29,26,0.14)]"
            >
              <button
                type="button"
                role="menuitem"
                data-testid={`menu-availability-${listingHash}`}
                onClick={() => {
                  setMenuOpen(false);
                  onManageAvailability();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-3 text-left text-xs md:py-2 font-medium text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <Calendar className="h-3.5 w-3.5 shrink-0 text-[#6B625C]" aria-hidden="true" />
                <span>Manage availability</span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-testid={`menu-reservations-${listingHash}`}
                onClick={() => {
                  setMenuOpen(false);
                  onViewReservations();
                }}
                className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-3 text-left text-xs md:py-2 font-medium text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <CalendarCheck2
                    className="h-3.5 w-3.5 shrink-0 text-[#6B625C]"
                    aria-hidden="true"
                  />
                  <span>View reservations</span>
                </span>
                <span className="rounded-full bg-[#F4EDE4] px-1.5 py-0.5 text-[10px] font-semibold text-[#231D1A] tabular-nums">
                  {reservationCount}
                </span>
              </button>

              <button
                type="button"
                role="menuitem"
                data-testid={`menu-replace-${listingHash}`}
                onClick={() => {
                  setMenuOpen(false);
                  onReplaceLocation();
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-3 text-left text-xs md:py-2 font-medium text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
              >
                <MapPin className="h-3.5 w-3.5 shrink-0 text-[#6B625C]" aria-hidden="true" />
                <span>Replace at new location</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
