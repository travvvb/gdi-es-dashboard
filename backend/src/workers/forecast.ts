/**
 * YKDD daily forecast worker.
 *
 * Open-Meteo exposes a keyless forecast API with WMO weather codes and daily
 * aggregates. We request the aerodrome coordinates directly (not a regional
 * centre) so the temperature range and rain chance match the mine site. The
 * BoM public API is not used because it rejects server-side clients.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertForecast } from '../db';
import type {
  WeatherCurrent,
  WeatherForecast,
  WeatherForecastDay,
} from '../schema';
import { errorMessage, fetchJson } from '../utils/http';

export const FORECAST_SOURCE = 'weather_forecast';
export const FORECAST_LABEL = 'Forecast · YKDD 4-day';
const STALE_AFTER_MS = Math.max(3_600_000, config.forecast.pollSec * 3_000);

interface OpenMeteoDaily {
  time?: string[];
  weather_code?: Array<number | null>;
  temperature_2m_min?: Array<number | null>;
  temperature_2m_max?: Array<number | null>;
  precipitation_probability_max?: Array<number | null>;
  precipitation_sum?: Array<number | null>;
  wind_speed_10m_max?: Array<number | null>;
  wind_direction_10m_dominant?: Array<number | null>;
}

interface OpenMeteoCurrent {
  time?: string;
  temperature_2m?: number;
  relative_humidity_2m?: number;
  apparent_temperature?: number;
  precipitation?: number;
  weather_code?: number;
  wind_speed_10m?: number;
  wind_direction_10m?: number;
  wind_gusts_10m?: number;
  is_day?: number;
}

interface OpenMeteoResponse {
  current?: OpenMeteoCurrent;
  daily?: OpenMeteoDaily;
}

function numeric(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

/**
 * Open-Meteo returns local wall-clock time (no offset) when a timezone is
 * supplied. AWST is fixed at UTC+8 with no daylight saving, so append the
 * offset before converting to the UTC ISO timestamp used everywhere else.
 */
export function awstToIso(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return null;
  const parsed = new Date(`${match[1]}T${match[2]}:${match[3] ?? '00'}+08:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** Human label for a WMO weather interpretation code. */
export function wmoSummary(code: number | null): string {
  if (code === null) return 'Unknown';
  if (code === 0) return 'Clear';
  if (code === 1) return 'Mainly clear';
  if (code === 2) return 'Partly cloudy';
  if (code === 3) return 'Overcast';
  if (code === 45 || code === 48) return 'Fog';
  if (code >= 51 && code <= 57) return 'Drizzle';
  if (code >= 61 && code <= 67) return 'Rain';
  if (code >= 71 && code <= 77) return 'Snow';
  if (code >= 80 && code <= 82) return 'Rain showers';
  if (code === 85 || code === 86) return 'Snow showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Unknown';
}

export function buildForecastUrl(): string {
  return config.forecast.urlTemplate
    .replace('{lat}', String(config.ykdd.lat))
    .replace('{lon}', String(config.ykdd.lon))
    .replace('{days}', String(config.forecast.days));
}

/** Map the Open-Meteo current block onto the shared forecast contract. */
function parseCurrent(current: OpenMeteoCurrent | undefined): WeatherCurrent | null {
  if (!current) return null;
  const observedAt = awstToIso(current.time);
  if (!observedAt) return null;
  const code = numeric(current.weather_code);
  return {
    observedAt,
    tempC: numeric(current.temperature_2m),
    apparentTempC: numeric(current.apparent_temperature),
    humidityPct: numeric(current.relative_humidity_2m),
    windDirDeg: numeric(current.wind_direction_10m),
    windSpeedKt: numeric(current.wind_speed_10m),
    windGustKt: numeric(current.wind_gusts_10m),
    precipitationMm: numeric(current.precipitation),
    code,
    summary: wmoSummary(code),
  };
}

/** Map the Open-Meteo daily block onto the shared forecast contract. */
export function parseForecast(data: unknown): WeatherForecast | null {
  const response = data as OpenMeteoResponse | null;
  const daily = response?.daily;
  const dates = daily?.time;
  if (!daily || !Array.isArray(dates) || dates.length === 0) return null;

  const days: WeatherForecastDay[] = [];
  for (let index = 0; index < dates.length; index += 1) {
    const date = dates[index];
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const code = numeric(daily.weather_code?.[index]);
    days.push({
      date,
      code,
      summary: wmoSummary(code),
      minTempC: numeric(daily.temperature_2m_min?.[index]),
      maxTempC: numeric(daily.temperature_2m_max?.[index]),
      rainChancePct: numeric(daily.precipitation_probability_max?.[index]),
      rainMm: numeric(daily.precipitation_sum?.[index]),
      windDirDeg: numeric(daily.wind_direction_10m_dominant?.[index]),
      windSpeedKt: numeric(daily.wind_speed_10m_max?.[index]),
    });
  }

  if (days.length === 0) return null;

  return {
    location: `${config.ykdd.icao} · ${config.ykdd.name}`,
    issuedAt: new Date().toISOString(),
    source: 'Open-Meteo',
    current: parseCurrent(response?.current),
    days: days.slice(0, Math.max(1, config.forecast.days)),
  };
}

export async function pollForecast(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(FORECAST_SOURCE, FORECAST_LABEL, STALE_AFTER_MS);

  try {
    const data = await fetchJson<OpenMeteoResponse>(buildForecastUrl(), {
      timeoutMs: config.forecast.timeoutMs,
      headers: { accept: 'application/json' },
    });
    const forecast = parseForecast(data);
    if (!forecast) {
      throw new Error('No daily forecast returned for YKDD');
    }

    upsertForecast(forecast);
    recordFeedHealth({
      source: FORECAST_SOURCE,
      label: FORECAST_LABEL,
      ok: true,
      itemCount: forecast.days.length,
      staleAfterMs: STALE_AFTER_MS,
    });

    log?.info(
      {
        days: forecast.days.length,
        first: forecast.days[0]?.date,
        maxC: forecast.days[0]?.maxTempC,
        minC: forecast.days[0]?.minTempC,
        now: forecast.current?.summary,
        nowC: forecast.current?.tempC,
      },
      'Forecast poll ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: FORECAST_SOURCE,
      label: FORECAST_LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'Forecast poll failed');
  }
}
