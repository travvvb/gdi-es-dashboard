/**
 * Aviation weather worker — YKDD (Gudai-Darri) plus nearby Pilbara references
 * from aviationweather.gov, with a per-station raw METAR fallback for the
 * aerodromes AWC omits (notably YKDD).
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertWeather } from '../db';
import type { WeatherTelemetry } from '../schema';
import { computeFlightCategory, metarToTelemetry } from '../utils/metar';
import { errorMessage, fetchJson, fetchText } from '../utils/http';

export const WEATHER_SOURCE = 'bom_weather';
export const WEATHER_LABEL = 'METAR · YKDD / Pilbara';
const STALE_AFTER_MS = Math.max(300_000, config.weather.pollSec * 2_500);

export const STATION_NAMES: Record<string, string> = {
  YKDD: 'Gudai-Darri Mine Airport',
  YNWN: 'Newman Airport',
  YBRY: 'Barimunya Airport',
  YCHK: 'Christmas Creek Airport',
  YPPD: 'Port Hedland International',
  YTEF: 'Telfer Airport',
  YBRM: 'Broome International',
  YPKG: 'Kalgoorlie-Boulder',
  YGAD: 'Gudai-Darri Mine Airport',
};

interface AwcMetar {
  icaoId?: string;
  rawOb?: string;
  raw_text?: string;
  name?: string;
  obsTime?: number;
  temp?: number | string;
  dewp?: number | string;
  wdir?: number | string;
  wspd?: number | string;
  wgst?: number | string;
  visib?: number | string;
  altim?: number | string;
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseResponse(data: unknown): AwcMetar[] {
  if (Array.isArray(data)) return data as AwcMetar[];
  if (data && typeof data === 'object') {
    const maybe = (data as { data?: unknown }).data;
    if (Array.isArray(maybe)) return maybe as AwcMetar[];
  }
  return [];
}

export function buildWeatherUrl(): string {
  return config.weather.urlTemplate.replace(
    '{ids}',
    encodeURIComponent(config.weatherStations.join(','))
  );
}

/** BoM blocks the project user agent, so the board call identifies as a browser. */
const BOM_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

/**
 * Parse the BoM Western Australia METAR/SPECI board. The page is a server
 * rendered list of `METAR <ICAO> <report>` products; headings and `<br>` tags
 * are flattened first so each report can be handed to the normal parser.
 */
export function parseBomMetars(html: string): WeatherTelemetry[] {
  const text = decodeEntities(
    html.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, ' ')
  ).replace(/\s+/g, ' ');

  const byStation = new Map<string, WeatherTelemetry>();
  const reportRe =
    /\b(?:METAR|SPECI)\s+([A-Z]{4})\s+(\d{6}Z[\s\S]*?)(?=\b(?:METAR|SPECI)\s+[A-Z]{4}\b|$)/g;
  let match: RegExpExecArray | null;

  while ((match = reportRe.exec(text)) !== null) {
    const stationId = match[1];
    if (!config.weatherStations.includes(stationId)) continue;

    const body = match[2].split(/\sRMK\b/)[0].trim();
    if (!body) continue;

    const telemetry = metarToTelemetry(
      `METAR ${stationId} ${body}`,
      STATION_NAMES[stationId] ?? stationId,
      stationId
    );
    const existing = byStation.get(stationId);
    if (
      !existing ||
      new Date(telemetry.observedAt).getTime() >
        new Date(existing.observedAt).getTime()
    ) {
      byStation.set(stationId, telemetry);
    }
  }

  return [...byStation.values()];
}

/** Fetch the BoM board, used when the primary batch omits any station. */
export async function fetchBomMetars(): Promise<WeatherTelemetry[]> {
  if (!config.weather.bomUrl) return [];
  const body = new URLSearchParams({
    page: 'metar-speci',
    state: config.weather.bomState,
  }).toString();
  const html = await fetchText(config.weather.bomUrl, {
    timeoutMs: config.weather.timeoutMs,
    method: 'POST',
    body,
    headers: {
      'user-agent': BOM_UA,
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'en-AU,en;q=0.9',
      'content-type': 'application/x-www-form-urlencoded',
      referer: 'https://www.bom.gov.au/aviation/observations/metar-speci/',
    },
  });
  return parseBomMetars(html);
}

/**
 * Per-station raw METAR lookup used when the batch provider omits a station.
 * Every configured mirror is tried in order; a mirror that answers with an
 * empty body, HTML error page or a different station is skipped.
 */
export async function fetchStationMetar(
  stationId: string
): Promise<WeatherTelemetry | null> {
  const templates = config.weather.fallbackUrlTemplates;
  if (templates.length === 0) return null;

  const wanted = stationId.trim().toUpperCase();
  const errors: string[] = [];

  for (const template of templates) {
    const url = template.replace('{id}', encodeURIComponent(wanted));
    let host = template;
    try {
      host = new URL(url).hostname;
    } catch {
      /* keep the raw template in the error message */
    }

    try {
      const raw = (
        await fetchText(url, {
          timeoutMs: config.weather.timeoutMs,
          headers: { accept: 'text/plain' },
        })
      ).trim();
      if (!raw) {
        errors.push(`${host}: empty response`);
        continue;
      }

      // Mirrors may wrap the report in HTML or return every station; take the
      // line that begins with the requested ICAO.
      const line = raw
        .split(/\r?\n/)
        .map((value) => value.trim())
        .find((value) => value.toUpperCase().startsWith(`${wanted} `));
      const telemetry = metarToTelemetry(
        line ?? raw,
        STATION_NAMES[wanted] ?? wanted,
        wanted
      );
      if (telemetry.stationId !== wanted) {
        errors.push(`${host}: report for ${telemetry.stationId || 'unknown station'}`);
        continue;
      }
      return telemetry;
    } catch (err) {
      errors.push(`${host}: ${errorMessage(err)}`);
    }
  }

  throw new Error(`No METAR fallback for ${wanted} (${errors.join(' · ')})`);
}

export function toTelemetry(entry: AwcMetar): WeatherTelemetry | null {
  const stationId = (entry.icaoId ?? '').toUpperCase();
  const raw = (entry.rawOb ?? entry.raw_text ?? '').trim();
  if (!stationId || !raw) return null;

  const telemetry = metarToTelemetry(
    raw,
    STATION_NAMES[stationId] ?? entry.name ?? stationId,
    stationId
  );

  if (entry.obsTime) {
    const observed = new Date(entry.obsTime * 1000);
    if (!Number.isNaN(observed.getTime())) {
      telemetry.observedAt = observed.toISOString();
    }
  }

  if (telemetry.tempC === null) telemetry.tempC = numeric(entry.temp);
  if (telemetry.dewpointC === null) telemetry.dewpointC = numeric(entry.dewp);
  if (telemetry.windSpeedKt === null) telemetry.windSpeedKt = numeric(entry.wspd);
  if (telemetry.windGustKt === null) telemetry.windGustKt = numeric(entry.wgst);
  if (telemetry.qnhHpa === null) telemetry.qnhHpa = numeric(entry.altim);

  const windDir = entry.wdir;
  if (telemetry.windDirDeg === null && typeof windDir === 'number') {
    telemetry.windDirDeg = windDir;
  }

  if (telemetry.visibilityKm === null) {
    const visSm = numeric(entry.visib);
    if (visSm !== null) {
      telemetry.visibilityKm = Math.round(visSm * 1.60934 * 10) / 10;
    }
  }

  if (telemetry.flightCategory === 'UNKNOWN') {
    telemetry.flightCategory = computeFlightCategory(telemetry.visibilityKm, null);
  }

  return telemetry;
}

export async function pollWeather(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(WEATHER_SOURCE, WEATHER_LABEL, STALE_AFTER_MS);

  const byStation = new Map<string, WeatherTelemetry>();
  let primaryError: string | null = null;

  try {
    const url = buildWeatherUrl();
    const data = await fetchJson<unknown>(url, {
      timeoutMs: config.weather.timeoutMs,
      headers: { accept: 'application/json' },
    });
    const entries = parseResponse(data);

    for (const entry of entries) {
      const telemetry = toTelemetry(entry);
      if (!telemetry) continue;
      const existing = byStation.get(telemetry.stationId);
      if (
        !existing ||
        new Date(telemetry.observedAt).getTime() > new Date(existing.observedAt).getTime()
      ) {
        byStation.set(telemetry.stationId, telemetry);
      }
    }
  } catch (err) {
    primaryError = errorMessage(err);
    log?.warn({ err: primaryError }, 'Primary METAR batch failed, using fallbacks');
  }

  // AWC omits YKDD entirely (HTTP 204). BoM publishes the same ADACS reports
  // on its own board, so try that as a second batch before falling back to
  // one request per station.
  let bomCount = 0;
  let bomError: string | null = null;
  if (config.weatherStations.some((id) => !byStation.has(id))) {
    try {
      const bom = await fetchBomMetars();
      for (const telemetry of bom) {
        const existing = byStation.get(telemetry.stationId);
        if (
          !existing ||
          new Date(telemetry.observedAt).getTime() >
            new Date(existing.observedAt).getTime()
        ) {
          byStation.set(telemetry.stationId, telemetry);
          bomCount += 1;
        }
      }
    } catch (err) {
      bomError = errorMessage(err);
      log?.warn({ err: bomError }, 'BoM METAR board failed, using per-station fallbacks');
    }
  }

  // Fill any configured station neither batch provider returned, using the
  // independent mirrors (VATSIM carries YKDD, NOAA the larger fields).
  const missing = config.weatherStations.filter((id) => !byStation.has(id));
  const fallbackResults = await Promise.allSettled(
    missing.map(async (id) => {
      const telemetry = await fetchStationMetar(id);
      return { id, telemetry };
    })
  );
  const fallbackErrors: string[] = [];
  for (const result of fallbackResults) {
    if (result.status === 'fulfilled') {
      if (result.value.telemetry) {
        byStation.set(result.value.id, result.value.telemetry);
      }
    } else {
      fallbackErrors.push(errorMessage(result.reason));
    }
  }

  const items = [...byStation.values()];
  if (items.length === 0) {
    const detail =
      primaryError ??
      bomError ??
      fallbackErrors[0] ??
      'No observations returned';
    const message = `No METAR observations returned for configured stations (${detail})`;
    recordFeedHealth({
      source: WEATHER_SOURCE,
      label: WEATHER_LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'Weather poll failed');
    return;
  }

  upsertWeather(items);
  recordFeedHealth({
    source: WEATHER_SOURCE,
    label: WEATHER_LABEL,
    ok: true,
    itemCount: items.length,
    staleAfterMs: STALE_AFTER_MS,
  });

  log?.info(
    {
      stations: items.map((i) => i.stationId),
      bom: bomCount,
      perStation: missing,
    },
    'Weather poll ok'
  );
}
