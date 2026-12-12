import type { Geometry, Polygon } from 'geojson';

export interface LatLon {
  lat: number;
  lon: number;
}

export const YKDD: LatLon = { lat: -22.5043, lon: 119.0768 };
export const YKDD_ICAO = 'YKDD';
export const YKDD_RUNWAY = '12/30';
/** Outer operational scope: nothing outside this radius is ingested or drawn. */
export const SCOPE_RADIUS_KM = 100;
/** Inner emphasis ring: major roads are brightened inside this radius. */
export const HIGHLIGHT_RADIUS_KM = 80;
/** Range rings drawn on the tactical map, kilometres. */
export const RING_RADII_KM = [20, HIGHLIGHT_RADIUS_KM, SCOPE_RADIUS_KM] as const;
/** TRUE bearing of runway 12 threshold. */
export const RUNWAY_BEARING = 123;
/** Gudai-Darri runway is ~2.6 km sealed. */
export const RUNWAY_LENGTH_KM = 2.6;

const EARTH_RADIUS_KM = 6371.0088;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function toDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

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
  return { lat: toDeg(lat2), lon: ((lonDeg + 540) % 360) - 180 };
}

export function haversineKm(a: LatLon, b: LatLon): number {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function circlePolygon(center: LatLon, radiusKm: number, steps = 128): Polygon {
  const ring: [number, number][] = [];
  for (let i = 0; i <= steps; i += 1) {
    const p = destinationPoint(center, (i / steps) * 360, radiusKm);
    ring.push([Number(p.lon.toFixed(6)), Number(p.lat.toFixed(6))]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

export interface Bbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** Axis-aligned lon/lat bounds of a great-circle ring. */
export function circleBbox(center: LatLon, radiusKm: number, steps = 720): Bbox {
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

/** Bounding box of the outer 100 km operating ring. */
export function scopeBbox(): Bbox {
  return circleBbox(YKDD, SCOPE_RADIUS_KM);
}

/** Runway centreline endpoints for the 12/30 strip. */
export function runwayEndpoints(): [LatLon, LatLon] {
  const half = RUNWAY_LENGTH_KM / 2;
  return [
    destinationPoint(YKDD, RUNWAY_BEARING + 180, half),
    destinationPoint(YKDD, RUNWAY_BEARING, half),
  ];
}

/** Known coords for map-placed METAR stations (in-ring stations only). */
export const WEATHER_STATIONS: Record<string, LatLon> = {
  YKDD: { lat: -22.5043, lon: 119.0768 },
  YBRY: { lat: -22.67389, lon: 119.16611 },
  YCHK: { lat: -22.3543, lon: 119.6426 },
};

/** Initial great-circle bearing from `a` to `b`, degrees true. */
export function bearingDeg(a: LatLon, b: LatLon): number {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x =
    Math.cos(lat1) * Math.sin(lat2) -
    Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export interface Airstrip {
  /** Primary identifier (ICAO or OurAirports local code). */
  ident: string;
  icao?: string;
  name: string;
  lat: number;
  lon: number;
  elevationFt?: number;
}

/**
 * Aerodrome candidates derived from the public OurAirports dataset (closed
 * strips removed). Static geography, so it does not need to ship in
 * DashboardState. Only strips inside the outer 100 km ring are exported.
 */
const AIRSTRIP_CANDIDATES: Airstrip[] = [
  { ident: 'YBRY', icao: 'YBRY', name: 'Barimunya Airport', lat: -22.67389, lon: 119.16611, elevationFt: 2082 },
  { ident: 'YFDF', icao: 'YFDF', name: 'Fortescue - Dave Forrest Aerodrome', lat: -22.29075, lon: 119.43714, elevationFt: 1555 },
  { ident: 'YCWA', icao: 'YCWA', name: 'Coondewanna Airport', lat: -22.96667, lon: 118.81333, elevationFt: 2300 },
  { ident: 'YRDM', name: 'Redmont Airport', lat: -21.97704, lon: 119.01704 },
  { ident: 'YCHK', icao: 'YCHK', name: 'Christmas Creek Airport', lat: -22.3543, lon: 119.6426, elevationFt: 1462 },
  { ident: 'AU-0021', name: 'Karijini National Park', lat: -22.4871, lon: 118.468, elevationFt: 2325 },
  { ident: 'YSAH', name: 'Sandhill Airport', lat: -22.8, lon: 119.617 },
  { ident: 'YRRG', name: 'Rhodes Ridge Airport', lat: -23.10164, lon: 119.35887 },
  { ident: 'YLGA', name: 'Mulga Downs Airport', lat: -22.1072, lon: 118.471 },
  { ident: 'YANG', icao: 'YANG', name: 'West Angelas Airport', lat: -23.13556, lon: 118.70722, elevationFt: 2340 },
  { ident: 'YBYD', name: 'Bonney Downs Station Airport', lat: -22.2667, lon: 119.883 },
  { ident: 'YGPI', name: 'Giles Point Airport', lat: -23.29052, lon: 119.14822 },
  { ident: 'YRYH', icao: 'YRYH', name: 'Roy Hill Station Airport', lat: -22.62582, lon: 119.95903 },
  { ident: 'AU-0328', name: 'Hillside Station Airfield', lat: -21.72735, lon: 119.39367 },
  { ident: 'YHIL', icao: 'YHIL', name: 'Hillside Airport', lat: -21.71828, lon: 119.44033, elevationFt: 935 },
  { ident: 'AU-0329', name: 'Woodstock Airport (Marble Bar)', lat: -21.62561, lon: 118.96356, elevationFt: 912 },
  { ident: 'YGIA', icao: 'YGIA', name: 'Ginbata Airport', lat: -22.5812, lon: 120.03553, elevationFt: 1409 },
  { ident: 'AU-SWB', name: 'Shaw River Airport', lat: -21.5103, lon: 119.362 },
  { ident: 'AU-0438', name: 'Prairie Downs Airstrip', lat: -23.54855, lon: 119.15731 },
  { ident: 'YNWN', icao: 'YNWN', name: 'Newman Airport', lat: -23.4178, lon: 119.803, elevationFt: 1724 },
  { ident: 'YTMP', icao: 'YTMP', name: 'Tom Price Airport', lat: -22.746, lon: 117.869, elevationFt: 2300 },
  { ident: 'YYDE', name: 'Yandee Airport', lat: -21.36845, lon: 118.8812 },
  { ident: 'YSOL', icao: 'YSOL', name: 'Solomon Airport', lat: -22.25677, lon: 117.85045, elevationFt: 2030 },
  { ident: 'AU-0439', name: 'Capricorn Village Airstrip', lat: -23.45549, lon: 119.80256 },
  { ident: 'YTRK', name: 'Turee Creek Airport', lat: -23.6167, lon: 118.617 },
  { ident: 'YNUL', icao: 'YNUL', name: 'Nullagine Airport', lat: -21.9133, lon: 120.198, elevationFt: 381 },
  { ident: 'YIBO', name: 'Iron Bridge Mine Airport', lat: -21.28758, lon: 118.88252, elevationFt: 665 },
  { ident: 'AU-0637', name: 'Corunna Downs Airport', lat: -21.46212, lon: 119.85369 },
];

/** Only airstrips inside the outer ring are exposed to the UI. */
export const AIRSTRIPS: Airstrip[] = AIRSTRIP_CANDIDATES.filter(
  (strip) => haversineKm(YKDD, strip) <= SCOPE_RADIUS_KM
).sort((a, b) => haversineKm(YKDD, a) - haversineKm(YKDD, b));

export interface Place {
  id: string;
  /** Full display name. */
  name: string;
  /** Compact map label. */
  short: string;
  kind: 'roadhouse' | 'community';
  lat: number;
  lon: number;
  note: string;
}

/**
 * Fixed community / traveller waypoints inside the operating scope. These are
 * static geography, not live feeds, and are shown for orientation only.
 *
 * Auski coordinates validated against OpenStreetMap (Auski Tourist Village,
 * Wittenoom-Munjina Road, Mulga Downs WA 6751). Youngaleena Bunlima is the
 * community gazetted in the Mulga Downs area, north-west of YKDD.
 */
export const PLACES: Place[] = [
  {
    id: 'youngaleena-bunlima',
    name: 'Youngaleena Bunlima Community',
    short: 'YOUNGALEENA',
    kind: 'community',
    lat: -22.2985,
    lon: 118.5268,
    note:
      'Aboriginal community in the Mulga Downs area, north-west of YKDD and inside the 80 km ring. Treat as a sensitive community location; no operational status is published here.',
  },
  {
    id: 'auski-roadhouse',
    name: 'Auski Roadhouse',
    short: 'AUSKI',
    kind: 'roadhouse',
    lat: -22.3768,
    lon: 118.6904,
    note:
      'Roadhouse and traveller services at the Fortescue River crossing on the Great Northern Highway, at the Wittenoom–Munjina Road turn-off. Useful fuel and welfare stop on the western access corridor.',
  },
];

type Position = [number, number];

function positionAnchor(position: number[] | undefined): LatLon | null {
  if (!position || !Number.isFinite(position[0]) || !Number.isFinite(position[1])) {
    return null;
  }
  return { lat: position[1], lon: position[0] };
}

function meanAnchor(positions: Position[]): LatLon | null {
  if (positions.length === 0) return null;
  let lat = 0;
  let lon = 0;
  for (const [x, y] of positions) {
    lon += x;
    lat += y;
  }
  lat /= positions.length;
  lon /= positions.length;
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : null;
}

/** Area-weighted centroid of a linear ring (planar approximation). */
function ringCentroid(ring: Position[]): LatLon | null {
  if (ring.length === 0) return null;
  let twiceArea = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    const cross = x0 * y1 - x1 * y0;
    twiceArea += cross;
    cx += (x0 + x1) * cross;
    cy += (y0 + y1) * cross;
  }
  if (Math.abs(twiceArea) < 1e-12) return meanAnchor(ring);
  return { lat: cy / (3 * twiceArea), lon: cx / (3 * twiceArea) };
}

function ringArea(ring: Position[]): number {
  let twiceArea = 0;
  for (let i = 0; i < ring.length; i += 1) {
    const [x0, y0] = ring[i];
    const [x1, y1] = ring[(i + 1) % ring.length];
    twiceArea += x0 * y1 - x1 * y0;
  }
  return Math.abs(twiceArea) / 2;
}

function lineLength(line: Position[]): number {
  const scale = Math.cos((YKDD.lat * Math.PI) / 180);
  let total = 0;
  for (let i = 1; i < line.length; i += 1) {
    total += Math.hypot((line[i][0] - line[i - 1][0]) * scale, line[i][1] - line[i - 1][1]);
  }
  return total;
}

/** Point at half the line's length, so curved lines do not drift off-shape. */
function lineAnchor(line: Position[]): LatLon | null {
  if (line.length === 0) return null;
  if (line.length === 1) return positionAnchor(line[0]);
  const scale = Math.cos((YKDD.lat * Math.PI) / 180);
  const lengths: number[] = [];
  let total = 0;
  for (let i = 1; i < line.length; i += 1) {
    const dx = (line[i][0] - line[i - 1][0]) * scale;
    const dy = line[i][1] - line[i - 1][1];
    const length = Math.hypot(dx, dy);
    lengths.push(length);
    total += length;
  }
  if (total <= 0) return positionAnchor(line[0]);
  let travelled = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    const next = travelled + lengths[i];
    if (next >= total / 2) {
      const ratio = (total / 2 - travelled) / lengths[i];
      const [x0, y0] = line[i];
      const [x1, y1] = line[i + 1];
      return { lat: y0 + (y1 - y0) * ratio, lon: x0 + (x1 - x0) * ratio };
    }
    travelled = next;
  }
  return positionAnchor(line[line.length - 1]);
}

/**
 * Stable anchor point for a GeoJSON geometry.
 *
 * Polygons use the area-weighted centroid of their largest ring, which keeps a
 * marker centred on the area instead of being pulled toward a dense cluster of
 * vertices. Points, lines and collections have dedicated fallbacks.
 */
export function geometryAnchor(geometry: Geometry | null): LatLon | null {
  if (!geometry) return null;

  switch (geometry.type) {
    case 'Point':
      return positionAnchor(geometry.coordinates);
    case 'MultiPoint':
      return meanAnchor(geometry.coordinates as Position[]);
    case 'LineString':
      return lineAnchor(geometry.coordinates as Position[]);
    case 'MultiLineString': {
      const lines = geometry.coordinates as Position[][];
      const longest = lines.reduce<Position[]>(
        (best, line) => (lineLength(line) > lineLength(best) ? line : best),
        lines[0] ?? []
      );
      return lineAnchor(longest);
    }
    case 'Polygon': {
      const outer = geometry.coordinates[0] as Position[] | undefined;
      return outer ? ringCentroid(outer) : null;
    }
    case 'MultiPolygon': {
      const polygons = geometry.coordinates as Position[][][];
      const largest = polygons.reduce<Position[]>(
        (best, polygon) =>
          ringArea(polygon[0] ?? []) > ringArea(best) ? polygon[0] ?? [] : best,
        polygons[0]?.[0] ?? []
      );
      return ringCentroid(largest);
    }
    case 'GeometryCollection': {
      const polygon = geometry.geometries.find(
        (child) => child.type === 'Polygon' || child.type === 'MultiPolygon'
      );
      if (polygon) return geometryAnchor(polygon);
      const anchors = geometry.geometries
        .map((child) => geometryAnchor(child))
        .filter((anchor): anchor is LatLon => anchor !== null);
      return anchors.length ? meanAnchor(anchors.map((a) => [a.lon, a.lat])) : null;
    }
    default:
      return null;
  }
}
