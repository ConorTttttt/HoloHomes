/**
 * The approximate public area of a property, for the listing page's map: the coarse H3 cell
 * that holds the listing's point, drawn as a circle round the cell's centre. The same listing
 * always gives the same area (no random offset that could be averaged away across visits), and
 * the circle's centre is the cell's, not the property's.
 *
 * This only limits what the page shows. The listing's exact point is still public on the DHT
 * (see docs/PROPERTY_LOCATION_AND_OFFERS.md).
 */
import { cellToBoundary, cellToLatLng, latLngToCell } from 'h3-js';
import type { GeoPoint } from '../adapters/HoloHomesAdapter';
import { haversineKm } from './geo';

/** H3 resolution 8: cells of about 0.74 km² (edge about 0.46 km). */
export const APPROX_AREA_H3_RESOLUTION = 8;
/** Never draw a smaller area than this, whatever the cell's shape. */
export const MIN_APPROX_RADIUS_KM = 0.6;
/** The map can zoom in no further than this on an approximate area. */
export const APPROX_AREA_MAX_ZOOM = 15;

export type ApproximateArea = {
  center: GeoPoint;
  radiusKm: number;
  cell: string;
};

export function approximateArea(location: GeoPoint): ApproximateArea {
  const cell = latLngToCell(location.lat, location.lng, APPROX_AREA_H3_RESOLUTION);
  const [lat, lng] = cellToLatLng(cell);
  const center = { lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) };
  // The circle covers the whole cell, so it always contains the property.
  const farthestVertexKm = Math.max(
    ...cellToBoundary(cell).map(([vLat, vLng]) => haversineKm(center, { lat: vLat, lng: vLng })),
  );
  const radiusKm = Math.max(MIN_APPROX_RADIUS_KM, Number((farthestVertexKm * 1.1).toFixed(3)));
  return { center, radiusKm, cell };
}
