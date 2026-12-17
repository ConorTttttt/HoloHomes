import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_LOCATION,
  fixedLocation,
  geolocationErrorMessage,
  locationProblem,
  pinMoved,
  resolved,
  searchChosen,
  typed,
} from './locationDraft';
import type { Place } from './geocode';

const kyoto: Place = {
  label: 'Gion, Higashiyama, Kyoto, Japan',
  areaLabel: 'Gion, Kyoto, Japan',
  lat: 35.003741,
  lng: 135.778523,
  address: { neighbourhood: 'Gion', city: 'Kyoto', country: 'Japan', countryCode: 'JP' },
};

test('a new listing starts with no location and cannot be published', () => {
  assert.equal(EMPTY_LOCATION.point, null);
  assert.equal(EMPTY_LOCATION.label, '');
  assert.match(locationProblem(EMPTY_LOCATION)!, /Set your home's location/);
});

test('choosing a search result sets the pin and the area label together', () => {
  const d = searchChosen(EMPTY_LOCATION, kyoto);
  assert.equal(d.status, 'confirmed');
  assert.deepEqual(d.point, { lat: 35.00374, lng: 135.77852 });
  // The stored label is the area (no street), not the full search label.
  assert.equal(d.label, 'Gion, Kyoto, Japan');
  assert.equal(d.address?.country, 'Japan');
  assert.equal(locationProblem(d), null);
});

test('typing a new search invalidates the confirmed location until a result is chosen', () => {
  const confirmed = searchChosen(EMPTY_LOCATION, kyoto);
  const editing = typed(confirmed, 'Osaka');
  assert.equal(editing.status, 'editing');
  assert.match(locationProblem(editing)!, /Choose one of the search results/);
  // The old label is not kept as a publishable answer for the new search.
  const again = searchChosen(editing, { ...kyoto, label: 'Osaka', areaLabel: 'Osaka, Japan', lat: 34.69, lng: 135.5 });
  assert.equal(again.label, 'Osaka, Japan');
  assert.equal(locationProblem(again), null);
});

test('moving the pin clears the name until the geocoder names the new point', () => {
  const confirmed = searchChosen(EMPTY_LOCATION, kyoto);
  const moved = pinMoved(confirmed, { lat: 35.0101234, lng: 135.7689876 });
  assert.equal(moved.status, 'resolving');
  assert.equal(moved.label, '');
  assert.deepEqual(moved.point, { lat: 35.01012, lng: 135.76899 });
  assert.match(locationProblem(moved)!, /Looking up/);

  const named = resolved(moved, moved.seq, { ...kyoto, areaLabel: 'Nakagyo, Kyoto, Japan', lat: 35.01012, lng: 135.76899 });
  assert.equal(named.status, 'confirmed');
  assert.equal(named.label, 'Nakagyo, Kyoto, Japan');
  assert.equal(locationProblem(named), null);
});

test("an answer for an older pin position never labels the newer one", () => {
  const first = pinMoved(EMPTY_LOCATION, { lat: 51.5, lng: -0.12 });
  const second = pinMoved(first, { lat: 48.85, lng: 2.35 });
  const stale = resolved(second, first.seq, { label: 'London, UK', areaLabel: 'London, United Kingdom', lat: 51.5, lng: -0.12 });
  assert.equal(stale.status, 'resolving');
  assert.equal(stale.label, '');
  const fresh = resolved(stale, second.seq, { label: 'Paris', areaLabel: 'Paris, France', lat: 48.85, lng: 2.35 });
  assert.equal(fresh.label, 'Paris, France');
  assert.deepEqual(fresh.point, { lat: 48.85, lng: 2.35 });
});

test('an explicit sequence number is honoured (two moves before a render)', () => {
  const a = pinMoved(EMPTY_LOCATION, { lat: 1, lng: 1 }, 'pin', 7);
  assert.equal(a.seq, 7);
  assert.equal(resolved(a, 7, { label: 'X', areaLabel: 'Town, Country', lat: 1, lng: 1 }).status, 'confirmed');
});

test('an unresolved or unreachable geocoder blocks publishing, with no guessed name', () => {
  const moved = pinMoved(EMPTY_LOCATION, { lat: 0, lng: -30 });
  const sea = resolved(moved, moved.seq, null);
  assert.equal(sea.status, 'failed');
  assert.equal(sea.label, '');
  assert.match(locationProblem(sea)!, /no named town/);

  const offline = resolved(moved, moved.seq, new Error('fetch failed'));
  assert.equal(offline.status, 'failed');
  assert.match(locationProblem(offline)!, /could not be looked up/);
  // Never the raw coordinates as a name (the old picker's fallback).
  assert.doesNotMatch(offline.label, /\d/);
});

test('a label that does not belong to the pin is refused', () => {
  const confirmed = searchChosen(EMPTY_LOCATION, kyoto);
  const tampered = { ...confirmed, point: { lat: 38.7125, lng: -9.1392 } };
  assert.match(locationProblem(tampered)!, /does not match the pin/);
});

test('a search result without a town or country cannot confirm a location', () => {
  const d = searchChosen(EMPTY_LOCATION, { label: 'Somewhere', lat: 10, lng: 10 });
  assert.equal(d.status, 'failed');
  assert.notEqual(locationProblem(d), null);
});

test("a published listing's location is fixed: typing and pin moves are ignored", () => {
  const fixed = fixedLocation({ lat: 38.71, lng: -9.14 }, 'Alfama, Lisbon, Portugal');
  assert.equal(locationProblem(fixed), null);
  assert.equal(typed(fixed, 'Porto'), fixed);
  assert.equal(pinMoved(fixed, { lat: 41.15, lng: -8.61 }), fixed);
  assert.equal(searchChosen(fixed, kyoto), fixed);
});

test('geolocation errors say what to do', () => {
  assert.match(geolocationErrorMessage(1), /refused/);
  assert.match(geolocationErrorMessage(2), /could not determine/);
  assert.match(geolocationErrorMessage(3), /too long/);
  assert.match(geolocationErrorMessage(null), /cannot share/);
});
