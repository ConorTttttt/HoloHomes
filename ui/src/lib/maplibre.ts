import * as maplibregl from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

// Explicitly register the MapLibre GL v6 Web Worker asset URL so both Vite dev
// pre-bundling and production builds resolve the worker reliably.
maplibregl.setWorkerUrl(maplibreWorkerUrl);

export { maplibregl };
