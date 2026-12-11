/**
 * YKDD scheduled movements worker.
 *
 * Gudai-Darri is a private FIFO aerodrome, so there is no public AODB or
 * developer API for its timetable. The only keyless source that publishes
 * upcoming arrivals/departures is the public FlightAware airport board:
 *
 *   https://www.flightaware.com/live/airport/YKDD
 *
 * We parse the four `airportBoard` tables (arrivals, departures, enroute,
 * scheduled) and persist the movements. This is a best-effort scrape: markup
 * changes or a login wall surface as a feed error and the last good rows are
 * retained until the prune window expires.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import { ensureFeed, recordFeedHealth, upsertMovements } from '../db';
import type {
  AirportMovement,
  MovementDirection,
  MovementStatus,
} from '../schema';
import { errorMessage, fetchText } from '../utils/http';

export const SCHEDULE_SOURCE = 'flightaware_schedule';
export const SCHEDULE_LABEL = 'FlightAware · YKDD movements';

const STALE_AFTER_MS = Math.max(900_000, config.schedule.pollSec * 3_000);
/** Western Australia is UTC+8 all year (no daylight saving). */
const AWST_OFFSET_MS = 8 * 3_600_000;

/**
 * FlightAware blocks non-browser clients, so the worker identifies itself as
 * a normal desktop browser. The rest of the app uses the project user agent.
 */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface BoardRow {
  board: string;
  ident: string;
  direction: MovementDirection;
  date: string;
  depZ: string;
  from: string;
  to: string;
  aircraftType?: string;
  counterpartIcao?: string;
  counterpartLabel: string;
  cells: string[];
}

const BOARD_RANK: Record<string, number> = {
  enroute: 4,
  departures: 3,
  arrivals: 2,
  scheduled: 1,
};

export function buildScheduleUrl(icao = config.schedule.airport): string {
  return config.schedule.urlTemplate.replace(
    '{icao}',
    encodeURIComponent(icao.trim().toUpperCase())
  );
}

function stripHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseClock(cell: string): { h: number; m: number } | null {
  const match = cell.match(/(\d{1,2}):(\d{2})/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 23 || m > 59) return null;
  return { h, m };
}

function utcMillis(ymd: string, h: number, m: number): number {
  return Date.UTC(
    Number(ymd.slice(0, 4)),
    Number(ymd.slice(4, 6)) - 1,
    Number(ymd.slice(6, 8)),
    h,
    m
  );
}

function cleanAirportLabel(raw: string): string {
  return raw.replace(/\s*\(\s*([A-Z0-9]{3,4})\s*\)\s*$/, ' ($1)');
}

function deriveStatus(
  board: string,
  direction: MovementDirection,
  scheduledMs: number,
  nowMs: number
): MovementStatus {
  if (board === 'enroute') return 'enroute';
  if (scheduledMs > nowMs + 5 * 60_000) return 'scheduled';
  if (scheduledMs > nowMs - 30 * 60_000) {
    return direction === 'arrival' ? 'enroute' : 'departed';
  }
  return direction === 'arrival' ? 'arrived' : 'departed';
}

/** Parse the FlightAware airport board HTML into normalised movements. */
export function parseAirportBoard(html: string, now = new Date()): AirportMovement[] {
  const icao = config.schedule.airport.trim().toUpperCase();
  const nowMs = now.getTime();
  const rows: BoardRow[] = [];

  const tableRe = /<table\b([^>]*)>([\s\S]*?)<\/table>/gi;
  let tableMatch: RegExpExecArray | null;
  while ((tableMatch = tableRe.exec(html)) !== null) {
    const attrs = tableMatch[1];
    const board = (attrs.match(/data-type="([^"]+)"/i) ?? [])[1];
    if (!board) continue;

    const rowRe = /<tr\b[^>]*id="(Row_[^"]+)"[^>]*>([\s\S]*?)<\/tr>/gi;
    let rowMatch: RegExpExecArray | null;
    while ((rowMatch = rowRe.exec(tableMatch[2])) !== null) {
      const rowHtml = rowMatch[2];
      const link = rowHtml.match(
        /\/live\/flight\/([A-Z0-9]+)\/history\/(\d{8})\/(\d{4})Z\/([A-Z]{4})\/([A-Z]{4})/
      );
      if (!link) continue;

      const [, ident, date, depZ, from, to] = link;
      const direction: MovementDirection | null =
        to === icao ? 'arrival' : from === icao ? 'departure' : null;
      if (!direction) continue;

      const cells = [...rowHtml.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((cell) =>
        stripHtml(cell[1])
      );

      rows.push({
        board: board.toLowerCase(),
        ident,
        direction,
        date,
        depZ,
        from,
        to,
        aircraftType: rowHtml.match(/\/live\/aircrafttype\/([A-Z0-9-]+)/)?.[1],
        counterpartIcao: rowHtml.match(/\/live\/airport\/([A-Z0-9]{3,4})/)?.[1],
        counterpartLabel: cleanAirportLabel(cells[2] ?? ''),
        cells,
      });
    }
  }

  if (rows.length === 0) {
    if (/Just a moment|Attention Required|login\.flightaware\.com/i.test(html)) {
      throw new Error('FlightAware returned a bot check or login wall');
    }
    throw new Error('No airport board rows found — FlightAware layout may have changed');
  }

  const byId = new Map<string, { board: string; movement: AirportMovement }>();

  for (const row of rows) {
    const depH = Number(row.depZ.slice(0, 2));
    const depM = Number(row.depZ.slice(2, 4));
    const depMs = utcMillis(row.date, depH, depM);

    let scheduledMs: number | null = null;
    if (row.direction === 'departure') {
      scheduledMs = depMs;
    } else {
      const arrive = parseClock(row.cells[5] ?? '');
      if (arrive) {
        const depLocal = new Date(depMs + AWST_OFFSET_MS);
        scheduledMs =
          Date.UTC(
            depLocal.getUTCFullYear(),
            depLocal.getUTCMonth(),
            depLocal.getUTCDate(),
            arrive.h,
            arrive.m
          ) - AWST_OFFSET_MS;
        if (scheduledMs <= depMs) scheduledMs += 86_400_000;
      }
    }
    if (scheduledMs === null || Number.isNaN(scheduledMs)) continue;

    const id = `${row.ident}-${row.direction}-${row.date}`;
    const candidate: AirportMovement = {
      id,
      ident: row.ident,
      direction: row.direction,
      ...(row.aircraftType ? { aircraftType: row.aircraftType } : {}),
      ...(row.counterpartIcao ? { counterpartIcao: row.counterpartIcao } : {}),
      counterpartLabel: row.counterpartLabel || row.counterpartIcao || '—',
      scheduledAt: new Date(scheduledMs).toISOString(),
      status: deriveStatus(row.board, row.direction, scheduledMs, nowMs),
      url: `https://www.flightaware.com/live/flight/${row.ident}/history/${row.date}/${row.depZ}Z/${row.from}/${row.to}`,
      updatedAt: now.toISOString(),
    };

    const existing = byId.get(id);
    if (!existing || (BOARD_RANK[row.board] ?? 0) >= (BOARD_RANK[existing.board] ?? 0)) {
      byId.set(id, { board: row.board, movement: candidate });
    }
  }

  return [...byId.values()].map((entry) => entry.movement);
}

export async function pollSchedule(log?: FastifyBaseLogger): Promise<void> {
  if (!config.schedule.enabled) return;
  ensureFeed(SCHEDULE_SOURCE, SCHEDULE_LABEL, STALE_AFTER_MS);

  try {
    const html = await fetchText(buildScheduleUrl(), {
      timeoutMs: config.schedule.timeoutMs,
      headers: {
        'user-agent': BROWSER_UA,
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'en-AU,en;q=0.9',
      },
    });

    const movements = parseAirportBoard(html, new Date());
    upsertMovements(movements);
    recordFeedHealth({
      source: SCHEDULE_SOURCE,
      label: SCHEDULE_LABEL,
      ok: true,
      itemCount: movements.length,
      staleAfterMs: STALE_AFTER_MS,
    });

    log?.info(
      {
        count: movements.length,
        next: movements
          .slice()
          .sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
          .slice(0, 3)
          .map((m) => `${m.ident} ${m.direction} ${m.scheduledAt}`),
      },
      'Schedule poll ok'
    );
  } catch (err) {
    const message = errorMessage(err);
    recordFeedHealth({
      source: SCHEDULE_SOURCE,
      label: SCHEDULE_LABEL,
      ok: false,
      error: message,
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ err: message }, 'Schedule poll failed');
  }
}
