/**
 * A host's property location while they set it, kept consistent: the place name and the pin
 * always describe the same point, or the location is not publishable.
 *
 * - Choosing a search result sets the pin and the name together.
 * - Moving the pin (dragging, tapping the map, or the device's location) clears the name until
 *   the geocoder names the new point; an answer for an older pin position is ignored.
 * - Typing a new search invalidates the location until a result is chosen or the pin is placed.
 * - A geocoder failure leaves the location unresolved, with an explanation, never a guessed name.
 *
 * A listing's location cannot change after publishing (the integrity zome refuses it), so a
 * published listing's location is `fixed`: shown, never edited.
 */
import type { GeoPoint } from '../adapters/HoloHomesAdapter';
import type { Place, PlaceAddress, PlacePrivateSuggestion } from './geocode';

export type LocationStatus = 'empty' | 'editing' | 'resolving' | 'confirmed' | 'failed' | 'fixed';
export type LocationSource = 'search' | 'pin' | 'device' | 'existing';

export type LocationDraft = {
  status: LocationStatus;
  /** The pin, when there is one. Publishable only when `status` is confirmed. */
  point: GeoPoint | null;
  /** The area label (neighbourhood, town, country) of `point`, once resolved. */
  label: string;
  address: PlaceAddress | null;
  placeType?: string | null;
  privateSuggestion?: PlacePrivateSuggestion | null;
  /** The point `label` was resolved for: a label for any other point is a mismatch. */
  resolvedFor: GeoPoint | null;
  source: LocationSource | null;
  /** The text in the search box. */
  query: string;
  error: string | null;
  /** Bumped on every pin move: a geocoder answer applies only to the move it was asked for. */
  seq: number;
};

/** Pins are kept to five decimal places (about a metre), as before. */
export const roundPoint = (p: GeoPoint): GeoPoint => ({
  lat: Number(p.lat.toFixed(5)),
  lng: Number(p.lng.toFixed(5)),
});

export const samePoint = (a: GeoPoint | null, b: GeoPoint | null): boolean =>
  a !== null && b !== null && Math.abs(a.lat - b.lat) < 1e-6 && Math.abs(a.lng - b.lng) < 1e-6;

export const EMPTY_LOCATION: LocationDraft = {
  status: 'empty',
  point: null,
  label: '',
  address: null,
  placeType: null,
  privateSuggestion: null,
  resolvedFor: null,
  source: null,
  query: '',
  error: null,
  seq: 0,
};

/** A published listing's location: fixed, labelled with what it was published with. */
export function fixedLocation(point: GeoPoint, label: string | undefined): LocationDraft {
  return {
    ...EMPTY_LOCATION,
    status: 'fixed',
    point,
    label: label ?? '',
    resolvedFor: point,
    source: 'existing',
    query: label ?? '',
  };
}

/** The host typed in the search box: any location not yet re-chosen is no longer confirmed. */
export function typed(d: LocationDraft, text: string): LocationDraft {
  if (d.status === 'fixed') return d;
  if (text === d.query) return d;
  return {
    ...d,
    query: text,
    status: text.trim() ? 'editing' : d.point ? 'editing' : 'empty',
    error: null,
  };
}

/**
 * The pin moved to `point` (drag, map tap or device location): its name must be looked up.
 * `seq` names this move (default: the next one); the lookup's answer is applied with it.
 */
export function pinMoved(d: LocationDraft, point: GeoPoint, source: LocationSource = 'pin', seq = d.seq + 1): LocationDraft {
  if (d.status === 'fixed') return d;
  return {
    ...d,
    status: 'resolving',
    point: roundPoint(point),
    label: '',
    address: null,
    placeType: null,
    privateSuggestion: null,
    resolvedFor: null,
    source,
    error: null,
    seq: Math.max(seq, d.seq + 1),
  };
}

/**
 * The geocoder answered for pin move `seq`: a place, null for "no named place here", or an
 * Error when it could not be reached. Answers for an older move are ignored.
 */
export function resolved(d: LocationDraft, seq: number, result: Place | null | Error): LocationDraft {
  if (d.status !== 'resolving' || seq !== d.seq || !d.point) return d;
  if (result instanceof Error) {
    return {
      ...d,
      status: 'failed',
      error: 'The place name could not be looked up (the geocoder did not answer). Check your connection and try again.',
    };
  }
  const label = result?.areaLabel ?? '';
  if (!result || !label) {
    return {
      ...d,
      status: 'failed',
      error: 'There is no named town or neighbourhood at the pin. Move it onto your property.',
    };
  }
  return {
    ...d,
    status: 'confirmed',
    label,
    address: result.address ?? null,
    placeType: result.placeType ?? null,
    privateSuggestion: result.privateSuggestion ?? null,
    resolvedFor: d.point,
    query: label,
    error: null,
  };
}

/** The host chose a search result: the pin and the name come from the same result. */
export function searchChosen(d: LocationDraft, place: Place): LocationDraft {
  if (d.status === 'fixed') return d;
  const point = roundPoint({ lat: place.lat, lng: place.lng });
  const label = place.areaLabel ?? '';
  if (!label) {
    return { ...pinMoved(d, point, 'search'), status: 'failed', error: 'That result has no town or country. Choose another, or place the pin.' };
  }
  return {
    ...d,
    status: 'confirmed',
    point,
    label,
    address: place.address ?? null,
    placeType: place.placeType ?? null,
    privateSuggestion: place.privateSuggestion ?? null,
    resolvedFor: point,
    source: 'search',
    query: label,
    error: null,
    seq: d.seq + 1,
  };
}

/** Why this location cannot be published, or null when it can. */
export function locationProblem(d: LocationDraft): string | null {
  switch (d.status) {
    case 'empty':
      return "Set your home's location: search for the address, use your current location, or tap the map.";
    case 'editing':
      return 'Choose one of the search results, or place the pin, to confirm the location.';
    case 'resolving':
      return 'Looking up the place name for the pin…';
    case 'failed':
      return d.error ?? 'The location could not be confirmed.';
    case 'fixed':
    case 'confirmed':
      if (!d.point || !d.label.trim()) return 'The location has no place name yet.';
      if (!samePoint(d.resolvedFor, d.point)) return 'The place name does not match the pin. Place the pin again.';
      return null;
  }
}

/** A browser geolocation error, as something a host can act on. */
export function geolocationErrorMessage(code: number | null): string {
  switch (code) {
    case 1:
      return 'Location access was refused. Allow it in your browser, or search for the address instead.';
    case 2:
      return 'Your device could not determine its location. Search for the address instead.';
    case 3:
      return 'Finding your location took too long. Try again, or search for the address instead.';
    default:
      return 'Your browser cannot share its location here. Search for the address instead.';
  }
}
