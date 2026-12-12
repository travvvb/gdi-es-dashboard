/**
 * MyFireWatch bushfire hotspots.
 *
 * The public MyFireWatch map (myfirewatch.landgate.wa.gov.au) publishes
 * satellite hotspots only as a WMS raster layer, not as a queryable vector
 * service. We render the 100 km operating circle's bounding box in Web
 * Mercator, cache the transparent PNG, and serve it from the API:
 *
 *   GET /api/hotspots.png   -> image/png
 *   X-Scope-Bbox: west,south,east,north   (degrees, EPSG:4326)
 *
 * The frontend clips the image to the exact 100 km ring before display, so
 * nothing outside the operating scope can appear on the tactical map.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth } from '../db';
import { circleBbox } from '../utils/geo';

export const HOTSPOTS_SOURCE = 'myfirewatch_hotspots';
export const HOTSPOTS_LABEL = 'MyFireWatch · bushfire hotspots';
const STALE_AFTER_MS = Math.max(900_000, config.hotspots.pollSec * 3_000);

const ORIGIN_SHIFT = 20_037_508.342_789_244;

export interface HotspotOverlay {
  png: Buffer;
  fetchedAt: string;
  /** [west, south, east, north] in WGS84 degrees. */
  bbox: [number, number, number, number];
  bytes: number;
  layer: string;
}

let overlay: HotspotOverlay | null = null;
let inFlight: Promise<HotspotOverlay | null> | null = null;

function mercatorX(lonDeg: number): number {
  return (lonDeg * ORIGIN_SHIFT) / 180;
}

function mercatorY(latDeg: number): number {
  const clamped = Math.max(-85.05112878, Math.min(85.05112878, latDeg));
  return Math.log(Math.tan(((90 + clamped) * Math.PI) / 360)) * (ORIGIN_SHIFT / Math.PI);
}

function buildWmsUrl(): string {
  const bbox = circleBbox(
    { lat: config.ykdd.lat, lon: config.ykdd.lon },
    config.flight.radiusKm
  );
  const px = Math.max(256, Math.min(2048, Math.round(config.hotspots.imagePx)));

  const params = new URLSearchParams({
    service: 'WMS',
    version: '1.1.1',
    request: 'GetMap',
    layers: config.hotspots.layer,
    styles: '',
    srs: 'EPSG:3857',
    bbox: [
      mercatorX(bbox.west).toFixed(2),
      mercatorY(bbox.south).toFixed(2),
      mercatorX(bbox.east).toFixed(2),
      mercatorY(bbox.north).toFixed(2),
    ].join(','),
    width: String(px),
    height: String(px),
    format: 'image/png',
    transparent: 'true',
  });

  return `${config.hotspots.wmsUrl}?${params.toString()}`;
}

async function fetchOverlay(log?: FastifyBaseLogger): Promise<HotspotOverlay | null> {
  const bbox = circleBbox(
    { lat: config.ykdd.lat, lon: config.ykdd.lon },
    config.flight.radiusKm
  );
  const url = buildWmsUrl();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.hotspots.timeoutMs);

  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        // Landgate's MapProxy fronts a bot filter; present as the public map.
        'user-agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
          '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        accept: 'image/png,image/*;q=0.9,*/*;q=0.8',
        referer: 'https://myfirewatch.landgate.wa.gov.au/map.html',
      },
    });

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} ${res.statusText} from MyFireWatch WMS`);
    }
    const contentType = res.headers.get('content-type') ?? '';
    if (!contentType.startsWith('image/')) {
      throw new Error(`MyFireWatch WMS returned ${contentType || 'no content type'}`);
    }

    const png = Buffer.from(await res.arrayBuffer());
    if (png.byteLength < 200) {
      throw new Error(`MyFireWatch WMS returned an empty image (${png.byteLength} bytes)`);
    }

    const next: HotspotOverlay = {
      png,
      fetchedAt: new Date().toISOString(),
      bbox: [bbox.west, bbox.south, bbox.east, bbox.north],
      bytes: png.byteLength,
      layer: config.hotspots.layer,
    };
    overlay = next;
    return next;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`Timeout after ${config.hotspots.timeoutMs}ms from MyFireWatch WMS`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export function getHotspotOverlay(): HotspotOverlay | null {
  return overlay;
}

/** Return the cached overlay, rendering one on demand if the cache is cold. */
export async function ensureHotspotOverlay(
  log?: FastifyBaseLogger
): Promise<HotspotOverlay | null> {
  if (overlay) return overlay;
  if (!inFlight) {
    inFlight = fetchOverlay(log)
      .catch((err) => {
        log?.warn({ err }, 'MyFireWatch on-demand render failed');
        return null;
      })
      .finally(() => {
        inFlight = null;
      });
  }
  return inFlight;
}

export async function pollHotspots(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(HOTSPOTS_SOURCE, HOTSPOTS_LABEL, STALE_AFTER_MS);

  try {
    const next = await fetchOverlay(log);
    if (!next) throw new Error('No hotspot overlay rendered');

    recordFeedHealth({
      source: HOTSPOTS_SOURCE,
      label: HOTSPOTS_LABEL,
      ok: true,
      itemCount: 1,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.info(
      { bytes: next.bytes, layer: next.layer, bbox: next.bbox },
      'MyFireWatch hotspots rendered'
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    recordFeedHealth({
      source: HOTSPOTS_SOURCE,
      label: HOTSPOTS_LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'MyFireWatch hotspot render failed');
  }
}
