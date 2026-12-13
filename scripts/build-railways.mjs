/**
 * Build the static railway overlay for the YKDD 100 km scope.
 *
 *   node scripts/build-railways.mjs
 *
 * Fetches OSM `railway=rail` ways around YKDD from Overpass, clips them to the
 * 100 km ring, simplifies to ~120 m and writes frontend/src/lib/railways.ts.
 * Run manually when the underlying OSM data needs refreshing; the dashboard
 * never calls Overpass at runtime.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(HERE, '../frontend/src/lib/railways.ts');
const YKDD = { lat: -22.5043, lon: 119.0768 };
const RING_KM = 100;
const INNER_KM = 80;
const SIMPLIFY_DEG = 0.0012; // ~130 m
const EARTH_RADIUS_KM = 6371.0088;

const ENDPOINTS = [
  'https://lz4.overpass-api.de/api/interpreter',
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
];

const QUERY = `[out:json][timeout:180];
way["railway"="rail"](around:${RING_KM * 1000},${YKDD.lat},${YKDD.lon});
out tags geom;`;

function toRad(d) { return (d * Math.PI) / 180; }
function toDeg(r) { return (r * 180) / Math.PI; }

function distanceKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLon = toRad(b.lon - a.lon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

function dist(p) { return distanceKm(YKDD, p); }

function mix(a, b, t) {
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
}

/** Closest approach of segment a-b to YKDD, in a local equirectangular plane. */
function closestKm(a, b) {
  const k = Math.cos(toRad(YKDD.lat));
  const ax = (a.lon - YKDD.lon) * k * 111.32;
  const ay = (a.lat - YKDD.lat) * 111.32;
  const bx = (b.lon - YKDD.lon) * k * 111.32;
  const by = (b.lat - YKDD.lat) * 111.32;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
  return { t, km: Math.hypot(ax + dx * t, ay + dy * t) };
}

function crossing(a, b, insideA, t0, t1) {
  let lo = t0;
  let hi = t1;
  for (let i = 0; i < 30; i += 1) {
    const mid = (lo + hi) / 2;
    const inMid = dist(mix(a, b, mid)) <= RING_KM;
    if (inMid === insideA) lo = mid;
    else hi = mid;
  }
  return mix(a, b, (lo + hi) / 2);
}

/** Clip one LineString to the ring, returning zero or more pieces. */
function clipLine(coords) {
  const pieces = [];
  let current = [];

  const flush = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };

  for (let i = 0; i + 1 < coords.length; i += 1) {
    const a = coords[i];
    const b = coords[i + 1];
    const da = dist(a);
    const db = dist(b);
    const inA = da <= RING_KM;
    const inB = db <= RING_KM;

    if (inA) {
      if (current.length === 0) current.push(a);
      if (inB) {
        current.push(b);
      } else {
        const edge = crossing(a, b, true, 0, 1);
        current.push(edge);
        flush();
      }
      continue;
    }

    if (!inA && !inB) {
      const { t, km } = closestKm(a, b);
      if (km > RING_KM) {
        flush();
        continue;
      }
      // Segment passes through the ring: keep the inside chord.
      const first = crossing(a, b, true, 0, t);
      const last = crossing(a, b, true, t, 1);
      current.push(first, last);
      flush();
      continue;
    }

    // b inside, a outside: start a new piece at the boundary.
    flush();
    const edge = crossing(a, b, true, 0, 1);
    current.push(edge, b);
    if (i + 2 === coords.length) flush();
  }

  flush();
  return pieces;
}

/** Ramer-Douglas-Peucker on [lat, lon] pairs, tolerance in degrees. */
function simplify(points) {
  if (points.length <= 2) return points;
  const [first, last] = [points[0], points[points.length - 1]];
  let index = 0;
  let max = 0;
  const dx = last[1] - first[1];
  const dy = last[0] - first[0];
  const normal = Math.hypot(dx, dy);
  for (let i = 1; i < points.length - 1; i += 1) {
    const d =
      normal === 0
        ? Math.hypot(points[i][1] - first[1], points[i][0] - first[0])
        : Math.abs(dy * points[i][1] - dx * points[i][0] + last[1] * first[0] - last[0] * first[1]) /
          normal;
    if (d > max) {
      max = d;
      index = i;
    }
  }
  if (max > SIMPLIFY_DEG) {
    const left = simplify(points.slice(0, index + 1));
    const right = simplify(points.slice(index));
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function decodeCoords(geometry) {
  if (!Array.isArray(geometry)) return [];
  return geometry
    .filter((n) => typeof n.lat === 'number' && typeof n.lon === 'number')
    .map((n) => ({ lat: n.lat, lon: n.lon }));
}

async function fetchOverpass() {
  const errors = [];
  for (const url of ENDPOINTS) {
    const started = Date.now();
    try {
      process.stdout.write(`Overpass ${url} … `);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 150_000);
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          'user-agent': 'ykdd-dashboard-static-extract/1.0 (railway overlay)',
        },
        body: new URLSearchParams({ data: QUERY }),
        signal: controller.signal,
      });
      clearTimeout(timer);
      const text = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 120)}`);
      const parsed = JSON.parse(text);
      const ways = Array.isArray(parsed.elements) ? parsed.elements : [];
      if (ways.length === 0) throw new Error('zero ways returned');
      console.log(`${ways.length} ways in ${((Date.now() - started) / 1000).toFixed(1)}s`);
      return ways;
    } catch (err) {
      console.log(`failed (${err.message})`);
      errors.push(`${url}: ${err.message}`);
    }
  }
  throw new Error(`All Overpass endpoints failed:\n${errors.join('\n')}`);
}

const ways = await fetchOverpass();

const counters = {};
const features = [];
for (const way of ways) {
  const tags = way.tags ?? {};
  const coords = decodeCoords(way.geometry);
  if (coords.length < 2) continue;

  const service = typeof tags.service === 'string' ? tags.service : null;
  counters[service ?? 'main'] = (counters[service ?? 'main'] ?? 0) + 1;

  for (const piece of clipLine(coords)) {
    const simplified = simplify(piece.map((p) => [p.lat, p.lon]));
    if (simplified.length < 2) continue;
    const inside80 = piece.some((p) => dist(p) <= INNER_KM);
    const lengthKm = piece.reduce(
      (sum, p, i) => (i === 0 ? 0 : sum + distanceKm(piece[i - 1], p)),
      0
    );
    if (lengthKm < 0.08) continue; // drop tiny stubs
    features.push({
      type: 'Feature',
      properties: {
        name: typeof tags.name === 'string' ? tags.name : null,
        operator: typeof tags.operator === 'string' ? tags.operator : null,
        usage: typeof tags.usage === 'string' ? tags.usage : null,
        service,
        inside80,
      },
      geometry: {
        type: 'LineString',
        coordinates: simplified.map(([lat, lon]) => [Number(lon.toFixed(5)), Number(lat.toFixed(5))]),
      },
    });
  }
}

features.sort((a, b) => (a.properties.name ?? '').localeCompare(b.properties.name ?? ''));

const header = `/**
 * Railways inside the 100 km YKDD ring.
 *
 * Derived from OpenStreetMap (Overpass API), clipped to the outer range ring,
 * simplified to ~130 m. Static geography: the dashboard never calls a rail API
 * at runtime. Regenerate with \`node scripts/build-railways.mjs\`.
 */
import type { FeatureCollection, LineString } from 'geojson';

export interface RailwayProperties {
  name: string | null;
  operator: string | null;
  usage: string | null;
  service: string | null;
  /** True when any part of the line lies inside the 80 km ring. */
  inside80: boolean;
}

export type Railways = FeatureCollection<LineString, RailwayProperties>;

export const RAILWAYS: Railways = `;

await fs.writeFile(OUT, `${header}${JSON.stringify({ type: 'FeatureCollection', features })};\n`, 'utf8');
console.log('service counts', counters);
console.log(`wrote ${features.length} features to ${OUT}`);
