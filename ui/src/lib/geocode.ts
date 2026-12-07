/**
 * Pure-browser geocoding client backed by Komoot's Photon API (OpenStreetMap data).
 * - `searchPlaces` prioritizes cities, localities, districts, and countries first so
 *   destination queries like "Bar" rank major destinations like Barcelona first.
 * - `reverseGeocode` formats clean city/neighbourhood labels rather than arbitrary nearby
 *   shops or galleries.
 */

export type Place = {
  label: string;
  lat: number;
  lng: number;
  extent?: [number, number, number, number];
};

export const POPULAR_PLACES: Place[] = [
  { label: 'Lisbon, Portugal', lat: 38.7075, lng: -9.1364 },
  { label: 'London, United Kingdom', lat: 51.5245, lng: -0.0754 },
  { label: 'Edinburgh, Scotland', lat: 55.9533, lng: -3.1883 },
  { label: 'Cornwall, United Kingdom', lat: 50.2146, lng: -5.4832 },
  { label: 'Barcelona, Spain', lat: 41.3924, lng: 2.1649 },
  { label: 'Amsterdam, Netherlands', lat: 52.3738, lng: 4.8832 },
];

const PHOTON_URL = 'https://photon.komoot.io';

export type PhotonFeatureProperties = {
  name?: string;
  street?: string;
  housenumber?: string;
  city?: string;
  town?: string;
  village?: string;
  district?: string;
  locality?: string;
  county?: string;
  state?: string;
  country?: string;
  type?: string;
  osm_key?: string;
  osm_value?: string;
};

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties?: PhotonFeatureProperties;
};

const NON_PLACE_OSM_KEYS = new Set([
  'shop',
  'amenity',
  'tourism',
  'leisure',
  'office',
  'craft',
  'building',
  'highway',
  'historic',
  'healthcare',
  'railway',
  'public_transport',
]);

const ADMINISTRATIVE_TYPES = new Set([
  'city',
  'town',
  'village',
  'locality',
  'district',
  'borough',
  'suburb',
  'county',
  'state',
  'country',
]);

function dedupeLabelParts(parts: (string | undefined)[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of parts) {
    const trimmed = raw?.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out.join(', ');
}

function formatSearchLabel(p: PhotonFeatureProperties): string {
  const street = p.street ? (p.housenumber ? `${p.street} ${p.housenumber}` : p.street) : undefined;
  const locality = p.city ?? p.town ?? p.village ?? p.locality ?? p.county;
  return dedupeLabelParts([p.name, street, p.district, locality, p.state, p.country]);
}

/**
 * Formats a clean area label for reverse-geocoded search centres:
 * strips arbitrary shop/gallery/amenity POI names in favour of neighbourhood + city + country
 * (e.g., "Lisbon, Portugal" or "Baixa, Lisbon, Portugal").
 */
export function formatAreaLabel(p: PhotonFeatureProperties): string {
  const city = p.city ?? p.town ?? p.village ?? p.county;
  const isPoi =
    (p.osm_key !== undefined && NON_PLACE_OSM_KEYS.has(p.osm_key)) ||
    (p.type !== undefined && !ADMINISTRATIVE_TYPES.has(p.type));

  const area = p.district ?? p.locality;
  const primaryName = !isPoi ? p.name : undefined;

  if (city && p.country) {
    // Prefer "City, Country" or "Neighbourhood, City, Country" when neighbourhood is distinct
    if (area && area.toLowerCase() !== city.toLowerCase() && area.length <= 28) {
      return dedupeLabelParts([area, city, p.country]);
    }
    return dedupeLabelParts([city, p.country]);
  }

  const fallback = dedupeLabelParts([primaryName, area, city, p.state, p.country]);
  return fallback || dedupeLabelParts([p.name, p.country]);
}

function parseFeatures(features: PhotonFeature[] | undefined): Place[] {
  const out: Place[] = [];
  for (const f of features ?? []) {
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const label = formatSearchLabel(f.properties ?? {});
    if (!label) continue;
    out.push({ label, lat: coords[1], lng: coords[0] });
  }
  return out;
}

export async function searchPlaces(
  query: string,
  limit = 6,
  signal?: AbortSignal,
): Promise<Place[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  // Query major destinations (cities, localities, districts, countries) first
  const layerParams = 'layer=city&layer=locality&layer=district&layer=country';
  const primaryUrl = `${PHOTON_URL}/api/?q=${encodeURIComponent(trimmed)}&limit=${limit}&${layerParams}`;

  const primaryRes = await fetch(primaryUrl, { signal });
  if (!primaryRes.ok) throw new Error(`Geocoder returned HTTP ${primaryRes.status}`);
  const primaryData = (await primaryRes.json()) as { features?: PhotonFeature[] };
  const primaryPlaces = parseFeatures(primaryData.features);

  if (primaryPlaces.length >= Math.min(3, limit)) {
    return primaryPlaces.slice(0, limit);
  }

  // Fallback to unrestricted Photon search for street addresses, postcodes, or small villages
  const fallbackUrl = `${PHOTON_URL}/api/?q=${encodeURIComponent(trimmed)}&limit=${limit}`;
  const fallbackRes = await fetch(fallbackUrl, { signal });
  if (!fallbackRes.ok) {
    return primaryPlaces;
  }
  const fallbackData = (await fallbackRes.json()) as { features?: PhotonFeature[] };
  const fallbackPlaces = parseFeatures(fallbackData.features);

  const merged: Place[] = [...primaryPlaces];
  const seen = new Set(primaryPlaces.map((p) => p.label.toLowerCase()));
  for (const place of fallbackPlaces) {
    if (merged.length >= limit) break;
    const key = place.label.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(place);
    }
  }
  return merged;
}

export async function reverseGeocode(
  lat: number,
  lng: number,
  signal?: AbortSignal,
): Promise<string | null> {
  const url = `${PHOTON_URL}/reverse?lat=${lat}&lon=${lng}&limit=3`;
  const res = await fetch(url, { signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { features?: PhotonFeature[] };
  const features = data.features ?? [];
  if (features.length === 0) return null;

  // Prefer the first feature that yields a clean city/area label
  for (const f of features) {
    const label = formatAreaLabel(f.properties ?? {});
    if (label) return label;
  }
  return null;
}
