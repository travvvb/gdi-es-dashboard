/**
 * Emergency WA (CAP/RSS) + BoM WA warnings worker.
 *
 * Parses CAP <polygon>/<circle> into GeoJSON, maps CAP severity/urgency to the
 * dashboard's four-level model, and keeps only records inside the 100 km
 * operating ring around YKDD.
 */
import { XMLParser } from 'fast-xml-parser';
import type { FastifyBaseLogger } from 'fastify';
import type { Geometry } from 'geojson';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, reconcileIncidentSource, upsertIncidents } from '../db';
import type { IncidentRecord } from '../db';
import type { IncidentSource, OpsIncident, Severity } from '../schema';
import {
  capCircleToGeoJson,
  capPolygonToGeoJson,
  distanceToGeometryKm,
  geocodePilbara,
  haversineKm,
} from '../utils/geo';
import {
  inferCategory,
  parseDateLoose,
  severityFromCap,
  severityFromText,
  stripHtml,
  truncateText,
} from '../utils/classify';
import { hashText, normaliseText } from '../utils/hash';
import { errorMessage, fetchJson, fetchText } from '../utils/http';

const STALE_AFTER_MS = Math.max(120_000, config.emergency.pollSec * 2_500);

interface FeedDefinition {
  source: IncidentSource;
  label: string;
  url: string;
}

interface NormalisedItem {
  identifier: string;
  title: string;
  summary: string;
  link?: string;
  issuedAt: string;
  severityText?: string;
  urgency?: string;
  areaDesc?: string;
  polygon?: string;
  circle?: string;
}

function asArray<T>(value: T | T[] | null | undefined): T[] {
  if (value === null || value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function textOf(value: unknown): string | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return textOf(value[0]);
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record['#text'] === 'string') return record['#text'].trim() || undefined;
    if (record['@_href'] && typeof record['@_href'] === 'string') return record['@_href'];
  }
  return undefined;
}

function linkOf(value: unknown): string | undefined {
  if (!value) return undefined;
  const direct = textOf(value);
  if (direct && /^https?:\/\//i.test(direct)) return direct;
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = linkOf(entry);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const href = record['@_href'] ?? record.href;
    if (typeof href === 'string') return href;
  }
  return undefined;
}

/** GeoRSS feeds emit "lat lon lat lon"; CAP emits "lat,lon lat,lon". */
function parsePolygonText(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.includes(',')) return raw;
  const numbers = raw
    .trim()
    .split(/[\s;]+/)
    .map(Number)
    .filter((n) => Number.isFinite(n));
  if (numbers.length < 6 || numbers.length % 2 !== 0) return undefined;
  const pairs: string[] = [];
  for (let i = 0; i < numbers.length; i += 2) {
    pairs.push(`${numbers[i]},${numbers[i + 1]}`);
  }
  return pairs.join(' ');
}

function extractCapItems(doc: Record<string, unknown>): NormalisedItem[] {
  const alerts = asArray(
    (doc.alert as unknown) ??
      (doc.alerts as Record<string, unknown> | undefined)?.alert ??
      null
  );
  const items: NormalisedItem[] = [];

  for (const alertRaw of alerts) {
    const alert = (alertRaw ?? {}) as Record<string, unknown>;
    const infos = asArray(alert.info as unknown);
    const infoList = infos.length > 0 ? infos.map((i) => (i ?? {}) as Record<string, unknown>) : [{}];

    const polygons: string[] = [];
    const circles: string[] = [];
    const areaDescs: string[] = [];
    for (const info of infoList) {
      for (const areaRaw of asArray(info.area as unknown)) {
        const area = (areaRaw ?? {}) as Record<string, unknown>;
        const polygon = parsePolygonText(textOf(area.polygon));
        if (polygon) polygons.push(polygon);
        const circle = textOf(area.circle);
        if (circle) circles.push(circle);
        const desc = textOf(area.areaDesc);
        if (desc) areaDescs.push(desc);
      }
    }

    const primary = infoList[0];
    const title =
      textOf(primary.headline) ??
      textOf(primary.event) ??
      textOf(alert.identifier) ??
      'Emergency WA alert';
    const summary =
      stripHtml(textOf(primary.description) ?? textOf(primary.instruction)) ||
      stripHtml(textOf(alert.note)) ||
      title;
    const issued =
      parseDateLoose(textOf(primary.effective) ?? textOf(primary.onset)) ??
      parseDateLoose(textOf(alert.sent)) ??
      new Date().toISOString();
    const webLink = linkOf(primary.web) ?? linkOf(alert.web);

    items.push({
      identifier:
        textOf(alert.identifier) ??
        textOf(primary.event) ??
        title,
      title,
      summary,
      ...(webLink ? { link: webLink } : {}),
      issuedAt: issued,
      severityText: textOf(primary.severity),
      urgency: textOf(primary.urgency),
      areaDesc: areaDescs.join('; ') || undefined,
      polygon: polygons[0],
      circle: circles[0],
    });
  }

  return items;
}

interface RssItem {
  title?: unknown;
  description?: unknown;
  link?: unknown;
  guid?: unknown;
  pubDate?: unknown;
  published?: unknown;
  updated?: unknown;
  polygon?: unknown;
  circle?: unknown;
  category?: unknown;
  'encoded'?: unknown;
}

function extractRssItems(doc: Record<string, unknown>): NormalisedItem[] {
  const rss = doc.rss as Record<string, unknown> | undefined;
  const channel = rss?.channel as Record<string, unknown> | undefined;
  const feed = doc.feed as Record<string, unknown> | undefined;
  const rawItems = asArray(
    (channel?.item as unknown) ?? (feed?.entry as unknown) ?? null
  ) as RssItem[];

  return rawItems.map((item) => {
    const title = textOf(item.title) ?? 'Regional notice';
    const summary = stripHtml(
      textOf(item.description) ?? textOf(item['encoded']) ?? textOf(item.title)
    );
    const link = linkOf(item.link) ?? textOf(item.guid);
    const issued =
      parseDateLoose(textOf(item.pubDate) ?? textOf(item.published) ?? textOf(item.updated)) ??
      new Date().toISOString();
    return {
      identifier: textOf(item.guid) ?? link ?? title,
      title,
      summary: summary || title,
      ...(link && /^https?:\/\//i.test(link) ? { link } : {}),
      issuedAt: issued,
      polygon: textOf(item.polygon),
      circle: textOf(item.circle),
      areaDesc: textOf(item.category),
    };
  });
}

function normaliseFeedItem(
  item: NormalisedItem,
  source: IncidentSource
): IncidentRecord | null {
  const title = truncateText(stripHtml(item.title), 220);
  if (!title) return null;
  const summary = truncateText(stripHtml(item.summary), 2400);
  const text = `${title} ${summary} ${item.areaDesc ?? ''}`;

  let geometry: OpsIncident['geometry'] = null;
  if (item.polygon) geometry = capPolygonToGeoJson(item.polygon);
  if (!geometry && item.circle) geometry = capCircleToGeoJson(item.circle);

  const geocoded = geocodePilbara(text);
  if (!geometry && geocoded) {
    geometry = { type: 'Point', coordinates: [geocoded.lon, geocoded.lat] };
  }

  if (!inEmergencyScope(geometry, text)) return null;

  const severity: Severity = item.severityText
    ? severityFromCap(item.severityText, item.urgency, text)
    : severityFromText(text);

  const locationLabel =
    (item.areaDesc ? truncateText(stripHtml(item.areaDesc), 160) : '') ||
    geocoded?.label ||
    (source === 'bom_warning' ? 'Pilbara, WA' : 'East Pilbara, WA');

  const id = hashText(
    `${source}|${item.identifier}|${title.toLowerCase()}`
  ).slice(0, 24);
  const contentHash = hashText(
    normaliseText(`${title}|${summary}|${severity}|${locationLabel}|${item.issuedAt}`)
  );
  const now = new Date().toISOString();

  return {
    id,
    source,
    category: inferCategory(text, source),
    title,
    summary,
    severity,
    geometry,
    locationLabel,
    issuedAt: item.issuedAt,
    updatedAt: now,
    ...(item.link ? { url: item.link } : {}),
    contentHash,
  };
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
  textNodeName: '#text',
});

export function parseWarningFeed(xml: string, source: IncidentSource): IncidentRecord[] {
  const doc = parser.parse(xml) as Record<string, unknown>;
  const capItems = extractCapItems(doc);
  const items = capItems.length > 0 ? capItems : extractRssItems(doc);
  const out: IncidentRecord[] = [];
  for (const item of items) {
    const normalised = normaliseFeedItem(item, source);
    if (normalised) out.push(normalised);
  }
  return out;
}

/* ------------------------- Emergency WA JSON API ------------------------- */

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function stringOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(stringOf).filter((v): v is string => Boolean(v));
  }
  const single = stringOf(value);
  return single ? [single] : [];
}

function pickGeometry(value: unknown): Geometry | null {
  const collection = asRecord(value);
  const features = Array.isArray(collection?.features) ? collection.features : [];
  let fallback: Geometry | null = null;
  for (const feature of features) {
    const geometry = asRecord(asRecord(feature)?.geometry);
    if (!geometry || typeof geometry.type !== 'string') continue;
    if (geometry.type === 'Polygon' || geometry.type === 'MultiPolygon') {
      return geometry as unknown as Geometry;
    }
    if (!fallback) fallback = geometry as unknown as Geometry;
  }
  return fallback;
}

/**
 * Strict ring scope. A record is kept only when its geometry is within the
 * outer ring; records without geometry are kept only if the place name can be
 * geocoded inside the ring. Anything farther away is dropped, even when the
 * text mentions the Pilbara.
 */
function inEmergencyScope(geometry: Geometry | null, text: string): boolean {
  if (geometry) {
    const distance = distanceToGeometryKm(geometry, config.ykdd);
    return distance !== null && distance <= config.emergency.maxDistanceKm;
  }
  const geocoded = geocodePilbara(text);
  if (!geocoded) return false;
  return haversineKm(config.ykdd, geocoded) <= config.emergency.maxDistanceKm;
}

function labelFrom(raw: UnknownRecord, fallback: string): string {
  const location = asRecord(raw.location);
  const suburbs = stringList(raw.suburbs).join(', ');
  const lgas = stringList(raw.lga).join(', ');
  return stringOf(location?.value) || suburbs || lgas || fallback;
}

function apiIncident(raw: UnknownRecord): IncidentRecord | null {
  const apiId = stringOf(raw.id);
  if (!apiId) return null;

  const type = stringOf(raw['incident-type']) ?? 'Incident';
  const name = stringOf(raw.name) ?? type;
  const status = stringOf(raw['incident-status']);
  const suburbs = stringList(raw.suburbs);
  const lgas = stringList(raw.lga);
  const locationLabel = labelFrom(raw, 'East Pilbara, WA');
  const headline = name && name !== type ? `${type} · ${name}` : type;
  const title = truncateText(`${headline} — ${locationLabel}`, 220);

  const summaryParts = [
    status ? `Status: ${status}.` : '',
    lgas.length ? `LGA: ${lgas.join(', ')}.` : '',
    suburbs.length ? `Suburb: ${suburbs.join(', ')}.` : '',
    stringOf(raw['cad-id']) ? `CAD incident ${stringOf(raw['cad-id'])}.` : '',
    'Reported by Emergency WA.',
  ].filter(Boolean);
  const summary = truncateText(summaryParts.join(' '), 2400);
  const text = `${title} ${summary} ${type}`;

  const geometry =
    pickGeometry(raw['geo-source']) ??
    (() => {
      const location = asRecord(raw.location);
      const lat = Number(location?.latitude);
      const lon = Number(location?.longitude);
      return Number.isFinite(lat) && Number.isFinite(lon)
        ? ({ type: 'Point', coordinates: [lon, lat] } as Geometry)
        : null;
    })();

  if (!inEmergencyScope(geometry, text)) return null;

  const now = new Date().toISOString();
  const issuedAt =
    parseDateLoose(
      stringOf(raw['issued-date-time']) ?? stringOf(raw['start-date-time'])
    ) ?? now;
  const updatedAt =
    parseDateLoose(stringOf(raw['updated-date-time'])) ?? issuedAt;
  const fire = /bushfire|structure fire|grass fire/i.test(`${type} ${name}`);
  const active = /responding|on scene|active/i.test(status ?? '');
  const base: Severity = fire ? (active ? 'watch' : 'advisory') : active ? 'advisory' : 'info';
  const severity = severityFromText(text, base);
  const contentHash = hashText(
    normaliseText(`${title}|${summary}|${severity}|${status ?? ''}|${updatedAt}`)
  );

  return {
    id: hashText(`emergency_wa|incident|${apiId}`).slice(0, 24),
    source: 'emergency_wa',
    category: inferCategory(text),
    title,
    summary,
    severity,
    geometry,
    locationLabel,
    issuedAt,
    updatedAt,
    url: 'https://www.emergency.wa.gov.au/incidents',
    contentHash,
  };
}

function apiWarning(raw: UnknownRecord): IncidentRecord | null {
  const apiId = stringOf(raw.id);
  if (!apiId) return null;

  const name =
    stringOf(raw.name) ??
    stringOf(raw['warning-type']) ??
    stringList(raw['cap-event-type'])[0] ??
    'Emergency WA warning';
  const locationLabel = labelFrom(raw, 'Pilbara, WA');
  const title = truncateText(`${name} — ${locationLabel}`, 220);

  const summary = truncateText(
    [
      stripHtml(stringOf(raw['alert-line'])),
      stripHtml(stringOf(raw['description-note'])),
      stripHtml(stringOf(raw['action-statement'])),
    ]
      .filter(Boolean)
      .join(' '),
    2400
  ) || title;

  const text = `${title} ${name} ${summary}`;
  const geometry = pickGeometry(raw['geo-source']);
  if (!inEmergencyScope(geometry, text)) return null;

  const severity = severityFromCap(
    stringOf(raw['cap-severity']),
    stringOf(raw['cap-urgency']),
    text
  );
  const now = new Date().toISOString();
  const issuedAt =
    parseDateLoose(
      stringOf(raw['issued-date-time']) ?? stringOf(raw['published-date-time'])
    ) ?? now;
  const updatedAt =
    parseDateLoose(stringOf(raw['updated-date-time'])) ?? issuedAt;
  const contentHash = hashText(
    normaliseText(`${title}|${summary}|${severity}|${updatedAt}`)
  );

  return {
    id: hashText(`emergency_wa|warning|${apiId}`).slice(0, 24),
    source: 'emergency_wa',
    category: inferCategory(text),
    title,
    summary,
    severity,
    geometry,
    locationLabel,
    issuedAt,
    updatedAt,
    url: 'https://www.emergency.wa.gov.au/warnings',
    contentHash,
  };
}

/**
 * Emergency WA's own public JSON API. This is the authoritative, keyless feed
 * for incidents and warnings and replaces reliance on an optional CAP URL.
 */
export async function pollEmergencyWaApi(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed('emergency_wa', EMERGENCY_WA_LABEL, STALE_AFTER_MS);
  const records: IncidentRecord[] = [];
  const errors: string[] = [];
  let responses = 0;

  try {
    const data = await fetchJson<{ incidents?: unknown[] }>(
      config.emergency.incidentsUrl,
      {
        timeoutMs: config.emergency.timeoutMs,
        headers: { accept: 'application/json' },
      }
    );
    responses += 1;
    for (const entry of data.incidents ?? []) {
      const record = asRecord(entry);
      if (!record) continue;
      const incident = apiIncident(record);
      if (incident) records.push(incident);
    }
  } catch (err) {
    errors.push(`incidents: ${errorMessage(err)}`);
  }

  try {
    const data = await fetchJson<{ warnings?: unknown[] }>(
      config.emergency.warningsUrl,
      {
        timeoutMs: config.emergency.timeoutMs,
        headers: { accept: 'application/json' },
      }
    );
    responses += 1;
    for (const entry of data.warnings ?? []) {
      const record = asRecord(entry);
      if (!record) continue;
      const warning = apiWarning(record);
      if (warning) records.push(warning);
    }
  } catch (err) {
    errors.push(`warnings: ${errorMessage(err)}`);
  }

  if (responses === 0) {
    recordFeedHealth({
      source: 'emergency_wa',
      label: EMERGENCY_WA_LABEL,
      ok: false,
      error: errors.join('; ') || 'Emergency WA API unavailable',
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: errors.join('; ') }, 'Emergency WA API poll failed');
    return;
  }

  const { inserted, updated, seenAt } = upsertIncidents(records);
  // Only reconcile when both endpoints contributed; a partial failure would
  // otherwise delete valid incidents that came from the unavailable endpoint.
  const removed = errors.length === 0 ? reconcileIncidentSource('emergency_wa', seenAt) : 0;
  recordFeedHealth({
    source: 'emergency_wa',
    label: EMERGENCY_WA_LABEL,
    ok: true,
    itemCount: records.length,
    staleAfterMs: STALE_AFTER_MS,
  });
  log?.info(
    { items: records.length, inserted, updated, removed, partialErrors: errors },
    'Emergency WA API poll ok'
  );
}

export const EMERGENCY_WA_LABEL = 'Emergency WA';

async function pollFeed(feed: FeedDefinition, log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(feed.source, feed.label, STALE_AFTER_MS);

  if (!feed.url) {
    recordFeedHealth({
      source: feed.source,
      label: feed.label,
      ok: true,
      itemCount: 0,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.info({ source: feed.source }, 'Warning feed not configured — skipping');
    return;
  }

  try {
    const xml = await fetchText(feed.url, {
      timeoutMs: config.emergency.timeoutMs,
      headers: { accept: 'application/xml,text/xml,application/rss+xml;q=0.9,*/*;q=0.8' },
    });
    const incidents = parseWarningFeed(xml, feed.source);
    const { inserted, updated, seenAt } = upsertIncidents(incidents);
    const removed = reconcileIncidentSource(feed.source, seenAt);
    recordFeedHealth({
      source: feed.source,
      label: feed.label,
      ok: true,
      itemCount: incidents.length,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.info(
      { source: feed.source, items: incidents.length, inserted, updated, removed },
      'Warning feed poll ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: feed.source,
      label: feed.label,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ source: feed.source, err: message }, 'Warning feed poll failed');
  }
}

export async function pollEmergencyFeeds(log?: FastifyBaseLogger): Promise<void> {
  const tasks: Array<Promise<void>> = [pollEmergencyWaApi(log)];

  if (config.emergency.bomFeedUrl) {
    tasks.push(
      pollFeed(
        {
          source: 'bom_warning',
          label: 'BoM WA warnings',
          url: config.emergency.bomFeedUrl,
        },
        log
      )
    );
  }

  await Promise.all(tasks);
}
