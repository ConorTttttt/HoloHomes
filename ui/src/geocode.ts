/**
 * Turns free text (a postcode, city, or address) into coordinates via Photon
 * (https://photon.komoot.io), a free OpenStreetMap geocoder that can be called from the browser.
 *
 * Whatever is typed is sent to a third party, and for a host that can be their home address. So
 * nothing is sent until the user submits a search, the UI says where it goes, and points picked
 * on the map are never looked up.
 *
 * The public instance is rate-limited and meant for light, interactive use; a production
 * deployment should run its own.
 */

const PHOTON_URL = 'https://photon.komoot.io';

type PhotonProperties = {
  name?: string;
  street?: string;
  city?: string;
  county?: string;
  state?: string;
  country?: string;
  postcode?: string;
};

type PhotonFeature = {
  properties: PhotonProperties;
  geometry: { coordinates: [number, number] }; // [lng, lat]
};

type PhotonResponse = { features: PhotonFeature[] };

export type Place = { label: string; lat: number; lng: number };

function formatLabel(p: PhotonProperties): string {
  const parts = [p.name, p.street, p.city ?? p.county, p.state, p.postcode, p.country].filter(
    (part): part is string => !!part,
  );
  // A city-level result often repeats its name as the city too; keep only the first of any duplicate.
  return [...new Set(parts)].join(', ');
}

function toPlace(feature: PhotonFeature): Place {
  const [lng, lat] = feature.geometry.coordinates;
  return { label: formatLabel(feature.properties) || `${lat.toFixed(5)}, ${lng.toFixed(5)}`, lat, lng };
}

/** Looks up a postcode, city name, or address. Empty on no match; throws on a network error. */
export async function searchPlaces(query: string, limit = 5, signal?: AbortSignal): Promise<Place[]> {
  const url = `${PHOTON_URL}/api/?q=${encodeURIComponent(query)}&limit=${limit}`;
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(`Geocoding search failed (${response.status})`);
  const data = (await response.json()) as PhotonResponse;
  return data.features.map(toPlace);
}
