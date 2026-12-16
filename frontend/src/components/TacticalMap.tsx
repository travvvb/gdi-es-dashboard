import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  FeatureCollection,
  Geometry,
  LineString,
  Polygon,
} from 'geojson';
import {
  categoryColor,
  compass,
  fmtAlt,
  fmtDeg,
  fmtDistance,
  SEVERITY_COLOR,
  SEVERITY_LABEL,
} from '../lib/format';
import {
  AIRSTRIPS,
  ALERT_RADIUS_KM,
  bearingDeg,
  circlePolygon,
  DEFAULT_VIEW_RADIUS_KM,
  destinationPoint,
  geometryAnchor,
  haversineKm,
  PLACES,
  RING_RADII_KM,
  runwayEndpoints,
  SCOPE_RADIUS_KM,
  scopeBbox,
  WEATHER_STATIONS,
  YKDD,
  YKDD_ALIAS,
  YKDD_RUNWAY,
} from '../lib/geo';
import type { Bbox } from '../lib/geo';
import { renderHotspotOverlay } from '../lib/hotspots';
import type { HotspotCluster } from '../lib/hotspots';
import { MAJOR_ROADS } from '../lib/roads';
import { RAILWAYS } from '../lib/railways';
import { AcknowledgedAlerts } from './AcknowledgedAlerts';
import type { AcknowledgedAlert } from './AcknowledgedAlerts';
import type {
  DashboardState,
  EntityRef,
  FlyTarget,
  LayerState,
} from '../types';

interface TacticalMapProps {
  state: DashboardState | null;
  layers: LayerState;
  selection: EntityRef | null;
  flyTarget: FlyTarget | null;
  /** Increment to return the camera to the default 60 km framing. */
  recenterNonce: number;
  onSelect: (ref: EntityRef) => void;
  onClearSelection: () => void;
  onLayersChange: (patch: Partial<LayerState>) => void;
  /** Latest MyFireWatch hotspot clusters inside the 100 km ring. */
  onHotspots?: (clusters: HotspotCluster[]) => void;
  acknowledged: AcknowledgedAlert[];
  acknowledgedActiveKeys: ReadonlySet<string>;
  onRemoveAcknowledged: (key: string) => void;
  onClearAcknowledged: () => void;
}

const ROAD_COLOR_EXPR = [
  'match',
  ['get', 'class'],
  'trunk',
  '#FBBF24',
  'primary',
  '#F59E0B',
  '#8FA3BB',
] as unknown as maplibregl.ExpressionSpecification;

const PLANE_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.8 14.3 9l7.2 3v2.1l-7.1-1.1-.8 6.2 2.6 1.9v1.6L12 21.5l-4.2 1.2v-1.6l2.6-1.9-.8-6.2L2.5 14v-2.1l7.2-3L12 1.8Z"/></svg>';

const MAP_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    // Esri Dark Gray Canvas: keyless raster basemap. CARTO's public dark tiles
    // now return an "API key required" placeholder, so they are not usable
    // without a CARTO account. Served from the same host as the satellite layer.
    'dark-base': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 16,
      attribution: 'Basemap © Esri, HERE, Garmin, © OpenStreetMap contributors',
    },
    'dark-labels': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 16,
    },
    'esri-sat': {
      type: 'raster',
      tiles: [
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      ],
      tileSize: 256,
      maxzoom: 18,
      attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
    },
  },
  layers: [
    { id: 'background', type: 'background', paint: { 'background-color': '#070B12' } },
    { id: 'dark-base', type: 'raster', source: 'dark-base' },
    { id: 'dark-labels', type: 'raster', source: 'dark-labels' },
    {
      id: 'esri-sat',
      type: 'raster',
      source: 'esri-sat',
      layout: { visibility: 'none' },
      paint: { 'raster-opacity': 0.92 },
    },
  ],
};

const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] };

const TRANSPARENT_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';

type ImageCorners = [
  [number, number],
  [number, number],
  [number, number],
  [number, number],
];

function bboxCoordinates(bbox: Bbox): ImageCorners {
  return [
    [bbox.west, bbox.north],
    [bbox.east, bbox.north],
    [bbox.east, bbox.south],
    [bbox.west, bbox.south],
  ];
}

function parseBbox(raw: string | null): Bbox | null {
  if (!raw) return null;
  const parts = raw.split(',').map((value) => Number(value.trim()));
  if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) return null;
  const [west, south, east, north] = parts;
  return west < east && south < north ? { west, south, east, north } : null;
}

const SEVERITY_COLOR_EXPR = [
  'match',
  ['get', 'severity'],
  'emergency',
  SEVERITY_COLOR.emergency,
  'watch',
  SEVERITY_COLOR.watch,
  'advisory',
  SEVERITY_COLOR.advisory,
  SEVERITY_COLOR.info,
] as unknown as maplibregl.ExpressionSpecification;

const TRAIL_COLOR_EXPR = [
  'match',
  ['get', 'priority'],
  1,
  '#F87171',
  '#94A3B8',
] as unknown as maplibregl.ExpressionSpecification;

interface AircraftEntry {
  marker: maplibregl.Marker;
  el: HTMLDivElement;
  glyph: HTMLDivElement;
  callsign: HTMLSpanElement;
  meta: HTMLSpanElement;
  route: HTMLSpanElement;
  badge: HTMLSpanElement;
}

interface SimpleMarkerEntry {
  marker: maplibregl.Marker;
  el: HTMLDivElement;
}

interface HotspotMarkerEntry {
  marker: maplibregl.Marker;
  el: HTMLDivElement;
}

type AircraftElement = Omit<AircraftEntry, 'marker'>;

function makeAircraftElement(icao24: string): AircraftElement {
  const el = document.createElement('div');
  el.className = 'ac-marker';

  const pulse = document.createElement('span');
  pulse.className = 'ac-pulse';

  const glyph = document.createElement('div');
  glyph.className = 'ac-glyph';
  glyph.innerHTML = PLANE_SVG;

  const tag = document.createElement('div');
  tag.className = 'ac-tag';

  const badge = document.createElement('span');
  badge.className = 'ac-badge';

  const callsign = document.createElement('span');
  callsign.className = 'ac-cs';

  const meta = document.createElement('span');
  meta.className = 'ac-meta';

  const route = document.createElement('span');
  route.className = 'ac-route';

  tag.append(badge, callsign, meta, route);
  el.append(pulse, glyph, tag);
  el.dataset.icao = icao24;
  return { el, glyph, callsign, meta, route, badge };
}

export function TacticalMap({
  state,
  layers,
  selection,
  flyTarget,
  recenterNonce,
  onSelect,
  onClearSelection,
  onLayersChange,
  onHotspots,
  acknowledged,
  acknowledgedActiveKeys,
  onRemoveAcknowledged,
  onClearAcknowledged,
}: TacticalMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const [ready, setReady] = useState(false);
  const [measuring, setMeasuring] = useState(false);
  const [measureKm, setMeasureKm] = useState(0);
  const [measurePoints, setMeasurePoints] = useState(0);

  const selectRef = useRef(onSelect);
  selectRef.current = onSelect;
  const clearRef = useRef(onClearSelection);
  clearRef.current = onClearSelection;
  const hotspotsRef = useRef(onHotspots);
  hotspotsRef.current = onHotspots;
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const measuringRef = useRef(false);
  const measurePointsRef = useRef<Array<[number, number]>>([]);

  const acMarkers = useRef(new Map<string, AircraftEntry>());
  const hotspotMarkers = useRef(new Map<string, HotspotMarkerEntry>());
  const incidentAnchorsRef = useRef<Array<{ id: string; lat: number; lon: number }>>([]);
  const hotspotClustersRef = useRef<HotspotCluster[]>([]);

  /**
   * Push the in-progress measurement into the map sources and recompute the
   * cumulative great-circle distance.
   */
  const syncMeasure = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const coords = measurePointsRef.current;

    const lineSource = map.getSource('measure-line') as
      | maplibregl.GeoJSONSource
      | undefined;
    lineSource?.setData({
      type: 'FeatureCollection',
      features:
        coords.length >= 2
          ? [
              {
                type: 'Feature',
                properties: {},
                geometry: { type: 'LineString', coordinates: coords },
              },
            ]
          : [],
    } as FeatureCollection<LineString>);

    const pointSource = map.getSource('measure-points') as
      | maplibregl.GeoJSONSource
      | undefined;
    pointSource?.setData({
      type: 'FeatureCollection',
      features: coords.map((position) => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Point', coordinates: position },
      })),
    } as FeatureCollection);

    let km = 0;
    for (let index = 1; index < coords.length; index += 1) {
      const [lonA, latA] = coords[index - 1];
      const [lonB, latB] = coords[index];
      km += haversineKm({ lat: latA, lon: lonA }, { lat: latB, lon: lonB });
    }
    setMeasureKm(km);
    setMeasurePoints(coords.length);
  }, []);

  const clearMeasure = useCallback(() => {
    measurePointsRef.current = [];
    syncMeasure();
  }, [syncMeasure]);

  const toggleMeasure = useCallback(() => {
    const next = !measuringRef.current;
    measuringRef.current = next;
    setMeasuring(next);
    if (!next) clearMeasure();
  }, [clearMeasure]);
  const incidentMarkers = useRef(new Map<string, SimpleMarkerEntry>());
  const stationMarkers = useRef(new Map<string, SimpleMarkerEntry>());
  const airstripMarkers = useRef(new Map<string, SimpleMarkerEntry>());
  const placeMarkers = useRef(new Map<string, SimpleMarkerEntry>());
  const hotspotLoaded = useRef(false);
  const ringLabels = useRef<HTMLDivElement[]>([]);
  const staticMarkers = useRef<maplibregl.Marker[]>([]);

  /* ------------------------------- map boot ------------------------------- */

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const initial = scopeBbox();
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: MAP_STYLE,
      bounds: [
        [initial.west, initial.south],
        [initial.east, initial.north],
      ],
      fitBoundsOptions: { padding: 34 },
      minZoom: 4.5,
      maxZoom: 14,
      maxPitch: 30,
      dragRotate: false,
      attributionControl: false,
    });
    mapRef.current = map;

    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'bottom-right');
    map.addControl(new maplibregl.ScaleControl({ unit: 'metric', maxWidth: 120 }), 'bottom-left');
    map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');

    map.on('load', () => {
      /* Major roads (static OSM extract, clipped to the 100 km ring) ------ */
      map.addSource('major-roads', { type: 'geojson', data: MAJOR_ROADS });
      map.addLayer({
        id: 'roads-line',
        type: 'line',
        source: 'major-roads',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ROAD_COLOR_EXPR,
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5,
            0.6,
            8,
            1.1,
            12,
            2.2,
          ],
          'line-opacity': 0.58,
        },
      });
      map.addLayer({
        id: 'roads-inner-glow',
        type: 'line',
        source: 'major-roads',
        filter: ['==', ['get', 'inside80'], true] as unknown as maplibregl.FilterSpecification,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#F59E0B',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            3,
            10,
            6,
            13,
            9,
          ],
          'line-opacity': 0.14,
          'line-blur': 2.5,
        },
      });
      map.addLayer({
        id: 'roads-inner',
        type: 'line',
        source: 'major-roads',
        filter: ['==', ['get', 'inside80'], true] as unknown as maplibregl.FilterSpecification,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ROAD_COLOR_EXPR,
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            1.4,
            10,
            2.8,
            13,
            4.4,
          ],
          'line-opacity': 0.95,
        },
      });

      /* Railways (static OSM extract, clipped to the 100 km ring) --------- */
      map.addSource('railways', { type: 'geojson', data: RAILWAYS });
      map.addLayer({
        id: 'railways-line',
        type: 'line',
        source: 'railways',
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': '#7E6E9C',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            5,
            0.35,
            9,
            0.75,
            13,
            1.35,
          ],
          'line-opacity': 0.32,
          'line-dasharray': [2, 4],
        },
      });
      map.addLayer({
        id: 'railways-inner',
        type: 'line',
        source: 'railways',
        filter: ['==', ['get', 'inside80'], true] as unknown as maplibregl.FilterSpecification,
        layout: { 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': '#9C8EBA',
          'line-width': [
            'interpolate',
            ['linear'],
            ['zoom'],
            6,
            0.6,
            10,
            1.1,
            13,
            1.8,
          ],
          'line-opacity': 0.45,
          'line-dasharray': [4, 4],
        },
      });

      /* MyFireWatch satellite hotspots (100 km scope raster) -------------- */
      const fallbackBbox = scopeBbox(SCOPE_RADIUS_KM);
      map.addSource('hotspots', {
        type: 'image',
        url: TRANSPARENT_PNG,
        coordinates: bboxCoordinates(fallbackBbox),
      });
      map.addLayer({
        id: 'hotspots-raster',
        type: 'raster',
        source: 'hotspots',
        layout: { visibility: 'none' },
        paint: { 'raster-opacity': 0.9, 'raster-fade-duration': 0 },
      });

      /* Range rings ------------------------------------------------------- */
      const ringFeatures = RING_RADII_KM.map((radius) => ({
        type: 'Feature' as const,
        properties: { radius },
        geometry: circlePolygon(YKDD, radius, 160),
      }));
      map.addSource('range-rings', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: ringFeatures },
      });
      map.addLayer({
        id: 'range-rings-line',
        type: 'line',
        source: 'range-rings',
        paint: {
          'line-color': '#38BDF8',
          'line-width': 1,
          'line-opacity': 0.42,
          'line-dasharray': [3, 5],
        },
      });

      for (const [index, radius] of RING_RADII_KM.entries()) {
        const bearing = 38 + index * 14;
        const spot = destinationPoint(YKDD, bearing, radius);
        const label = document.createElement('div');
        label.className = 'ring-label';
        label.textContent =
          radius === ALERT_RADIUS_KM
            ? `${radius} KM · YKDD ALERT`
            : `${radius} KM`;
        const marker = new maplibregl.Marker({ element: label, anchor: 'center' })
          .setLngLat([spot.lon, spot.lat])
          .addTo(map);
        ringLabels.current.push(label);
        staticMarkers.current.push(marker);
      }

      /* Runway 12/30 ------------------------------------------------------ */
      const [threshold12, threshold30] = runwayEndpoints();
      map.addSource('runway', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: {
                type: 'LineString',
                coordinates: [
                  [threshold12.lon, threshold12.lat],
                  [threshold30.lon, threshold30.lat],
                ],
              } as LineString,
            },
          ],
        },
      });
      map.addLayer({
        id: 'runway-line',
        type: 'line',
        source: 'runway',
        paint: {
          'line-color': '#E2E8F0',
          'line-width': 2.6,
          'line-opacity': 0.9,
        },
      });

      const rwySpot = destinationPoint(YKDD, 123, 2.6);
      const rwyLabel = document.createElement('div');
      rwyLabel.className = 'rwy-label';
      rwyLabel.textContent = `RWY ${YKDD_RUNWAY} · 2.6 KM`;
      staticMarkers.current.push(
        new maplibregl.Marker({ element: rwyLabel, anchor: 'top-left' })
          .setLngLat([rwySpot.lon, rwySpot.lat])
          .addTo(map)
      );

      /* YKDD airfield marker --------------------------------------------- */
      const site = document.createElement('div');
      site.className = 'site-marker';
      const cross = document.createElement('span');
      cross.className = 'site-cross';
      const siteLabel = document.createElement('span');
      siteLabel.className = 'site-label';
      siteLabel.innerHTML = '<b>YKDD / OOD</b><em>GUDAI-DARRI</em>';
      site.append(cross, siteLabel);
      site.addEventListener('click', (event) => {
        event.stopPropagation();
        selectRef.current({ kind: 'station', id: 'YKDD' });
        map.flyTo({ center: [YKDD.lon, YKDD.lat], zoom: 9.2, duration: 1200 });
      });
      staticMarkers.current.push(
        new maplibregl.Marker({ element: site, anchor: 'center' })
          .setLngLat([YKDD.lon, YKDD.lat])
          .addTo(map)
      );

      /* Other airstrips inside the 100 km ring ---------------------------- */
      for (const strip of AIRSTRIPS) {
        const el = document.createElement('div');
        el.className = 'airstrip-marker';
        const dot = document.createElement('span');
        dot.className = 'airstrip-dot';
        const label = document.createElement('span');
        label.className = 'airstrip-label';
        label.textContent = strip.ident;
        el.append(dot, label);
        const distance = Math.round(haversineKm(YKDD, strip));
        const bearing = Math.round(bearingDeg(YKDD, strip));
        el.title = `${strip.ident} · ${strip.name} · ${distance} km / ${bearing}° from YKDD`;
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          selectRef.current({ kind: 'airstrip', id: strip.ident });
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([strip.lon, strip.lat])
          .addTo(map);
        airstripMarkers.current.set(strip.ident, { marker, el });
      }

      /* Static places inside the 100 km ring ------------------------------ */
      for (const place of PLACES) {
        const el = document.createElement('div');
        el.className = `place-marker place-${place.kind}`;
        const dot = document.createElement('span');
        dot.className = 'place-dot';
        const label = document.createElement('span');
        label.className = `place-label${place.labelSide === 'left' ? ' is-left' : ''}`;
        label.textContent = place.short;
        el.append(dot, label);
        const distance = Math.round(haversineKm(YKDD, place));
        const bearing = Math.round(bearingDeg(YKDD, place));
        el.title = `${place.name} · ${distance} km / ${bearing}° from YKDD`;
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          selectRef.current({ kind: 'place', id: place.id });
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([place.lon, place.lat])
          .addTo(map);
        placeMarkers.current.set(place.id, { marker, el });
      }

      /* Incident polygons ------------------------------------------------- */
      map.addSource('incidents', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'incidents-fill',
        type: 'fill',
        source: 'incidents',
        paint: {
          'fill-color': SEVERITY_COLOR_EXPR,
          'fill-opacity': 0.15,
        },
      });
      map.addLayer({
        id: 'incidents-outline',
        type: 'line',
        source: 'incidents',
        paint: {
          'line-color': SEVERITY_COLOR_EXPR,
          'line-width': 1.4,
          'line-opacity': 0.8,
          'line-dasharray': [2, 2],
        },
      });

      /* Aircraft trails (recent observed track) --------------------------- */
      map.addSource('trails', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'trails-line',
        type: 'line',
        source: 'trails',
        paint: {
          'line-color': TRAIL_COLOR_EXPR,
          'line-width': 1.4,
          'line-opacity': 0.5,
        },
      });

      /* Heading vectors --------------------------------------------------- */
      map.addSource('vectors', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'vectors-traffic',
        type: 'line',
        source: 'vectors',
        filter: ['==', ['get', 'priority'], 0] as unknown as maplibregl.FilterSpecification,
        paint: {
          'line-color': '#94A3B8',
          'line-width': 1.2,
          'line-opacity': 0.5,
        },
      });
      map.addLayer({
        id: 'vectors-rescue',
        type: 'line',
        source: 'vectors',
        filter: ['==', ['get', 'priority'], 1] as unknown as maplibregl.FilterSpecification,
        paint: {
          'line-color': '#F87171',
          'line-width': 1.8,
          'line-opacity': 0.85,
          'line-dasharray': [1.5, 1.5],
        },
      });

      /* Distance measurement ---------------------------------------------- */
      map.addSource('measure-line', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'measure-line',
        type: 'line',
        source: 'measure-line',
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': '#FACC15',
          'line-width': 2,
          'line-opacity': 0.95,
          'line-dasharray': [2, 1.6],
        },
      });
      map.addSource('measure-points', { type: 'geojson', data: EMPTY_FC });
      map.addLayer({
        id: 'measure-points',
        type: 'circle',
        source: 'measure-points',
        paint: {
          'circle-radius': 4,
          'circle-color': '#FDE68A',
          'circle-stroke-color': '#0B1119',
          'circle-stroke-width': 1.5,
        },
      });

      setReady(true);
    });

    map.on('click', (event) => {
      if (measuringRef.current) {
        measurePointsRef.current = [
          ...measurePointsRef.current,
          [event.lngLat.lng, event.lngLat.lat],
        ];
        syncMeasure();
        return;
      }
      if (map.getLayer('incidents-fill')) {
        const features = map.queryRenderedFeatures(event.point, {
          layers: ['incidents-fill'],
        });
        const id = features[0]?.properties?.id;
        if (typeof id === 'string') {
          selectRef.current({ kind: 'incident', id });
          return;
        }
      }
      clearRef.current();
    });

    return () => {
      for (const entry of acMarkers.current.values()) entry.marker.remove();
      acMarkers.current.clear();
      for (const entry of incidentMarkers.current.values()) entry.marker.remove();
      incidentMarkers.current.clear();
      for (const entry of stationMarkers.current.values()) entry.marker.remove();
      stationMarkers.current.clear();
      for (const entry of airstripMarkers.current.values()) entry.marker.remove();
      airstripMarkers.current.clear();
      for (const entry of placeMarkers.current.values()) entry.marker.remove();
      placeMarkers.current.clear();
      for (const marker of staticMarkers.current) marker.remove();
      staticMarkers.current = [];
      ringLabels.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [syncMeasure]);

  /* ------------------------------ layer toggles ---------------------------- */

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setLayoutProperty('esri-sat', 'visibility', layers.satellite ? 'visible' : 'none');
    for (const id of ['dark-base', 'dark-labels']) {
      map.setLayoutProperty(id, 'visibility', layers.satellite ? 'none' : 'visible');
    }
  }, [ready, layers.satellite]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setLayoutProperty('range-rings-line', 'visibility', layers.rings ? 'visible' : 'none');
    for (const label of ringLabels.current) {
      label.style.display = layers.rings ? '' : 'none';
    }
  }, [ready, layers.rings]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const visibility = layers.roads ? 'visible' : 'none';
    for (const id of ['roads-line', 'roads-inner-glow', 'roads-inner']) {
      map.setLayoutProperty(id, 'visibility', visibility);
    }
  }, [ready, layers.roads]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    const visibility = layers.railways ? 'visible' : 'none';
    for (const id of ['railways-line', 'railways-inner']) {
      map.setLayoutProperty(id, 'visibility', visibility);
    }
  }, [ready, layers.railways]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.getCanvas().style.cursor = measuring ? 'crosshair' : '';
  }, [ready, measuring]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      if (!measuringRef.current && measurePointsRef.current.length === 0) return;
      measuringRef.current = false;
      setMeasuring(false);
      clearMeasure();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [clearMeasure]);

  /* --------------------------- bushfire hotspots --------------------------- */

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    let cancelled = false;

    const clearHotspotMarkers = () => {
      for (const entry of hotspotMarkers.current.values()) entry.marker.remove();
      hotspotMarkers.current.clear();
    };

    const syncHotspotMarkers = (clusters: HotspotCluster[]) => {
      hotspotClustersRef.current = clusters;
      const nextIds = new Set<string>();
      for (const cluster of clusters) {
        const id = `h:${cluster.lat.toFixed(4)}:${cluster.lon.toFixed(4)}`;
        // If an Emergency WA incident marker is at/near the same location, keep the
        // Emergency WA marker as the priority and hide the hotspot distance marker.
        const nearIncident = incidentAnchorsRef.current.some((inc) =>
          haversineKm({ lat: inc.lat, lon: inc.lon }, cluster) <= 2
        );
        if (nearIncident) continue;

        nextIds.add(id);
        const label = `${cluster.km.toFixed(1)} KM FROM YKDD`;
        const title = `MyFireWatch hotspot\nDistance from YKDD: ${cluster.km.toFixed(1)} km`;

        const existing = hotspotMarkers.current.get(id);
        if (existing) {
          existing.marker.setLngLat([cluster.lon, cluster.lat]);
          existing.el.style.display = layersRef.current.hotspots ? '' : 'none';
          existing.el.title = title;
          const labelEl = existing.el.querySelector<HTMLSpanElement>('.hotspot-label');
          if (labelEl) labelEl.textContent = label;
          continue;
        }

        const el = document.createElement('div');
        el.className = 'hotspot-marker';
        el.style.display = layersRef.current.hotspots ? '' : 'none';
        el.title = title;

        const dot = document.createElement('span');
        dot.className = 'hotspot-dot';

        const text = document.createElement('div');
        text.className = 'hotspot-text';
        const labelEl = document.createElement('span');
        labelEl.className = 'hotspot-label';
        labelEl.textContent = label;
        text.append(labelEl);
        el.append(dot, text);

        const marker = new maplibregl.Marker({ element: el, anchor: 'left' })
          .setLngLat([cluster.lon, cluster.lat])
          .addTo(map);
        hotspotMarkers.current.set(id, { marker, el });
      }

      for (const [id, entry] of hotspotMarkers.current) {
        if (nextIds.has(id)) continue;
        entry.marker.remove();
        hotspotMarkers.current.delete(id);
      }
    };

    const load = async (reason: string) => {
      try {
        const response = await fetch('/api/hotspots.png', { cache: 'no-store' });
        if (!response.ok) {
          // 404 = mock mode / no overlay: clear any stale raster + clusters.
          if (response.status === 404) {
            const source = map.getSource('hotspots') as maplibregl.ImageSource | undefined;
            source?.updateImage({ url: TRANSPARENT_PNG, coordinates: bboxCoordinates(scopeBbox(SCOPE_RADIUS_KM)) });
            clearHotspotMarkers();
            hotspotsRef.current?.([]);
            console.info('[hotspots] overlay cleared (no source overlay)', { reason });
          } else {
            throw new Error(`HTTP ${response.status}`);
          }
          return;
        }
        const bbox =
          parseBbox(response.headers.get('x-scope-bbox')) ??
          scopeBbox(SCOPE_RADIUS_KM);
        const fetchedAt = response.headers.get('X-Hotspots-Fetched-At');
        const overlay = await renderHotspotOverlay(await response.blob(), bbox, fetchedAt);
        if (cancelled) return;
        const source = map.getSource('hotspots') as maplibregl.ImageSource | undefined;
        source?.updateImage({ url: overlay.url, coordinates: bboxCoordinates(bbox) });
        syncHotspotMarkers(overlay.clusters);
        hotspotsRef.current?.(overlay.clusters);
        hotspotLoaded.current = true;
        console.info('[hotspots] overlay refreshed', {
          reason,
          clusters: overlay.clusters.length,
          fetchedAt,
        });
      } catch (err) {
        console.warn('[hotspots] overlay unavailable', { reason, err: err instanceof Error ? err.message : String(err) });
      }
    };

    void load('init');
    // Refresh on an interval only; avoid coupling to state.generatedAt which
    // changes on every SSE snapshot and would recreate markers (flash).
    const timer = window.setInterval(() => { void load('interval'); }, 60_000);
    const onRefresh = () => { void load('manual-refresh'); };
    window.addEventListener('gdi:hotspots-refresh', onRefresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('gdi:hotspots-refresh', onRefresh);
      clearHotspotMarkers();
    };
  }, [ready]);

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map) return;
    map.setLayoutProperty(
      'hotspots-raster',
      'visibility',
      layers.hotspots ? 'visible' : 'none'
    );
    for (const entry of hotspotMarkers.current.values()) {
      entry.el.style.display = layers.hotspots ? '' : 'none';
    }
  }, [ready, layers.hotspots]);

  /* --------------------------------- places -------------------------------- */

  useEffect(() => {
    if (!ready) return;
    for (const [id, entry] of placeMarkers.current) {
      const isMine = entry.el.classList.contains('place-mine');
      const visible = isMine ? layers.mines : layers.places;
      entry.el.style.display = visible ? '' : 'none';
      entry.el.classList.toggle(
        'is-selected',
        selection?.kind === 'place' && selection.id === id
      );
    }
  }, [ready, layers.places, layers.mines, selection]);

  /* ------------------------------- airstrips ------------------------------- */

  useEffect(() => {
    if (!ready) return;
    for (const [id, entry] of airstripMarkers.current) {
      entry.el.style.display = layers.airstrips ? '' : 'none';
      entry.el.classList.toggle(
        'is-selected',
        selection?.kind === 'airstrip' && selection.id === id
      );
    }
  }, [ready, layers.airstrips, selection]);

  /* -------------------------------- incidents ------------------------------ */

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !state) return;

    const features: Array<{
      type: 'Feature';
      properties: { id: string; severity: string };
      geometry: Geometry;
    }> = [];
    for (const incident of state.incidents) {
      if (!incident.geometry) continue;
      if (incident.geometry.type === 'Polygon' || incident.geometry.type === 'MultiPolygon') {
        features.push({
          type: 'Feature',
          properties: { id: incident.id, severity: incident.severity },
          geometry: incident.geometry as Polygon,
        });
      }
    }
    const source = map.getSource('incidents') as maplibregl.GeoJSONSource | undefined;
    source?.setData({
      type: 'FeatureCollection',
      features,
    } as FeatureCollection);

    const visibility = layers.warnings ? 'visible' : 'none';
    map.setLayoutProperty('incidents-fill', 'visibility', visibility);
    map.setLayoutProperty('incidents-outline', 'visibility', visibility);

    const seen = new Set<string>();
    const anchors: Array<{ id: string; lat: number; lon: number }> = [];
    for (const incident of state.incidents) {
      const anchor = geometryAnchor(incident.geometry);
      if (!anchor) continue;
      seen.add(incident.id);
      anchors.push({ id: incident.id, lat: anchor.lat, lon: anchor.lon });

      let entry = incidentMarkers.current.get(incident.id);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'incident-marker';
        const dot = document.createElement('span');
        dot.className = 'incident-dot';
        const label = document.createElement('span');
        label.className = 'incident-label';
        el.append(dot, label);
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          selectRef.current({ kind: 'incident', id: incident.id });
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([anchor.lon, anchor.lat])
          .addTo(map);
        entry = { marker, el };
        incidentMarkers.current.set(incident.id, entry);
      }
      entry.marker.setLngLat([anchor.lon, anchor.lat]);
      entry.el.className = `incident-marker sev-${incident.severity}${
        selection?.kind === 'incident' && selection.id === incident.id ? ' is-selected' : ''
      }`;
      entry.el.style.display = layers.warnings ? '' : 'none';
      const dot = entry.el.querySelector<HTMLSpanElement>('.incident-dot');
      if (dot) dot.style.background = SEVERITY_COLOR[incident.severity];
      const label = entry.el.querySelector<HTMLSpanElement>('.incident-label');
      if (label) {
        label.textContent = incident.title.split('—')[0].trim();
        label.title = `${SEVERITY_LABEL[incident.severity]} · ${incident.title}`;
      }
    }

    for (const [id, entry] of incidentMarkers.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        incidentMarkers.current.delete(id);
      }
    }

    // Emergency WA markers take priority over nearby hotspot distance markers.
    incidentAnchorsRef.current = anchors;
    for (const [id, entry] of hotspotMarkers.current) {
      const ll = entry.marker.getLngLat();
      const nearIncident = anchors.some((inc) =>
        haversineKm({ lat: inc.lat, lon: inc.lon }, { lat: ll.lat, lon: ll.lng }) <= 2
      );
      if (nearIncident) {
        entry.marker.remove();
        hotspotMarkers.current.delete(id);
      }
    }
    // Restore hotspot markers when no longer conflicting (e.g. incident cleared).
    if (hotspotClustersRef.current.length > 0) {
      for (const cluster of hotspotClustersRef.current) {
        const id = `h:${cluster.lat.toFixed(4)}:${cluster.lon.toFixed(4)}`;
        if (hotspotMarkers.current.has(id)) continue;
        const nearIncident = anchors.some((inc) =>
          haversineKm({ lat: inc.lat, lon: inc.lon }, cluster) <= 2
        );
        if (nearIncident) continue;
        const label = `${cluster.km.toFixed(1)} KM FROM YKDD`;
        const title = `MyFireWatch hotspot\nDistance from YKDD: ${cluster.km.toFixed(1)} km`;
        const el = document.createElement('div');
        el.className = 'hotspot-marker';
        el.style.display = layersRef.current.hotspots ? '' : 'none';
        el.title = title;
        const dot = document.createElement('span');
        dot.className = 'hotspot-dot';
        const text = document.createElement('div');
        text.className = 'hotspot-text';
        const labelEl = document.createElement('span');
        labelEl.className = 'hotspot-label';
        labelEl.textContent = label;
        text.append(labelEl);
        el.append(dot, text);
        const marker = new maplibregl.Marker({ element: el, anchor: 'left' })
          .setLngLat([cluster.lon, cluster.lat])
          .addTo(map);
        hotspotMarkers.current.set(id, { marker, el });
      }
    }
  }, [ready, state, layers.warnings, selection]);

  /* -------------------------------- aircraft ------------------------------- */

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !state) return;

    const visible = state.aircraft.filter(
      (ac) =>
        layers.traffic === 'all' || ac.isPriorityRescue || ac.isInboundToYkdd
    );
    const seen = new Set<string>();

    for (const ac of visible) {
      seen.add(ac.icao24);
      let entry = acMarkers.current.get(ac.icao24);
      if (!entry) {
        const created = makeAircraftElement(ac.icao24);
        created.el.addEventListener('click', (event) => {
          event.stopPropagation();
          selectRef.current({ kind: 'aircraft', id: ac.icao24 });
        });
        const marker = new maplibregl.Marker({
          element: created.el,
          anchor: 'center',
        })
          .setLngLat([ac.lon, ac.lat])
          .addTo(map);
        entry = { ...created, marker };
        acMarkers.current.set(ac.icao24, entry);
      }

      entry.marker.setLngLat([ac.lon, ac.lat]);
      entry.glyph.style.transform = `rotate(${ac.headingDeg ?? 0}deg)`;
      entry.callsign.textContent = ac.callsign;
      entry.meta.textContent = `${fmtAlt(ac.altitudeFt)} · ${fmtDistance(ac.distanceToYkddKm)}`;
      const routeLabel =
        ac.originCode && ac.destinationCode
          ? `${ac.originCode} → ${ac.destinationCode}`
          : ac.route?.label ?? '';
      const route = ac.carrier
        ? `${ac.carrier}${routeLabel ? ` · ${routeLabel}` : ''}`
        : routeLabel;
      entry.route.textContent = route;
      entry.route.style.display = route ? '' : 'none';

      const badgeText = ac.isStaleLastKnown
        ? 'LAST KNOWN'
        : ac.isStandby
          ? 'STANDBY'
          : ac.isOnGround
            ? 'ON GROUND'
            : ac.isInboundToYkdd
              ? 'ENROUTE'
              : ac.isPriorityRescue
                ? 'RESCUE'
                : '';
      entry.badge.textContent = badgeText;
      entry.badge.style.display = badgeText ? '' : 'none';

      entry.el.classList.toggle('is-priority', ac.isPriorityRescue);
      entry.el.classList.toggle('is-inbound', ac.isInboundToYkdd);
      entry.el.classList.toggle('is-stale', ac.isStaleLastKnown);
      entry.el.classList.toggle('is-standby', ac.isStandby);
      entry.el.classList.toggle('is-ground', ac.isOnGround && !ac.isStandby);
      entry.el.classList.toggle(
        'is-selected',
        selection?.kind === 'aircraft' && selection.id === ac.icao24
      );
      entry.el.style.zIndex = String(
        ac.isStandby || ac.isOnGround
          ? 5
          : ac.isPriorityRescue
            ? 30
            : ac.isInboundToYkdd
              ? 20
              : 10
      );
      const routeDetail =
        ac.originLabel || ac.destinationLabel
          ? ` · ${ac.originLabel ?? '—'} → ${ac.destinationLabel ?? '—'}`
          : '';
      entry.el.title = `${ac.callsign}${ac.carrier ? ` · ${ac.carrier}` : ''} · ${fmtAlt(ac.altitudeFt)} · ${fmtDeg(ac.headingDeg)} ${compass(ac.headingDeg)} · ${fmtDistance(ac.distanceToYkddKm)}${routeDetail}`;
    }

    for (const [id, entry] of acMarkers.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        acMarkers.current.delete(id);
      }
    }

    const vectorFeatures = visible
      .filter(
        (ac) =>
          ac.headingDeg !== null &&
          ac.groundSpeedKt !== null &&
          ac.groundSpeedKt > 5
      )
      .map((ac) => {
        const minutes = 2;
        const km = ((ac.groundSpeedKt as number) * 1.852 * minutes) / 60;
        const end = destinationPoint(
          { lat: ac.lat, lon: ac.lon },
          ac.headingDeg as number,
          km
        );
        return {
          type: 'Feature' as const,
          properties: {
            priority: ac.isPriorityRescue || ac.isInboundToYkdd ? 1 : 0,
            stale: ac.isStaleLastKnown ? 1 : 0,
          },
          geometry: {
            type: 'LineString' as const,
            coordinates: [
              [ac.lon, ac.lat],
              [end.lon, end.lat],
            ],
          } satisfies LineString,
        };
      });

    const vectorSource = map.getSource('vectors') as maplibregl.GeoJSONSource | undefined;
    vectorSource?.setData({
      type: 'FeatureCollection',
      features: vectorFeatures,
    } as FeatureCollection<LineString>);

    const trailFeatures = visible
      .map((ac) => {
        const coords: [number, number][] = ac.trail.map((point) => [
          point.lon,
          point.lat,
        ]);
        const last = coords[coords.length - 1];
        if (!last || last[0] !== ac.lon || last[1] !== ac.lat) {
          coords.push([ac.lon, ac.lat]);
        }
        if (coords.length < 2) return null;
        return {
          type: 'Feature' as const,
          properties: {
            priority: ac.isPriorityRescue || ac.isInboundToYkdd ? 1 : 0,
          },
          geometry: {
            type: 'LineString' as const,
            coordinates: coords,
          } satisfies LineString,
        };
      })
      .filter((feature): feature is NonNullable<typeof feature> => feature !== null);

    const trailSource = map.getSource('trails') as maplibregl.GeoJSONSource | undefined;
    trailSource?.setData({
      type: 'FeatureCollection',
      features: trailFeatures,
    } as FeatureCollection<LineString>);
  }, [ready, state, layers.traffic, selection]);

  /* --------------------------------- weather ------------------------------- */

  useEffect(() => {
    const map = mapRef.current;
    if (!ready || !map || !state) return;

    const seen = new Set<string>();
    for (const station of state.weather) {
      // YKDD's own METAR is represented by the airfield marker instead of a
      // second pin at the same coordinates.
      if (station.stationId === 'YKDD') continue;
      const coords = WEATHER_STATIONS[station.stationId];
      if (!coords) continue;
      // Defence in depth: never place a station outside the outer ring, even
      // if an old row survived in the store.
      if (haversineKm(YKDD, coords) > SCOPE_RADIUS_KM) continue;
      seen.add(station.stationId);

      let entry = stationMarkers.current.get(station.stationId);
      if (!entry) {
        const el = document.createElement('div');
        el.className = 'wx-marker';
        const dot = document.createElement('span');
        dot.className = 'wx-dot';
        const label = document.createElement('span');
        label.className = 'wx-label';
        el.append(dot, label);
        el.addEventListener('click', (event) => {
          event.stopPropagation();
          selectRef.current({ kind: 'station', id: station.stationId });
        });
        const marker = new maplibregl.Marker({ element: el, anchor: 'center' })
          .setLngLat([coords.lon, coords.lat])
          .addTo(map);
        entry = { marker, el };
        stationMarkers.current.set(station.stationId, entry);
      }

      entry.marker.setLngLat([coords.lon, coords.lat]);
      entry.el.classList.toggle(
        'is-selected',
        selection?.kind === 'station' && selection.id === station.stationId
      );
      const dot = entry.el.querySelector<HTMLSpanElement>('.wx-dot');
      if (dot) dot.style.borderColor = categoryColor(station.flightCategory);
      const label = entry.el.querySelector<HTMLSpanElement>('.wx-label');
      if (label) {
        label.textContent = `${station.stationId} ${station.tempC === null ? '--' : `${Math.round(station.tempC)}°`}`;
        label.title = `${station.stationName} · ${station.flightCategory} · Q${station.qnhHpa ?? '—'}`;
      }
    }

    for (const [id, entry] of stationMarkers.current) {
      if (!seen.has(id)) {
        entry.marker.remove();
        stationMarkers.current.delete(id);
      }
    }
  }, [ready, state, selection]);

  /* ----------------------------------- fly --------------------------------- */

  const recenter = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const box = scopeBbox();
    map.fitBounds(
      [
        [box.west, box.south],
        [box.east, box.north],
      ],
      { padding: 34, duration: 900, essential: true }
    );
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !flyTarget) return;
    map.flyTo({
      center: [flyTarget.lon, flyTarget.lat],
      zoom: flyTarget.zoom,
      duration: 1200,
      essential: true,
    });
  }, [flyTarget]);

  useEffect(() => {
    if (recenterNonce <= 0) return;
    recenter();
  }, [recenterNonce, recenter]);

  return (
    <div className="map-shell">
      <div ref={containerRef} className="map-canvas" />

      <div className="map-toolbar">
        <div className="map-toolbar-group">
          <span className="map-toolbar-label">LAYERS</span>
          <button
            type="button"
            className={`layer-btn ${layers.satellite ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ satellite: !layers.satellite })}
          >
            <span className="layer-swatch swatch-sat" />
            SATELLITE
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.rings ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ rings: !layers.rings })}
          >
            <span className="layer-swatch swatch-ring" />
            RANGE RINGS
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.roads ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ roads: !layers.roads })}
          >
            <span className="layer-swatch swatch-road" />
            ROADS
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.railways ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ railways: !layers.railways })}
          >
            <span className="layer-swatch swatch-rail" />
            RAIL
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.hotspots ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ hotspots: !layers.hotspots })}
          >
            <span className="layer-swatch swatch-fire" />
            HOTSPOTS
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.places ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ places: !layers.places })}
          >
            <span className="layer-swatch swatch-place" />
            PLACES
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.mines ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ mines: !layers.mines })}
          >
            <span className="layer-swatch swatch-mine" />
            MINESITES
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.airstrips ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ airstrips: !layers.airstrips })}
          >
            <span className="layer-swatch swatch-strip" />
            AIRSTRIPS
          </button>
          <button
            type="button"
            className={`layer-btn ${layers.warnings ? 'is-on' : ''}`}
            onClick={() => onLayersChange({ warnings: !layers.warnings })}
          >
            <span className="layer-swatch swatch-warn" />
            WARNINGS
          </button>
        </div>

        <div className="map-toolbar-group">
          <span className="map-toolbar-label">TRAFFIC</span>
          <div className="segmented">
            <button
              type="button"
              className={layers.traffic === 'all' ? 'is-on' : ''}
              onClick={() => onLayersChange({ traffic: 'all' })}
            >
              ALL
            </button>
            <button
              type="button"
              className={layers.traffic === 'rescue' ? 'is-on' : ''}
              onClick={() => onLayersChange({ traffic: 'rescue' })}
            >
              RESCUE / INBOUND
            </button>
          </div>
        </div>

        <div className="map-toolbar-group">
          <span className="map-toolbar-label">TOOLS</span>
          <button
            type="button"
            className={`layer-btn ${measuring ? 'is-on' : ''}`}
            onClick={toggleMeasure}
            title="Measure distance between points on the map"
          >
            <span className="layer-swatch swatch-measure" />
            MEASURE
          </button>
        </div>
      </div>

      <div className="map-topright">
        <button
          type="button"
          className="map-recentre"
          onClick={recenter}
          title={`Return to the default ${DEFAULT_VIEW_RADIUS_KM} km operating view`}
        >
          ⌖ RECENTRE {DEFAULT_VIEW_RADIUS_KM} KM
        </button>
        <div className="map-meta">
          <span>YKDD / {YKDD_ALIAS} {YKDD.lat.toFixed(4)} / {YKDD.lon.toFixed(4)}</span>
          <span className="meta-sep">|</span>
          <span>RWY {YKDD_RUNWAY}</span>
          <span className="meta-sep">|</span>
          <span>SCOPE {SCOPE_RADIUS_KM} KM</span>
        </div>

        {(measuring || measurePoints > 0) && (
          <div className="measure-panel">
            <div className="measure-head">
              <span>DISTANCE</span>
              <button
                type="button"
                className="measure-clear"
                onClick={() => {
                  measuringRef.current = false;
                  setMeasuring(false);
                  clearMeasure();
                }}
              >
                CLEAR
              </button>
            </div>
            <div className="measure-value">
              {measureKm.toFixed(1)} <span>KM</span>
            </div>
            <div className="measure-hint">
              {measurePoints} {measurePoints === 1 ? 'POINT' : 'POINTS'} · CLICK MAP TO ADD · ESC CLEARS
            </div>
          </div>
        )}

        <AcknowledgedAlerts
          entries={acknowledged}
          activeKeys={acknowledgedActiveKeys}
          onSelectIncident={(id) => onSelect({ kind: 'incident', id })}
          onRemove={onRemoveAcknowledged}
          onClear={onClearAcknowledged}
        />
      </div>

      <div className="map-legend">
        <span><i style={{ background: SEVERITY_COLOR.emergency }} />EMERGENCY</span>
        <span><i style={{ background: SEVERITY_COLOR.watch }} />WATCH</span>
        <span><i style={{ background: SEVERITY_COLOR.advisory }} />ADVISORY</span>
        <span><i className="lg-road" />MAJOR ROAD</span>
        <span><i className="lg-rail" />RAILWAY</span>
        <span><i className="lg-hotspot" />HOTSPOT</span>
        <span><i className="lg-place" />WAYPOINT</span>
        <span><i className="lg-rescue" />RESCUE</span>
        <span><i className="lg-stale" />LAST KNOWN</span>
      </div>
    </div>
  );
}
