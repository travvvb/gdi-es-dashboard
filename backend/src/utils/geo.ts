/**
 * Geospatial helpers for the 100 km YKDD operating area.
 * No external GIS dependencies: haversine + spherical destination maths.
 */
import type { Geometry, Position } from 'geojson';

export interface LatLon {
  lat: number;
  lon: number;
}

const EARTH_RADIUS_KM = 6371.0088;

export function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function normalizeDeg(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Great-circle distance in kilometres. */
export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial great-circle bearing from `a` to `b`, degrees true (0-360). */
export function initialBearingDeg(a: LatLon, b: LatLon): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return normalizeDeg(toDeg(Math.atan2(y, x)));
}

/** Smallest absolute angular difference between two bearings (0-180). */
export function angleDeltaDeg(a: number, b: number): number {
  return Math.abs(((a - b + 540) % 360) - 180);
}

/** Project a point along a bearing for a given distance. */
export function destinationPoint(
  from: LatLon,
  bearingDeg: number,
  distanceKm: number
): LatLon {
  const angular = distanceKm / EARTH_RADIUS_KM;
  const bearing = toRad(bearingDeg);
  const lat1 = toRad(from.lat);
  const lon1 = toRad(from.lon);
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(angular) +
      Math.cos(lat1) * Math.sin(angular) * Math.cos(bearing)
  );
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(bearing) * Math.sin(angular) * Math.cos(lat1),
      Math.cos(angular) - Math.sin(lat1) * Math.sin(lat2)
    );
  const lonDeg = toDeg(lon2);
  return {
    lat: toDeg(lat2),
    lon: ((lonDeg + 540) % 360) - 180,
  };
}

/** Build a closed GeoJSON polygon approximating a circle. */
export function circlePolygon(
  center: LatLon,
  radiusKm: number,
  steps = 128
): Geometry {
  const ring: Position[] = [];
  const safeSteps = Math.max(16, steps);
  for (let i = 0; i <= safeSteps; i += 1) {
    const bearing = (i / safeSteps) * 360;
    const p = destinationPoint(center, bearing, radiusKm);
    ring.push([Number(p.lon.toFixed(6)), Number(p.lat.toFixed(6))]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

export function isInCorridor(
  point: LatLon,
  center: LatLon,
  radiusKm: number
): boolean {
  return haversineKm(center, point) <= radiusKm;
}

export interface GeoBbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Axis-aligned lon/lat bounds of a great-circle ring. */
export function circleBbox(center: LatLon, radiusKm: number, steps = 720): GeoBbox {
  let west = Number.POSITIVE_INFINITY;
  let south = Number.POSITIVE_INFINITY;
  let east = Number.NEGATIVE_INFINITY;
  let north = Number.NEGATIVE_INFINITY;
  const safeSteps = Math.max(32, steps);
  for (let i = 0; i < safeSteps; i += 1) {
    const p = destinationPoint(center, (i / safeSteps) * 360, radiusKm);
    if (p.lon < west) west = p.lon;
    if (p.lon > east) east = p.lon;
    if (p.lat < south) south = p.lat;
    if (p.lat > north) north = p.lat;
  }
  return { west, south, east, north };
}

/* ------------------------------------------------------------------ */
/* Pilbara keyword geocoder (fallback when a feed supplies no geometry) */
/* ------------------------------------------------------------------ */

export interface PilbaraPlace {
  keys: string[];
  label: string;
  lat: number;
  lon: number;
}

export const PILBARA_PLACES: PilbaraPlace[] = [
  {
    keys: ['gudai-darri', 'gudai darri', 'koodaideri', 'ykdd'],
    label: 'Gudai-Darri Mine (YKDD)',
    lat: -22.5043,
    lon: 119.0768,
  },
  {
    keys: ['great northern hwy', 'great northern highway'],
    label: 'Great Northern Hwy (Pilbara)',
    lat: -22.79,
    lon: 119.42,
  },
  {
    keys: ['marble bar rd', 'marble bar road'],
    label: 'Marble Bar Road',
    lat: -22.15,
    lon: 119.55,
  },
  {
    keys: ['port hedland'],
    label: 'Port Hedland',
    lat: -20.31,
    lon: 118.61,
  },
  {
    keys: ['marble bar'],
    label: 'Marble Bar',
    lat: -21.1717,
    lon: 119.7444,
  },
  {
    keys: ['nullagine'],
    label: 'Nullagine',
    lat: -21.8889,
    lon: 120.1,
  },
  {
    keys: ['karijini'],
    label: 'Karijini National Park',
    lat: -22.47,
    lon: 118.55,
  },
  {
    keys: ['roy hill'],
    label: 'Roy Hill',
    lat: -22.62,
    lon: 119.96,
  },
  {
    keys: ['jigalong'],
    label: 'Jigalong',
    lat: -23.36,
    lon: 120.78,
  },
  {
    keys: ['auski'],
    label: 'Auski Roadhouse',
    lat: -22.3768,
    lon: 118.6904,
  },
  {
    keys: ['youngaleena', 'bunlima'],
    label: 'Youngaleena Bunlima Community',
    lat: -22.2985,
    lon: 118.5268,
  },
  {
    keys: ['tom price'],
    label: 'Tom Price',
    lat: -22.69,
    lon: 117.79,
  },
  {
    keys: ['paraburdoo'],
    label: 'Paraburdoo',
    lat: -23.2,
    lon: 117.67,
  },
  {
    keys: ['newman'],
    label: 'Newman',
    lat: -23.4178,
    lon: 119.803,
  },
  {
    keys: ['telfer'],
    label: 'Telfer',
    lat: -21.715,
    lon: 122.229,
  },
  {
    keys: ['broome'],
    label: 'Broome',
    lat: -17.9614,
    lon: 122.235,
  },
];

const SORTED_PLACES = [...PILBARA_PLACES].sort(
  (a, b) => Math.max(...b.keys.map((k) => k.length)) - Math.max(...a.keys.map((k) => k.length))
);

export interface GeocodeResult {
  lat: number;
  lon: number;
  label: string;
  matchedKey: string;
}

/** Look up a Pilbara location from free text (case-insensitive). */
export function geocodePilbara(text: string | null | undefined): GeocodeResult | null {
  if (!text) return null;
  const haystack = text.toLowerCase();
  for (const place of SORTED_PLACES) {
    for (const key of place.keys) {
      if (haystack.includes(key)) {
        return { lat: place.lat, lon: place.lon, label: place.label, matchedKey: key };
      }
    }
  }
  return null;
}

const PILBARA_TERMS = [
  'pilbara',
  'east pilbara',
  'newman',
  'karijini',
  'nullagine',
  'marble bar',
  'port hedland',
  'roy hill',
  'tom price',
  'paraburdoo',
  'gudai',
  'koodaideri',
  'jigalong',
  'auski',
  'telfer',
];

export function mentionsPilbara(text: string | null | undefined): boolean {
  if (!text) return false;
  const haystack = text.toLowerCase();
  return PILBARA_TERMS.some((term) => haystack.includes(term));
}

/* ------------------------------------------------------------------ */
/* Geometry utilities                                                  */
/* ------------------------------------------------------------------ */

/** Ray-casting test for a GeoJSON linear ring ([lon, lat] positions). */
function pointInRing(point: LatLon, ring: Position[]): boolean {
  if (ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const xi = Number(ring[i][0]);
    const yi = Number(ring[i][1]);
    const xj = Number(ring[j][0]);
    const yj = Number(ring[j][1]);
    if (![xi, yi, xj, yj].every(Number.isFinite)) continue;
    const crosses =
      yi > point.lat !== yj > point.lat &&
      point.lon < ((xj - xi) * (point.lat - yi)) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

/** True when a point falls inside a Polygon/MultiPolygon (holes respected). */
export function geometryContainsPoint(
  geometry: Geometry | null,
  point: LatLon
): boolean {
  if (!geometry) return false;
  if (geometry.type === 'GeometryCollection') {
    return geometry.geometries.some((child) => geometryContainsPoint(child, point));
  }
  if (geometry.type === 'Polygon') {
    const [outer, ...holes] = geometry.coordinates;
    if (!outer || !pointInRing(point, outer)) return false;
    return !holes.some((hole) => pointInRing(point, hole));
  }
  if (geometry.type === 'MultiPolygon') {
    return geometry.coordinates.some((polygon) => {
      const [outer, ...holes] = polygon;
      if (!outer || !pointInRing(point, outer)) return false;
      return !holes.some((hole) => pointInRing(point, hole));
    });
  }
  return false;
}

function collectPositions(coords: unknown, out: Position[]): void {
  if (!Array.isArray(coords)) return;
  if (
    coords.length >= 2 &&
    typeof coords[0] === 'number' &&
    typeof coords[1] === 'number'
  ) {
    out.push([coords[0], coords[1]]);
    return;
  }
  for (const child of coords) collectPositions(child, out);
}

/** Rough centroid (mean of vertices) — adequate for map fly-to. */
export function geometryCentroid(geometry: Geometry | null): LatLon | null {
  if (!geometry) return null;
  if (geometry.type === 'GeometryCollection') {
    const parts = geometry.geometries
      .map((g) => geometryCentroid(g))
      .filter((p): p is LatLon => p !== null);
    if (parts.length === 0) return null;
    return {
      lat: parts.reduce((sum, p) => sum + p.lat, 0) / parts.length,
      lon: parts.reduce((sum, p) => sum + p.lon, 0) / parts.length,
    };
  }
  const positions: Position[] = [];
  collectPositions((geometry as { coordinates?: unknown }).coordinates, positions);
  if (positions.length === 0) return null;
  const lat = positions.reduce((sum, p) => sum + (p[1] as number), 0) / positions.length;
  const lon = positions.reduce((sum, p) => sum + (p[0] as number), 0) / positions.length;
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  return { lat, lon };
}

/**
 * Distance from YKDD to the nearest meaningful point of a geometry
 * (centroid is enough for filtering; vertices are also considered).
 */
export function distanceToGeometryKm(
  geometry: Geometry | null,
  center: LatLon
): number | null {
  if (!geometry) return null;
  if (geometry.type === 'GeometryCollection') {
    const distances = geometry.geometries
      .map((g) => distanceToGeometryKm(g, center))
      .filter((d): d is number => d !== null);
    return distances.length ? Math.min(...distances) : null;
  }
  // A large warning polygon can contain YKDD while every vertex is far away.
  // Treat containment as zero distance so in-scope incidents are never hidden.
  if (geometryContainsPoint(geometry, center)) return 0;
  const positions: Position[] = [];
  collectPositions((geometry as { coordinates?: unknown }).coordinates, positions);
  if (positions.length === 0) {
    const c = geometryCentroid(geometry);
    return c ? haversineKm(center, c) : null;
  }
  let best = Number.POSITIVE_INFINITY;
  for (const p of positions) {
    const d = haversineKm(center, { lat: Number(p[1]), lon: Number(p[0]) });
    if (Number.isFinite(d) && d < best) best = d;
  }
  return Number.isFinite(best) ? best : null;
}

/**
 * Parse a CAP polygon string ("lat,lon lat,lon ..." or a coordinate list)
 * into a GeoJSON Polygon. Returns null when the input is unusable.
 */
export function capPolygonToGeoJson(polygonText: string): Geometry | null {
  if (!polygonText) return null;
  const pairs = polygonText
    .trim()
    .split(/[\s;]+/)
    .map((token) => token.split(',').map((n) => Number(n.trim())))
    .filter((pair) => pair.length >= 2 && pair.every((n) => Number.isFinite(n)));

  if (pairs.length < 3) return null;
  const ring: Position[] = pairs.map(([lat, lon]) => [
    Number(lon.toFixed(6)),
    Number(lat.toFixed(6)),
  ]);
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([...first]);
  return { type: 'Polygon', coordinates: [ring] };
}

/** Parse a CAP circle string ("lat,lon radiusKm") into a polygon. */
export function capCircleToGeoJson(circleText: string): Geometry | null {
  if (!circleText) return null;
  const parts = circleText.trim().split(/\s+/);
  if (parts.length < 2) return null;
  const [latRaw, lonRaw] = parts[0].split(',');
  const lat = Number(latRaw);
  const lon = Number(lonRaw);
  const radiusKm = Number(parts[1]);
  if (![lat, lon, radiusKm].every((n) => Number.isFinite(n)) || radiusKm <= 0) {
    return null;
  }
  return circlePolygon({ lat, lon }, Math.min(radiusKm, 400), 96);
}

export function clampLatitude(lat: number): number {
  return Math.max(-90, Math.min(90, lat));
}
