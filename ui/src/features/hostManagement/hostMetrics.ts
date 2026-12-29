/**
 * Canonical host dashboard metrics and property/booking filter helpers.
 *
 * Counts strictly use `lifecycleOf(booking)` rather than inferring confirmed stays
 * from raw `response.decision`, so unpaid escrow acceptances or synchronising bookings
 * are never counted as confirmed upcoming or current stays.
 */
import type { ActionHash, BookingView, ListingView } from '../../adapters/HoloHomesAdapter';
import { lifecycleOf } from '../../lib/bookingLifecycle';

export type HostPropertyFilter = 'all' | 'live' | 'hidden';
export type HostBookingFilter = 'all' | 'pending' | 'upcoming' | 'current';

export type HostOverviewMetrics = {
  totalProperties: number;
  liveProperties: number;
  hiddenProperties: number;
  pendingRequests: number;
  upcomingReservations: number;
  currentStays: number;
};

/** Returns true when a booking represents an active current stay at `nowUs`. */
export function isCurrentHostStay(req: BookingView, nowUs: number = Date.now() * 1000): boolean {
  const lc = lifecycleOf(req);
  if (lc.status === 'CheckedIn') return true;
  if (!lc.stay_confirmed) return false;
  if (lc.status !== 'Confirmed' && lc.status !== 'AcceptedNoEscrow') return false;
  return lc.deadlines.check_in <= nowUs && lc.deadlines.check_out > nowUs;
}

/** Returns true when a booking is a confirmed upcoming reservation (check-in strictly in the future). */
export function isUpcomingHostReservation(req: BookingView, nowUs: number = Date.now() * 1000): boolean {
  const lc = lifecycleOf(req);
  if (!lc.stay_confirmed) return false;
  if (lc.status !== 'Confirmed' && lc.status !== 'AcceptedNoEscrow') return false;
  return lc.deadlines.check_in > nowUs;
}

/** Returns true when a booking satisfies the selected host booking overview filter. */
export function bookingMatchesHostFilter(
  req: BookingView,
  filter: HostBookingFilter,
  nowUs: number = Date.now() * 1000,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'pending') return lifecycleOf(req).status === 'Requested';
  if (filter === 'current') return isCurrentHostStay(req, nowUs);
  if (filter === 'upcoming') return isUpcomingHostReservation(req, nowUs);
  return true;
}

/** Computes real host dashboard overview counters from authoritative listings and canonical lifecycles. */
export function computeHostOverviewMetrics(
  myListings: readonly ListingView[],
  incomingRequests: readonly BookingView[],
  nowUs: number = Date.now() * 1000,
): HostOverviewMetrics {
  let liveProperties = 0;
  let hiddenProperties = 0;
  for (const item of myListings) {
    if (item.listing.status === 'Active') {
      liveProperties++;
    } else if (item.listing.status === 'Archived') {
      hiddenProperties++;
    }
  }

  let pendingRequests = 0;
  let upcomingReservations = 0;
  let currentStays = 0;
  for (const req of incomingRequests) {
    const lc = lifecycleOf(req);
    if (lc.status === 'Requested') {
      pendingRequests++;
    } else if (isCurrentHostStay(req, nowUs)) {
      currentStays++;
    } else if (isUpcomingHostReservation(req, nowUs)) {
      upcomingReservations++;
    }
  }

  return {
    totalProperties: myListings.length,
    liveProperties,
    hiddenProperties,
    pendingRequests,
    upcomingReservations,
    currentStays,
  };
}

/** Filters host properties by visibility status and searches only public title + public neighbourhood. */
export function filterHostListings(
  listings: readonly ListingView[],
  filter: HostPropertyFilter,
  query: string,
): ListingView[] {
  const normalizedQuery = query.trim().toLowerCase();
  return listings.filter((item) => {
    if (filter === 'live' && item.listing.status !== 'Active') return false;
    if (filter === 'hidden' && item.listing.status !== 'Archived') return false;
    if (!normalizedQuery) return true;
    const titleMatch = item.listing.title.toLowerCase().includes(normalizedQuery);
    const areaMatch = (item.listing.extras?.neighborhood ?? '').toLowerCase().includes(normalizedQuery);
    return titleMatch || areaMatch;
  });
}

/** Formats a clear notice for hidden properties, e.g. "2 of your properties are currently hidden from guests." */
export function formatHiddenPropertiesNotice(hiddenCount: number): string | null {
  if (hiddenCount <= 0) return null;
  if (hiddenCount === 1) {
    return '1 of your properties is currently hidden from guests.';
  }
  return `${hiddenCount} of your properties are currently hidden from guests.`;
}

/** Human-readable label for an active host booking filter chip. */
export function hostBookingFilterLabel(
  filter: HostBookingFilter,
  listingTitle?: string | null,
  listingHash?: ActionHash | null,
): string | null {
  const parts: string[] = [];
  if (filter === 'pending') parts.push('Pending booking requests');
  else if (filter === 'upcoming') parts.push('Upcoming reservations');
  else if (filter === 'current') parts.push('Current stays');
  if (listingHash) parts.push(`Property: ${listingTitle ?? 'Selected property'}`);
  return parts.length > 0 ? parts.join(' · ') : null;
}
