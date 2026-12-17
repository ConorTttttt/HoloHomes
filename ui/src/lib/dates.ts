import type { BookingDecision, BusyRange } from '../adapters/HoloHomesAdapter';

export const US_PER_MS = 1000;
export const MS_PER_DAY = 86_400_000;
export const US_PER_DAY = MS_PER_DAY * US_PER_MS;

export type TripTab = 'Upcoming' | 'Pending' | 'Past' | 'Declined';

/**
 * Categorises a guest booking into Upcoming, Pending, Past, or Declined
 * using its check_out timestamp in Unix microseconds.
 *
 * @deprecated Decision-only: it cannot see payment, expiry or refunds. Screens group bookings
 * with `tripGroup(lifecycleOf(booking))` from lib/bookingLifecycle.ts.
 */
export function classifyTripTab(
  decision: BookingDecision | null | undefined,
  checkOutUs: number,
  nowUs: number = Date.now() * US_PER_MS,
): TripTab {
  if (!decision) return 'Pending';
  if (decision === 'Declined' || decision === 'Cancelled') return 'Declined';
  return checkOutUs < nowUs ? 'Past' : 'Upcoming';
}

/** Converts an ISO date string ('YYYY-MM-DD') at UTC midnight into Unix microseconds. */
export function isoDateToUnixUs(isoDate: string): number {
  const parsed = Date.parse(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed)) {
    throw new Error(`Invalid ISO date: ${isoDate}`);
  }
  return parsed * US_PER_MS;
}

/** Converts Unix microseconds back into an ISO date string ('YYYY-MM-DD') in UTC. */
export function unixUsToIsoDate(unixUs: number): string {
  const d = new Date(Math.floor(unixUs / US_PER_MS));
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Returns today's UTC date string 'YYYY-MM-DD', optionally offset by days. */
export function relativeIsoDate(offsetDays: number, fromDate: Date = new Date()): string {
  const base = Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate());
  return unixUsToIsoDate((base + offsetDays * MS_PER_DAY) * US_PER_MS);
}

/** Formats Unix microseconds as a concise human-readable date, e.g., "14 Dec 2026". */
export function formatUnixUsDate(unixUs: number): string {
  const d = new Date(Math.floor(unixUs / US_PER_MS));
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Formats a check-in / check-out range in Unix microseconds, e.g., "14–18 Dec". */
export function formatRangeShort(checkInUs: number, checkOutUs: number): string {
  const start = new Date(Math.floor(checkInUs / US_PER_MS));
  const end = new Date(Math.floor(checkOutUs / US_PER_MS));
  const sameMonth =
    start.getUTCFullYear() === end.getUTCFullYear() && start.getUTCMonth() === end.getUTCMonth();

  if (sameMonth) {
    const month = start.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
    return `${start.getUTCDate()}–${end.getUTCDate()} ${month}`;
  }
  const s = start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const e = end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  return `${s} – ${e}`;
}

/** Number of nights between check-in and check-out (Unix microseconds). */
export function countNights(checkInUs: number, checkOutUs: number): number {
  if (checkOutUs <= checkInUs) return 0;
  return Math.round((checkOutUs - checkInUs) / US_PER_DAY);
}

/** Half-open interval overlap check [startA, endA) vs [startB, endB). */
export function rangesOverlap(startA: number, endA: number, startB: number, endB: number): boolean {
  return startA < endB && startB < endA;
}

/** Checks whether a candidate stay overlaps any confirmed busy range. */
export function hasBusyConflict(
  checkInUs: number,
  checkOutUs: number,
  busyRanges: BusyRange[],
): boolean {
  return busyRanges.some((busy) => rangesOverlap(checkInUs, checkOutUs, busy.check_in, busy.check_out));
}

/** Checks whether a single calendar day (ISO 'YYYY-MM-DD') falls inside any busy range. */
export function isDayBusy(isoDate: string, busyRanges: BusyRange[]): boolean {
  const dayStart = isoDateToUnixUs(isoDate);
  const dayEnd = dayStart + US_PER_DAY;
  return hasBusyConflict(dayStart, dayEnd, busyRanges);
}

export type StayPricing = {
  nights: number;
  nightlyRate: number;
  accommodationSubtotal: number;
  cleaningFee: number;
  p2pFee: number;
  total: number;
  typicalPlatformFee: number;
  estimatedSavings: number;
};

/** Transparent 2% HoloHomes peer-to-peer fee vs typical 17% centralized platform fee. */
export function calculateStayPricing(
  nightlyRate: number,
  cleaningFee: number,
  nights: number,
): StayPricing {
  const safeNights = Math.max(1, nights);
  const accommodationSubtotal = nightlyRate * safeNights;
  const baseTotal = accommodationSubtotal + cleaningFee;
  const p2pFee = Math.round(baseTotal * 0.02);
  const total = baseTotal + p2pFee;
  const typicalPlatformFee = Math.round(baseTotal * 0.17);
  const estimatedSavings = Math.max(0, typicalPlatformFee - p2pFee);

  return {
    nights: safeNights,
    nightlyRate,
    accommodationSubtotal,
    cleaningFee,
    p2pFee,
    total,
    typicalPlatformFee,
    estimatedSavings,
  };
}

/** Merges overlapping or contiguous [check_in, check_out) ranges into sorted minimal intervals. */
export function mergeBusyRanges(ranges: BusyRange[]): BusyRange[] {
  const valid = ranges
    .filter((r) => r.check_out > r.check_in)
    .sort((a, b) => a.check_in - b.check_in);
  const merged: BusyRange[] = [];
  for (const r of valid) {
    const prev = merged[merged.length - 1];
    if (prev && r.check_in <= prev.check_out) {
      prev.check_out = Math.max(prev.check_out, r.check_out);
    } else {
      merged.push({ check_in: r.check_in, check_out: r.check_out });
    }
  }
  return merged;
}

/** Subtracts a [check_in, check_out) interval from an array of ranges (splitting if inside). */
export function subtractBusyRange(ranges: BusyRange[], removal: BusyRange): BusyRange[] {
  if (removal.check_out <= removal.check_in) return ranges;
  const result: BusyRange[] = [];
  for (const r of ranges) {
    if (removal.check_out <= r.check_in || removal.check_in >= r.check_out) {
      result.push({ ...r });
      continue;
    }
    if (removal.check_in > r.check_in) {
      result.push({ check_in: r.check_in, check_out: removal.check_in });
    }
    if (removal.check_out < r.check_out) {
      result.push({ check_in: removal.check_out, check_out: r.check_out });
    }
  }
  return mergeBusyRanges(result);
}

/** Returns today's UTC date string 'YYYY-MM-DD'. */
export function todayIsoDate(fromDate: Date = new Date()): string {
  return relativeIsoDate(0, fromDate);
}

/** Adds (or subtracts) whole days to an ISO date string ('YYYY-MM-DD') in UTC. */
export function addDaysIso(isoDate: string, days: number): string {
  return unixUsToIsoDate(isoDateToUnixUs(isoDate) + days * US_PER_DAY);
}

/** Formats an ISO date ('YYYY-MM-DD') or Unix microsecond timestamp concisely, e.g., "14 Dec". */
export function formatShortDate(value: string | number): string {
  const d =
    typeof value === 'number'
      ? new Date(Math.floor(value / US_PER_MS))
      : new Date(`${value}T00:00:00.000Z`);
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
}

/** Formats a month/year header for calendar grids, e.g., "December 2026". */
export function formatMonthTitle(year: number, monthIndex0: number): string {
  const d = new Date(Date.UTC(year, monthIndex0, 1));
  return d.toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export type CalendarGridCell = {
  key: string;
  day: number | null;
  isoDate: string | null;
};

/** Builds a Monday-first calendar grid for a UTC year and 0-indexed month. */
export function buildCalendarGrid(year: number, monthIndex0: number): CalendarGridCell[] {
  const firstDay = new Date(Date.UTC(year, monthIndex0, 1));
  // Convert JS Sunday=0..Saturday=6 into Monday=0..Sunday=6
  const leadingBlanks = (firstDay.getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, monthIndex0 + 1, 0)).getUTCDate();
  const cells: CalendarGridCell[] = [];

  for (let i = 0; i < leadingBlanks; i += 1) {
    cells.push({ key: `blank-${year}-${monthIndex0}-${i}`, day: null, isoDate: null });
  }
  const monthStr = String(monthIndex0 + 1).padStart(2, '0');
  for (let day = 1; day <= daysInMonth; day += 1) {
    const dayStr = String(day).padStart(2, '0');
    const isoDate = `${year}-${monthStr}-${dayStr}`;
    cells.push({ key: isoDate, day, isoDate });
  }
  return cells;
}


