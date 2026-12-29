import { Loader2 } from 'lucide-react';

type PropertyVisibilityToggleProps = {
  listingHash: string;
  title: string;
  isLive: boolean;
  busy?: boolean;
  onToggle: () => void;
};

/**
 * Accessible visibility switch for a hosted property.
 * - Live (`Active`): green switch ON, green status dot, "Live on HoloHomes".
 * - Hidden (`Archived`): grey switch OFF, amber status dot, "Hidden from guests".
 */
export function PropertyVisibilityToggle({
  listingHash,
  title,
  isLive,
  busy = false,
  onToggle,
}: PropertyVisibilityToggleProps) {
  const statusLabel = isLive ? 'Live on HoloHomes' : 'Hidden from guests';

  return (
    <div className="flex items-center justify-between gap-3">
      <div
        data-testid={`visibility-status-${listingHash}`}
        className="inline-flex items-center gap-2"
      >
        <span
          aria-hidden="true"
          data-testid={`visibility-indicator-${listingHash}`}
          className={`h-2.5 w-2.5 shrink-0 rounded-full ${
            isLive ? 'bg-[#1F6E4A]' : 'bg-[#D97706]'
          }`}
        />
        <span
          className={`text-xs font-semibold ${
            isLive ? 'text-[#1F6E4A]' : 'text-[#92400E]'
          }`}
        >
          {statusLabel}
        </span>
      </div>

      <button
        type="button"
        role="switch"
        aria-checked={isLive}
        aria-label={`${title} visibility: ${statusLabel}`}
        data-testid={`visibility-toggle-${listingHash}`}
        disabled={busy}
        onClick={onToggle}
        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2B2320] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60 cursor-pointer motion-reduce:transition-none ${
          isLive
            ? 'border-[#1F6E4A] bg-[#1F6E4A]'
            : 'border-[#78716C] bg-[#9A9387]'
        }`}
      >
        <span className="sr-only">
          {isLive ? `Hide ${title} from guests` : `Show ${title} on HoloHomes`}
        </span>
        {busy ? (
          <Loader2
            className="mx-auto h-3.5 w-3.5 animate-spin text-white motion-reduce:animate-none"
            aria-hidden="true"
          />
        ) : (
          <span
            aria-hidden="true"
            className={`pointer-events-none inline-block h-4 w-4 rounded-full bg-white shadow-xs transition-transform motion-reduce:transition-none ${
              isLive ? 'translate-x-5.5' : 'translate-x-1'
            }`}
          />
        )}
      </button>
    </div>
  );
}
