import { useEffect, useMemo, useRef, useState } from 'react';
import { maplibregl } from '../lib/maplibre';
import { AlertTriangle, ArrowRight, Coins, Crosshair, Layers, RefreshCw, ShieldCheck, Star, Tag, X } from 'lucide-react';
import { haversineKm, MAX_SEARCH_RADIUS_KM } from '../lib/geo';
import { formatHfAmount, formatMoney, type CurrencyCode } from '../lib/currency';
import {
  calculateDetailedStayPricing,
  formatListingPrice,
  listingCurrency,
  type OpenWindowMatch,
} from '../lib/pricing';
import {
  MAP_STYLES,
  buildGeohashCellsGeoJson,
  buildH3CellsGeoJson,
  buildRadiusCircleGeoJson,
  zoomForRadiusKm,
  type GeoJsonFeatureCollection,
  type MapStyleKey,
} from '../lib/mapOverlays';
import { clusterMatchesByPublicArea, type ExploreCluster } from '../features/privateArrival/mapClustering';
import { formatApproximateDistance } from '../features/privateArrival/publicPrivacy';
import { PhotoImg } from './PhotoImg';
import type {
  ActionHash,
  GeoPoint,
  ListingMatch,
  ListingPhoto,
  ListingReviews,
} from '../adapters';

const SOURCE_RADIUS = 'holo-search-radius';
const LAYER_RADIUS_FILL = 'holo-search-radius-fill';
const LAYER_RADIUS_LINE = 'holo-search-radius-line';

const SOURCE_GEOHASH = 'holo-geohash-cells';
const LAYER_GEOHASH_FILL = 'holo-geohash-fill';
const LAYER_GEOHASH_LINE = 'holo-geohash-line';

const SOURCE_H3 = 'holo-h3-cells';
const LAYER_H3_FILL = 'holo-h3-fill';
const LAYER_H3_LINE = 'holo-h3-line';

type OverlaySnapshot = {
  radius: GeoJsonFeatureCollection;
  geohash: GeoJsonFeatureCollection;
  h3: GeoJsonFeatureCollection;
};

type ExploreMapProps = {
  center: GeoPoint;
  radiusKm: number;
  matches: ListingMatch[];
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  reviewsByHash: Record<ActionHash, ListingReviews>;
  hostVerifiedMap: Record<string, string | null>;
  nights: number;
  checkInUs?: number | null;
  checkOutUs?: number | null;
  matchedWindowByHash?: Record<ActionHash, OpenWindowMatch | null>;
  currency: CurrencyCode;
  hoveredHash: string | null;
  selectedHash: string | null;
  geohashCells: string[];
  h3Cells: string[];
  drawIndexCells: boolean;
  layoutKey: string;
  fitBoundsVersion?: number;
  isLoadingMatches?: boolean;
  onHoverListing: (hash: string | null) => void;
  onSelectListing: (hash: string, prefillWindow?: OpenWindowMatch | null) => void;
  onSearchArea: (nextCenter: GeoPoint, nextRadiusKm: number) => void;
  onDropCenterPin: (point: GeoPoint) => void;
};

function detectWebGL2Support(): { supported: boolean; reason?: string } {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { supported: false, reason: 'No browser rendering context available.' };
  }
  if (!('WebGL2RenderingContext' in window)) {
    return { supported: false, reason: 'WebGL2RenderingContext is not supported in this browser.' };
  }
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) {
      return {
        supported: false,
        reason: 'WebGL2 context could not be created (GPU driver or software renderer unavailable).',
      };
    }
    const loseExt = gl.getExtension('WEBGL_lose_context');
    loseExt?.loseContext();
    return { supported: true };
  } catch (err) {
    return {
      supported: false,
      reason: err instanceof Error ? err.message : 'Failed to initialize WebGL2.',
    };
  }
}

function upsertGeoJsonOverlay(
  map: maplibregl.Map,
  sourceId: string,
  fillLayerId: string,
  lineLayerId: string,
  data: GeoJsonFeatureCollection,
  paint: {
    fillColor: string;
    fillOpacity: number;
    lineColor: string;
    lineWidth: number;
    lineDasharray?: number[];
  },
) {
  const geoJsonData = data as unknown as Parameters<maplibregl.GeoJSONSource['setData']>[0];
  const existingSource = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined;
  if (existingSource) {
    existingSource.setData(geoJsonData);
  } else {
    map.addSource(sourceId, {
      type: 'geojson',
      data: geoJsonData,
    });
  }

  if (!map.getLayer(fillLayerId)) {
    map.addLayer({
      id: fillLayerId,
      type: 'fill',
      source: sourceId,
      paint: {
        'fill-color': paint.fillColor,
        'fill-opacity': paint.fillOpacity,
      },
    });
  }

  if (!map.getLayer(lineLayerId)) {
    map.addLayer({
      id: lineLayerId,
      type: 'line',
      source: sourceId,
      paint: {
        'line-color': paint.lineColor,
        'line-width': paint.lineWidth,
        ...(paint.lineDasharray ? { 'line-dasharray': paint.lineDasharray } : {}),
      },
    });
  }
}

export function ExploreMap({
  center,
  radiusKm,
  matches,
  photosByHash,
  reviewsByHash,
  hostVerifiedMap,
  nights,
  checkInUs = null,
  checkOutUs = null,
  matchedWindowByHash,
  currency,
  hoveredHash,
  selectedHash,
  geohashCells,
  h3Cells,
  drawIndexCells,
  layoutKey,
  fitBoundsVersion = 0,
  isLoadingMatches = false,
  onHoverListing,
  onSelectListing,
  onSearchArea,
  onDropCenterPin,
}: ExploreMapProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersByClusterRef = useRef<Map<string, { marker: maplibregl.Marker; cluster: ExploreCluster }>>(new Map());
  const centerMarkerRef = useRef<maplibregl.Marker | null>(null);
  const isProgrammaticMoveRef = useRef(false);
  const skipNextViewSyncRef = useRef(false);
  const lastFittedVersionRef = useRef<number>(0);
  const initializedStyleRef = useRef<MapStyleKey>('clean');

  const [mapStyle, setMapStyle] = useState<MapStyleKey>('clean');
  const [areaDirty, setAreaDirty] = useState(false);
  const [previewHash, setPreviewHash] = useState<ActionHash | null>(null);
  const [selectedClusterId, setSelectedClusterId] = useState<string | null>(null);
  const [webglError, setWebglError] = useState<string | null>(null);
  const panResetTimerRef = useRef<number | null>(null);

  const clusters = useMemo(() => clusterMatchesByPublicArea(matches, currency), [matches, currency]);

  const onSelectRef = useRef(onSelectListing);
  const onHoverRef = useRef(onHoverListing);
  const onDropCenterRef = useRef(onDropCenterPin);
  const previewHashRef = useRef<ActionHash | null>(previewHash);
  const selectedClusterIdRef = useRef<string | null>(selectedClusterId);
  onSelectRef.current = onSelectListing;
  onHoverRef.current = onHoverListing;
  onDropCenterRef.current = onDropCenterPin;
  previewHashRef.current = previewHash;
  selectedClusterIdRef.current = selectedClusterId;

  const overlayData = useMemo<OverlaySnapshot>(() => {
    const empty: GeoJsonFeatureCollection = { type: 'FeatureCollection', features: [] };
    return {
      radius: buildRadiusCircleGeoJson(center, radiusKm),
      geohash: drawIndexCells ? buildGeohashCellsGeoJson(geohashCells) : empty,
      h3: drawIndexCells ? buildH3CellsGeoJson(h3Cells) : empty,
    };
  }, [center.lat, center.lng, radiusKm, geohashCells, h3Cells, drawIndexCells]);

  const latestOverlayRef = useRef<OverlaySnapshot>(overlayData);
  latestOverlayRef.current = overlayData;

  const applyOverlaysToMap = (map: maplibregl.Map) => {
    const data = latestOverlayRef.current;
    upsertGeoJsonOverlay(map, SOURCE_RADIUS, LAYER_RADIUS_FILL, LAYER_RADIUS_LINE, data.radius, {
      fillColor: '#2B2320',
      fillOpacity: 0.04,
      lineColor: '#2B2320',
      lineWidth: 1.6,
      lineDasharray: [4, 4],
    });
    upsertGeoJsonOverlay(map, SOURCE_GEOHASH, LAYER_GEOHASH_FILL, LAYER_GEOHASH_LINE, data.geohash, {
      fillColor: '#3867D6',
      fillOpacity: 0.1,
      lineColor: '#3867D6',
      lineWidth: 1.8,
    });
    upsertGeoJsonOverlay(map, SOURCE_H3, LAYER_H3_FILL, LAYER_H3_LINE, data.h3, {
      fillColor: '#B86B21',
      fillOpacity: 0.13,
      lineColor: '#B86B21',
      lineWidth: 1.8,
    });
  };

  // Mount MapLibre GL JS vector map once
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const webgl = detectWebGL2Support();
    if (!webgl.supported) {
      setWebglError(webgl.reason ?? 'WebGL2 is unavailable in this environment.');
      return;
    }

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: containerRef.current,
        style: MAP_STYLES[initializedStyleRef.current].url,
        center: [center.lng, center.lat],
        zoom: zoomForRadiusKm(radiusKm),
        attributionControl: false,
        pitchWithRotate: false,
        dragRotate: false,
      });
    } catch (err) {
      setWebglError(err instanceof Error ? err.message : 'Failed to initialize WebGL2 map.');
      return;
    }

    map.addControl(
      new maplibregl.AttributionControl({
        compact: true,
        customAttribution: '© OpenStreetMap contributors',
      }),
      'bottom-right',
    );
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

    const centerEl = document.createElement('div');
    centerEl.className = 'holo-center-pin';
    centerEl.setAttribute('aria-hidden', 'true');
    centerEl.title = 'Search centre (click map to move)';
    const centerMarker = new maplibregl.Marker({
      element: centerEl,
      anchor: 'center',
    })
      .setLngLat([center.lng, center.lat])
      .addTo(map);
    centerMarkerRef.current = centerMarker;

    const handleStyleLoad = () => {
      applyOverlaysToMap(map);
    };

    const handleStyleData = () => {
      if (
        map.isStyleLoaded() &&
        (!map.getSource(SOURCE_RADIUS) ||
          !map.getSource(SOURCE_GEOHASH) ||
          !map.getSource(SOURCE_H3))
      ) {
        applyOverlaysToMap(map);
      }
    };

    const handleUserViewportChange = (ev: maplibregl.MapLibreEvent<MouseEvent | TouchEvent | WheelEvent | undefined>) => {
      if (isProgrammaticMoveRef.current || !ev.originalEvent) {
        return;
      }
      setAreaDirty(true);
    };

    const handleMapClick = (ev: maplibregl.MapMouseEvent) => {
      const target = ev.originalEvent.target as HTMLElement | null;
      if (
        target?.closest('.holo-price-pill') ||
        target?.closest('.holo-cluster-pill') ||
        target?.closest('.maplibregl-ctrl')
      ) {
        return;
      }
      if (previewHashRef.current || selectedClusterIdRef.current) {
        setPreviewHash(null);
        setSelectedClusterId(null);
        return;
      }
      const dropped: GeoPoint = {
        lat: Number(ev.lngLat.lat.toFixed(5)),
        lng: Number(ev.lngLat.lng.toFixed(5)),
      };
      skipNextViewSyncRef.current = true;
      centerMarker.setLngLat([dropped.lng, dropped.lat]);
      setAreaDirty(false);
      onDropCenterRef.current(dropped);
    };

    map.on('style.load', handleStyleLoad);
    map.on('styledata', handleStyleData);
    map.on('dragend', handleUserViewportChange);
    map.on('zoomend', handleUserViewportChange);
    map.on('click', handleMapClick);

    mapRef.current = map;

    const ro = new ResizeObserver(() => {
      map.resize();
    });
    ro.observe(containerRef.current);

    const initTimer = window.setTimeout(() => {
      map.resize();
    }, 140);

    return () => {
      window.clearTimeout(initTimer);
      if (panResetTimerRef.current !== null) {
        window.clearTimeout(panResetTimerRef.current);
      }
      ro.disconnect();
      map.off('style.load', handleStyleLoad);
      map.off('styledata', handleStyleData);
      map.off('dragend', handleUserViewportChange);
      map.off('zoomend', handleUserViewportChange);
      map.off('click', handleMapClick);
      markersByClusterRef.current.forEach(({ marker }) => marker.remove());
      markersByClusterRef.current.clear();
      centerMarker.remove();
      centerMarkerRef.current = null;
      map.remove();
      mapRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || initializedStyleRef.current === mapStyle) return;
    initializedStyleRef.current = mapStyle;
    map.setStyle(MAP_STYLES[mapStyle].url, { diff: false });
  }, [mapStyle]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const raf = requestAnimationFrame(() => {
      map.resize();
    });
    const timer = window.setTimeout(() => {
      map.resize();
    }, 180);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [layoutKey]);

  // Keep search centre marker synced
  useEffect(() => {
    centerMarkerRef.current?.setLngLat([center.lng, center.lat]);
    if (skipNextViewSyncRef.current) {
      skipNextViewSyncRef.current = false;
    }
  }, [center.lat, center.lng, radiusKm]);

  // Smoothly auto-fit map bounds around matched listings whenever category, radius, destination, or filters change
  useEffect(() => {
    const map = mapRef.current;
    if (!map || isLoadingMatches) return;
    if (fitBoundsVersion === lastFittedVersionRef.current) return;

    lastFittedVersionRef.current = fitBoundsVersion;
    setAreaDirty(false);
    isProgrammaticMoveRef.current = true;
    if (panResetTimerRef.current !== null) {
      window.clearTimeout(panResetTimerRef.current);
    }

    if (matches.length === 1) {
      const loc = matches[0].listing.location;
      map.easeTo({
        center: [loc.lng, loc.lat],
        zoom: Math.min(13, Math.max(10.5, zoomForRadiusKm(Math.min(radiusKm, 25)))),
        duration: 450,
      });
    } else if (matches.length > 1) {
      const bounds = new maplibregl.LngLatBounds();
      for (const m of matches) {
        bounds.extend([m.listing.location.lng, m.listing.location.lat]);
      }
      map.fitBounds(bounds, {
        padding: { top: 68, bottom: 72, left: 52, right: 52 },
        maxZoom: 13,
        duration: 450,
      });
    } else {
      map.easeTo({
        center: [center.lng, center.lat],
        zoom: zoomForRadiusKm(radiusKm),
        duration: 380,
      });
    }

    panResetTimerRef.current = window.setTimeout(() => {
      isProgrammaticMoveRef.current = false;
      panResetTimerRef.current = null;
    }, 560);
  }, [fitBoundsVersion, isLoadingMatches, matches, center.lat, center.lng, radiusKm]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (map.isStyleLoaded()) {
      applyOverlaysToMap(map);
      return;
    }
    const onReady = () => {
      applyOverlaysToMap(map);
    };
    map.once('style.load', onReady);
    return () => {
      map.off('style.load', onReady);
    };
  }, [overlayData]);

  useEffect(() => {
    if (previewHash && !matches.some((m) => m.listing_hash === previewHash)) {
      setPreviewHash(null);
    }
    if (selectedClusterId && !clusters.some((c) => c.id === selectedClusterId && c.isCluster)) {
      setSelectedClusterId(null);
    }
  }, [matches, clusters, previewHash, selectedClusterId]);

  useEffect(() => {
    if (!previewHash && !selectedClusterId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewHash(null);
        setSelectedClusterId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [previewHash, selectedClusterId]);

  // Rebuild HTML price-pill and H3 area cluster markers when clusters or currency change.
  // Properties sharing a public H3 area sit at the exact same public centre; never invent offsets.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    markersByClusterRef.current.forEach(({ marker }) => marker.remove());
    markersByClusterRef.current.clear();

    const easeToPoint = (lng: number, lat: number) => {
      const mapHeight = containerRef.current?.clientHeight ?? 520;
      const upwardOffsetPx = mapHeight < 460 ? 72 : 108;
      isProgrammaticMoveRef.current = true;
      if (panResetTimerRef.current !== null) {
        window.clearTimeout(panResetTimerRef.current);
      }
      map.easeTo({
        center: [lng, lat],
        offset: [0, -upwardOffsetPx],
        duration: 320,
      });
      panResetTimerRef.current = window.setTimeout(() => {
        isProgrammaticMoveRef.current = false;
        panResetTimerRef.current = null;
      }, 420);
    };

    for (const cluster of clusters) {
      const wrapper = document.createElement('div');
      wrapper.className = 'holo-price-marker-wrap';

      if (cluster.isCluster) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'holo-cluster-pill';
        pill.dataset.testid = 'map-cluster-marker';
        pill.dataset.clusterId = cluster.id;
        pill.dataset.clusterCount = String(cluster.matches.length);
        pill.textContent = `${cluster.matches.length} stays · from ${cluster.minNightlyLabel}`;
        pill.setAttribute(
          'aria-label',
          `${cluster.matches.length} stays in ${cluster.areaLabel}, starting at ${cluster.minNightlyLabel} per night`,
        );

        pill.addEventListener('mouseenter', () => onHoverRef.current(cluster.matches[0]?.listing_hash ?? null));
        pill.addEventListener('mouseleave', () => onHoverRef.current(null));
        pill.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const isClosing = selectedClusterIdRef.current === cluster.id;
          setPreviewHash(null);
          setSelectedClusterId(isClosing ? null : cluster.id);
          if (!isClosing) easeToPoint(cluster.center.lng, cluster.center.lat);
        });
        wrapper.appendChild(pill);
      } else {
        const match = cluster.matches[0];
        const extras = match.listing.extras;
        const nightly = extras?.nightly_price ?? 110;
        const formatted = formatListingPrice(nightly, currency, extras, { compact: true });
        const labelText = formatted.text;

        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = formatted.isFiatOnlyFallback
          ? 'holo-price-pill is-fiat-fallback'
          : 'holo-price-pill';
        pill.dataset.listingHash = match.listing_hash;
        if (formatted.isFiatOnlyFallback) {
          pill.dataset.fiatFallback = 'true';
        } else if (currency === 'HF') {
          pill.dataset.holofuel = 'true';
        }
        pill.textContent = labelText;
        pill.setAttribute(
          'aria-label',
          `${match.listing.title} — ${labelText} per night${formatted.isFiatOnlyFallback ? ` (in ${listingCurrency(match.listing.extras)}, no HoloFuel estimate)` : ''}`,
        );

        pill.addEventListener('mouseenter', () => onHoverRef.current(match.listing_hash));
        pill.addEventListener('mouseleave', () => onHoverRef.current(null));
        pill.addEventListener('click', (ev) => {
          ev.stopPropagation();
          const isClosing = previewHashRef.current === match.listing_hash;
          setSelectedClusterId(null);
          setPreviewHash(isClosing ? null : match.listing_hash);
          if (!isClosing) easeToPoint(cluster.center.lng, cluster.center.lat);
        });

        wrapper.appendChild(pill);
      }

      const marker = new maplibregl.Marker({
        element: wrapper,
        anchor: 'center',
      })
        .setLngLat([cluster.center.lng, cluster.center.lat])
        .addTo(map);

      markersByClusterRef.current.set(cluster.id, { marker, cluster });
    }
  }, [clusters, currency]);

  useEffect(() => {
    const activeSelectedHash = previewHash ?? selectedHash;
    markersByClusterRef.current.forEach(({ marker, cluster }) => {
      const isHovered = Boolean(hoveredHash && cluster.matches.some((m) => m.listing_hash === hoveredHash));
      const isSelected =
        cluster.id === selectedClusterId ||
        Boolean(activeSelectedHash && cluster.matches.some((m) => m.listing_hash === activeSelectedHash));
      const el = marker.getElement();
      el.style.zIndex = isSelected ? '20' : isHovered ? '10' : '1';
      const pill = el.querySelector('.holo-price-pill, .holo-cluster-pill');
      if (pill) {
        pill.classList.toggle('is-hovered', isHovered);
        pill.classList.toggle('is-selected', isSelected);
      }
    });
  }, [hoveredHash, selectedHash, previewHash, selectedClusterId, clusters, currency]);

  const handleSearchThisArea = () => {
    const map = mapRef.current;
    if (!map) return;
    const c = map.getCenter();
    const bounds = map.getBounds();
    const ne = bounds.getNorthEast();
    const rawRadius = haversineKm({ lat: c.lat, lng: c.lng }, { lat: ne.lat, lng: ne.lng }) * 0.85;
    const clampedRadius = Math.max(2, Math.min(MAX_SEARCH_RADIUS_KM, Math.round(rawRadius)));
    skipNextViewSyncRef.current = true;
    setAreaDirty(false);
    onSearchArea(
      { lat: Number(c.lat.toFixed(5)), lng: Number(c.lng.toFixed(5)) },
      clampedRadius,
    );
  };

  const activeCluster = useMemo(
    () => (selectedClusterId ? clusters.find((c) => c.id === selectedClusterId) ?? null : null),
    [clusters, selectedClusterId],
  );

  const previewMatch = useMemo(
    () => (previewHash ? matches.find((m) => m.listing_hash === previewHash) ?? null : null),
    [matches, previewHash],
  );

  const previewMeta = useMemo(() => {
    if (!previewMatch) return null;
    const win = matchedWindowByHash?.[previewMatch.listing_hash] ?? null;
    const pricing = calculateDetailedStayPricing(
      previewMatch.listing.extras,
      win ? win.checkInUs : checkInUs,
      win ? win.checkOutUs : checkOutUs,
      win ? win.nights : nights,
    );
    const cover = photosByHash[previewMatch.listing_hash]?.[0];
    const reviews = reviewsByHash[previewMatch.listing_hash];
    const author = previewMatch.record.signed_action.hashed.content.author;
    return {
      win,
      pricing,
      cover,
      verifiedReviews: reviews?.summary.verified_review_count ?? 0,
      hostVerified: Boolean(hostVerifiedMap[author]),
    };
  }, [previewMatch, nights, checkInUs, checkOutUs, matchedWindowByHash, photosByHash, reviewsByHash, hostVerifiedMap]);

  if (webglError) {
    return (
      <div
        data-testid="explore-map-fallback"
        className="flex h-full min-h-[340px] w-full flex-col items-center justify-center rounded-2xl border border-[#E8E2D9] bg-[#EFECE5] p-6 text-center text-[#231D1A]"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white text-[#B86B21] shadow-xs">
          <AlertTriangle className="h-6 w-6" aria-hidden="true" />
        </div>
        <h2 className="mt-4 font-editorial text-base font-semibold">
          Interactive map unavailable
        </h2>
        <p className="mt-1.5 max-w-sm text-xs leading-relaxed text-[#6B625C]">
          WebGL2 is not available in this window. All listings, filters, and booking controls remain fully usable in the list view.
        </p>
        <p className="mt-2 max-w-sm rounded-lg bg-white/80 px-3 py-1.5 font-mono text-[11px] text-[#6B625C]">
          {webglError}
        </p>
      </div>
    );
  }

  return (
    <div className="relative z-0 isolate h-full w-full overflow-hidden bg-[#EFECE5] md:rounded-2xl md:border md:border-[#E8E2D9]">
      {/* Isolated stacking context for MapLibre canvas + markers */}
      <div className="relative z-0 isolate h-full w-full">
        <div
          ref={containerRef}
          data-testid="explore-map"
          data-map-style={mapStyle}
          className="h-full w-full min-h-[340px]"
        />
      </div>

      {/* Top-Left: Subtle floating OpenFreeMap style toggle (Clean / Detailed) */}
      <div
        role="group"
        aria-label="Map style"
        className="absolute left-3 top-3 z-20 inline-flex items-center rounded-xl border border-[#231D1A]/12 bg-white/95 p-0.5 text-[11px] font-semibold shadow-[0_4px_14px_rgba(35,29,26,0.12)] backdrop-blur-sm"
      >
        <span className="hidden items-center pl-2 pr-1 text-[#6B625C] sm:inline-flex">
          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        {(['clean', 'detailed'] as const).map((key) => {
          const active = mapStyle === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setMapStyle(key)}
              className={`rounded-lg px-2.5 py-1.5 transition-colors cursor-pointer ${
                active
                  ? 'bg-[#2B2320] text-white'
                  : 'text-[#6B625C] hover:text-[#231D1A]'
              }`}
            >
              {MAP_STYLES[key].label}
            </button>
          );
        })}
      </div>

      {/* Top-Center: Floating "Search this area" button */}
      {areaDirty && (
        <div className="pointer-events-none absolute inset-x-0 top-14 z-20 flex justify-center px-3 sm:top-3">
          <button
            type="button"
            onClick={handleSearchThisArea}
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-[#231D1A]/15 bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] shadow-[0_6px_20px_rgba(35,29,26,0.18)] transition-transform hover:scale-[1.02] hover:bg-[#FAF9F6] cursor-pointer"
          >
            <RefreshCw className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            <span>Search this area</span>
          </button>
        </div>
      )}

      {/* Sibling z-40 Floating Photo Preview Card */}
      {previewMatch && previewMeta && (() => {
        const isHf = currency === 'HF' && previewMeta.pricing.acceptsHolofuel && previewMeta.pricing.totalHf !== null;
        const isFiatOnly = currency === 'HF' && !previewMeta.pricing.acceptsHolofuel;
        const totalLabel = isHf
          ? formatHfAmount(previewMeta.pricing.totalHf!, { isEstimate: previewMeta.pricing.isHfEstimate })
          : formatMoney(previewMeta.pricing.total, previewMeta.pricing.currency, isFiatOnly ? previewMeta.pricing.currency : currency);
        const nightlyLabel = isHf && previewMeta.pricing.nightlyAvgHf !== null
          ? formatHfAmount(previewMeta.pricing.nightlyAvgHf, { compact: true, isEstimate: previewMeta.pricing.isHfEstimate })
          : formatMoney(previewMeta.pricing.nightlyAvg, previewMeta.pricing.currency, isFiatOnly ? previewMeta.pricing.currency : currency);

        return (
          <div
            role="dialog"
            aria-label={`Preview of ${previewMatch.listing.title}`}
            data-testid="map-preview-card"
            className="absolute bottom-3 left-3 right-3 z-40 flex overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-[0_14px_38px_rgba(35,29,26,0.24)] sm:bottom-3.5 sm:left-1/2 sm:right-auto sm:block sm:w-[316px] sm:-translate-x-1/2"
          >
            <div className="relative w-28 shrink-0 bg-[#EFECE5] sm:aspect-[16/8] sm:w-full">
              <button
                type="button"
                onClick={() => onSelectListing(previewMatch.listing_hash, previewMeta.win)}
                className="block h-full w-full cursor-pointer"
                aria-label={`Open ${previewMatch.listing.title}`}
              >
                <PhotoImg
                  storageUrl={previewMeta.cover?.storage_url ?? ''}
                  alt={previewMatch.listing.title}
                  className="h-full w-full object-cover"
                  loading="eager"
                />
              </button>
              <button
                type="button"
                onClick={() => setPreviewHash(null)}
                aria-label="Close map preview"
                className="hidden sm:flex absolute right-2.5 top-2.5 h-7 w-7 items-center justify-center rounded-full bg-white/95 text-[#231D1A] shadow-sm hover:bg-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
              <div className="hidden sm:flex absolute left-2.5 top-2.5 items-center gap-1.5">
                {previewMeta.hostVerified && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-[#C5E5D4] bg-[#E7F4ED]/95 px-2.5 py-0.5 text-[10px] font-semibold text-[#1F6E4A] shadow-xs">
                    <ShieldCheck className="h-3 w-3" aria-hidden="true" />
                    Verified host
                  </span>
                )}
                {previewMeta.pricing.hasActiveSpecialOffer && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#B86B21] px-2 py-0.5 text-[10px] font-semibold text-white shadow-xs">
                    <Tag className="h-2.5 w-2.5" aria-hidden="true" />
                    {previewMeta.pricing.activeSpecialOfferPercent}% off
                  </span>
                )}
              </div>
            </div>

            <div className="flex min-w-0 flex-1 flex-col justify-between p-2.5 sm:p-3.5">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 truncate text-[11px] text-[#6B625C]">
                    <span className="truncate">
                      {previewMatch.listing.extras?.neighborhood ?? 'Approximate area'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="shrink-0 tabular-nums">
                      {formatApproximateDistance(previewMatch.haversine_km)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onSelectListing(previewMatch.listing_hash, previewMeta.win)}
                    className="mt-0.5 block w-full truncate text-left font-editorial text-[13px] font-semibold text-[#231D1A] hover:text-[#B86B21] cursor-pointer sm:text-sm"
                  >
                    {previewMatch.listing.title}
                  </button>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  <div className="inline-flex items-center gap-0.5 text-xs font-semibold text-[#231D1A] tabular-nums">
                    <Star className="h-3.5 w-3.5 fill-[#D97706] text-[#D97706]" aria-hidden="true" />
                    <span>
                      {previewMatch.rating.average_rating !== null
                        ? previewMatch.rating.average_rating.toFixed(1)
                        : 'New'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewHash(null)}
                    aria-label="Close map preview"
                    className="flex h-6 w-6 items-center justify-center rounded-full bg-[#F4EDE4] text-[#231D1A] hover:bg-[#E8E2D9] cursor-pointer sm:hidden"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {currency === 'HF' && (
                <div className="mt-1.5 flex items-center gap-1.5">
                  {previewMeta.pricing.acceptsHolofuel ? (
                    <span className="inline-flex items-center gap-1 rounded-md border border-[#C7D2FE] bg-[#EEF2FF] px-1.5 py-0.5 text-[10px] font-semibold text-[#4338CA]">
                      <Coins className="h-2.5 w-2.5" aria-hidden="true" />
                      HoloFuel demo estimate
                    </span>
                  ) : (
                    <span className="inline-flex items-center rounded-md border border-[#E8E2D9] bg-[#FAF9F6] px-1.5 py-0.5 text-[10px] font-medium text-[#6B625C]">
                      No HF estimate · in {previewMeta.pricing.currency}
                    </span>
                  )}
                </div>
              )}

              <div className="mt-2 flex items-center justify-between gap-2 border-t border-[#F0EAE1] pt-2 sm:mt-2.5 sm:pt-2.5">
                <div className="min-w-0 tabular-nums">
                  <div className="text-xs font-bold text-[#231D1A]">
                    {totalLabel}{' '}
                    <span className="font-normal text-[#6B625C]">
                      total ({previewMeta.pricing.nights} nts)
                    </span>
                  </div>
                  <div className="hidden text-[10px] text-[#6B625C] sm:block">
                    {nightlyLabel}/nt · stay price
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onSelectListing(previewMatch.listing_hash, previewMeta.win)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[#2B2320] px-2.5 py-1.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer whitespace-nowrap sm:px-3 sm:text-xs"
                >
                  <span>View stay</span>
                  <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Sibling z-40 Cluster Drawer / Sheet when multiple properties share a public area */}
      {activeCluster && (
        <div
          role="dialog"
          aria-label={`${activeCluster.matches.length} stays in this public area`}
          data-testid="map-cluster-panel"
          className="absolute bottom-3 left-3 right-3 z-40 flex max-h-[62%] flex-col overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white shadow-[0_14px_38px_rgba(35,29,26,0.24)] sm:bottom-3.5 sm:left-3.5 sm:right-auto sm:w-[360px]"
        >
          <div className="flex items-center justify-between gap-2 border-b border-[#F0EAE1] bg-[#FAF9F6] px-3.5 py-2.5">
            <div className="min-w-0">
              <div className="text-xs font-bold text-[#231D1A]">
                {activeCluster.matches.length} stays in this public area
              </div>
              <div className="truncate text-[11px] text-[#6B625C]">
                {activeCluster.areaLabel} · Approximate area only
              </div>
            </div>
            <button
              type="button"
              onClick={() => setSelectedClusterId(null)}
              aria-label="Close cluster list"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-[#231D1A] shadow-xs hover:bg-[#F4EDE4] cursor-pointer"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="divide-y divide-[#F0EAE1] overflow-y-auto p-1.5">
            {activeCluster.matches.map((m) => {
              const win = matchedWindowByHash?.[m.listing_hash] ?? null;
              const pricing = calculateDetailedStayPricing(
                m.listing.extras,
                win ? win.checkInUs : checkInUs,
                win ? win.checkOutUs : checkOutUs,
                win ? win.nights : nights,
              );
              const cover = photosByHash[m.listing_hash]?.[0];
              const isHf = currency === 'HF' && pricing.acceptsHolofuel && pricing.totalHf !== null;
              const isFiatOnly = currency === 'HF' && !pricing.acceptsHolofuel;
              const totalLabel = isHf
                ? formatHfAmount(pricing.totalHf!, { isEstimate: pricing.isHfEstimate })
                : formatMoney(pricing.total, pricing.currency, isFiatOnly ? pricing.currency : currency);

              return (
                <div
                  key={m.listing_hash}
                  data-testid={`cluster-item-${m.listing_hash}`}
                  onMouseEnter={() => onHoverRef.current(m.listing_hash)}
                  onMouseLeave={() => onHoverRef.current(null)}
                  className="flex items-center gap-3 rounded-xl p-2 transition-colors hover:bg-[#FAF9F6]"
                >
                  <div className="h-16 w-20 shrink-0 overflow-hidden rounded-lg bg-[#EFECE5]">
                    <PhotoImg
                      storageUrl={cover?.storage_url ?? ''}
                      alt={m.listing.title}
                      className="h-full w-full object-cover"
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[11px] text-[#6B625C]">
                      {m.listing.extras?.neighborhood ?? 'Approximate area'} ·{' '}
                      {formatApproximateDistance(m.haversine_km)}
                    </div>
                    <button
                      type="button"
                      onClick={() => onSelectListing(m.listing_hash, win)}
                      className="mt-0.5 block w-full truncate text-left font-editorial text-xs font-semibold text-[#231D1A] hover:text-[#B86B21] cursor-pointer"
                    >
                      {m.listing.title}
                    </button>
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#231D1A] tabular-nums">
                        {totalLabel}{' '}
                        <span className="font-normal text-[10px] text-[#6B625C]">({pricing.nights} nts)</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => onSelectListing(m.listing_hash, win)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-[#2B2320] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
                      >
                        <span>View</span>
                        <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Top-Left (below style toggle): Compact DHT cell legend when inspecting DHT cells */}
      {drawIndexCells && (
        <div className="pointer-events-none absolute left-3 top-[54px] z-20 flex flex-wrap items-center gap-3 rounded-xl border border-[#E8E2D9] bg-white/95 px-3 py-1.5 text-[11px] font-medium text-[#231D1A] shadow-sm backdrop-blur-sm">
          {geohashCells.length > 0 && (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="h-2.5 w-2.5 rounded-xs bg-[#3867D6]" />
              Geohash ({geohashCells.length})
            </span>
          )}
          {h3Cells.length > 0 && (
            <span className="inline-flex items-center gap-1.5 tabular-nums">
              <span className="h-2.5 w-2.5 rounded-xs bg-[#B86B21]" />
              H3 Hex ({h3Cells.length})
            </span>
          )}
        </div>
      )}

      {/* Bottom-Left: Subtle click-to-drop centre hint */}
      {!previewMatch && !drawIndexCells && (
        <div className="pointer-events-none absolute bottom-9 left-3 z-20 hidden items-center gap-1.5 rounded-xl border border-[#231D1A]/10 bg-white/90 px-2.5 py-1.5 text-[11px] font-medium text-[#6B625C] shadow-xs backdrop-blur-sm sm:inline-flex">
          <Crosshair className="h-3 w-3 text-[#B86B21]" aria-hidden="true" />
          <span>Click map to drop search pin</span>
        </div>
      )}
    </div>
  );
}
