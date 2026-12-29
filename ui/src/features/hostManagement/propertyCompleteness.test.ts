import test from 'node:test';
import assert from 'node:assert/strict';
import type { Listing, ListingPhoto } from '../../adapters/HoloHomesAdapter';
import { evaluatePropertyCompleteness } from './propertyCompleteness';

function makeBaseListing(overrides: Partial<Listing> = {}): Listing {
  return {
    title: 'Sunlit Alfama Limestone Loft',
    description: 'Bright two-bedroom apartment in historic Alfama with sunny balcony.',
    location: { lat: 38.71, lng: -9.13 },
    geohash: 'eyckp',
    h3_cell: '87392e954ffffff',
    max_guests: 4,
    status: 'Active',
    extras: {
      price_currency: 'GBP',
      nightly_price: 120,
      cleaning_fee: 25,
      category: 'City Loft',
      property_type: 'Entire apartment',
      bedrooms: 2,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi', 'Full Kitchen', 'Workspace'],
      cancellation_policy: 'Flexible',
      host_name: 'Clara',
      neighborhood: 'Alfama, Lisbon, Portugal',
    },
    ...overrides,
  };
}

function makePhotos(count: number): ListingPhoto[] {
  return Array.from({ length: count }, (_, idx) => ({
    listing_hash: 'l1',
    storage_url: `/photo-${idx}.jpg`,
    content_hash: `hash-${idx}`,
    caption: `Photo ${idx + 1}`,
    sort_order: idx,
    is_cover: idx === 0,
  }));
}

test('evaluatePropertyCompleteness evaluates core and optional items from real listing fields', () => {
  const report = evaluatePropertyCompleteness({
    listing: makeBaseListing(),
    photos: makePhotos(3),
    busyRanges: [],
    hostBlockedRanges: [{ check_in: 1, check_out: 2 }],
    privateSummary: { loaded: true, hasPrivateAddress: true, hasAccessDetails: true },
  });

  assert.equal(report.totalCount, 10);
  assert.equal(report.completedCount, 10);
  assert.equal(report.coreCompletedCount, report.coreTotalCount);
  assert.equal(report.incompleteItems.length, 0);
});

test('evaluatePropertyCompleteness marks additional photos, amenities, availability, and private arrival as optional recommendations', () => {
  const minimalListing = makeBaseListing({
    title: 'Hi',
    description: 'Short',
    extras: {
      price_currency: 'GBP',
      nightly_price: 5,
      cleaning_fee: 0,
      category: 'City Loft',
      property_type: 'Entire apartment',
      bedrooms: 1,
      bathrooms: 1,
      amenities: ['Fast Wi-Fi'],
      cancellation_policy: 'Flexible',
      host_name: 'Clara',
      neighborhood: 'Alfama, Lisbon',
    },
  });

  const report = evaluatePropertyCompleteness({
    listing: minimalListing,
    photos: makePhotos(1),
    busyRanges: [],
    hostBlockedRanges: [],
    privateSummary: { loaded: true, hasPrivateAddress: false, hasAccessDetails: false },
  });

  const byId = Object.fromEntries(report.items.map((item) => [item.id, item]));
  assert.equal(byId.title.complete, false);
  assert.equal(byId.title.optional, false);
  assert.equal(byId.description.complete, false);
  assert.equal(byId.cover_photo.complete, true);
  assert.equal(byId.additional_photos.complete, false);
  assert.equal(byId.additional_photos.optional, true);
  assert.equal(byId.amenities.complete, false);
  assert.equal(byId.amenities.optional, true);
  assert.equal(byId.base_pricing.complete, false);
  assert.equal(byId.availability.complete, false);
  assert.equal(byId.availability.optional, true);
  assert.equal(byId.private_arrival.complete, false);
  assert.equal(byId.private_arrival.optional, true);
  assert.equal(byId.cancellation.complete, true);
});
