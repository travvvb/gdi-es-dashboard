/**
 * Main Roads WA road incidents.
 *
 * Uses Main Roads' public ArcGIS feature service (the same WebEOC data that
 * powers travelmap.mainroads.wa.gov.au) rather than scraping the map SPA.
 * Every record carries a point geometry, so incidents can be filtered to the
 * YKDD scope precisely.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, reconcileIncidentSource, upsertIncidents } from '../db';
import type { IncidentRecord } from '../db';
import type { OpsIncident, Severity } from '../schema';
import { haversineKm } from '../utils/geo';
import {
  inferCategory,
  severityFromText,
  truncateText,
} from '../utils/classify';
import { hashText } from '../utils/hash';
import { errorMessage, fetchJson } from '../utils/http';

const SOURCE = 'main_roads_wa';
const LABEL = 'Main Roads WA';
const STALE_AFTER_MS = Math.max(300_000, config.roads.pollSec * 1_800);

interface ArcGisFeature {
  attributes?: Record<string, unknown>;
  geometry?: { x?: number; y?: number } | null;
}

interface ArcGisResponse {
  features?: ArcGisFeature[];
  error?: { message?: string };
}

function asString(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

/** Parse the service's `dd/mm/yyyy HH:mm:ss` timestamps as AWST (UTC+8). */
function parseMainRoadsDate(value: string): string | null {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(
    value.trim()
  );
  if (!match) return null;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const second = Number(match[6] ?? 0);
  const timestamp = Date.UTC(year, month - 1, day, hour - 8, minute, second);
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function severityFor(closureType: string, text: string): Severity {
  const closure = closureType.toLowerCase();
  let base: Severity = 'info';
  if (closure.includes('closes') || closure.includes('closed')) {
    base = 'watch';
  } else if (
    closure.includes('caution') ||
    closure.includes('conditions') ||
    closure.includes('detour')
  ) {
    base = 'advisory';
  }
  return severityFromText(text, base);
}

function featureToIncident(feature: ArcGisFeature): IncidentRecord | null {
  const attributes = feature.attributes ?? {};
  const lat = Number(feature.geometry?.y);
  const lon = Number(feature.geometry?.x);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const distanceKm = haversineKm(config.ykdd, { lat, lon });
  if (distanceKm > config.flight.radiusKm) return null;

  const location = asString(attributes.Location);
  const incidentType = asString(attributes.IncidentTy) || 'Road incident';
  const closureType = asString(attributes.ClosureTyp);
  const road = asString(attributes.Road);
  const region = asString(attributes.Region);
  const suburb = asString(attributes.Suburb);
  const traffic = asString(attributes.TrafficImp);
  const seeMore = asString(attributes.SeeMoreUrl);

  const title = truncateText(
    `${incidentType}${location ? ` — ${location}` : road ? ` — ${road}` : ''}`,
    220
  );
  const summary = truncateText(
    [
      closureType ? `Closure: ${closureType}.` : '',
      road ? `Road: ${road}.` : '',
      suburb || region ? `Location: ${[suburb, region].filter(Boolean).join(', ')}.` : '',
      traffic ? `Traffic: ${traffic}.` : '',
      `Approx ${Math.round(distanceKm)} km from YKDD.`,
      'Reported by Main Roads WA.',
    ]
      .filter(Boolean)
      .join(' '),
    2400
  );
  const text = `${title} ${summary}`;
  const severity = severityFor(closureType, text);
  const id = asString(attributes.GlobalID) || asString(attributes.Id) || `${lat},${lon}`;
  const issuedAt =
    parseMainRoadsDate(asString(attributes.EntryDate)) ??
    parseMainRoadsDate(asString(attributes.UpdateDate)) ??
    new Date().toISOString();

  const geometry: OpsIncident['geometry'] = {
    type: 'Point',
    coordinates: [lon, lat],
  };

  return {
    id: hashText(`main_roads_wa|${id}`).slice(0, 24),
    source: SOURCE,
    category: inferCategory(text),
    title,
    summary,
    severity,
    geometry,
    locationLabel: location || [suburb, region].filter(Boolean).join(', ') || 'Pilbara, WA',
    issuedAt,
    updatedAt: issuedAt,
    url: seeMore || 'https://travelmap.mainroads.wa.gov.au/Home/List',
    contentHash: hashText(`${title}|${summary}|${severity}|${issuedAt}`),
  };
}

export async function pollRoads(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(SOURCE, LABEL, STALE_AFTER_MS);

  const params = new URLSearchParams({
    where: "Region='Pilbara'",
    outFields: '*',
    returnGeometry: 'true',
    outSR: '4326',
    f: 'json',
  });

  try {
    const data = await fetchJson<ArcGisResponse>(
      `${config.roads.mainRoadsUrl}?${params.toString()}`,
      {
        timeoutMs: config.roads.timeoutMs,
        headers: { accept: 'application/json' },
      }
    );
    if (data.error) throw new Error(data.error.message ?? 'ArcGIS query failed');

    const incidents: IncidentRecord[] = [];
    for (const feature of data.features ?? []) {
      const incident = featureToIncident(feature);
      if (incident) incidents.push(incident);
    }

    const { inserted, updated, seenAt } = upsertIncidents(incidents);
    const removed = reconcileIncidentSource(SOURCE, seenAt);
    recordFeedHealth({
      source: SOURCE,
      label: LABEL,
      ok: true,
      itemCount: incidents.length,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.info(
      { features: data.features?.length ?? 0, items: incidents.length, inserted, updated, removed },
      'Main Roads poll ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: SOURCE,
      label: LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'Main Roads poll failed');
  }
}
