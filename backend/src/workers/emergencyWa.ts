/**
 * Emergency WA (CAP/RSS) + BoM WA warnings worker.
 *
 * Parses CAP <polygon>/<circle> into GeoJSON, maps CAP severity/urgency to the
 * dashboard's four-level model, and keeps anything within 300 km of YKDD or
 * explicitly mentioning the East Pilbara.
 */
import { XMLParser } from 'fast-xml-parser';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertIncidents } from '../db';
import type { IncidentRecord } from '../db';
import type { IncidentSource, OpsIncident, Severity } from '../schema';
import {
  capCircleToGeoJson,
  capPolygonToGeoJson,
  distanceToGeometryKm,
  geocodePilbara,
  mentionsPilbara,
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
import { errorMessage, fetchText } from '../utils/http';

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

  const distance = geometry ? distanceToGeometryKm(geometry, config.ykdd) : null;
  const withinScope = distance !== null && distance <= config.emergency.maxDistanceKm;
  if (!withinScope && !mentionsPilbara(text)) return null;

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
    const { inserted, updated } = upsertIncidents(incidents);
    recordFeedHealth({
      source: feed.source,
      label: feed.label,
      ok: true,
      itemCount: incidents.length,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.info(
      { source: feed.source, items: incidents.length, inserted, updated },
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
  const feeds: FeedDefinition[] = [
    {
      source: 'emergency_wa',
      label: 'Emergency WA',
      url: config.emergency.feedUrl,
    },
    {
      source: 'bom_warning',
      label: 'BoM WA warnings',
      url: config.emergency.bomFeedUrl,
    },
  ];

  await Promise.all(feeds.map((feed) => pollFeed(feed, log)));
}
