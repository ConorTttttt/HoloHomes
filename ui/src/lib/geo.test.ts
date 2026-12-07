import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampSearchRadiusKm,
  encodeGeohash,
  encodeH3Cell,
  geohashBounds,
  geohashCellsForRadius,
  h3CellPolygon,
  h3CellsForRadius,
  haversineKm,
  MAX_SEARCH_RADIUS_KM,
} from './geo';
import { HolochainAdapter } from '../adapters/HolochainAdapter';
import type { Api } from '../api';

test('geohash encoding and bounds round-trip around Lisbon center', () => {
  const lat = 38.7075;
  const lng = -9.1364;
  const hash = encodeGeohash(lat, lng, 7);
  assert.equal(hash.length, 7);
  assert.ok(hash.startsWith('eyc'), `Expected Lisbon geohash to start with eyc, got ${hash}`);
  const [[south, west], [north, east]] = geohashBounds(hash);
  assert.ok(lat >= south && lat <= north);
  assert.ok(lng >= west && lng <= east);
});

test('haversineKm computes accurate Lisbon to London distance', () => {
  const dist = haversineKm({ lat: 38.7075, lng: -9.1364 }, { lat: 51.5074, lng: -0.1278 });
  assert.ok(dist > 1550 && dist < 1620, `Expected ~1585km, got ${dist}`);
});

test('geohashCellsForRadius and h3CellsForRadius return non-empty covering cells', () => {
  const center = { lat: 38.7075, lng: -9.1364 };
  const geo = geohashCellsForRadius(center, 25);
  assert.ok(geo.cells.length >= 9);
  assert.ok(geo.precision >= 4);

  const h3 = h3CellsForRadius(center, 25);
  assert.ok(h3.cells.length >= 7);
  const poly = h3CellPolygon(encodeH3Cell(center.lat, center.lng, 7));
  assert.equal(poly.length, 6);
});

test('clampSearchRadiusKm and HolochainAdapter.searchListings enforce the 500 km zome ceiling', async () => {
  assert.equal(MAX_SEARCH_RADIUS_KM, 500);
  assert.equal(clampSearchRadiusKm(5000), 500);
  assert.equal(clampSearchRadiusKm(2500), 500);
  assert.equal(clampSearchRadiusKm(500), 500);
  assert.equal(clampSearchRadiusKm(150), 150);
  assert.equal(clampSearchRadiusKm(0), 1);
  assert.equal(clampSearchRadiusKm(-10), 1);
  assert.equal(clampSearchRadiusKm(Number.NaN), 1);

  const sentRadii: number[] = [];
  const fakeApi = {
    myAgent: new Uint8Array(39),
    searchListings: async (input: { radius_km: number }) => {
      sentRadii.push(input.radius_km);
      return {
        matches: [],
        geohash_precision: null,
        geohash_cells: [],
        h3_resolution: 3,
        h3_cells: [],
        coverage_complete: true,
      };
    },
  } as unknown as Api;

  const adapter = new HolochainAdapter(fakeApi);
  await adapter.searchListings({
    center: { lat: 38.7075, lng: -9.1364 },
    radius_km: 5000,
    method: 'H3',
  });
  await adapter.searchListings({
    center: { lat: 38.7075, lng: -9.1364 },
    radius_km: 0,
    method: 'Both',
  });
  await adapter.searchListings({
    center: { lat: 38.7075, lng: -9.1364 },
    radius_km: 150,
    method: 'Both',
  });

  assert.deepEqual(sentRadii, [500, 1, 150]);
  for (const r of sentRadii) {
    assert.ok(r > 0 && r <= MAX_SEARCH_RADIUS_KM);
  }
});
