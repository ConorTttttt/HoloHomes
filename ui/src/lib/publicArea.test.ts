import test from 'node:test';
import assert from 'node:assert/strict';
import { latLngToCell } from 'h3-js';
import { isWithinPublicArea, publicArea, publicAreaOfCell, publicLocationEncoding } from './publicArea';
import { encodeGeohash, haversineKm } from './geo';

const home = { lat: 51.550731, lng: -0.140457 };

test('the public area is the coarse cell holding the home, and its centre is not the home', () => {
  const area = publicArea(home);
  assert.equal(area.resolution, 7);
  assert.equal(area.cell, latLngToCell(home.lat, home.lng, 7));
  const d = haversineKm(area.centre, home);
  assert.ok(d > 0.05 && d <= area.radiusKm, `${d} km`);
  assert.ok(area.radiusKm > 1 && area.radiusKm < 2, `${area.radiusKm}`);
});

test('the public encoding reveals nothing finer than the cell', () => {
  const enc = publicLocationEncoding(home);
  assert.equal(enc.geohash, encodeGeohash(enc.public_centre.lat, enc.public_centre.lng, 9));
  assert.notEqual(enc.geohash, encodeGeohash(home.lat, home.lng, 9));
  // Every home in the cell gives the same public data.
  const neighbour = { lat: home.lat + 0.002, lng: home.lng - 0.002 };
  assert.equal(latLngToCell(neighbour.lat, neighbour.lng, 7), enc.h3_cell);
  assert.deepEqual(publicLocationEncoding(neighbour), enc);
});

test('only resolutions 7, 6 and 5 are public areas', () => {
  assert.equal(publicAreaOfCell(latLngToCell(home.lat, home.lng, 8)), null);
  assert.equal(publicAreaOfCell(latLngToCell(home.lat, home.lng, 4)), null);
  assert.equal(publicAreaOfCell('not a cell'), null);
  assert.ok(publicArea(home, 5).radiusKm > publicArea(home, 6).radiusKm);
});

test('corrections must stay inside the public area', () => {
  const cell = publicArea(home).cell;
  assert.ok(isWithinPublicArea(home, cell));
  assert.ok(!isWithinPublicArea({ lat: 51.4613, lng: -0.1156 }, cell));
});
