import { AlertTriangle, Eye, Lock, Shield } from 'lucide-react';
import { PropertyAreaMap } from '../../components/PropertyAreaMap';
import { publicArea } from '../../lib/publicArea';
import type { GeoPoint, PublicAreaResolution } from '../../adapters';
import type { PlaceAddress } from '../../lib/geocode';
import {
  PUBLIC_PRIVACY_LEVELS,
  detectRuralLocation,
  formatPublicAreaLabel,
} from './publicPrivacy';

type PublicPrivacySelectorProps = {
  point: GeoPoint;
  address: PlaceAddress | null;
  fallbackLabel: string;
  placeType?: string | null;
  resolution: PublicAreaResolution;
  onChangeResolution: (resolution: PublicAreaResolution) => void;
};

export function PublicPrivacySelector({
  point,
  address,
  fallbackLabel,
  placeType,
  resolution,
  onChangeResolution,
}: PublicPrivacySelectorProps) {
  const rural = detectRuralLocation(address, placeType);
  const publicLabel = formatPublicAreaLabel(address, fallbackLabel, resolution, placeType);
  const area = publicArea(point, resolution);

  return (
    <section
      data-testid="public-privacy-selector"
      aria-labelledby="public-privacy-heading"
      className="space-y-4 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id="public-privacy-heading" className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#231D1A]">
            <Shield className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            Public location privacy level
          </h3>
          <p className="mt-1 text-xs text-[#6B625C]">
            Choose how large a public area appears on Explore and on your listing page. Your exact pin stays private on
            your device until a booking is confirmed.
          </p>
        </div>
      </div>

      {/* Supported public location resolutions */}
      <div role="radiogroup" aria-label="Public location privacy level" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {PUBLIC_PRIVACY_LEVELS.map((level) => {
          const selected = resolution === level.resolution;
          const recommended = rural.isRural && level.resolution === rural.recommendedResolution;
          return (
            <button
              key={level.resolution}
              type="button"
              role="radio"
              aria-checked={selected}
              data-testid={`privacy-resolution-${level.resolution}`}
              onClick={() => onChangeResolution(level.resolution)}
              className={`flex flex-col rounded-xl border p-3 text-left transition-all cursor-pointer ${
                selected
                  ? 'border-[#2B2320] bg-white shadow-xs ring-1 ring-[#2B2320]'
                  : 'border-[#E8E2D9] bg-white/75 hover:border-[#B86B21]/60 hover:bg-white'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-xs font-bold text-[#231D1A]">{level.title}</span>
                {recommended && (
                  <span className="rounded-full bg-[#FEF3C7] px-2 py-0.5 text-[10px] font-semibold text-[#92400E]">
                    Recommended
                  </span>
                )}
              </div>
              <span className="mt-0.5 text-[11px] font-semibold text-[#B86B21]">{level.label}</span>
              <span className="mt-1.5 text-[11px] leading-snug text-[#6B625C]">{level.guidance}</span>
            </button>
          );
        })}
      </div>

      {/* Rural & immutability notices */}
      <div className="space-y-2">
        <div
          data-testid="rural-privacy-notice"
          className={`flex items-start gap-2 rounded-xl border px-3 py-2.5 text-xs ${
            rural.isRural
              ? 'border-[#F59E0B]/45 bg-[#FFFBEB] text-[#92400E]'
              : 'border-[#E8E2D9] bg-white text-[#6B625C]'
          }`}
        >
          <AlertTriangle
            className={`mt-0.5 h-4 w-4 shrink-0 ${rural.isRural ? 'text-[#D97706]' : 'text-[#8A7F78]'}`}
            aria-hidden="true"
          />
          <p className="leading-relaxed">
            {rural.message} Never include street names, house numbers or postcodes in your listing title, description or
            public label.
          </p>
        </div>

        <p
          data-testid="public-area-immutability-notice"
          className="flex items-start gap-2 rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-[11px] leading-relaxed text-[#6B625C]"
        >
          <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6B625C]" aria-hidden="true" />
          <span>
            This public area cannot currently be changed after publishing without creating a replacement listing. Choose
            a wider area now if you want extra privacy.
          </span>
        </p>
      </div>

      {/* Interactive public preview vs separate exact host pin */}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="overflow-hidden rounded-xl border border-[#E8E2D9] bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-[#F0EAE1] px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#231D1A]">
              <Eye className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
              Public preview (anyone)
            </span>
            <span className="text-[10px] font-medium text-[#6B625C] tabular-nums">
              ~{(area.radiusKm * 2).toFixed(1)} km across
            </span>
          </div>
          <PropertyAreaMap
            location={area.centre}
            publicCell={area.cell}
            publicResolution={resolution}
            mode="approximate"
            interactive
            className="h-44 w-full"
            testId="wizard-public-area-preview-map"
          />
          <div className="border-t border-[#F0EAE1] px-3 py-2 text-xs">
            <span className="text-[11px] text-[#6B625C]">Public label shown to guests: </span>
            <strong data-testid="wizard-public-area-label" className="font-semibold text-[#231D1A]">
              {publicLabel || 'Area not named'}
            </strong>
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-[#E8E2D9] bg-white">
          <div className="flex items-center justify-between gap-2 border-b border-[#F0EAE1] px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-[#1F6E4A]">
              <Lock className="h-3.5 w-3.5" aria-hidden="true" />
              Exact pin (private to you)
            </span>
            <span className="text-[10px] font-medium text-[#1F6E4A]">Shared after confirmation</span>
          </div>
          <PropertyAreaMap
            location={point}
            publicCell={area.cell}
            publicResolution={resolution}
            mode="host-preview"
            interactive
            className="h-44 w-full"
            testId="wizard-exact-pin-preview-map"
          />
          <div className="border-t border-[#F0EAE1] px-3 py-2 text-[11px] text-[#6B625C]">
            Your pin sits inside the shaded {resolution === 7 ? '~5 km²' : resolution === 6 ? '~36 km²' : '~250 km²'} public
            area. Guests only see the shaded area until booking confirmation.
          </div>
        </div>
      </div>
    </section>
  );
}
