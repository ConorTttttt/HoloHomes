import { geohashBounds, h3CellPolygon } from './geo';

export type MapStyleKey = 'clean' | 'detailed';

export const MAP_STYLES: Record<
  MapStyleKey,
  {
    key: MapStyleKey;
    label: string;
    url: string;
  }
> = {
  clean: {
    key: 'clean',
    label: 'Clean',
    url: 'https://tiles.openfreemap.org/styles/positron',
  },
  detailed: {
    key: 'detailed',
    label: 'Detailed',
    url: 'https://tiles.openfreemap.org/styles/liberty',
  },
};

export type GeoJsonPolygonFeature<P extends Record<string, unknown> = Record<string, unknown>> = {
  type: 'Feature';
  properties: P;
  geometry: {
    type: 'Polygon';
    coordinates: [number, number][][];
  };
};

export type GeoJsonFeatureCollection<P extends Record<string, unknown> = Record<string, unknown>> = {
  type: 'FeatureCollection';
  features: GeoJsonPolygonFeature<P>[];
};

/** Maps a search radius in kilometers to a comfortable MapLibre GL zoom level. */
export function zoomForRadiusKm(radiusKm: number): number {
  if (radiusKm <= 8) return 13.2;
  if (radiusKm <= 15) return 12.4;
  if (radiusKm <= 50) return 10.4;
  if (radiusKm <= 250) return 7;
  return 4.6;
}

/**
 * Generates an accurate geodesic circle polygon in GeoJSON [lng, lat] order
 * for rendering the HoloHomes search radius on MapLibre GL JS.
 */
export function buildRadiusCircleGeoJson(
  center: { lat: number; lng: number },
  radiusKm: number,
  steps = 64,
): GeoJsonFeatureCollection<{ radius_km: number }> {
  if (radiusKm <= 0 || radiusKm > 250) {
    return { type: 'FeatureCollection', features: [] };
  }

  const earthRadiusKm = 6371;
  const latRad = (center.lat * Math.PI) / 180;
  const lngRad = (center.lng * Math.PI) / 180;
  const angularDist = radiusKm / earthRadiusKm;

  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const bearing = (i / steps) * 2 * Math.PI;
    const sinLat =
      Math.sin(latRad) * Math.cos(angularDist) +
      Math.cos(latRad) * Math.sin(angularDist) * Math.cos(bearing);
    const ptLatRad = Math.asin(Math.max(-1, Math.min(1, sinLat)));
    const ptLngRad =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDist) * Math.cos(latRad),
        Math.cos(angularDist) - Math.sin(latRad) * Math.sin(ptLatRad),
      );
    ring.push([(ptLngRad * 180) / Math.PI, (ptLatRad * 180) / Math.PI]);
  }

  // Ensure exact ring closure
  if (ring.length > 1) {
    ring[ring.length - 1] = ring[0];
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { radius_km: radiusKm },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      },
    ],
  };
}

/** Builds a GeoJSON FeatureCollection of Geohash bounding rectangles in [lng, lat] order. */
export function buildGeohashCellsGeoJson(
  cells: string[],
): GeoJsonFeatureCollection<{ hash: string }> {
  const features: GeoJsonPolygonFeature<{ hash: string }>[] = [];
  for (const hash of cells) {
    if (!hash) continue;
    const [[south, west], [north, east]] = geohashBounds(hash);
    features.push({
      type: 'Feature',
      properties: { hash },
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [west, south],
            [east, south],
            [east, north],
            [west, north],
            [west, south],
          ],
        ],
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/** Builds a GeoJSON FeatureCollection of H3 hexagons in [lng, lat] order. */
export function buildH3CellsGeoJson(
  cells: string[],
): GeoJsonFeatureCollection<{ cell: string }> {
  const features: GeoJsonPolygonFeature<{ cell: string }>[] = [];
  for (const cell of cells) {
    try {
      const boundary = h3CellPolygon(cell); // [lat, lng][]
      if (boundary.length < 3) continue;
      const ring: [number, number][] = boundary.map(([lat, lng]) => [lng, lat]);
      ring.push(ring[0]);
      features.push({
        type: 'Feature',
        properties: { cell },
        geometry: {
          type: 'Polygon',
          coordinates: [ring],
        },
      });
    } catch {
      // Ignore malformed H3 index
    }
  }
  return { type: 'FeatureCollection', features };
}
