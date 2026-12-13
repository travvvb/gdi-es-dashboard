/**
 * Current fire danger rating worker.
 *
 * Emergency WA publishes the official WA fire weather area ratings through the
 * same public API as its incident feed:
 *
 *   https://api.emergency.wa.gov.au/v1/fire-danger-ratings
 *
 * Each area carries four daily forecasts (day 0 = today). YKDD sits in the
 * Central Pilbara forecast area (WA_FW047); the code and label are configurable
 * so a boundary change is an environment edit, not a code change.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertFireDanger } from '../db';
import type { FireDangerRating } from '../schema';
import { errorMessage, fetchJson } from '../utils/http';

export const FIRE_DANGER_SOURCE = 'emergency_wa_fire_danger';
export const FIRE_DANGER_LABEL = `Fire danger · ${config.fireDanger.areaName}`;
const STALE_AFTER_MS = Math.max(3_600_000, config.fireDanger.pollSec * 3_000);
/** Western Australia is UTC+8 all year (no daylight saving). */
const AWST_OFFSET_MS = 8 * 3_600_000;

interface RawForecastDay {
  behaviourIndex?: number | string;
  fireDanger?: string;
}

interface RawFireDangerArea {
  area?: string;
  description?: string;
  issueDateTime?: string;
  forecasts?: Record<string, RawForecastDay>;
}

interface RawFireDangerResponse {
  fireDangerRatings?: RawFireDangerArea[];
}

function parseBehaviourIndex(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** AWST calendar date (YYYY-MM-DD) the day-`offset` rating applies to. */
function forecastDate(issuedAt: string, offsetDays = 0): string {
  const issued = new Date(issuedAt);
  const base = Number.isNaN(issued.getTime()) ? Date.now() : issued.getTime();
  return new Date(base + AWST_OFFSET_MS + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

interface ParsedDay {
  rating: string;
  behaviourIndex: number | null;
}

function parseDay(day: RawForecastDay | undefined): ParsedDay | null {
  const rating = (day?.fireDanger ?? '').trim();
  if (!rating) return null;
  return { rating, behaviourIndex: parseBehaviourIndex(day?.behaviourIndex) };
}

/**
 * Pick today's rating for the configured area. Falls back to a description
 * match so a re-coded area does not take the HUD dark.
 */
export function parseFireDanger(data: unknown): FireDangerRating | null {
  const response = data as RawFireDangerResponse | null;
  const areas = response?.fireDangerRatings;
  if (!Array.isArray(areas) || areas.length === 0) return null;

  const wanted = config.fireDanger.area.trim().toUpperCase();
  const wantedName = config.fireDanger.areaName.trim().toLowerCase();

  const area =
    areas.find((entry) => (entry.area ?? '').toUpperCase() === wanted) ??
    areas.find((entry) => (entry.description ?? '').trim().toLowerCase() === wantedName);

  if (!area) return null;

  const day0 = parseDay(area.forecasts?.['0']);
  if (!day0) return null;
  const day1 = parseDay(area.forecasts?.['1']);

  const issuedAt = area.issueDateTime
    ? new Date(area.issueDateTime).toISOString()
    : new Date().toISOString();

  return {
    area: area.area ?? wanted,
    areaName: area.description ?? config.fireDanger.areaName,
    rating: day0.rating,
    behaviourIndex: day0.behaviourIndex,
    issuedAt,
    forecastFor: forecastDate(issuedAt),
    tomorrow: day1
      ? {
          rating: day1.rating,
          behaviourIndex: day1.behaviourIndex,
          forecastFor: forecastDate(issuedAt, 1),
        }
      : null,
    source: 'Emergency WA',
  };
}

export async function pollFireDanger(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(FIRE_DANGER_SOURCE, FIRE_DANGER_LABEL, STALE_AFTER_MS);

  try {
    const data = await fetchJson<RawFireDangerResponse>(config.fireDanger.url, {
      timeoutMs: config.fireDanger.timeoutMs,
      headers: { accept: 'application/json' },
    });
    const rating = parseFireDanger(data);
    if (!rating) {
      throw new Error(
        `No day-0 rating for ${config.fireDanger.area} (${config.fireDanger.areaName})`
      );
    }

    upsertFireDanger(rating);
    recordFeedHealth({
      source: FIRE_DANGER_SOURCE,
      label: FIRE_DANGER_LABEL,
      ok: true,
      itemCount: 1,
      staleAfterMs: STALE_AFTER_MS,
    });

    log?.info(
      {
        area: rating.area,
        rating: rating.rating,
        behaviourIndex: rating.behaviourIndex,
        forecastFor: rating.forecastFor,
        tomorrow: rating.tomorrow,
      },
      'Fire danger poll ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: FIRE_DANGER_SOURCE,
      label: FIRE_DANGER_LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'Fire danger poll failed');
  }
}
