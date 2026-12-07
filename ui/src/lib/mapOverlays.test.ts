import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAP_STYLES,
  buildGeohashCellsGeoJson,
  buildH3CellsGeoJson,
  buildRadiusCircleGeoJson,
  zoomForRadiusKm,
} from './mapOverlays';
import { encodeGeohash, encodeH3Cell, haversineKm } from './geo';

test('MAP_STYLES exposes OpenFreeMap Positron (Clean) and Liberty (Detailed) vector styles', () => {
  assert.equal(MAP_STYLES.clean.url, 'https://tiles.openfreemap.org/styles/positron');
  assert.equal(MAP_STYLES.detailed.url, 'https://tiles.openfreemap.org/styles/liberty');
  assert.ok(zoomForRadiusKm(15) > zoomForRadiusKm(50));
  assert.ok(zoomForRadiusKm(50) > zoomForRadiusKm(250));
});

test('buildRadiusCircleGeoJson builds a closed geodesic polygon at the expected radius in [lng, lat] order', () => {
  const lisbon = { lat: 38.7075, lng: -9.1364 };
  const fc = buildRadiusCircleGeoJson(lisbon, 15, 32);
  assert.equal(fc.features.length, 1);

  const ring = fc.features[0].geometry.coordinates[0];
  assert.equal(ring.length, 33);
  assert.deepEqual(ring[0], ring[ring.length - 1]);

  // Every vertex should be ~15 km from Lisbon center
  for (const [lng, lat] of ring) {
    const dist = haversineKm(lisbon, { lat, lng });
    assert.ok(Math.abs(dist - 15) < 0.2, `Expected ~15km, got ${dist}`);
  }

  // Radii > 250 km intentionally omit the circle overlay
  assert.equal(buildRadiusCircleGeoJson(lisbon, 500).features.length, 0);
});

test('buildGeohashCellsGeoJson and buildH3CellsGeoJson produce closed [lng, lat] polygons', () => {
  const hash = encodeGeohash(38.7075, -9.1364, 5);
  const geoFc = buildGeohashCellsGeoJson([hash]);
  assert.equal(geoFc.features.length, 1);
  const geoRing = geoFc.features[0].geometry.coordinates[0];
  assert.equal(geoRing.length, 5);
  assert.deepEqual(geoRing[0], geoRing[4]);
  // Longitude around -9, latitude around 38.7
  assert.ok(geoRing[0][0] < -8 && geoRing[0][0] > -10);
  assert.ok(geoRing[0][1] > 38 && geoRing[0][1] < 39.5);

  const h3 = encodeH3Cell(38.7075, -9.1364, 6);
  const h3Fc = buildH3CellsGeoJson([h3]);
  assert.equal(h3Fc.features.length, 1);
  const h3Ring = h3Fc.features[0].geometry.coordinates[0];
  assert.ok(h3Ring.length >= 7);
  assert.deepEqual(h3Ring[0], h3Ring[h3Ring.length - 1]);
  assert.ok(h3Ring[0][0] < -8 && h3Ring[0][0] > -10);
  assert.ok(h3Ring[0][1] > 38 && h3Ring[0][1] < 39.5);
});
