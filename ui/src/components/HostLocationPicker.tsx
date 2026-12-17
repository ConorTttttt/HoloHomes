import { useEffect, useRef, useState } from 'react';
import { maplibregl } from '../lib/maplibre';
import { Loader2, MapPin, Search } from 'lucide-react';
import { encodeGeohash, encodeH3Cell } from '../lib/geo';
import { POPULAR_PLACES, reverseGeocode, searchPlaces, type Place } from '../lib/geocode';
import { MAP_STYLES, type MapStyleKey } from '../lib/mapOverlays';
import type { GeoPoint } from '../adapters';

type HostLocationPickerProps = {
  location: GeoPoint;
  neighborhood: string;
  showDevDetails?: boolean;
  onChange: (point: GeoPoint, neighborhood: string) => void;
};

export function HostLocationPicker({
  location,
  neighborhood,
  showDevDetails = false,
  onChange,
}: HostLocationPickerProps) {
  const mapElRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const initializedStyleRef = useRef<MapStyleKey>('clean');
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [mapStyle, setMapStyle] = useState<MapStyleKey>('clean');
  const [query, setQuery] = useState(neighborhood);
  const [results, setResults] = useState<Place[]>([]);
  const [searching, setSearching] = useState(false);

  const geohash = encodeGeohash(location.lat, location.lng, 7);
  const h3Cell = encodeH3Cell(location.lat, location.lng, 7);

  useEffect(() => {
    if (!mapElRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: mapElRef.current,
      style: MAP_STYLES[initializedStyleRef.current].url,
      center: [location.lng, location.lat],
      zoom: 12.8,
      attributionControl: false,
      pitchWithRotate: false,
      dragRotate: false,
    });

    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution: '© OpenStreetMap contributors',
      }),
      'bottom-right',
    );
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    const pinEl = document.createElement('div');
    pinEl.className = 'holo-host-pin';
    pinEl.title = 'Drag or click map to position listing';

    const marker = new maplibregl.Marker({
      element: pinEl,
      anchor: 'center',
      draggable: true,
    })
      .setLngLat([location.lng, location.lat])
      .addTo(map);

    const commitPoint = async (lat: number, lng: number) => {
      const next: GeoPoint = {
        lat: Number(lat.toFixed(5)),
        lng: Number(lng.toFixed(5)),
      };
      marker.setLngLat([next.lng, next.lat]);
      const resolved = (await reverseGeocode(next.lat, next.lng)) ?? `${next.lat}, ${next.lng}`;
      setQuery(resolved);
      onChangeRef.current(next, resolved);
    };

    map.on('click', (ev: maplibregl.MapMouseEvent) => {
      void commitPoint(ev.lngLat.lat, ev.lngLat.lng);
    });

    marker.on('dragend', () => {
      const lngLat = marker.getLngLat();
      void commitPoint(lngLat.lat, lngLat.lng);
    });

    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(mapElRef.current);

    const initTimer = window.setTimeout(() => {
      map.resize();
    }, 120);

    mapRef.current = map;
    markerRef.current = marker;

    return () => {
      window.clearTimeout(initTimer);
      ro.disconnect();
      marker.remove();
      map.remove();
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || initializedStyleRef.current === mapStyle) return;
    initializedStyleRef.current = mapStyle;
    map.setStyle(MAP_STYLES[mapStyle].url, { diff: false });
  }, [mapStyle]);

  useEffect(() => {
    if (!mapRef.current || !markerRef.current) return;
    markerRef.current.setLngLat([location.lng, location.lat]);
    mapRef.current.easeTo({ center: [location.lng, location.lat], duration: 350 });
  }, [location.lat, location.lng]);

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!query.trim()) return;
    setSearching(true);
    try {
      const found = await searchPlaces(query.trim(), 5);
      setResults(found);
    } catch {
      setResults(POPULAR_PLACES);
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="space-y-4">
      <form onSubmit={handleSearch} className="flex gap-2">
        <div className="relative flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#6B625C]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search address, postcode, or neighbourhood…"
            aria-label="Listing address search"
            className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] py-2.5 pl-9 pr-3 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
          />
        </div>
        <button
          type="submit"
          disabled={searching}
          className="inline-flex items-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
        >
          {searching && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          <span>Locate</span>
        </button>
      </form>

      {results.length > 0 && (
        <ul className="divide-y divide-[#E8E2D9] rounded-xl border border-[#E8E2D9] bg-white">
          {results.map((place, idx) => (
            <li key={`${place.label}-${idx}`}>
              <button
                type="button"
                onClick={() => {
                  setQuery(place.label);
                  setResults([]);
                  onChange({ lat: place.lat, lng: place.lng }, place.label);
                }}
                className="flex w-full items-center gap-2 px-3.5 py-2 text-left text-xs font-medium text-[#231D1A] hover:bg-[#F4EDE4]/60 cursor-pointer"
              >
                <MapPin className="h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                <span className="truncate">{place.label}</span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {/* Interactive click-to-drop & draggable pin MapLibre vector map */}
      <div className="relative overflow-hidden rounded-2xl border border-[#E8E2D9] bg-[#EFECE5]">
        <div ref={mapElRef} data-testid="host-location-map" className="h-64 w-full" />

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
      </div>

      {/* Live DHT Geohash & H3 Cell Preview — only shown when Developer Mode is enabled */}
      {showDevDetails && (
        <div className="grid grid-cols-1 gap-3 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 sm:grid-cols-3">
          <div>
            <div className="text-[11px] font-semibold text-[#6B625C]">Coordinates (DHT GeoPoint)</div>
            <div className="mt-1 font-mono text-xs font-medium text-[#231D1A] tabular-nums">
              {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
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
