import test from 'node:test';
import assert from 'node:assert/strict';
import { formatAreaLabel } from './geocode';

test('formatAreaLabel strips arbitrary shop/gallery POI names in favour of city/neighbourhood', () => {
  const galleryPoi = formatAreaLabel({
    name: 'allarts gallery',
    osm_key: 'tourism',
    type: 'house',
    district: 'Baixa',
    city: 'Lisbon',
    country: 'Portugal',
  });
  assert.equal(galleryPoi, 'Baixa, Lisbon, Portugal');
  assert.ok(!galleryPoi.toLowerCase().includes('allarts'));

  const shopPoi = formatAreaLabel({
    name: 'Corner Coffee Shop',
    osm_key: 'shop',
    city: 'Barcelona',
    country: 'Spain',
  });
  assert.equal(shopPoi, 'Barcelona, Spain');

  const cityResult = formatAreaLabel({
    name: 'Lisbon',
    type: 'city',
    city: 'Lisbon',
    country: 'Portugal',
  });
  assert.equal(cityResult, 'Lisbon, Portugal');
});
