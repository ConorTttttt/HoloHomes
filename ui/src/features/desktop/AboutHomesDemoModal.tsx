import { X } from 'lucide-react';
import type { DesktopInfo } from './desktopBridge';

export interface AboutHomesDemoModalProps {
  open: boolean;
  info: DesktopInfo | null;
  onClose: () => void;
}

export function AboutHomesDemoModal({ open, info, onClose }: AboutHomesDemoModalProps) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="about-homesdemo-title"
    >
      <div className="w-full max-w-md rounded-t-3xl sm:rounded-2xl border border-[#E8E2D9] bg-white p-6 shadow-xl space-y-4 text-[#231D1A]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9A5718]">
              Peer-to-peer accommodation
            </p>
            <h2 id="about-homesdemo-title" className="font-editorial text-2xl font-semibold">
              HomesDemo Desktop
            </h2>
            <p className="text-xs text-[#6B625C]">
              Version {info?.appVersion ?? '0.1.0-alpha.3'} ({info?.platform ?? 'linux'}-{info?.arch ?? 'x64'})
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close About dialog"
            className="rounded-xl p-1.5 text-[#6B625C] hover:bg-[#FAF9F6] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="text-xs leading-relaxed text-[#6B625C]">
          HomesDemo runs your own local Holochain node alongside an optional Unyt test wallet.
          Test communities use HHT test credits with no monetary value and a trusted test escrow
          executor.
        </p>

        <div className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3 text-[11px] space-y-1 text-[#6B625C]">
          <div>
            <span className="font-semibold text-[#231D1A]">Shell:</span> Electron{' '}
            {info?.electronVersion ?? 'n/a'} (MIT)
          </div>
          <div>
            <span className="font-semibold text-[#231D1A]">Runtime:</span>{' '}
            {info?.runtime?.version ?? 'Holochain 0.7.1'} (CAL-1.0)
          </div>
          <div>
            <span className="font-semibold text-[#231D1A]">Unyt wallet:</span>{' '}
            {info?.compatibility.unytTag ?? 'v1.0.0-dev.1'} ({info?.compatibility.unytLicence ?? 'FSL-1.1-ALv2'}, downloaded separately &amp; SHA-256 verified)
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-9 items-center rounded-xl bg-[#231D1A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3A302B] cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
