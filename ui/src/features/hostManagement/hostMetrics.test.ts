import test from 'node:test';
import assert from 'node:assert/strict';
import type { BookingView, ListingView } from '../../adapters/HoloHomesAdapter';
import type { BookingLifecycle, LifecycleStatus } from '../../lib/bookingLifecycle';
import {
  bookingMatchesHostFilter,
  computeHostOverviewMetrics,
  filterHostListings,
  formatHiddenPropertiesNotice,
  hostBookingFilterLabel,
} from './hostMetrics';

const DAY_US = 24 * 60 * 60 * 1_000_000;
const NOW_US = 1_750_000_000_000_000;

function makeListing(
  hash: string,
  title: string,
  status: 'Active' | 'Archived',
  neighborhood?: string,
): ListingView {
  return {
    listing_hash: hash,
    record: {
      signed_action: {
        hashed: {
          hash: `${hash}_act`,
          content: { author: 'uhCAkHost', timestamp: NOW_US },
        },
      },
      entry: {
        Present: {
          title,
          description: 'Test description with enough words to be complete.',
          location: { lat: 38.71, lng: -9.13 },
          geohash: 'eyckp',
          h3_cell: '87392e954ffffff',
          max_guests: 4,
          status,
          extras: {
            price_currency: 'GBP',
            nightly_price: 120,
            cleaning_fee: 20,
            category: 'City Loft',
            property_type: 'Entire flat',
            bedrooms: 2,
            bathrooms: 1,
            amenities: ['Fast Wi-Fi', 'Kitchen', 'Workspace'],
            cancellation_policy: 'Flexible',
            host_name: 'Clara',
            neighborhood,
          },
        },
      },
    },
    listing: {
      title,
      description: 'Test description with enough words to be complete.',
      location: { lat: 38.71, lng: -9.13 },
      geohash: 'eyckp',
      h3_cell: '87392e954ffffff',
      max_guests: 4,
      status,
      extras: {
        price_currency: 'GBP',
        nightly_price: 120,
        cleaning_fee: 20,
        category: 'City Loft',
        property_type: 'Entire flat',
        bedrooms: 2,
        bathrooms: 1,
        amenities: ['Fast Wi-Fi', 'Kitchen', 'Workspace'],
        cancellation_policy: 'Flexible',
        host_name: 'Clara',
        neighborhood,
      },
    },
  };
}

function makeLifecycle(
  status: LifecycleStatus,
  checkIn: number,
  checkOut: number,
  stayConfirmed: boolean,
): BookingLifecycle {
  return {
    status,
    payment_status: null,
    escrow: status === 'AcceptedNoEscrow' ? 'NotApplicable' : 'Escrow',
    last_outcome: null,
    viewer: 'Host',
    cancelled_by: null,
    accepted_response_hash: status === 'Requested' ? null : 'resp1',
    holds_dates: stayConfirmed || status === 'AwaitingPayment' || status === 'Synchronising',
    payment_required: status === 'AwaitingPayment',
    stay_confirmed: stayConfirmed,
    stay_completed: status === 'Completed',
    synchronising: status === 'Synchronising',
    awaiting_executor: false,
    awaiting_executor_since: null,
    executor_delayed: false,
    deadlines: {
      check_in: checkIn,
      check_out: checkOut,
      payment_deadline: null,
      free_cancellation_until: null,
      host_settle_after: null,
      review_opens_at: null,
    },
    actions: {
      can_withdraw: false,
      can_respond: status === 'Requested',
      can_cancel: false,
      can_escrow_cancel: false,
      can_pay: false,
      can_check_in: false,
      can_check_out: false,
      can_dispute: false,
      can_review: false,
    },
    review: { eligible: false, reason: null, already_reviewed: false },
    cancellation: null,
    evaluated_at: NOW_US,
  };
}

function makeBooking(
  hash: string,
  listingHash: string,
  status: LifecycleStatus,
  checkIn: number,
  checkOut: number,
  stayConfirmed: boolean,
  decision: 'Accepted' | 'Declined' | 'Cancelled' | null = status === 'Requested' ? null : 'Accepted',
): BookingView {
  return {
    request_hash: hash,
    request_record: {
      signed_action: {
        hashed: {
          hash,
          content: { author: 'uhCAkGuest', timestamp: NOW_US - DAY_US },
        },
      },
      entry: {},
    },
    request: {
      listing_hash: listingHash,
      check_in: checkIn,
      check_out: checkOut,
      guests: 2,
      message: 'Hello',
    },
    response_hash: decision ? `${hash}_resp` : null,
    response: decision ? { request_hash: hash, decision, note: '' } : null,
    lifecycle: makeLifecycle(status, checkIn, checkOut, stayConfirmed),
  };
}

test('computeHostOverviewMetrics uses canonical lifecycle and never counts unpaid Accepted bookings as confirmed stays', () => {
  const listings = [
    makeListing('l1', 'Alfama Limestone Loft', 'Active', 'Alfama, Lisbon'),
    makeListing('l2', 'St Ives Stone Cottage', 'Archived', 'St Ives, Cornwall'),
    makeListing('l3', 'Chiado Studio', 'Active', 'Chiado, Lisbon'),
  ];

  const bookings = [
    makeBooking('b_pending', 'l1', 'Requested', NOW_US + 5 * DAY_US, NOW_US + 8 * DAY_US, false, null),
    // Accepted with escrow, awaiting payment: response.decision is Accepted, but stay_confirmed is false!
    makeBooking('b_unpaid', 'l1', 'AwaitingPayment', NOW_US + 10 * DAY_US, NOW_US + 13 * DAY_US, false, 'Accepted'),
    // Synchronising accepted booking: must not count as confirmed upcoming stay
    makeBooking('b_sync', 'l3', 'Synchronising', NOW_US + 12 * DAY_US, NOW_US + 15 * DAY_US, false, 'Accepted'),
    // Confirmed future escrow booking
    makeBooking('b_upcoming_escrow', 'l1', 'Confirmed', NOW_US + 20 * DAY_US, NOW_US + 23 * DAY_US, true, 'Accepted'),
    // Accepted non-escrow future booking
    makeBooking('b_upcoming_no_escrow', 'l3', 'AcceptedNoEscrow', NOW_US + 25 * DAY_US, NOW_US + 27 * DAY_US, true, 'Accepted'),
    // Active current stay (checked in)
    makeBooking('b_checked_in', 'l2', 'CheckedIn', NOW_US - DAY_US, NOW_US + 2 * DAY_US, true, 'Accepted'),
    // Confirmed active window stay
    makeBooking('b_current_window', 'l1', 'Confirmed', NOW_US - DAY_US, NOW_US + DAY_US, true, 'Accepted'),
    // Cancelled and Completed bookings should not inflate counts
    makeBooking('b_cancelled', 'l1', 'Cancelled', NOW_US + 30 * DAY_US, NOW_US + 32 * DAY_US, false, 'Cancelled'),
    makeBooking('b_completed', 'l2', 'Completed', NOW_US - 10 * DAY_US, NOW_US - 7 * DAY_US, true, 'Accepted'),
  ];

  const metrics = computeHostOverviewMetrics(listings, bookings, NOW_US);
  assert.deepEqual(metrics, {
    totalProperties: 3,
    liveProperties: 2,
    hiddenProperties: 1,
    pendingRequests: 1,
    upcomingReservations: 2,
    currentStays: 2,
  });

  assert.equal(bookingMatchesHostFilter(bookings[0], 'pending', NOW_US), true);
  assert.equal(bookingMatchesHostFilter(bookings[1], 'upcoming', NOW_US), false);
  assert.equal(bookingMatchesHostFilter(bookings[2], 'upcoming', NOW_US), false);
  assert.equal(bookingMatchesHostFilter(bookings[3], 'upcoming', NOW_US), true);
  assert.equal(bookingMatchesHostFilter(bookings[4], 'upcoming', NOW_US), true);
  assert.equal(bookingMatchesHostFilter(bookings[5], 'current', NOW_US), true);
  assert.equal(bookingMatchesHostFilter(bookings[6], 'current', NOW_US), true);
  assert.equal(bookingMatchesHostFilter(bookings[7], 'upcoming', NOW_US), false);
  assert.equal(bookingMatchesHostFilter(bookings[8], 'current', NOW_US), false);
});

test('filterHostListings filters by status and searches title and public neighbourhood case-insensitively', () => {
  const listings = [
    makeListing('l1', 'Alfama Limestone Loft', 'Active', 'Alfama, Lisbon'),
    makeListing('l2', 'Coastal Cottage', 'Archived', 'St Ives, Cornwall'),
    makeListing('l3', 'Estrela Townhouse', 'Active', 'Estrela, Lisbon'),
  ];

  assert.equal(filterHostListings(listings, 'all', '').length, 3);
  assert.deepEqual(
    filterHostListings(listings, 'live', '').map((l) => l.listing_hash),
    ['l1', 'l3'],
  );
  assert.deepEqual(
    filterHostListings(listings, 'hidden', '').map((l) => l.listing_hash),
    ['l2'],
  );
  assert.deepEqual(
    filterHostListings(listings, 'all', 'cornwall').map((l) => l.listing_hash),
    ['l2'],
  );
  assert.deepEqual(
    filterHostListings(listings, 'live', 'lisbon').map((l) => l.listing_hash),
    ['l1', 'l3'],
  );
  assert.deepEqual(
    filterHostListings(listings, 'all', 'estrela').map((l) => l.listing_hash),
    ['l3'],
  );
});

test('formatHiddenPropertiesNotice and hostBookingFilterLabel format readable copy', () => {
  assert.equal(formatHiddenPropertiesNotice(0), null);
  assert.equal(formatHiddenPropertiesNotice(1), '1 of your properties is currently hidden from guests.');
  assert.equal(formatHiddenPropertiesNotice(2), '2 of your properties are currently hidden from guests.');
  assert.equal(hostBookingFilterLabel('all', null, null), null);
  assert.equal(
    hostBookingFilterLabel('upcoming', 'Alfama Loft', 'l1'),
    'Upcoming reservations · Property: Alfama Loft',
  );
});
