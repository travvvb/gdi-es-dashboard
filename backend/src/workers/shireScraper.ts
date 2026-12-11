/**
 * Shire of East Pilbara + Main Roads WA scraper.
 *
 * Content is hashed so `updatedAt` only moves when the extracted text really
 * changes. Selectors are configurable (SHIRE_SELECTOR / MAIN_ROADS_SELECTOR)
 * so they can be tuned without a rebuild.
 */
import { load } from 'cheerio';
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertIncidents } from '../db';
import type { IncidentRecord } from '../db';
import type { IncidentSource, OpsIncident } from '../schema';
import {
  geocodePilbara,
  geometryCentroid,
  haversineKm,
} from '../utils/geo';
import {
  inferCategory,
  parseDateLoose,
  severityFromText,
  stripHtml,
  truncateText,
} from '../utils/classify';
import { hashText, normaliseText } from '../utils/hash';
import { errorMessage, fetchText } from '../utils/http';

const STALE_AFTER_MS = Math.max(300_000, config.shire.pollSec * 1_800);

const DEFAULT_SELECTORS = [
  'article',
  'main article',
  'main li',
  '.notice',
  '.notices li',
  '.alert',
  '.alerts li',
  '.news-item',
  '.media',
  '.card',
  '#content article',
  '#content li',
];

interface ScrapedCandidate {
  title: string;
  summary: string;
  text: string;
  url?: string;
  dateText?: string;
}

function isNoise(text: string): boolean {
  const t = text.toLowerCase();
  if (text.length < 30) return true;
  return [
    'skip to main',
    'skip to content',
    'sign in',
    'log in',
    'privacy policy',
    'terms of use',
    'copyright',
    'subscribe to our newsletter',
    'download our app',
    'back to top',
  ].some((needle) => t.includes(needle));
}

function isRelevant(text: string, source: IncidentSource): boolean {
  const t = text.toLowerCase();
  if (source === 'main_roads_wa') {
    return /closed|closure|flood|hazard|crash|incident|road ?works?|detour|restriction|great northern|marble bar|newman|pilbara|port hedland|speed limit/.test(
      t
    );
  }
  return /road|closure|notice|works|water|fire|burn|community|ranger|waste|service|meeting|outage|power|health|safety|routing|detour|flood|cyclone|weather/.test(
    t
  );
}

function extractCandidates(
  html: string,
  baseUrl: string,
  selectorConfig: string
): ScrapedCandidate[] {
  const $ = load(html);
  const selectors = selectorConfig
    ? selectorConfig.split(',').map((s) => s.trim()).filter(Boolean)
    : DEFAULT_SELECTORS;

  let nodes = $(selectors.join(',')).toArray();
  if (nodes.length === 0) {
    nodes = $('a[href]')
      .toArray()
      .filter((el) => $(el).text().replace(/\s+/g, ' ').trim().length > 45);
  }

  const results: ScrapedCandidate[] = [];
  const seen = new Set<string>();

  for (const node of nodes) {
    if (results.length >= 40) break;
    const $node = $(node);

    const heading = $node.find('h1, h2, h3, h4, h5').first().text().trim();
    const anchor = $node.is('a') ? $node : $node.find('a[href]').first();
    const anchorText = anchor.text().trim();
    const blockText = $node.text().replace(/\s+/g, ' ').trim();
    if (!blockText) continue;

    const title = truncateText(heading || anchorText || blockText.slice(0, 140), 180);
    if (title.length < 12) continue;

    const paragraph = $node.find('p').first().text().replace(/\s+/g, ' ').trim();
    const summary = truncateText(
      stripHtml(paragraph || blockText.replace(title, '').trim() || blockText),
      1200
    );
    if (isNoise(`${title} ${summary}`)) continue;

    const hrefRaw = anchor.attr('href') ?? '';
    let url: string | undefined;
    if (hrefRaw) {
      try {
        url = new URL(hrefRaw, baseUrl).toString();
      } catch {
        url = undefined;
      }
    }

    const key = normaliseText(`${title}|${summary}`);
    if (seen.has(key)) continue;
    seen.add(key);

    const timeAttr =
      $node.find('time').first().attr('datetime') ??
      $node.find('time').first().text().trim();
    const dateText = timeAttr || undefined;

    results.push({
      title,
      summary,
      text: `${title} ${summary}`,
      ...(url ? { url } : {}),
      ...(dateText ? { dateText } : {}),
    });
  }

  return results;
}

function candidateToIncident(
  candidate: ScrapedCandidate,
  source: IncidentSource
): IncidentRecord | null {
  if (!isRelevant(candidate.text, source)) return null;

  const geocoded = geocodePilbara(candidate.text);
  const category = inferCategory(candidate.text, source);
  const base = source === 'main_roads_wa' ? 'advisory' : 'info';
  const severity = severityFromText(candidate.text, base);
  const issuedAt =
    parseDateLoose(candidate.dateText) ??
    new Date().toISOString();

  let geometry: OpsIncident['geometry'] = null;
  if (geocoded) {
    geometry = { type: 'Point', coordinates: [geocoded.lon, geocoded.lat] };
  }
  const centroid = geometryCentroid(geometry);
  if (centroid) {
    const distance = haversineKm(config.ykdd, centroid);
    // Keep regional notices; drop anything clearly outside the Pilbara scope.
    if (distance > 600 && !geocoded) return null;
  }

  const locationLabel = geocoded?.label ?? 'East Pilbara, WA';
  const id = hashText(
    `${source}|${candidate.url ?? normaliseText(candidate.title)}`
  ).slice(0, 24);
  const contentHash = hashText(
    normaliseText(
      `${candidate.title}|${candidate.summary}|${severity}|${category}|${locationLabel}`
    )
  );
  const now = new Date().toISOString();

  return {
    id,
    source,
    category,
    title: candidate.title,
    summary: candidate.summary || candidate.title,
    severity,
    geometry,
    locationLabel,
    issuedAt,
    updatedAt: now,
    ...(candidate.url ? { url: candidate.url } : {}),
    contentHash,
  };
}

interface ScrapeTarget {
  source: IncidentSource;
  label: string;
  url: string;
  selector: string;
}

async function scrapeTarget(
  target: ScrapeTarget,
  log?: FastifyBaseLogger
): Promise<void> {
  ensureFeed(target.source, target.label, STALE_AFTER_MS);
  if (!target.url) {
    recordFeedHealth({
      source: target.source,
      label: target.label,
      ok: true,
      itemCount: 0,
      staleAfterMs: STALE_AFTER_MS,
    });
    return;
  }

  try {
    const html = await fetchText(target.url, {
      timeoutMs: config.shire.timeoutMs,
      headers: { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    });
    const candidates = extractCandidates(html, target.url, target.selector);
    const incidents: IncidentRecord[] = [];
    for (const candidate of candidates.slice(0, 25)) {
      const incident = candidateToIncident(candidate, target.source);
      if (incident) incidents.push(incident);
    }
    const { inserted, updated } = upsertIncidents(incidents);
    recordFeedHealth({
      source: target.source,
      label: target.label,
      ok: true,
      itemCount: incidents.length,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.info(
      {
        source: target.source,
        candidates: candidates.length,
        items: incidents.length,
        inserted,
        updated,
      },
      'Scrape ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: target.source,
      label: target.label,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ source: target.source, err: message }, 'Scrape failed');
  }
}

export async function pollShireAndRoads(log?: FastifyBaseLogger): Promise<void> {
  const targets: ScrapeTarget[] = [
    {
      source: 'shire_east_pilbara',
      label: 'Shire of East Pilbara',
      url: config.shire.shireUrl,
      selector: config.shire.shireSelector,
    },
    {
      source: 'main_roads_wa',
      label: 'Main Roads WA',
      url: config.shire.mainRoadsUrl,
      selector: config.shire.mainRoadsSelector,
    },
  ];
  await Promise.all(targets.map((target) => scrapeTarget(target, log)));
}
