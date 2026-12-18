/**
 * Public location privacy levels, rural area detection, coarse public area labelling,
 * and search radius/distance helpers aligned with `crates/geo_utils` and `ui/src/lib/publicArea.ts`.
 */
import type { PlaceAddress } from '../../lib/geocode';
import { MAX_SEARCH_RADIUS_KM } from '../../lib/geo';
import { PUBLIC_AREA_RESOLUTIONS } from '../../lib/publicArea';
import type { PublicAreaResolution } from '../../adapters/privateLocation';

export type PublicPrivacyLevelInfo = {
  resolution: PublicAreaResolution;
  title: string;
  label: string;
  shortLabel: string;
  approxKm2: number;
  guidance: string;
  ruralRecommended: boolean;
};

const LEVEL_METADATA: Record<PublicAreaResolution, Omit<PublicPrivacyLevelInfo, 'resolution'>> = {
  7: {
    title: 'Neighbourhood',
    label: 'Neighbourhood — approximately 5 km²',
    shortLabel: 'Neighbourhood (~5 km²)',
    approxKm2: 5.2,
    guidance: 'Best for towns and cities where a 5 km² cell covers many nearby homes.',
    ruralRecommended: false,
  },
  6: {
    title: 'Wider local area',
    label: 'Wider local area — approximately 36 km²',
    shortLabel: 'Wider local area (~36 km²)',
    approxKm2: 36,
    guidance: 'Recommended for villages, sparse suburbs, and rural homes.',
    ruralRecommended: true,
  },
  5: {
    title: 'Regional area',
    label: 'Regional area — approximately 250 km²',
    shortLabel: 'Regional area (~250 km²)',
    approxKm2: 253,
    guidance: 'Recommended for isolated rural properties where smaller areas could identify a single home.',
    ruralRecommended: true,
  },
};

/** Ordered list of backend-supported public location privacy levels. */
export const PUBLIC_PRIVACY_LEVELS: readonly PublicPrivacyLevelInfo[] = PUBLIC_AREA_RESOLUTIONS.map(
  (resolution) => ({
    resolution,
    ...LEVEL_METADATA[resolution],
  }),
);

export function getPublicPrivacyLevel(resolution: number | undefined | null): PublicPrivacyLevelInfo {
  if (resolution === 5 || resolution === 6 || resolution === 7) {
    return PUBLIC_PRIVACY_LEVELS.find((l) => l.resolution === resolution) ?? PUBLIC_PRIVACY_LEVELS[0];
  }
  return PUBLIC_PRIVACY_LEVELS[0];
}

const RURAL_PLACE_TYPES = new Set([
  'hamlet',
  'isolated_dwelling',
  'farm',
  'farmyard',
  'croft',
  'village',
  'allotments',
  'meadow',
  'forest',
  'wood',
  'heath',
  'moor',
  'peak',
]);

const VERY_SPARSE_TYPES = new Set(['hamlet', 'isolated_dwelling', 'farm', 'farmyard', 'croft']);

export type RuralDetectionResult = {
  isRural: boolean;
  recommendedResolution: PublicAreaResolution;
  message: string;
};

/**
 * Heuristic check for sparse or rural areas (PROPERTY_PRIVACY.md F3).
 * Never guarantees anonymity; informs hosts before publishing because resolution is immutable.
 */
export function detectRuralLocation(
  address: PlaceAddress | null | undefined,
  placeType?: string | null,
): RuralDetectionResult {
  const normType = placeType?.trim().toLowerCase() ?? '';
  if (VERY_SPARSE_TYPES.has(normType)) {
    return {
      isRural: true,
      recommendedResolution: 5,
      message:
        'This looks like a sparse rural location. Even a 5 km² or 36 km² area can sometimes identify an isolated home — consider choosing the Regional area (about 250 km²).',
    };
  }
  if (RURAL_PLACE_TYPES.has(normType) || (address && !address.city && Boolean(address.region || address.country))) {
    return {
      isRural: true,
      recommendedResolution: 6,
      message:
        'This appears to be a village or rural location where fewer homes share one area. Consider choosing Wider local area (~36 km²) or Regional area (~250 km²).',
    };
  }
  return {
    isRural: false,
    recommendedResolution: 7,
    message:
      'Sparse rural areas may still allow individual properties to be identified if few homes share the same area. Choose a wider area if your home sits apart from neighbours.',
  };
}

const UK_POSTCODE_RE = /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi;
const NUMERIC_POSTCODE_RE = /\b\d{4,6}(?:-\d{3,4})?\b/g;
const STREET_PREFIX_RE = /^\s*\d+[a-zA-Z]?(?:[-/]\d+[a-zA-Z]?)?\s+/;
const STREET_WORD_RE =
  /\b(?:street|st|road|rd|avenue|ave|lane|ln|drive|dr|close|court|way|alley|rua|travessa|calle|straße|strasse)\b/i;

function stripPreciseTokens(part: string): string {
  return part
    .replace(UK_POSTCODE_RE, '')
    .replace(NUMERIC_POSTCODE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Formats a public area label that never reveals more geographical precision than the chosen
 * H3 resolution and never publishes street names, house numbers, or postal codes.
 */
export function formatPublicAreaLabel(
  address: PlaceAddress | null | undefined,
  fallbackLabel: string,
  resolution: PublicAreaResolution,
  placeType?: string | null,
): string {
  const parts: string[] = [];
  const pushUnique = (raw: string | undefined) => {
    const cleaned = raw ? stripPreciseTokens(raw) : '';
    if (!cleaned) return;
    if (STREET_PREFIX_RE.test(cleaned) || STREET_WORD_RE.test(cleaned)) return;
    if (!parts.some((p) => p.toLowerCase() === cleaned.toLowerCase())) {
      parts.push(cleaned);
    }
  };

  if (address && (address.city || address.region || address.country)) {
    const normType = placeType?.trim().toLowerCase() ?? '';
    if (resolution === 7) {
      // Omit hyper-local hamlet/farm names at neighbourhood resolution too.
      if (address.neighbourhood && !VERY_SPARSE_TYPES.has(normType)) {
        pushUnique(address.neighbourhood);
      }
      pushUnique(address.city ?? address.region);
      pushUnique(address.country);
    } else if (resolution === 6) {
      pushUnique(address.city ?? address.region);
      if (!address.city && address.region) pushUnique(address.region);
      pushUnique(address.country);
    } else {
      // Resolution 5 (~250 km²): region + country (or city + country when region unavailable)
      pushUnique(address.region ?? address.city);
      pushUnique(address.country);
    }
    if (parts.length > 0) return parts.join(', ');
  }

  // Fallback parsing of a pre-formatted label, dropping precise segments when coarser
  const segments = fallbackLabel
    .split(',')
    .map((s) => stripPreciseTokens(s))
    .filter((s) => s.length > 0 && !STREET_PREFIX_RE.test(s) && !STREET_WORD_RE.test(s));
  if (segments.length === 0) return '';
  if (resolution === 7) return segments.slice(-3).join(', ');
  if (resolution === 6) return segments.slice(-2).join(', ');
  return segments.slice(-2).join(', ');
}

/**
 * Checks user-authored public text (title, description, or custom label) for accidental
 * postcodes or street-number patterns so the host gets a helpful privacy warning.
 */
export function hasPreciseLocationWarning(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (UK_POSTCODE_RE.test(trimmed)) {
    UK_POSTCODE_RE.lastIndex = 0;
    return 'Avoid including postal codes in public listing text.';
  }
  UK_POSTCODE_RE.lastIndex = 0;
  if (/\b\d{1,4}\s+[A-Za-z]+\s+(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Drive|Dr|Rua|Calle)\b/i.test(trimmed)) {
    return 'Avoid including street names or house numbers in public listing text.';
  }
  return null;
}

/** Formats public search distance honestly as approximate (to the public area centre). */
export function formatApproximateDistance(km: number): string {
  if (!Number.isFinite(km) || km < 0) return 'about — km';
  if (km < 1) return 'about < 1 km';
  return `about ${km.toFixed(1)} km`;
}

/**
 * Small radius searches (< 5 km) expand by ~1.5 km so homes near the edge of a public
 * resolution-7 cell are still discovered (PROPERTY_PRIVACY.md F2).
 */
export function effectivePublicSearchRadiusKm(requestedKm: number): number {
  const safe = Number.isFinite(requestedKm) && requestedKm > 0 ? requestedKm : 1;
  const adjusted = safe < 5 ? safe + 1.5 : safe;
  return Math.min(adjusted, MAX_SEARCH_RADIUS_KM);
}
