import type { Geometry, Polygon } from 'geojson';

export interface LatLon {
  lat: number;
  lon: number;
}

export const YKDD: LatLon = { lat: -22.5043, lon: 119.0768 };
export const YKDD_ICAO = 'YKDD';
export const YKDD_RUNWAY = '12/30';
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

/** Runway centreline endpoints for the 12/30 strip. */
export function runwayEndpoints(): [LatLon, LatLon] {
  const half = RUNWAY_LENGTH_KM / 2;
  return [
    destinationPoint(YKDD, RUNWAY_BEARING + 180, half),
    destinationPoint(YKDD, RUNWAY_BEARING, half),
  ];
}

/** Known coords for map-placed METAR stations. */
export const WEATHER_STATIONS: Record<string, LatLon> = {
  YKDD: { lat: -22.5043, lon: 119.0768 },
  YBRY: { lat: -22.67389, lon: 119.16611 },
  YCHK: { lat: -22.3543, lon: 119.6426 },
  YNWN: { lat: -23.4178, lon: 119.803 },
  YPPD: { lat: -20.3778, lon: 118.6264 },
  YTEF: { lat: -21.715, lon: 122.229 },
  YBRM: { lat: -17.9614, lon: 122.235 },
  YPKG: { lat: -30.7894, lon: 121.4617 },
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
 * Other aerodromes within the 150 km YKDD ring, derived from the public
 * OurAirports dataset (closed strips removed). Static geography, so it does not
 * need to ship in DashboardState.
 */
export const AIRSTRIPS: Airstrip[] = [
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

/** Rough anchor point for any GeoJSON geometry (mean of vertices). */
export function geometryAnchor(geometry: Geometry | null): LatLon | null {
  if (!geometry) return null;

  const points: LatLon[] = [];
  const walk = (coords: unknown): void => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      points.push({ lat: coords[1] as number, lon: coords[0] as number });
      return;
    }
    for (const child of coords) walk(child);
  };

  if (geometry.type === 'GeometryCollection') {
    for (const child of geometry.geometries) {
      const anchor = geometryAnchor(child);
      if (anchor) points.push(anchor);
    }
  } else {
    walk((geometry as { coordinates?: unknown }).coordinates);
  }

  if (points.length === 0) return null;
  return {
    lat: points.reduce((sum, p) => sum + p.lat, 0) / points.length,
    lon: points.reduce((sum, p) => sum + p.lon, 0) / points.length,
  };
}
