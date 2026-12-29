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

import { addressFromProperties, parseAreaLabel, reverseGeocodePlace, searchAddresses } from './geocode';

const withFetch = async (impl: typeof fetch, fn: () => Promise<void>) => {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    await fn();
  } finally {
    globalThis.fetch = original;
  }
};
const respond = (body: unknown, status = 200) =>
  (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as typeof fetch;

test('addressFromProperties gives neighbourhood, town and country, never the street', () => {
  const a = addressFromProperties({
    name: 'Calle de Atocha 12',
    street: 'Calle de Atocha',
    housenumber: '12',
    district: 'Embajadores',
    city: 'Madrid',
    state: 'Community of Madrid',
    country: 'Spain',
    countrycode: 'es',
  });
  assert.deepEqual(a, { neighbourhood: 'Embajadores', city: 'Madrid', region: 'Community of Madrid', country: 'Spain', countryCode: 'ES' });
  assert.equal(addressFromProperties({ district: 'Lisbon', city: 'Lisbon', country: 'Portugal' }).neighbourhood, undefined);
});

test('parseAreaLabel reads stored labels of two or three parts, and longer legacy labels', () => {
  assert.deepEqual(parseAreaLabel('Gion, Kyoto, Japan'), { neighbourhood: 'Gion', city: 'Kyoto', country: 'Japan' });
  assert.deepEqual(parseAreaLabel('Reykjavik, Iceland'), { neighbourhood: undefined, city: 'Reykjavik', country: 'Iceland' });
  // An older label without a country: the last part is the town, and the country is unknown (never "Lisbon").
  assert.deepEqual(parseAreaLabel('Alfama, Lisbon'), { neighbourhood: 'Alfama', city: 'Lisbon', country: undefined });
  assert.deepEqual(parseAreaLabel('Edinburgh, Scotland'), { neighbourhood: undefined, city: 'Edinburgh', country: 'Scotland' });
  assert.deepEqual(parseAreaLabel('Flat 2, 5 High St, Shoreditch, London, United Kingdom'), {
    neighbourhood: 'Shoreditch',
    city: 'London',
    country: 'United Kingdom',
  });
  assert.deepEqual(parseAreaLabel(undefined), {});
});

test('searchAddresses returns street results with an area label to store', async () => {
  await withFetch(
    respond({
      features: [
        {
          geometry: { coordinates: [-3.70379, 40.41678] },
          properties: { name: 'Calle de Atocha', housenumber: '12', district: 'Embajadores', city: 'Madrid', country: 'Spain', countrycode: 'ES', osm_key: 'highway' },
        },
      ],
    }),
    async () => {
      const [p] = await searchAddresses('Calle de Atocha 12 Madrid');
      assert.equal(p.areaLabel, 'Embajadores, Madrid, Spain');
      assert.equal(p.lat, 40.41678);
      assert.equal(p.address?.country, 'Spain');
    },
  );
});

test('a geocoder failure is an error, never a list of guessed places', async () => {
  await withFetch(respond({}, 503), async () => {
    await assert.rejects(() => searchAddresses('Calle de Atocha'), /HTTP 503/);
    await assert.rejects(() => reverseGeocodePlace(40.4, -3.7), /HTTP 503/);
  });
});

test('reverseGeocodePlace is null where no town or country is named (open sea)', async () => {
  await withFetch(respond({ features: [] }), async () => {
    assert.equal(await reverseGeocodePlace(0, -30), null);
  });
  await withFetch(
    respond({ features: [{ geometry: { coordinates: [135.77, 35.0] }, properties: { district: 'Gion', city: 'Kyoto', country: 'Japan' } }] }),
    async () => {
      const p = await reverseGeocodePlace(35.0, 135.77);
      assert.equal(p?.areaLabel, 'Gion, Kyoto, Japan');
      assert.equal(p?.lat, 35.0, 'the place is at the pin, not the feature');
    },
  );
});
