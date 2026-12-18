/**
 * Pure-browser geocoding client backed by Komoot's Photon API (OpenStreetMap data).
 * - `searchPlaces` prioritizes cities, localities, districts, and countries first so
 *   destination queries like "Bar" rank major destinations like Barcelona first.
 * - `reverseGeocode` formats clean city/neighbourhood labels rather than arbitrary nearby
 *   shops or galleries.
 */

/** The parts of a place, from the geocoder. All optional: rural places often lack some. */
export type PlaceAddress = {
  /** Neighbourhood, district or locality. */
  neighbourhood?: string;
  /** Town, city or village. */
  city?: string;
  region?: string;
  country?: string;
  countryCode?: string;
};

export type PlacePrivateSuggestion = {
  street?: string;
  houseNumber?: string;
  postcode?: string;
};

export type Place = {
  /** What the geocoder matched, possibly a street address: shown to the person searching. */
  label: string;
  lat: number;
  lng: number;
  extent?: [number, number, number, number];
  /** Neighbourhood, town and country only: the label a listing stores and shows publicly. */
  areaLabel?: string;
  address?: PlaceAddress;
  /** Geocoder place classification (e.g. house, city, village, hamlet) for rural detection. */
  placeType?: string;
  /** Private address parts extracted only to prefill the host's private form; never published. */
  privateSuggestion?: PlacePrivateSuggestion;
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
  postcode?: string;
  city?: string;
  town?: string;
  village?: string;
  district?: string;
  locality?: string;
  county?: string;
  state?: string;
  country?: string;
  countrycode?: string;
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

/** The neighbourhood, town and country of a geocoder result (no street or house number). */
export function addressFromProperties(p: PhotonFeatureProperties): PlaceAddress {
  const city = p.city ?? p.town ?? p.village ?? p.county;
  let neighbourhood = p.district ?? p.locality;
  // A city-level result names itself as its district on some records.
  if (neighbourhood && city && neighbourhood.toLowerCase() === city.toLowerCase()) neighbourhood = undefined;
  const clean = (v: string | undefined) => (v && v.trim() ? v.trim() : undefined);
  return {
    neighbourhood: clean(neighbourhood),
    city: clean(city),
    region: clean(p.state),
    country: clean(p.country),
    countryCode: clean(p.countrycode)?.toUpperCase(),
  };
}

/** Country and nation names in English (lower case), to tell a country from a town in a label. */
const COUNTRY_NAMES: Set<string> | null = (() => {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    const set = new Set<string>(['england', 'scotland', 'wales', 'northern ireland', 'usa', 'united states of america', 'uk']);
    const A = 'A'.charCodeAt(0);
    for (let i = 0; i < 26; i++) {
      for (let j = 0; j < 26; j++) {
        const code = String.fromCharCode(A + i, A + j);
        const name = names.of(code);
        if (name && name !== code) set.add(name.toLowerCase());
      }
    }
    return set;
  } catch {
    return null;
  }
})();

export const isCountryName = (name: string): boolean => (COUNTRY_NAMES ? COUNTRY_NAMES.has(name.trim().toLowerCase()) : false);

/**
 * The parts of a stored area label ("Neighbourhood, City, Country" or "City, Country"), for
 * display. A last part that is not a country (as in labels written before countries were
 * required, such as "Alfama, Lisbon") is read as the town, and the country is left unknown.
 * Longer legacy labels keep their last three parts.
 */
export function parseAreaLabel(label: string | null | undefined): PlaceAddress {
  const parts = (label ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return {};
  const last = parts[parts.length - 1];
  const hasCountry = COUNTRY_NAMES ? COUNTRY_NAMES.has(last.toLowerCase()) : parts.length > 1;
  const rest = hasCountry ? parts.slice(0, -1) : parts;
  return {
    neighbourhood: rest.length >= 2 ? rest[rest.length - 2] : undefined,
    city: rest.length >= 1 ? rest[rest.length - 1] : undefined,
    country: hasCountry ? last : undefined,
  };
}

function privateSuggestionFromProperties(p: PhotonFeatureProperties): PlacePrivateSuggestion | undefined {
  const street = p.street?.trim() || undefined;
  const houseNumber = p.housenumber?.trim() || undefined;
  const postcode = p.postcode?.trim() || undefined;
  if (!street && !houseNumber && !postcode) return undefined;
  return { street, houseNumber, postcode };
}

function parseFeatures(features: PhotonFeature[] | undefined): Place[] {
  const out: Place[] = [];
  for (const f of features ?? []) {
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const props = f.properties ?? {};
    const label = formatSearchLabel(props);
    if (!label) continue;
    const areaLabel = formatAreaLabel(props);
    out.push({
      label,
      lat: coords[1],
      lng: coords[0],
      areaLabel: areaLabel || undefined,
      address: addressFromProperties(props),
      placeType: props.osm_value ?? props.type,
      privateSuggestion: privateSuggestionFromProperties(props),
    });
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

/**
 * Address search for a host placing their home: street addresses, postcodes and villages as
 * well as towns, in the geocoder's own ranking (not destinations first, as `searchPlaces`).
 * Throws when the geocoder cannot be reached, so the caller can say so instead of guessing.
 */
export async function searchAddresses(query: string, limit = 6, signal?: AbortSignal): Promise<Place[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];
  // English names, so stored labels read the same for every guest and countries are recognisable.
  const res = await fetch(`${PHOTON_URL}/api/?q=${encodeURIComponent(trimmed)}&limit=${limit}&lang=en`, { signal });
  if (!res.ok) throw new Error(`Geocoder returned HTTP ${res.status}`);
  const data = (await res.json()) as { features?: PhotonFeature[] };
  return parseFeatures(data.features).filter((p) => p.areaLabel);
}

/**
 * The place at a point, with its area label (neighbourhood, town, country) and address parts.
 * Null when the geocoder knows no named place there (open sea, for example); throws when it
 * cannot be reached.
 */
export async function reverseGeocodePlace(lat: number, lng: number, signal?: AbortSignal): Promise<Place | null> {
  const res = await fetch(`${PHOTON_URL}/reverse?lat=${lat}&lon=${lng}&limit=3&lang=en`, { signal });
  if (!res.ok) throw new Error(`Geocoder returned HTTP ${res.status}`);
  const data = (await res.json()) as { features?: PhotonFeature[] };
  for (const f of data.features ?? []) {
    const props = f.properties ?? {};
    const areaLabel = formatAreaLabel(props);
    const address = addressFromProperties(props);
    // A usable place names at least a town or a country.
    if (areaLabel && (address.city || address.country)) {
      return {
        label: areaLabel,
        areaLabel,
        lat,
        lng,
        address,
        placeType: props.osm_value ?? props.type,
        privateSuggestion: privateSuggestionFromProperties(props),
      };
    }
  }
  return null;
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
