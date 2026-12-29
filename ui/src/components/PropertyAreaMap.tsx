import { useEffect, useMemo, useRef } from 'react';
import { maplibregl } from '../lib/maplibre';
import { MAP_STYLES, buildRadiusCircleGeoJson } from '../lib/mapOverlays';
import { APPROX_AREA_MAX_ZOOM, approximateArea } from '../lib/approxArea';
import { publicArea } from '../lib/publicArea';
import type { GeoPoint, PublicAreaResolution } from '../adapters';

type PropertyAreaMapProps = {
  location: GeoPoint;
  /**
   * approximate: the public view, a circle round the listing's coarse area (never the point);
   * exact: the exact pin (used in host confirmation or authorised guest arrival guide);
   * host-preview: the host's exact pin inside the shaded public area circle.
   */
  mode: 'approximate' | 'exact' | 'host-preview';
  /** The listing's public area cell (`listing.h3_cell`), for approximate or host-preview views. */
  publicCell?: string;
  /** Public area resolution (7, 6, or 5) when `publicCell` is not yet stored. */
  publicResolution?: PublicAreaResolution;
  /** Optional callback when the host drags the exact pin in `host-preview` mode. */
  onExactLocationChange?: (point: GeoPoint) => void;
  /** Zoom, pan and fullscreen controls. */
  interactive?: boolean;
  className?: string;
  testId?: string;
};

const SOURCE_ID = 'holo-approx-area';

/** A MapLibre map of one property's area, reusing the app's map styles and worker. */
export function PropertyAreaMap({
  location,
  mode,
  publicCell,
  publicResolution,
  onExactLocationChange,
  interactive = true,
  className = 'h-72 w-full',
  testId,
}: PropertyAreaMapProps) {
  const elRef = useRef<HTMLDivElement>(null);
  const onExactChangeRef = useRef(onExactLocationChange);
  onExactChangeRef.current = onExactLocationChange;

  const effectiveCell = useMemo(() => {
    if (publicCell) return publicCell;
    if (publicResolution) return publicArea(location, publicResolution).cell;
    return undefined;
  }, [publicCell, publicResolution, location.lat, location.lng]);

  const area = useMemo(
    () => (mode === 'approximate' || mode === 'host-preview' ? approximateArea(location, effectiveCell) : null),
    [mode, location.lat, location.lng, effectiveCell],
  );
  const center = area ? area.center : location;

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const map = new maplibregl.Map({
      container: el,
      style: MAP_STYLES.clean.url,
      center: [center.lng, center.lat],
      zoom: mode === 'exact' ? 15 : 13,
      maxZoom: mode === 'approximate' ? APPROX_AREA_MAX_ZOOM : 18,
      interactive,
      attributionControl: false,
      pitchWithRotate: false,
      dragRotate: false,
      // On touch screens, one finger scrolls the page; two move the map.
      cooperativeGestures: interactive,
    });
    map.addControl(
      new maplibregl.AttributionControl({ compact: true, customAttribution: '© OpenStreetMap contributors' }),
      'bottom-right',
    );
    if (interactive) {
      map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
      map.addControl(new maplibregl.FullscreenControl(), 'top-right');
    }

    let marker: maplibregl.Marker | null = null;
    if (area) {
      const circle = buildRadiusCircleGeoJson(area.center, area.radiusKm);
      const addArea = () => {
        if (map.getSource(SOURCE_ID)) return;
        map.addSource(SOURCE_ID, { type: 'geojson', data: circle as unknown as Parameters<maplibregl.GeoJSONSource['setData']>[0] });
        map.addLayer({ id: `${SOURCE_ID}-fill`, type: 'fill', source: SOURCE_ID, paint: { 'fill-color': '#B86B21', 'fill-opacity': 0.16 } });
        map.addLayer({
          id: `${SOURCE_ID}-line`,
          type: 'line',
          source: SOURCE_ID,
          paint: { 'line-color': '#B86B21', 'line-width': 2, 'line-opacity': 0.75 },
        });
      };
      if (map.isStyleLoaded()) addArea();
      else map.on('load', addArea);
      // Frame the whole area.
      const ring = circle.features[0]?.geometry.coordinates[0] ?? [];
      if (ring.length) {
        const lngs = ring.map((c) => c[0]);
        const lats = ring.map((c) => c[1]);
        map.fitBounds(
          [
            [Math.min(...lngs), Math.min(...lats)],
            [Math.max(...lngs), Math.max(...lats)],
          ],
          { padding: 28, duration: 0, maxZoom: 14.5 },
        );
      }
    }

    if (mode === 'exact' || mode === 'host-preview') {
      const pinEl = document.createElement('div');
      pinEl.className = 'holo-host-pin';
      pinEl.title = onExactChangeRef.current ? 'Drag to adjust exact property pin' : 'Exact property location';
      marker = new maplibregl.Marker({
        element: pinEl,
        anchor: 'center',
        draggable: mode === 'host-preview' && Boolean(onExactChangeRef.current),
      })
        .setLngLat([location.lng, location.lat])
        .addTo(map);
      if (mode === 'host-preview' && onExactChangeRef.current) {
        marker.on('dragend', () => {
          const ll = marker!.getLngLat();
          onExactChangeRef.current?.({
            lat: Number(ll.lat.toFixed(5)),
            lng: Number(ll.lng.toFixed(5)),
          });
        });
      }
    }

    const ro = new ResizeObserver(() => map.resize());
    ro.observe(el);
    return () => {
      ro.disconnect();
      marker?.remove();
      map.remove();
    };
    // Recreated only when what it shows changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, interactive, center.lat, center.lng, location.lat, location.lng, effectiveCell]);

  return (
    <div
      ref={elRef}
      data-testid={testId}
      data-map-mode={mode}
      {...(area ? { 'data-area-radius-km': area.radiusKm.toFixed(2) } : {})}
      className={className}
    />
  );
}
