/**
 * The approximate public area of a property, for the listing page's map: the listing's public
 * area cell (resolution 7, 6 or 5, chosen by the host and enforced by the zome), drawn as a
 * circle round the cell's centre. The same listing always gives the same area (no random offset
 * that could be averaged away across visits).
 *
 * The listing record itself publishes only this cell and its centre: the home's exact point is
 * never on the DHT (docs/PROPERTY_PRIVACY.md). For an older listing without a public area cell,
 * the area is the resolution 7 cell of its published point.
 */
import { cellToBoundary, cellToLatLng, latLngToCell } from 'h3-js';
import type { GeoPoint } from '../adapters/HoloHomesAdapter';
import { DEFAULT_PUBLIC_AREA_RESOLUTION } from '../adapters/privateLocation';
import { haversineKm } from './geo';
import { publicAreaOfCell } from './publicArea';

/** Never draw a smaller area than this, whatever the cell's shape. */
export const MIN_APPROX_RADIUS_KM = 0.6;
/** The map can zoom in no further than this on an approximate area. */
export const APPROX_AREA_MAX_ZOOM = 14;

export type ApproximateArea = {
  center: GeoPoint;
  radiusKm: number;
  cell: string;
};

/**
 * @param location the listing's published location (its public area centre)
 * @param publicCell the listing's `h3_cell`, when it is a public area cell
 */
export function approximateArea(location: GeoPoint, publicCell?: string | null): ApproximateArea {
  const cell =
    (publicCell && publicAreaOfCell(publicCell)?.cell) ||
    latLngToCell(location.lat, location.lng, DEFAULT_PUBLIC_AREA_RESOLUTION);
  const [lat, lng] = cellToLatLng(cell);
  const center = { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
  // The circle covers the whole cell, so it always contains the property.
  const farthestVertexKm = Math.max(
    ...cellToBoundary(cell).map(([vLat, vLng]) => haversineKm(center, { lat: vLat, lng: vLng })),
  );
  const radiusKm = Math.max(MIN_APPROX_RADIUS_KM, Number((farthestVertexKm * 1.1).toFixed(3)));
  return { center, radiusKm, cell };
}
