/**
 * ADS-B worker - 15 s point query around YKDD, rescue/FIFO classification,
 * inbound detection and the 10-minute LAST KNOWN retention rule.
 */
import type { FastifyBaseLogger } from 'fastify';
import { config } from '../config';
import {
  countAdsbMovements,
  ensureFeed,
  getMovementIdentsForTracking,
  hasRecentAdsbMovement,
  recordFeedHealth,
  syncAircraft,
  upsertMovements,
} from '../db';
import type {
  AircraftTrackPoint,
  AirportMovement,
  OperatorCategory,
  RescueAircraft,
} from '../schema';
import {
  angleDeltaDeg,
  haversineKm,
  initialBearingDeg,
} from '../utils/geo';
import { carrierFromCallsign, operatorCategoryFromCallsign } from '../utils/carrier';
import { errorMessage, fetchJson } from '../utils/http';
import {
  FlightAwareFlight,
  getFlightAwareTrackFlights,
} from './flightawareTrack';
import {
  hasScheduleFailed,
  MOVEMENT_FALLBACK_LABEL,
  MOVEMENT_FALLBACK_SOURCE,
} from './schedule';

export const ADSB_SOURCE = 'adsb';
export const ADSB_LABEL = 'ADS-B';
export const FA_TRACK_SOURCE = 'flightaware_track';
export const FA_TRACK_LABEL = 'FlightAware';
const FA_STALE_AFTER_MS = Math.max(
  120_000,
  config.flight.flightawareTrackSec * 3_000
);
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

/** Airport code for map tags; FlightAware only exposes the ICAO code. */
function airportCode(icaoRaw?: string): string | undefined {
  const icao = icaoRaw?.trim().toUpperCase();
  return icao || undefined;
}

/** Readable airport label from a FlightAware track-poll airport object. */
function airportLabel(place?: {
  icao?: string;
  friendlyName?: string;
}): string | undefined {
  const icao = place?.icao?.trim().toUpperCase();
  const name = place?.friendlyName?.trim();
  if (name && icao) return name.includes(icao) ? name : `${name} (${icao})`;
  return name || icao || undefined;
}

const RFDS_CALLSIGN = /^(FD\d|FD[A-Z]|RFDS)/;
const EMERGENCY_SQUAWKS = new Set(['7700', '7600']);

export interface Classification {
  operatorCategory: OperatorCategory;
  isPriorityRescue: boolean;
  classificationReason: string;
}

/**
 * Whitelist-only rescue classification.
 * Priority/rescue is assigned ONLY with positive evidence:
 *  - explicit operator prefix mapped to rfds/rescue_heli/dfes_air in carrier.ts, or
 *  - an emergency squawk (7700/7600).
 * Unknown/unresolved flights default to a neutral category (never rescue).
 * No registration-only or missing-data heuristics may produce rescue status.
 */
export function classifyOperator(
  callsignRaw: string,
  registrationRaw: string,
  squawk: string
): Classification {
  const callsign = callsignRaw.toUpperCase().replace(/\s+/g, '');
  const registration = registrationRaw.toUpperCase().replace(/\s+/g, '');

  const prefixCategory = operatorCategoryFromCallsign(callsign);
  let operatorCategory: OperatorCategory = prefixCategory;
  let classificationReason = prefixCategory !== 'unknown'
    ? `operator_prefix:${callsign.slice(0, 4) || '----'}->${prefixCategory}`
    : 'unresolved_default_neutral';

  if (operatorCategory === 'unknown') {
    if (/^(QFA|QLK|QJE|VOZ|NWK|UTY|RXA|SKP|QNZ|ANO|XMS|MAR|NVX|FIFO|AIC|JST|SIA|MAS|CPA|QTR|UAE|ETD|THA|CSN|CES|CCA)/.test(callsign)) {
      operatorCategory = 'commercial_fifo';
      classificationReason = `callsign_pattern:${callsign.slice(0, 4)}->commercial_fifo`;
    } else if (/^VH-[A-Z0-9]{3}$/.test(registration)) {
      operatorCategory = 'unknown';
      classificationReason = 'registration_vh_pattern->private_charter';
    }
  }

  const emergencySquawk = EMERGENCY_SQUAWKS.has((squawk || '').trim());
  const isPriorityRescue =
    emergencySquawk ||
    operatorCategory === 'rfds' ||
    operatorCategory === 'rescue_heli' ||
    operatorCategory === 'dfes_air';
  if (emergencySquawk) {
    classificationReason = `emergency_squawk:${(squawk || '').trim()}`;
  }

  return { operatorCategory, isPriorityRescue, classificationReason };
}

export interface InboundInput {
  distanceKm: number;
  bearingToYkddDeg: number;
  headingDeg: number | null;
  altitudeFt: number | null;
  verticalRateFpm: number | null;
}

/** Inbound rule: <=100 km, heading within ┬▒35┬░ of YKDD, low or descending. */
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
    const carrier = carrierFromCallsign(callsign);

    out.push({
      icao24,
      callsign,
      ...(registration ? { registration } : {}),
      ...(aircraftType ? { aircraftType } : {}),
      ...(carrier ? { carrier } : {}),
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
      isOnGround: onGround,
      isStandby: false,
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

/**
 * Convert FlightAware track-poll flights into the shared aircraft contract.
 * FlightAware altitudes are in hundreds of feet and track coordinates are
 * [longitude, latitude]. Only airborne flights with a fresh position inside
 * the 100 km ring are returned.
 */
export function parseFlightawareFlights(
  flights: FlightAwareFlight[],
  seenAt = new Date()
): RescueAircraft[] {
  const ykdd = { lat: config.ykdd.lat, lon: config.ykdd.lon };
  const nowMs = seenAt.getTime();
  const trailCutoffMs = nowMs - config.flight.trailMin * 60_000;
  const out: RescueAircraft[] = [];

  for (const flight of flights) {
    if (flight.blocked) continue;
    const flightStatus = (flight.flightStatus ?? '').toLowerCase();
    // Airborne tracks are the normal case. Scheduled/arrived flights can still
    // carry a recent on-ground position, which is what exposes aircraft sitting
    // on the YKDD apron waiting for departure.
    const groundCandidate =
      flightStatus === 'scheduled' ||
      flightStatus === 'arrived' ||
      flightStatus === 'departed';
    if (flightStatus !== 'airborne' && !groundCandidate) continue;

    const points: Array<{
      lat: number;
      lon: number;
      sec: number;
      alt: number | null;
      gs: number | null;
    }> = [];

    for (const point of flight.track ?? []) {
      const coord = point.coord;
      if (!Array.isArray(coord) || coord.length < 2) continue;
      const lat = num(coord[1]);
      const lon = num(coord[0]);
      const sec = num(point.timestamp);
      if (lat === null || lon === null || sec === null || sec <= 0) continue;
      points.push({
        lat,
        lon,
        sec,
        alt: num(point.alt),
        gs: num(point.gs),
      });
    }

    if (points.length === 0) continue;
    points.sort((a, b) => a.sec - b.sec);
    const last = points[points.length - 1];
    if (!last) continue;

    // Ignore stale or clock-skewed tracks; a circling aircraft should produce
    // a position every few seconds to a couple of minutes.
    const ageSec = (nowMs - last.sec * 1_000) / 1_000;
    if (ageSec > 600 || ageSec < -120) continue;

    const position = { lat: last.lat, lon: last.lon };
    const distanceKm = haversineKm(ykdd, position);
    if (distanceKm > config.flight.radiusKm) continue;

    const ident = (flight.displayIdent ?? flight.ident ?? '')
      .trim()
      .toUpperCase();
    if (!ident) continue;

    const tail = flight.aircraft?.tail?.trim().toUpperCase() || undefined;
    const rawHex = (flight.hexid ?? '').trim().toLowerCase();
    const icao24 = /^[0-9a-f]{6}$/.test(rawHex)
      ? rawHex
      : `fa-${ident.toLowerCase().replace(/[^a-z0-9]/g, '')}`;

    const bearingToYkddDeg = initialBearingDeg(position, ykdd);
    const originIcao = flight.origin?.icao?.trim().toUpperCase() || undefined;
    const destinationIcao =
      flight.destination?.icao?.trim().toUpperCase() || undefined;
    const originLabel = airportLabel(flight.origin);
    const destinationLabel = airportLabel(flight.destination);
    const originCode = airportCode(originIcao);
    const destinationCode = airportCode(destinationIcao);

    const altitudeHundredsFt = last.alt ?? num(flight.altitude);
    // A scheduled/arrived flight whose latest track point is on the ground at
    // YKDD is sitting on the apron - show it even though it is not airborne.
    const onGround =
      last.alt === 0 ||
      (groundCandidate &&
        (last.alt ?? altitudeHundredsFt ?? 0) <= 1 &&
        distanceKm <= GROUND_RADIUS_KM);
    // Standby = physically present on ground at YKDD (confirmed by recent track
    // position/altitude). Scheduled/filed departures alone must NOT create standby.
    // Only mark standby for an arrival leg physically on the ground at YKDD.
    // This prevents "ghost" standby from future outbound rotations (e.g. a
    // scheduled departure before the inbound aircraft has actually arrived).
    const ykddCode = config.ykdd.icao.toUpperCase();
    const physicallyPresentAtYkdd = onGround && distanceKm <= GROUND_RADIUS_KM;
    const arrivedAtYkdd = destinationIcao === ykddCode;
    const isStandby =
      physicallyPresentAtYkdd &&
      arrivedAtYkdd &&
      flightStatus !== 'scheduled';
    if (isStandby) {
      console.info('[flight.standby]', JSON.stringify({ callsign: ident, physicallyPresentAtYkdd, arrivedAtYkdd, flightStatus, originIcao, destinationIcao, distanceKm, source: 'flightaware_track' }));
    } else if (physicallyPresentAtYkdd && originIcao === ykddCode && !arrivedAtYkdd) {
      console.info('[flight.standby_suppressed]', JSON.stringify({ callsign: ident, reason: 'not_arrival_leg_at_ykdd', flightStatus, originIcao, destinationIcao, distanceKm, source: 'flightaware_track' }));
    }

    const altitudeFt = onGround
      ? 0
      : altitudeHundredsFt !== null
        ? Math.round(altitudeHundredsFt * 100)
        : null;
    const groundSpeedKt = onGround
      ? 0
      : (last.gs ?? num(flight.groundspeed));

    let verticalRateFpm: number | null = null;
    if (!onGround) {
      for (let i = points.length - 2; i >= 0; i -= 1) {
        const previous = points[i];
        if (!previous || previous.alt === null || last.alt === null) break;
        const deltaSec = last.sec - previous.sec;
        if (deltaSec <= 0 || deltaSec > 180) continue;
        verticalRateFpm = Math.round(
          ((last.alt - previous.alt) * 100 * 60) / deltaSec
        );
        break;
      }
    }

    let headingDeg = onGround ? null : num(flight.heading);
    if (!onGround && headingDeg === null && points.length >= 2) {
      const previous = points[points.length - 2];
      if (previous) {
        headingDeg = initialBearingDeg(previous, position);
      }
    }

    let route: RescueAircraft['route'];
    if (destinationIcao === ykddCode && originCode) {
      route = {
        direction: 'arrival',
        ...(originIcao ? { counterpartIcao: originIcao } : {}),
        counterpartLabel: originLabel ?? originCode,
        label: `${originCode} ΓåÆ ${ykddCode}`,
      };
    } else if (originIcao === ykddCode && destinationCode) {
      route = {
        direction: 'departure',
        ...(destinationIcao ? { counterpartIcao: destinationIcao } : {}),
        counterpartLabel: destinationLabel ?? destinationCode,
        label: `${ykddCode} ΓåÆ ${destinationCode}`,
      };
    }

    const trail: AircraftTrackPoint[] = isStandby
      ? []
      : points
          .filter(
            (point) =>
              point.sec * 1_000 >= trailCutoffMs &&
              haversineKm(ykdd, point) <= config.flight.radiusKm
          )
          .slice(-20)
          .map((point) => ({
            lat: point.lat,
            lon: point.lon,
            seenAt: new Date(point.sec * 1_000).toISOString(),
          }));

    const { operatorCategory, isPriorityRescue } = classifyOperator(
      ident,
      tail ?? '',
      ''
    );
    const carrier = carrierFromCallsign(ident);

    out.push({
      icao24,
      callsign: ident,
      ...(tail ? { registration: tail } : {}),
      ...(flight.aircraft?.type
        ? { aircraftType: flight.aircraft.type.toUpperCase() }
        : {}),
      ...(carrier ? { carrier } : {}),
      operatorCategory,
      isPriorityRescue,
      lat: last.lat,
      lon: last.lon,
      altitudeFt,
      groundSpeedKt,
      verticalRateFpm,
      headingDeg,
      distanceToYkddKm: Math.round(distanceKm * 10) / 10,
      bearingToYkddDeg: Math.round(bearingToYkddDeg * 10) / 10,
      // Inbound = heading toward YKDD (tight tolerance) OR a confirmed arrival
      // leg to YKDD (enroute marker even if heading/altitude rule is not met).
      isInboundToYkdd: onGround
        ? false
        : isInboundToYkdd({
            distanceKm,
            bearingToYkddDeg,
            headingDeg,
            altitudeFt,
            verticalRateFpm,
          }) || (arrivedAtYkdd && !isStandby),
      ...(route ? { route } : {}),
      ...(originLabel ? { originLabel } : {}),
      ...(destinationLabel ? { destinationLabel } : {}),
      ...(originCode ? { originCode } : {}),
      ...(destinationCode ? { destinationCode } : {}),
      isOnGround: onGround,
      isStandby,
      isStaleLastKnown: false,
      trail,
      lastSeenAt: new Date(last.sec * 1_000).toISOString(),
    });
  }

  return out;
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
      route: newer.route ?? older.route,
      originLabel: newer.originLabel ?? older.originLabel,
      destinationLabel: newer.destinationLabel ?? older.destinationLabel,
      originCode: newer.originCode ?? older.originCode,
      destinationCode: newer.destinationCode ?? older.destinationCode,
      carrier: newer.carrier ?? older.carrier,
      isOnGround: newer.isOnGround,
      isStandby: newer.isStandby,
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
            counterpartLabel: 'OBSERVED - ADS-B',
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

  // Community ADS-B is blind over much of the Pilbara. Follow the configured
  // watch list plus any FlightAware board flight that is due through YKDD.
  const faWatch = [
    ...config.flight.flightawareWatch,
    ...getMovementIdentsForTracking(),
  ];
  if (config.flight.flightawareTrackEnabled && faWatch.length > 0) {
    ensureFeed(FA_TRACK_SOURCE, FA_TRACK_LABEL, FA_STALE_AFTER_MS);
  }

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

  const [results, openSky, faTrack] = await Promise.all([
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
    getFlightAwareTrackFlights(faWatch),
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
  // than its credit budget allows (one <=25 sq┬░ state request = 1 credit).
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

  const adsbAll = all.slice();
  const faAircraft = parseFlightawareFlights(faTrack.flights);
  all.push(...faAircraft);

  if (faTrack.attempted > 0 && faTrack.refreshed) {
    const ok = faTrack.succeeded > 0;
    recordFeedHealth({
      source: FA_TRACK_SOURCE,
      label: FA_TRACK_LABEL,
      ok,
      itemCount: faAircraft.length,
      error: ok
        ? null
        : (faTrack.errors[0] ?? 'No FlightAware tracks could be read'),
      staleAfterMs: FA_STALE_AFTER_MS,
    });
  }

  if (contributed.length === 0) {
    recordFeedHealth({
      source: ADSB_SOURCE,
      label: ADSB_LABEL,
      ok: false,
      error: failures[0] ?? 'No ADS-B endpoint configured',
      staleAfterMs: STALE_AFTER_MS,
    });
    if (faAircraft.length === 0) {
      log?.warn({ failures }, 'ADS-B poll failed on every source');
      return;
    }
    log?.warn(
      { failures },
      'ADS-B mirrors failed - serving FlightAware tracks only'
    );
  } else {
    recordFeedHealth({
      source: ADSB_SOURCE,
      label: ADSB_LABEL,
      ok: true,
      itemCount: mergeAircraft(adsbAll).size,
      staleAfterMs: STALE_AFTER_MS,
    });
  }

  const merged = [...mergeAircraft(all).values()];
  syncAircraft(merged, pollStartedAt);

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
          'FlightAware unavailable - ADS-B movement fallback recorded observations'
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
    {
      count: merged.length,
      sources: contributed,
      failed: failures.length,
      flightaware: faAircraft.length,
    },
    'ADS-B poll ok'
  );
}
