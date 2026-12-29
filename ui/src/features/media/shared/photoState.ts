/**
 * What a guest is told while a shared photograph is not yet shown, by time since the first request
 * (docs/MEDIA_BENCHMARKS.md, "Failure experience"). Feedback starts within seconds, independent of
 * how long one network read waits (up to MEDIA_READ_TIMEOUT_MS): 2 s "Retrieving from the network",
 * 10 s "Taking longer than expected", 45 s "Temporarily unavailable" with Try again while the
 * attempts above carry on in the background.
 */
export const PHOTO_RETRIEVING_AFTER_MS = 2_000;
export const PHOTO_SLOW_AFTER_MS = 10_000;
export const PHOTO_UNAVAILABLE_AFTER_MS = 45_000;

export type PhotoDisplayState = 'loading' | 'retrieving' | 'slow' | 'unavailable' | 'shown';

/** Pure: the state shown for an unresolved shared photograph (unit-tested). */
export function sharedPhotoState(elapsedMs: number, attemptsExhausted: boolean): Exclude<PhotoDisplayState, 'shown'> {
  if (attemptsExhausted || elapsedMs >= PHOTO_UNAVAILABLE_AFTER_MS) return 'unavailable';
  if (elapsedMs >= PHOTO_SLOW_AFTER_MS) return 'slow';
  if (elapsedMs >= PHOTO_RETRIEVING_AFTER_MS) return 'retrieving';
  return 'loading';
}
