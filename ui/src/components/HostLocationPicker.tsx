import { useEffect, useRef, useState } from 'react';
import { maplibregl } from '../lib/maplibre';
import { AlertTriangle, Check, Info, Loader2, LocateFixed, Lock, MapPin, RefreshCw, Search } from 'lucide-react';
import { encodeGeohash, encodeH3Cell } from '../lib/geo';
import { reverseGeocodePlace, searchAddresses, type Place } from '../lib/geocode';
import { MAP_STYLES, type MapStyleKey } from '../lib/mapOverlays';
import {
  geolocationErrorMessage,
  locationProblem,
  pinMoved,
  resolved,
  searchChosen,
  typed,
  type LocationDraft,
  type LocationSource,
} from '../lib/locationDraft';
import type { GeoPoint } from '../adapters';

type HostLocationPickerProps = {
  draft: LocationDraft;
  /** Applies a change to the latest draft (functional, so async answers never use a stale one). */
  onDraftChange: (update: (d: LocationDraft) => LocationDraft) => void;
  showDevDetails?: boolean;
  /** For a published listing (fixed location): looks the place name up again for the same pin. */
  onRefreshFixedLabel?: () => Promise<void>;
  /** For a published listing: start a replacement listing at another location. */
  onRelocate?: () => void;
};

/** With no location yet, the map shows Europe and the Atlantic, with no pin. */
const WORLD_VIEW = { center: [10, 35] as [number, number], zoom: 1.6 };
const PIN_ZOOM = 15;

export function HostLocationPicker({
  draft,
  onDraftChange,
  showDevDetails = false,
  onRefreshFixedLabel,
  onRelocate,
}: HostLocationPickerProps) {
  const fixed = draft.status === 'fixed';
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const initializedStyleRef = useRef<MapStyleKey>('clean');
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;

  const [mapStyle, setMapStyle] = useState<MapStyleKey>('clean');
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  /** Moves the pin and looks up the new point's place name; older answers are discarded. */
  const seqRef = useRef(draft.seq);
  const placePinRef = useRef<(point: GeoPoint, source: LocationSource) => void>(() => undefined);
  placePinRef.current = (point, source) => {
    if (draftRef.current.status === 'fixed') return;
    // A local counter: two moves before the next render must not share a number.
    seqRef.current = Math.max(seqRef.current, draftRef.current.seq) + 1;
    const seq = seqRef.current;
    onDraftChangeRef.current((d) => pinMoved(d, point, source, seq));
    setResults([]);
    const rounded = { lat: Number(point.lat.toFixed(5)), lng: Number(point.lng.toFixed(5)) };
    reverseGeocodePlace(rounded.lat, rounded.lng).then(
      (place) => onDraftChangeRef.current((d) => resolved(d, seq, place)),
      (e: unknown) => onDraftChangeRef.current((d) => resolved(d, seq, e instanceof Error ? e : new Error(String(e)))),
    );
  };

  const ensureMarker = (map: maplibregl.Map, point: GeoPoint) => {
    if (markerRef.current) {
      markerRef.current.setLngLat([point.lng, point.lat]);
      return;
    }
    const pinEl = document.createElement('div');
    pinEl.className = 'holo-host-pin';
    pinEl.dataset.testid = 'host-location-pin';
    pinEl.title = fixed ? 'Published location (fixed)' : 'Drag the pin onto your home';
    const marker = new maplibregl.Marker({ element: pinEl, anchor: 'center', draggable: !fixed })
      .setLngLat([point.lng, point.lat])
      .addTo(map);
    marker.on('dragend', () => {
      const p = marker.getLngLat();
      placePinRef.current({ lat: p.lat, lng: p.lng }, 'pin');
    });
    markerRef.current = marker;
  };

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;
    const start = draftRef.current.point;
    const map = new maplibregl.Map({
      container: mapElRef.current,
      style: MAP_STYLES[initializedStyleRef.current].url,
      center: start ? [start.lng, start.lat] : WORLD_VIEW.center,
      zoom: start ? PIN_ZOOM : WORLD_VIEW.zoom,
      attributionControl: false,
      pitchWithRotate: false,
      dragRotate: false,
    });
    map.addControl(
      new maplibregl.AttributionControl({ compact: true, customAttribution: '© OpenStreetMap contributors' }),
      'bottom-right',
    );
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    if (start) ensureMarker(map, start);
    map.on('click', (ev: maplibregl.MapMouseEvent) => {
      placePinRef.current({ lat: ev.lngLat.lat, lng: ev.lngLat.lng }, 'pin');
    });
    const ro = new ResizeObserver(() => map.resize());
    ro.observe(mapElRef.current);
    const initTimer = window.setTimeout(() => map.resize(), 120);
    mapRef.current = map;
    return () => {
      window.clearTimeout(initTimer);
      ro.disconnect();
      markerRef.current?.remove();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
    // The map is created once; later pin changes are applied by the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || initializedStyleRef.current === mapStyle) return;
    initializedStyleRef.current = mapStyle;
    map.setStyle(MAP_STYLES[mapStyle].url, { diff: false });
  }, [mapStyle]);

  // Keep the pin and the view on the draft's point.
  const pointKey = draft.point ? `${draft.point.lat},${draft.point.lng}` : '';
  useEffect(() => {
    const map = mapRef.current;
    const point = draftRef.current.point;
    if (!map || !point) return;
    ensureMarker(map, point);
    const zoom = Math.max(map.getZoom(), draftRef.current.source === 'search' ? 13 : PIN_ZOOM - 1);
    map.easeTo({ center: [point.lng, point.lat], zoom, duration: 350 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointKey]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = draft.query.trim();
    if (q.length < 2) {
      setSearchError('Type at least two characters of the address, postcode or town.');
      return;
    }
    setSearching(true);
    setSearchError(null);
    try {
      const found = await searchAddresses(q, 6);
      setResults(found);
      if (found.length === 0) setSearchError(`No places found for “${q}”. Try the street and town, or place the pin on the map.`);
    } catch {
      setResults([]);
      setSearchError('Address search is unavailable right now (the geocoder did not answer). Try again, or place the pin on the map.');
    } finally {
      setSearching(false);
    }
  };

  const handleUseMyLocation = () => {
    setGeoError(null);
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoError(geolocationErrorMessage(null));
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        placePinRef.current({ lat: pos.coords.latitude, lng: pos.coords.longitude }, 'device');
      },
      (err) => {
        setLocating(false);
        setGeoError(geolocationErrorMessage(err.code));
      },
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    );
  };

  const retryLookup = () => {
    if (draft.point) placePinRef.current(draft.point, draft.source ?? 'pin');
  };

  const problem = locationProblem(draft);
  const geohash = draft.point ? encodeGeohash(draft.point.lat, draft.point.lng, 7) : null;
  const h3Cell = draft.point ? encodeH3Cell(draft.point.lat, draft.point.lng, 7) : null;

  return (
    <div className="space-y-3" data-testid="host-location-picker" data-location-status={draft.status}>
      {fixed ? (
        <div
          data-testid="location-fixed-notice"
          className="flex items-start gap-2.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-3 text-xs text-[#231D1A]"
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#6B625C]" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="font-semibold">
              Published location: <span data-testid="location-label">{draft.label || 'no place name'}</span>
            </p>
            <p className="leading-relaxed text-[#6B625C]">
              A listing’s location cannot change after it is published: the network refuses any update that moves it,
              because search finds listings by their location. To move this home, publish a replacement listing at the
              new location; this listing’s bookings and reviews stay with it.
            </p>
            <div className="flex flex-wrap gap-2 pt-0.5">
              {onRelocate && (
                <button
                  type="button"
                  onClick={onRelocate}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#2B2320] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
                >
                  <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                  Move to a new location…
                </button>
              )}
              {onRefreshFixedLabel && (
                <button
                  type="button"
                  disabled={refreshing}
                  onClick={async () => {
                    setRefreshing(true);
                    try {
                      await onRefreshFixedLabel();
                    } finally {
                      setRefreshing(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-[#E8E2D9] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-50 cursor-pointer"
                >
                  {refreshing ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
                  Look up the place name for this pin again
                </button>
              )}
            </div>
          </div>
        </div>
      ) : (
        <>
          <form onSubmit={handleSearch} className="flex flex-col gap-2 sm:flex-row">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B625C]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={draft.query}
                onChange={(e) => {
                  const text = e.target.value;
                  setSearchError(null);
                  onDraftChange((d) => typed(d, text));
                }}
                placeholder="Street and town, postcode, or neighbourhood…"
                aria-label="Listing address search"
                className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] py-2.5 pl-9 pr-3 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
              />
            </div>
            <div className="flex gap-2">
              <button
                type="submit"
                disabled={searching}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] disabled:opacity-60 cursor-pointer sm:flex-none"
              >
                {searching && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>Search</span>
              </button>
              <button
                type="button"
                onClick={handleUseMyLocation}
                disabled={locating}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2.5 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] disabled:opacity-60 cursor-pointer sm:flex-none"
              >
                {locating ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <LocateFixed className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Use my current location</span>
              </button>
            </div>
          </form>

          {(searchError || geoError) && (
            <p role="alert" className="text-xs font-medium text-[#C83E37]">
              {searchError ?? geoError}
            </p>
          )}

          <p
            data-testid="geocoder-privacy-notice"
            className="flex items-start gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-[11px] leading-relaxed text-[#6B625C]"
          >
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
            <span>
              Address searches and pin lookups are sent to Komoot’s Photon service (OpenStreetMap) to resolve your area
              name. HoloHomes keeps your exact pin and street address private on your device.
            </span>
          </p>

          {results.length > 0 && (
            <ul
              data-testid="location-search-results"
              className="divide-y divide-[#E8E2D9] rounded-xl border border-[#E8E2D9] bg-white"
            >
              {results.map((place, idx) => (
                <li key={`${place.label}-${idx}`}>
                  <button
                    type="button"
                    onClick={() => {
                      setResults([]);
                      onDraftChange((d) => searchChosen(d, place));
                    }}
                    className="flex w-full items-start gap-2 px-3.5 py-2 text-left text-xs text-[#231D1A] hover:bg-[#F4EDE4]/60 cursor-pointer"
                  >
                    <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{place.label}</span>
                      {place.areaLabel && place.areaLabel !== place.label && (
                        <span className="block truncate text-[11px] text-[#6B625C]">Shown to guests as {place.areaLabel}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <div className="relative overflow-hidden rounded-2xl border border-[#E8E2D9] bg-[#EFECE5]">
        <div ref={mapElRef} data-testid="host-location-map" className="h-64 w-full sm:h-72" />
        <div
          role="group"
          aria-label="Host map style"
          className="absolute left-2.5 top-2.5 z-10 inline-flex items-center rounded-lg border border-[#2B2320]/12 bg-white/95 p-0.5 text-[10px] font-semibold shadow-sm"
        >
          {(['clean', 'detailed'] as const).map((key) => {
            const active = mapStyle === key;
            return (
              <button
                key={key}
                type="button"
                aria-pressed={active}
                onClick={() => setMapStyle(key)}
                className={`rounded-md px-2 py-1 transition-colors cursor-pointer ${
                  active ? 'bg-[#2B2320] text-white' : 'text-[#6B625C] hover:text-[#231D1A]'
                }`}
              >
                {MAP_STYLES[key].label}
              </button>
            );
          })}
        </div>
        {!draft.point && !fixed && (
          <div className="pointer-events-none absolute inset-x-0 bottom-9 z-10 flex justify-center">
            <span className="rounded-full bg-white/95 px-3 py-1 text-[11px] font-semibold text-[#231D1A] shadow-sm">
              Search above, or tap the map where your home is
            </span>
          </div>
        )}
      </div>

      {!fixed && (
        <div
          data-testid="location-status"
          role="status"
          className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
            draft.status === 'confirmed'
              ? 'border-[#C5E5D4] bg-[#F3FAF6] text-[#1F6E4A]'
              : draft.status === 'failed'
                ? 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]'
                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
          }`}
        >
          {draft.status === 'confirmed' ? (
            <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : draft.status === 'resolving' ? (
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
          ) : draft.status === 'failed' ? (
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          ) : (
            <MapPin className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0 flex-1">
            {draft.status === 'confirmed' ? (
              <>
                <p className="font-semibold">
                  Location set: <span data-testid="location-label">{draft.label}</span>
                </p>
                <p className="mt-0.5 text-[11px] text-[#1F6E4A]/90">
                  {draft.source === 'search'
                    ? 'The pin is at the search result. Drag it onto your home if it is not already there.'
                    : 'Drag the pin if it is not exactly on your home. Guests see only the general area.'}
                </p>
              </>
            ) : (
              <p className="font-medium">{problem}</p>
            )}
          </div>
          {draft.status === 'failed' && draft.point && (
            <button
              type="button"
              onClick={retryLookup}
              className="shrink-0 rounded-lg border border-[#C83E37]/30 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {showDevDetails && draft.point && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-semibold text-[#6B625C]">Coordinates (DHT GeoPoint)</div>
            <div className="mt-1 font-mono text-xs font-medium text-[#231D1A] tabular-nums">
              {draft.point.lat.toFixed(5)}, {draft.point.lng.toFixed(5)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#4338CA]">Encoded Geohash (p7)</div>
            <div className="mt-1 font-mono text-xs font-semibold text-[#231D1A]">{geohash}</div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-[#B86B21]">Encoded H3 Cell (r7)</div>
            <div className="mt-1 font-mono text-xs font-semibold text-[#231D1A]">{h3Cell}</div>
          </div>
        </div>
      )}
    </div>
  );
}
