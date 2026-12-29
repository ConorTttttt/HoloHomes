import { cellToBoundary, gridDisk, latLngToCell } from 'h3-js';

const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';

/** Matches `geo_utils::MAX_SEARCH_RADIUS_KM` in the Rust rentals zome. */
export const MAX_SEARCH_RADIUS_KM = 500;

/** Clamps any search radius into the Rust zome's valid `(0, MAX_SEARCH_RADIUS_KM]` range. */
export function clampSearchRadiusKm(radiusKm: number): number {
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) return 1;
  return Math.min(radiusKm, MAX_SEARCH_RADIUS_KM);
}

/** South-west and north-east corners of a geohash cell, as [lat, lng] pairs. */
export function geohashBounds(hash: string): [[number, number], [number, number]] {
  let [latMin, latMax, lngMin, lngMax] = [-90, 90, -180, 180];
  let isLng = true;
  for (const char of hash) {
    const value = BASE32.indexOf(char);
    for (let bit = 4; bit >= 0; bit--) {
      const on = (value >> bit) & 1;
      if (isLng) {
        const mid = (lngMin + lngMax) / 2;
        if (on) lngMin = mid;
        else lngMax = mid;
      } else {
        const mid = (latMin + latMax) / 2;
        if (on) latMin = mid;
        else latMax = mid;
      }
      isLng = !isLng;
    }
  }
  return [
    [latMin, lngMin],
    [latMax, lngMax],
  ];
}

/** Encodes a latitude/longitude pair into a standard base32 Geohash string. */
export function encodeGeohash(lat: number, lng: number, precision = 7): string {
  let [latMin, latMax] = [-90, 90];
  let [lngMin, lngMax] = [-180, 180];
  let isLng = true;
  let bit = 0;
  let ch = 0;
  let hash = '';

  while (hash.length < precision) {
    if (isLng) {
      const mid = (lngMin + lngMax) / 2;
      if (lng >= mid) {
        ch = (ch << 1) | 1;
        lngMin = mid;
      } else {
        ch = ch << 1;
        lngMax = mid;
      }
    } else {
      const mid = (latMin + latMax) / 2;
      if (lat >= mid) {
        ch = (ch << 1) | 1;
        latMin = mid;
      } else {
        ch = ch << 1;
        latMax = mid;
      }
    }
    isLng = !isLng;
    bit++;
    if (bit === 5) {
      hash += BASE32[ch];
      bit = 0;
      ch = 0;
    }
  }

  return hash;
}

/** Great-circle Haversine distance in kilometers between two coordinates. */
export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const sinLat = Math.sin(dLat / 2);
  const sinLng = Math.sin(dLng / 2);
  const h =
    sinLat * sinLat + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * sinLng * sinLng;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Approximate planar Euclidean distance in kilometers for fast comparisons. */
export function euclideanKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const meanLatRad = (((a.lat + b.lat) / 2) * Math.PI) / 180;
  const dx = (b.lng - a.lng) * 111.32 * Math.cos(meanLatRad);
  const dy = (b.lat - a.lat) * 110.574;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Picks a DHT Geohash precision appropriate for a given search radius in km. */
export function geohashPrecisionForRadius(radiusKm: number): number {
  if (radiusKm <= 2.5) return 6;
  if (radiusKm <= 20) return 5;
  if (radiusKm <= 120) return 4;
  if (radiusKm <= 600) return 3;
  return 2;
}

/** Returns the covering Geohash cells around a center point for a search radius. */
export function geohashCellsForRadius(
  center: { lat: number; lng: number },
  radiusKm: number,
): { precision: number; cells: string[]; coverageComplete: boolean } {
  const precision = geohashPrecisionForRadius(radiusKm);
  const centerHash = encodeGeohash(center.lat, center.lng, precision);
  const [[south, west], [north, east]] = geohashBounds(centerHash);
  const cellLatSpan = Math.max(north - south, 0.0001);
  const cellLngSpan = Math.max(east - west, 0.0001);

  const latDelta = radiusKm / 110.574;
  const lngDelta = radiusKm / Math.max(111.32 * Math.cos((center.lat * Math.PI) / 180), 15);

  const stepsLat = Math.min(4, Math.max(1, Math.ceil(latDelta / cellLatSpan)));
  const stepsLng = Math.min(4, Math.max(1, Math.ceil(lngDelta / cellLngSpan)));

  const cells = new Set<string>();
  const centerLat = (south + north) / 2;
  const centerLng = (west + east) / 2;

  for (let i = -stepsLat; i <= stepsLat; i++) {
    for (let j = -stepsLng; j <= stepsLng; j++) {
      const sampleLat = Math.max(-89.9, Math.min(89.9, centerLat + i * cellLatSpan));
      let sampleLng = centerLng + j * cellLngSpan;
      if (sampleLng > 180) sampleLng -= 360;
      if (sampleLng < -180) sampleLng += 360;
      const candidate = encodeGeohash(sampleLat, sampleLng, precision);
      cells.add(candidate);
    }
  }

  return {
    precision,
    cells: Array.from(cells),
    coverageComplete: stepsLat < 4 && stepsLng < 4,
  };
}

/** Encodes a coordinate into an H3 cell index string (default resolution 7 matches Rust zome). */
export function encodeH3Cell(lat: number, lng: number, resolution = 7): string {
  return latLngToCell(lat, lng, resolution);
}

/** Picks an H3 search resolution appropriate for a given radius in km. */
export function h3ResolutionForRadius(radiusKm: number): number {
  if (radiusKm <= 4) return 7;
  if (radiusKm <= 16) return 6;
  if (radiusKm <= 50) return 5;
  if (radiusKm <= 180) return 4;
  if (radiusKm <= 600) return 3;
  return 2;
}

/** Returns covering H3 cell indexes around a center point for a search radius. */
export function h3CellsForRadius(
  center: { lat: number; lng: number },
  radiusKm: number,
): { resolution: number; cells: string[]; coverageComplete: boolean } {
  const resolution = h3ResolutionForRadius(radiusKm);
  const edgeLengthKmByRes: Record<number, number> = {
    2: 183,
    3: 69,
    4: 26,
    5: 9.8,
    6: 3.7,
    7: 1.4,
  };
  const edgeKm = edgeLengthKmByRes[resolution] ?? 5;
  const k = Math.min(3, Math.max(1, Math.ceil(radiusKm / (edgeKm * 1.5))));
  const originCell = latLngToCell(center.lat, center.lng, resolution);
  const cells = gridDisk(originCell, k);
  return {
    resolution,
    cells,
    coverageComplete: k < 3 || radiusKm <= edgeKm * 4.5,
  };
}

/** Returns polygon vertices as [lat, lng][] for rendering an H3 hexagon on Leaflet. */
export function h3CellPolygon(cell: string): [number, number][] {
  return cellToBoundary(cell) as [number, number][];
}
