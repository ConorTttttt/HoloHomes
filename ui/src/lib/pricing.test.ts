import test from 'node:test';
import assert from 'node:assert/strict';
import type { ListingExtras, ListingMatch } from '../adapters/HoloHomesAdapter';
import { isoDateToUnixUs } from './dates';
import {
  calculateDetailedStayPricing,
  findEarliestOpenWindow,
  formatCalendarCellPrice,
  formatListingPrice,
  formatOpenWindowBadge,
  getNightlyDayQuote,
  sortMatches,
} from './pricing';

const BASE_EXTRAS: ListingExtras = {
  nightly_price_gbp: 100,
  cleaning_fee_gbp: 20,
  category: 'City Loft',
  property_type: 'Entire loft',
  bedrooms: 2,
  bathrooms: 1,
  amenities: ['Fast Wi-Fi'],
  cancellation_policy: 'Flexible',
  host_name: 'Test Host',
  accepts_holofuel: true,
  nightly_price_hf: 950,
  weekend_multiplier: 1.2,
  custom_day_prices: {
    '2026-12-10': 140,
  },
  discounts: {
    weekly_percent: 10,
    monthly_percent: 25,
    special_offer: {
      label: 'Winter Deal · 15% off',
      percent: 15,
      valid_from: '2026-12-01',
      valid_to: '2026-12-20',
    },
  },
};

test('getNightlyDayQuote applies weekday, weekend_multiplier, custom_day_prices, and special offer', () => {
  // 2026-12-09 is Wednesday (weekday)
  const wed = getNightlyDayQuote('2026-12-09', BASE_EXTRAS);
  assert.equal(wed.baseGbp, 100);
  assert.equal(wed.discountedGbp, 85);
  assert.equal(wed.isWeekend, false);
  assert.equal(wed.isCustom, false);

  // 2026-12-11 is Friday (weekend multiplier 1.2 => £120, then 15% off => £102)
  const fri = getNightlyDayQuote('2026-12-11', BASE_EXTRAS);
  assert.equal(fri.baseGbp, 120);
  assert.equal(fri.discountedGbp, 102);
  assert.equal(fri.isWeekend, true);

  // 2026-12-10 has custom override £140 (then 15% off => £119)
  const custom = getNightlyDayQuote('2026-12-10', BASE_EXTRAS);
  assert.equal(custom.baseGbp, 140);
  assert.equal(custom.discountedGbp, 119);
  assert.equal(custom.isCustom, true);

  // 2026-12-22 is outside special offer valid_to
  const afterOffer = getNightlyDayQuote('2026-12-22', BASE_EXTRAS);
  assert.equal(afterOffer.discountPercent, 0);
  assert.equal(afterOffer.discountedGbp, 100);
});

test('calculateDetailedStayPricing sums exact per-day rates and chooses best discount (offer vs weekly vs monthly)', () => {
  // 3 nights: Wed Dec 9 (100) + Thu Dec 10 custom (140) + Fri Dec 11 weekend (120) = 360 original
  const shortStay = calculateDetailedStayPricing(
    BASE_EXTRAS,
    isoDateToUnixUs('2026-12-09'),
    isoDateToUnixUs('2026-12-12'),
  );
  assert.equal(shortStay.nights, 3);
  assert.equal(shortStay.originalSubtotalGbp, 360);
  assert.equal(shortStay.discountLabel, 'Winter Deal · 15% off');
  assert.equal(shortStay.discountAmountGbp, 54); // 15 + 21 + 18
  assert.equal(shortStay.discountedSubtotalGbp, 306);
  assert.equal(shortStay.p2pFeeGbp, Math.round((306 + 20) * 0.02));
  assert.equal(shortStay.acceptsHolofuel, true);
  assert.equal(shortStay.isHfEstimate, false);
  assert.ok(shortStay.totalHf !== null && shortStay.totalHf > 0);

  // 28-night stay picks Monthly 25% over Weekly 10%
  const monthStay = calculateDetailedStayPricing(
    BASE_EXTRAS,
    isoDateToUnixUs('2027-01-01'),
    isoDateToUnixUs('2027-01-29'),
  );
  assert.equal(monthStay.nights, 28);
  assert.equal(monthStay.discountPercent, 25);
  assert.match(monthStay.discountLabel ?? '', /Monthly stay discount/);
});

test('formatListingPrice distinguishes custom HF, indicative est. HF, and Fiat-only fallback', () => {
  const customHf = formatListingPrice(100, 'HF', BASE_EXTRAS);
  assert.equal(customHf.text, '950 HF');
  assert.equal(customHf.isHfEstimate, false);
  assert.equal(customHf.isFiatOnlyFallback, false);

  const estHf = formatListingPrice(100, 'HF', { ...BASE_EXTRAS, nightly_price_hf: undefined });
  assert.equal(estHf.text, 'est. 1,000 HF');
  assert.equal(estHf.isHfEstimate, true);

  const fiatOnly = formatListingPrice(100, 'HF', { ...BASE_EXTRAS, accepts_holofuel: false });
  assert.equal(fiatOnly.text, '£100');
  assert.equal(fiatOnly.isFiatOnlyFallback, true);

  const cellLabel = formatCalendarCellPrice(getNightlyDayQuote('2026-12-09', BASE_EXTRAS), 'GBP');
  assert.equal(cellLabel, '£85');
});

test('findEarliestOpenWindow handles ±days exact shifts and flexible Weekend/Week scans', () => {
  const busy = [
    {
      check_in: isoDateToUnixUs('2026-12-10'),
      check_out: isoDateToUnixUs('2026-12-13'),
    },
  ];

  // Exact Dec 10–12 overlaps busy; with today=Dec 9 (so Dec 8 is past), ±3 days shifts forward to Dec 13–15
  const shifted = findEarliestOpenWindow(
    busy,
    {
      mode: 'exact',
      checkInUs: isoDateToUnixUs('2026-12-10'),
      checkOutUs: isoDateToUnixUs('2026-12-12'),
      flexDays: 3,
      flexLength: 'weekend',
      flexMonths: [],
    },
    '2026-12-09',
  );
  assert.ok(shifted);
  assert.equal(shifted.checkInUs, isoDateToUnixUs('2026-12-13'));
  assert.equal(shifted.nights, 2);
  assert.match(formatOpenWindowBadge(shifted), /^Open 13–15 Dec · 2 nts$/);

  // Flexible weekend in 2026-12 skips busy Fri Dec 11 and picks next open Friday (Dec 18–21)
  const flexWeekend = findEarliestOpenWindow(
    busy,
    {
      mode: 'flexible',
      checkInUs: null,
      checkOutUs: null,
      flexDays: 0,
      flexLength: 'weekend',
      flexMonths: ['2026-12'],
    },
    '2026-12-09',
  );
  assert.ok(flexWeekend);
  assert.equal(flexWeekend.checkInUs, isoDateToUnixUs('2026-12-18'));
  assert.equal(flexWeekend.nights, 3);
});

test('sortMatches orders listings accurately across price, rating, closest, and verified modes', () => {
  const makeMatch = (
    hash: string,
    author: string,
    price: number,
    rating: number,
    km: number,
  ): ListingMatch => ({
    listing_hash: hash,
    record: {
      signed_action: { hashed: { hash, content: { author, timestamp: 1 } } },
      entry: {},
    },
    listing: {
      title: hash,
      description: '',
      location: { lat: 0, lng: 0 },
      geohash: 'eyck',
      h3_cell: '8739',
      max_guests: 4,
      status: 'Active',
      extras: { ...BASE_EXTRAS, nightly_price_gbp: price, discounts: undefined, custom_day_prices: undefined },
    },
    haversine_km: km,
    euclidean_km: km,
    rating: { review_count: 5, average_rating: rating },
    busy_ranges: [],
  });

  const list = [
    makeMatch('A', 'hostA', 180, 4.9, 5.2),
    makeMatch('B', 'hostB', 95, 4.4, 1.1),
    makeMatch('C', 'hostC', 130, 4.7, 3.0),
  ];

  const ctx = {
    reviewsByHash: {
      A: { reviews: [], summary: { review_count: 5, average_rating: 4.9, verified_review_count: 4 } },
      B: { reviews: [], summary: { review_count: 5, average_rating: 4.4, verified_review_count: 0 } },
      C: { reviews: [], summary: { review_count: 5, average_rating: 4.7, verified_review_count: 2 } },
    },
    hostVerifiedMap: { hostA: 'vaultA', hostB: null, hostC: 'vaultC' },
    checkInUs: null,
    checkOutUs: null,
    fallbackNights: 3,
  };

  assert.deepEqual(
    sortMatches(list, 'price_asc', ctx).map((m) => m.listing_hash),
    ['B', 'C', 'A'],
  );
  assert.deepEqual(
    sortMatches(list, 'price_desc', ctx).map((m) => m.listing_hash),
    ['A', 'C', 'B'],
  );
  assert.deepEqual(
    sortMatches(list, 'rating', ctx).map((m) => m.listing_hash),
    ['A', 'C', 'B'],
  );
  assert.deepEqual(
    sortMatches(list, 'closest', ctx).map((m) => m.listing_hash),
    ['B', 'C', 'A'],
  );
  assert.deepEqual(
    sortMatches(list, 'verified', ctx).map((m) => m.listing_hash),
    ['A', 'C', 'B'],
  );
});
