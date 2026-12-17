/**
 * A listing's public area, computed exactly as the rentals zome does (crates/geo_utils
 * `public_area`): the H3 cell of the given resolution that holds the home, its centre rounded to
 * six decimals, and the distance from that centre to the cell's farthest corner.
 *
 * The listing record publishes only the centre and the cell. Nothing here can recover the home
 * from them; this module exists so the map and the browser mock agree with the zome.
 */
import { cellToBoundary, cellToLatLng, getResolution, isValidCell, latLngToCell } from 'h3-js';
import type { GeoPoint } from '../adapters/HoloHomesAdapter';
import {
  DEFAULT_PUBLIC_AREA_RESOLUTION,
  type PublicAreaResolution,
  type PublicLocationEncoding,
} from '../adapters/privateLocation';
import { encodeGeohash, haversineKm } from './geo';

export const PUBLIC_AREA_RESOLUTIONS: readonly PublicAreaResolution[] = [7, 6, 5];
/** Matches LISTING_GEOHASH_PRECISION in the zome: the geohash of the (public) centre. */
export const LISTING_GEOHASH_PRECISION = 9;

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

export function isPublicAreaResolution(r: number): r is PublicAreaResolution {
  return (PUBLIC_AREA_RESOLUTIONS as readonly number[]).includes(r);
}

export type PublicArea = {
  cell: string;
  resolution: PublicAreaResolution;
  centre: GeoPoint;
  radiusKm: number;
};

/** The public area of an H3 cell; null when the cell is not a public area resolution. */
export function publicAreaOfCell(cell: string): PublicArea | null {
  if (!isValidCell(cell)) return null;
  const resolution = getResolution(cell);
  if (!isPublicAreaResolution(resolution)) return null;
  const [lat, lng] = cellToLatLng(cell);
  const centre = { lat: round6(lat), lng: round6(lng) };
  const radiusKm = Math.max(...cellToBoundary(cell).map(([vLat, vLng]) => haversineKm(centre, { lat: vLat, lng: vLng })));
  return { cell, resolution, centre, radiusKm };
}

export function publicArea(exact: GeoPoint, resolution: PublicAreaResolution = DEFAULT_PUBLIC_AREA_RESOLUTION): PublicArea {
  return publicAreaOfCell(latLngToCell(exact.lat, exact.lng, resolution))!;
}

export function publicLocationEncoding(
  exact: GeoPoint,
  resolution: PublicAreaResolution = DEFAULT_PUBLIC_AREA_RESOLUTION,
): PublicLocationEncoding {
  const area = publicArea(exact, resolution);
  return {
    geohash: encodeGeohash(area.centre.lat, area.centre.lng, LISTING_GEOHASH_PRECISION),
    h3_cell: area.cell,
    public_area_resolution: area.resolution,
    public_centre: area.centre,
    radius_km: area.radiusKm,
  };
}

export function isWithinPublicArea(exact: GeoPoint, cell: string): boolean {
  const area = publicAreaOfCell(cell);
  return area !== null && latLngToCell(exact.lat, exact.lng, area.resolution) === cell;
}
