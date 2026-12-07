import test from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeGeohash,
  encodeH3Cell,
  geohashBounds,
  geohashCellsForRadius,
  h3CellPolygon,
  h3CellsForRadius,
  haversineKm,
} from './geo';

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
