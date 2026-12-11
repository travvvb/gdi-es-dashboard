/**
 * Aviation weather worker — YNWN (Newman) plus optional Pilbara references
 * (YPPD Port Hedland, YTEF Telfer) from aviationweather.gov.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertWeather } from '../db';
import type { WeatherTelemetry } from '../schema';
import { computeFlightCategory, metarToTelemetry } from '../utils/metar';
import { errorMessage, fetchJson } from '../utils/http';

export const WEATHER_SOURCE = 'bom_weather';
export const WEATHER_LABEL = 'METAR · YNWN / Pilbara';
const STALE_AFTER_MS = Math.max(300_000, config.weather.pollSec * 2_500);

export const STATION_NAMES: Record<string, string> = {
  YNWN: 'Newman Airport',
  YPPD: 'Port Hedland International',
  YTEF: 'Telfer Airport',
  YBRM: 'Broome International',
  YPKG: 'Kalgoorlie-Boulder',
  YGAD: 'Gudai-Darri (YKDD)',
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

  try {
    const url = buildWeatherUrl();
    const data = await fetchJson<unknown>(url, {
      timeoutMs: config.weather.timeoutMs,
      headers: { accept: 'application/json' },
    });
    const entries = parseResponse(data);
    const byStation = new Map<string, WeatherTelemetry>();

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

    const items = [...byStation.values()];
    if (items.length === 0) {
      throw new Error('No METAR observations returned for configured stations');
    }

    upsertWeather(items);
    recordFeedHealth({
      source: WEATHER_SOURCE,
      label: WEATHER_LABEL,
      ok: true,
      itemCount: items.length,
      staleAfterMs: STALE_AFTER_MS,
    });

    const missing = config.weatherStations.filter((id) => !byStation.has(id));
    log?.info(
      { stations: items.map((i) => i.stationId), missing },
      'Weather poll ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: WEATHER_SOURCE,
      label: WEATHER_LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'Weather poll failed');
  }
}
