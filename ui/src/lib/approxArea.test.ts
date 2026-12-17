import test from 'node:test';
import assert from 'node:assert/strict';
import { approximateArea, MIN_APPROX_RADIUS_KM } from './approxArea';
import { haversineKm } from './geo';
import { publicArea } from './publicArea';

const homes = [
  { name: 'Lisbon', lat: 38.71321, lng: -9.13342 },
  { name: 'Kyoto', lat: 35.00374, lng: 135.77852 },
  { name: 'Reykjavik', lat: 64.14653, lng: -21.94265 },
  { name: 'Cape Town', lat: -33.92487, lng: 18.42406 },
  { name: 'Quito', lat: -0.18065, lng: -78.46783 },
];

test('the approximate area always contains the property, and is not centred on it', () => {
  for (const h of homes) {
    const area = approximateArea(h);
    const d = haversineKm(area.center, h);
    assert.ok(d <= area.radiusKm, `${h.name}: ${d} km from the centre, radius ${area.radiusKm}`);
    assert.ok(area.radiusKm >= MIN_APPROX_RADIUS_KM, h.name);
    assert.ok(area.radiusKm < 2, `${h.name}: area stays local (${area.radiusKm} km)`);
    assert.ok(d > 0, `${h.name}: the centre is not the property`);
  }
});

test('the area is stable: the same listing always gives the same area', () => {
  const a = approximateArea(homes[0]);
  const b = approximateArea({ ...homes[0] });
  assert.deepEqual(a, b);
});

test('nearby homes in the same cell share one area (the area does not reveal the point)', () => {
  const a = approximateArea({ lat: 38.71321, lng: -9.13342 });
  const b = approximateArea({ lat: 38.71335, lng: -9.13355 });
  assert.equal(a.cell, b.cell);
  assert.deepEqual(a.center, b.center);
});

test('the area drawn is the listing’s own public area cell, whatever its resolution', () => {
  for (const res of [7, 6, 5] as const) {
    const area = publicArea(homes[1], res);
    const drawn = approximateArea(area.centre, area.cell);
    assert.equal(drawn.cell, area.cell);
    assert.ok(haversineKm(drawn.center, homes[1]) <= drawn.radiusKm, `resolution ${res}`);
  }
});
