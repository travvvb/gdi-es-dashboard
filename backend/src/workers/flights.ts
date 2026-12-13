/**
 * ADS-B worker — 15 s point query around YKDD, rescue/FIFO classification,
 * inbound detection and the 10-minute LAST KNOWN retention rule.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import {
  countAdsbMovements,
  ensureFeed,
  hasRecentAdsbMovement,
  recordFeedHealth,
  syncAircraft,
  upsertMovements,
} from '../db';
import type {
  AirportMovement,
  OperatorCategory,
  RescueAircraft,
} from '../schema';
import {
  angleDeltaDeg,
  haversineKm,
  initialBearingDeg,
} from '../utils/geo';
import { errorMessage, fetchJson } from '../utils/http';
import {
  hasScheduleFailed,
  MOVEMENT_FALLBACK_LABEL,
  MOVEMENT_FALLBACK_SOURCE,
} from './schedule';

export const ADSB_SOURCE = 'adsb';
export const ADSB_LABEL = 'ADS-B · 3 mirrors merged';
const STALE_AFTER_MS = Math.max(60_000, config.flight.pollSec * 4_000);
const INBOUND_ANGLE_TOLERANCE_DEG = 35;
/** Last-observed state per airframe, used to spot ground/air transitions. */
const GROUND_RADIUS_KM = 6;
const DEPARTURE_RADIUS_KM = 12;
const DEPARTURE_ALTITUDE_FT = 500;

interface SurfaceState {
  onGround: boolean;
  distanceKm: number;
  callsign: string;
  seenAt: string;
}

let surfaceStates = new Map<string, SurfaceState>();
/** OpenSky anonymous access is rate-limited, so poll it on a slow cadence. */
let lastOpenSkyAttemptMs = 0;

/** Raw aircraft shape (subset) from the tar1090-style ADS-B v2 endpoints. */
export interface AdsbAircraft {
  hex?: string;
  flight?: string;
  r?: string;
  t?: string;
  alt_baro?: number | string;
  alt_geom?: number | string;
  gs?: number | string;
  track?: number | string;
  true_heading?: number | string;
  mag_heading?: number | string;
  baro_rate?: number | string;
  geom_rate?: number | string;
  lat?: number | string;
  lon?: number | string;
  /** Seconds since the position was last observed by the provider. */
  seen_pos?: number | string;
  squawk?: string;
}

export interface AdsbResponse {
  ac?: AdsbAircraft[];
  aircraft?: AdsbAircraft[];
  now?: number;
  total?: number;
  message?: string;
}

/** OpenSky state vector: positional array documented at /api/states/all. */
export interface OpenSkyResponse {
  time?: number;
  states?: Array<Array<unknown> | null> | null;
}

const METRES_TO_FEET = 3.28084;
const MPS_TO_KNOTS = 1.94384;
const MPS_TO_FPM = 196.8504;

function num(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '' || trimmed === 'ground') return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const RFDS_CALLSIGN = /^(FD\d|FD[A-Z]|RFDS)/;
const RESCUE_CALLSIGN = /^(RESQ|POLAIR|HELI)/;
const DFES_CALLSIGN = /^(BOMBER|BIRDD|FIRE|SCAN)/;
const FIFO_CALLSIGN = /^(NWK|QLK|QFA|VOZ|ANO|UTY|XMS|MAR|RXA|NVX|FIFO)/;
const RFDS_REG = /^VH-(F|Y|V)/;
const RESCUE_REG = /^VH-WA/;
const EMERGENCY_SQUAWKS = new Set(['7700', '7600']);

export interface Classification {
  operatorCategory: OperatorCategory;
  isPriorityRescue: boolean;
}

export function classifyOperator(
  callsignRaw: string,
  registrationRaw: string,
  squawk: string
): Classification {
  const callsign = callsignRaw.toUpperCase().replace(/\s+/g, '');
  const registration = registrationRaw.toUpperCase().replace(/\s+/g, '');

  let operatorCategory: OperatorCategory = 'unknown';

  if (RFDS_CALLSIGN.test(callsign) || RFDS_REG.test(registration)) {
    operatorCategory = 'rfds';
  } else if (RESCUE_CALLSIGN.test(callsign) || RESCUE_REG.test(registration)) {
    operatorCategory = 'rescue_heli';
  } else if (DFES_CALLSIGN.test(callsign)) {
    operatorCategory = 'dfes_air';
  } else if (FIFO_CALLSIGN.test(callsign)) {
    operatorCategory = 'commercial_fifo';
  }

  const emergencySquawk = EMERGENCY_SQUAWKS.has(squawk.trim());
  const isPriorityRescue =
    emergencySquawk ||
    operatorCategory === 'rfds' ||
    operatorCategory === 'rescue_heli' ||
    operatorCategory === 'dfes_air';

  return { operatorCategory, isPriorityRescue };
}

export interface InboundInput {
  distanceKm: number;
  bearingToYkddDeg: number;
  headingDeg: number | null;
  altitudeFt: number | null;
  verticalRateFpm: number | null;
}

/** Inbound rule: <=100 km, heading within ±35° of YKDD, low or descending. */
export function isInboundToYkdd(input: InboundInput): boolean {
  if (input.distanceKm > config.flight.radiusKm) return false;
  if (input.headingDeg === null) return false;
  if (angleDeltaDeg(input.headingDeg, input.bearingToYkddDeg) > INBOUND_ANGLE_TOLERANCE_DEG) {
    return false;
  }
  const low = input.altitudeFt !== null && input.altitudeFt < 18_000;
  const descending = input.verticalRateFpm !== null && input.verticalRateFpm < -300;
  return low || descending;
}

/** Convert a raw feed response into YKDD-scoped RescueAircraft records. */
export function parseAdsbResponse(data: AdsbResponse, seenAt = new Date()): RescueAircraft[] {
  const list = data.ac ?? data.aircraft ?? [];
  const ykdd = { lat: config.ykdd.lat, lon: config.ykdd.lon };
  const iso = seenAt.toISOString();
  const out: RescueAircraft[] = [];

  for (const raw of list) {
    const icao24 = (raw.hex ?? '').toLowerCase().trim();
    const lat = num(raw.lat);
    const lon = num(raw.lon);
    if (!icao24 || lat === null || lon === null) continue;

    const position = { lat, lon };
    const distanceKm = haversineKm(ykdd, position);
    if (distanceKm > config.flight.radiusKm) continue;

    const bearingToYkddDeg = initialBearingDeg(position, ykdd);
    const callsign = (raw.flight ?? '').trim() || (raw.r ?? icao24).toUpperCase();
    const registration = raw.r?.trim() || undefined;
    const aircraftType = raw.t?.trim() || undefined;
    const squawk = raw.squawk?.trim() ?? '';
    const { operatorCategory, isPriorityRescue } = classifyOperator(
      callsign,
      registration ?? '',
      squawk
    );

    const onGround = raw.alt_baro === 'ground';
    const altitudeFt = onGround
      ? 0
      : (num(raw.alt_baro) ?? num(raw.alt_geom));
    const groundSpeedKt = num(raw.gs);
    const headingDeg =
      num(raw.track) ?? num(raw.true_heading) ?? num(raw.mag_heading);
    const verticalRateFpm = onGround
      ? null
      : (num(raw.baro_rate) ?? num(raw.geom_rate));

    // Prefer the provider's observation age over the poll timestamp so a
    // merged multi-source picture keeps the freshest position per airframe.
    const seenPosSec = num(raw.seen_pos);
    const lastSeenAt =
      seenPosSec !== null && seenPosSec >= 0 && seenPosSec < 3_600
        ? new Date(seenAt.getTime() - seenPosSec * 1_000).toISOString()
        : iso;

    out.push({
      icao24,
      callsign,
      ...(registration ? { registration } : {}),
      ...(aircraftType ? { aircraftType } : {}),
      operatorCategory,
      isPriorityRescue,
      lat,
      lon,
      altitudeFt,
      groundSpeedKt,
      verticalRateFpm,
      headingDeg,
      distanceToYkddKm: Math.round(distanceKm * 10) / 10,
      bearingToYkddDeg: Math.round(bearingToYkddDeg * 10) / 10,
      isInboundToYkdd: isInboundToYkdd({
        distanceKm,
        bearingToYkddDeg,
        headingDeg,
        altitudeFt,
        verticalRateFpm,
      }),
      isStaleLastKnown: false,
      trail: [],
      lastSeenAt,
    });
  }

  return out;
}

/** Convert OpenSky state vectors into the same contract as the other mirrors. */
export function parseOpenSkyResponse(
  data: OpenSkyResponse,
  seenAt = new Date()
): RescueAircraft[] {
  const referenceSec = num(data.time) ?? seenAt.getTime() / 1_000;
  const converted: AdsbAircraft[] = [];

  for (const row of data.states ?? []) {
    if (!Array.isArray(row)) continue;

    const hex = typeof row[0] === 'string' ? row[0].trim() : '';
    const lat = num(row[6]);
    const lon = num(row[5]);
    if (!hex || lat === null || lon === null) continue;

    const onGround = row[8] === true;
    const altitudeM = num(row[7]) ?? num(row[13]);
    const velocityMps = num(row[9]);
    const heading = num(row[10]);
    const verticalMps = num(row[11]);
    const squawk = typeof row[14] === 'string' ? row[14].trim() : '';
    const positionSec = num(row[3]) ?? num(row[4]);
    const seenPos =
      positionSec !== null && positionSec > 0
        ? Math.max(0, Math.round(referenceSec - positionSec))
        : null;
    const callsign = typeof row[1] === 'string' ? row[1].trim() : '';

    converted.push({
      hex,
      ...(callsign ? { flight: callsign } : {}),
      ...(onGround
        ? { alt_baro: 'ground' }
        : altitudeM !== null
          ? { alt_baro: Math.round(altitudeM * METRES_TO_FEET) }
          : {}),
      ...(velocityMps !== null
        ? { gs: Math.round(velocityMps * MPS_TO_KNOTS) }
        : {}),
      ...(heading !== null ? { track: Math.round(heading) } : {}),
      ...(verticalMps !== null
        ? { baro_rate: Math.round(verticalMps * MPS_TO_FPM) }
        : {}),
      ...(squawk ? { squawk } : {}),
      ...(seenPos !== null ? { seen_pos: seenPos } : {}),
    });
  }

  return parseAdsbResponse({ ac: converted }, seenAt);
}

function buildUrls(): string[] {
  // adsb.lol / adsb.fi take a radius in nautical miles with a 250 nm cap.
  const radiusNm = Math.min(250, Math.ceil(config.flight.radiusKm / 1.852));
  return config.flight.apiUrls.map((template) =>
    template
      .replace('{lat}', config.ykdd.lat.toFixed(4))
      .replace('{lon}', config.ykdd.lon.toFixed(4))
      .replace('{radiusNm}', String(radiusNm))
  );
}

function sourceLabel(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function buildOpenSkyUrl(): string {
  const lat = config.ykdd.lat;
  const latDelta = (config.flight.radiusKm / 111.32) * 1.05;
  const lonDelta =
    (config.flight.radiusKm / (111.32 * Math.cos((lat * Math.PI) / 180))) * 1.05;
  return config.flight.openskyUrl
    .replace('{lamin}', (lat - latDelta).toFixed(4))
    .replace('{lomin}', (config.ykdd.lon - lonDelta).toFixed(4))
    .replace('{lamax}', (lat + latDelta).toFixed(4))
    .replace('{lomax}', (config.ykdd.lon + lonDelta).toFixed(4));
}

/**
 * Merge duplicate airframes from concurrent providers. The freshest observation
 * wins for position and motion; identity fields fall back to the other copy.
 */
function mergeAircraft(live: RescueAircraft[]): Map<string, RescueAircraft> {
  const merged = new Map<string, RescueAircraft>();

  for (const aircraft of live) {
    const existing = merged.get(aircraft.icao24);
    if (!existing) {
      merged.set(aircraft.icao24, aircraft);
      continue;
    }

    const existingMs = new Date(existing.lastSeenAt).getTime();
    const aircraftMs = new Date(aircraft.lastSeenAt).getTime();
    const [newer, older] =
      aircraftMs >= existingMs ? [aircraft, existing] : [existing, aircraft];

    merged.set(aircraft.icao24, {
      ...older,
      ...newer,
      registration: newer.registration ?? older.registration,
      aircraftType: newer.aircraftType ?? older.aircraftType,
      altitudeFt: newer.altitudeFt ?? older.altitudeFt,
      groundSpeedKt: newer.groundSpeedKt ?? older.groundSpeedKt,
      verticalRateFpm: newer.verticalRateFpm ?? older.verticalRateFpm,
      headingDeg: newer.headingDeg ?? older.headingDeg,
      // Trails are read back from aircraft_tracks after the poll.
      trail: [],
    });
  }

  return merged;
}

/**
 * Best-effort observed movements at YKDD for when the FlightAware board is
 * unavailable. An arrival is a ground transition inside 6 km of the aerodrome;
 * a departure is an airborne, climbing transition after being seen on the
 * ground. Both are derived from consecutive ADS-B polls, so they only appear
 * once the aircraft has been tracked by this process.
 */
export function deriveMovements(
  aircraft: RescueAircraft[],
  now = new Date()
): AirportMovement[] {
  const observed: AirportMovement[] = [];
  const nextStates = new Map<string, SurfaceState>();
  const observedAt = now.toISOString();

  for (const ac of aircraft) {
    const onGround = ac.altitudeFt === 0;
    const previous = surfaceStates.get(ac.icao24);
    const ident = ac.callsign.trim().toUpperCase();
    const usableIdent =
      ident.length >= 3 && ident !== ac.icao24.toUpperCase() && /[A-Z]/.test(ident);

    if (usableIdent) {
      const arrived =
        onGround &&
        ac.distanceToYkddKm <= GROUND_RADIUS_KM &&
        previous !== undefined &&
        !previous.onGround;

      const departed =
        !onGround &&
        ac.altitudeFt !== null &&
        ac.altitudeFt > DEPARTURE_ALTITUDE_FT &&
        ac.distanceToYkddKm <= DEPARTURE_RADIUS_KM &&
        previous?.onGround === true;

      if (arrived || departed) {
        const direction: AirportMovement['direction'] = arrived
          ? 'arrival'
          : 'departure';
        if (!hasRecentAdsbMovement(ident, direction)) {
          observed.push({
            id: `adsb-${ac.icao24}-${direction}-${now.getTime()}`,
            ident,
            direction,
            ...(ac.aircraftType ? { aircraftType: ac.aircraftType } : {}),
            counterpartLabel: 'OBSERVED · ADS-B',
            scheduledAt: observedAt,
            status: arrived ? 'arrived' : 'departed',
            source: 'adsb',
            updatedAt: observedAt,
          });
        }
      }
    }

    nextStates.set(ac.icao24, {
      onGround,
      distanceKm: ac.distanceToYkddKm,
      callsign: ident,
      seenAt: ac.lastSeenAt,
    });
  }

  surfaceStates = nextStates;
  return observed;
}

export async function pollFlights(log?: FastifyBaseLogger): Promise<void> {
  ensureFeed(ADSB_SOURCE, ADSB_LABEL, STALE_AFTER_MS);
  const pollStartedAt = new Date().toISOString();
  const urls = buildUrls();

  const openskyDue =
    Boolean(config.flight.openskyUrl) &&
    Date.now() - lastOpenSkyAttemptMs >= config.flight.openskyIntervalSec * 1_000;

  const fetchOpenSky = async (): Promise<RescueAircraft[]> => {
    lastOpenSkyAttemptMs = Date.now();
    const data = await fetchJson<OpenSkyResponse>(buildOpenSkyUrl(), {
      timeoutMs: config.flight.timeoutMs,
      headers: { accept: 'application/json' },
    });
    return parseOpenSkyResponse(data);
  };

  const [results, openSky] = await Promise.all([
    Promise.allSettled(
      urls.map(async (url) => {
        const data = await fetchJson<AdsbResponse>(url, {
          timeoutMs: config.flight.timeoutMs,
          headers: { accept: 'application/json' },
        });
        if (data.message && !data.ac && !data.aircraft) {
          throw new Error(`ADS-B provider message: ${data.message}`);
        }
        return { url, live: parseAdsbResponse(data) };
      })
    ),
    openskyDue
      ? fetchOpenSky()
          .then((live) => ({ live, error: null as string | null }))
          .catch((err) => ({
            live: [] as RescueAircraft[],
            error: errorMessage(err),
          }))
      : Promise.resolve(null),
  ]);

  const all: RescueAircraft[] = [];
  const contributed: string[] = [];
  const failures: string[] = [];

  results.forEach((result, index) => {
    const name = sourceLabel(urls[index] ?? '');
    if (result.status === 'fulfilled') {
      all.push(...result.value.live);
      contributed.push(`${name}:${result.value.live.length}`);
    } else {
      failures.push(`${name}: ${errorMessage(result.reason)}`);
    }
  });

  if (openSky) {
    if (openSky.error) {
      failures.push(`opensky: ${openSky.error}`);
    } else {
      all.push(...openSky.live);
      contributed.push(`opensky:${openSky.live.length}`);
    }
  }

  // Every fast mirror failed: try OpenSky out of cadence, but never more often
  // than its credit budget allows (one <=25 sq° state request = 1 credit).
  if (
    contributed.length === 0 &&
    openSky === null &&
    Boolean(config.flight.openskyUrl) &&
    Date.now() - lastOpenSkyAttemptMs >= config.flight.openskyIntervalSec * 1_000
  ) {
    try {
      const live = await fetchOpenSky();
      all.push(...live);
      contributed.push(`opensky:${live.length}`);
    } catch (err) {
      failures.push(`opensky: ${errorMessage(err)}`);
    }
  }

  if (contributed.length === 0) {
    recordFeedHealth({
      source: ADSB_SOURCE,
      label: ADSB_LABEL,
      ok: false,
      error: failures[0] ?? 'No ADS-B endpoint configured',
      staleAfterMs: STALE_AFTER_MS,
    });
    log?.warn({ failures }, 'ADS-B poll failed on every source');
    return;
  }

  const merged = [...mergeAircraft(all).values()];
  syncAircraft(merged, pollStartedAt);
  recordFeedHealth({
    source: ADSB_SOURCE,
    label: ADSB_LABEL,
    ok: true,
    itemCount: merged.length,
    staleAfterMs: STALE_AFTER_MS,
  });

  // FlightAware is down: derive observed arrivals/departures from the tracks
  // we are already polling instead of leaving the movements panel empty.
  if (
    config.schedule.adsbFallback &&
    (hasScheduleFailed() || !config.schedule.enabled)
  ) {
    try {
      const observed = deriveMovements(merged);
      if (observed.length > 0) upsertMovements(observed);
      const retained = countAdsbMovements();
      if (retained > 0) {
        recordFeedHealth({
          source: MOVEMENT_FALLBACK_SOURCE,
          label: MOVEMENT_FALLBACK_LABEL,
          ok: true,
          itemCount: retained,
          staleAfterMs: STALE_AFTER_MS,
        });
      }
      if (observed.length > 0) {
        log?.info(
          {
            observed: observed.map(
              (m) => `${m.ident} ${m.direction} ${m.counterpartLabel}`
            ),
          },
          'FlightAware unavailable — ADS-B movement fallback recorded observations'
        );
      }
    } catch (err) {
      log?.warn(
        { err: errorMessage(err) },
        'ADS-B movement fallback failed'
      );
    }
  }

  log?.info(
    { count: merged.length, sources: contributed, failed: failures.length },
    'ADS-B poll ok'
  );
}
