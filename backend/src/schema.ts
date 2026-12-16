/**
 * Shared data contracts.
 *
 * These types are the single source of truth for what is persisted in SQLite,
 * emitted over SSE and rendered by the frontend. `frontend/src/types.ts` mirrors
 * this file — keep the two in sync.
 */
import type { Geometry } from 'geojson';

export type Severity = 'info' | 'advisory' | 'watch' | 'emergency';

export type IncidentSource =
  | 'emergency_wa'
  | 'main_roads_wa'
  | 'bom_warning';

export type IncidentCategory =
  | 'fire'
  | 'cyclone_storm'
  | 'flood_road'
  | 'medical_rescue'
  | 'council_notice';

export interface OpsIncident {
  id: string;
  source: IncidentSource;
  category: IncidentCategory;
  title: string;
  summary: string;
  severity: Severity;
  /** GeoJSON geometry (polygon, circle-derived polygon, point or null). */
  geometry: Geometry | null;
  locationLabel: string;
  issuedAt: string; // ISO-8601 UTC
  updatedAt: string; // ISO-8601 UTC
  url?: string;
}

export type OperatorCategory =
  | 'rfds'
  | 'rescue_heli'
  | 'dfes_air'
  | 'commercial_fifo'
  | 'unknown';

/** One observed ADS-B position in an aircraft's recent track. */
export interface AircraftTrackPoint {
  lat: number;
  lon: number;
  seenAt: string; // ISO-8601 UTC
}

/**
 * Scheduled FlightAware movement matched to a live ADS-B track, so the map can
 * show where the aircraft came from or is going.
 */
export interface AircraftRoute {
  direction: MovementDirection;
  /** ICAO of the other aerodrome (YPPH, YANG, ...). */
  counterpartIcao?: string;
  counterpartLabel: string;
  /** Compact route label, e.g. `PER → YKDD` or `YKDD → PER`. */
  label: string;
}

export interface RescueAircraft {
  icao24: string;
  callsign: string;
  registration?: string;
  aircraftType?: string;
  operatorCategory: OperatorCategory;
  isPriorityRescue: boolean;
  /** Transponder squawk code when reported by the feed (e.g. 7700). */
  squawk?: string;
  lat: number;
  lon: number;
  altitudeFt: number | null;
  groundSpeedKt: number | null;
  verticalRateFpm: number | null;
  headingDeg: number | null;
  distanceToYkddKm: number;
  bearingToYkddDeg: number;
  isInboundToYkdd: boolean;
  /** Matched scheduled movement route, omitted for non-scheduled traffic. */
  route?: AircraftRoute;
  /** Full departure aerodrome label, e.g. `Perth Intl (PER)` or `YKDD`. */
  originLabel?: string;
  /** Full destination aerodrome label. */
  destinationLabel?: string;
  /** Compact departure code for map tags, e.g. `PER`. */
  originCode?: string;
  /** Compact destination code for map tags, e.g. `YKDD`. */
  destinationCode?: string;
  /** Operator / airline display name when it can be inferred from the callsign. */
  carrier?: string;
  /** True while the airframe is on the ground (apron, taxiway or runway). */
  isOnGround: boolean;
  /**
   * Parked at YKDD and waiting for a scheduled departure, or an aircraft
   * reported on the ground by a feed.
   */
  isStandby: boolean;
  /**
   * True when the transponder has been out of contact for up to
   * FLIGHT_RETENTION_MIN minutes (default 10) inside the 100 km scope.
   * Position/heading/altitude are the last known values.
   */
  isStaleLastKnown: boolean;
  /**
   * Recent observed positions, oldest first, for drawing the aircraft's tail.
   * Bounded by FLIGHT_TRAIL_MIN (default 20 minutes).
   */
  trail: AircraftTrackPoint[];
  lastSeenAt: string; // ISO-8601 UTC
}

export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR' | 'UNKNOWN';

export interface WeatherTelemetry {
  stationId: string;
  stationName: string;
  observedAt: string;
  tempC: number | null;
  dewpointC: number | null;
  windDirDeg: number | null;
  windSpeedKt: number | null;
  windGustKt: number | null;
  visibilityKm: number | null;
  qnhHpa: number | null;
  flightCategory: FlightCategory;
  rawMetar?: string;
}

/** One daily forecast step for the YKDD area. */
export interface WeatherForecastDay {
  /** AWST calendar date (YYYY-MM-DD). */
  date: string;
  /** WMO weather interpretation code. */
  code: number | null;
  /** Human label derived from `code` (Clear, Partly cloudy, Rain, ...). */
  summary: string;
  minTempC: number | null;
  maxTempC: number | null;
  rainChancePct: number | null;
  rainMm: number | null;
  windDirDeg: number | null;
  windSpeedKt: number | null;
}

/** Current conditions at YKDD from the forecast provider (not the METAR). */
export interface WeatherCurrent {
  /** Observation time converted from AWST to ISO-8601 UTC. */
  observedAt: string;
  tempC: number | null;
  apparentTempC: number | null;
  humidityPct: number | null;
  windDirDeg: number | null;
  windSpeedKt: number | null;
  windGustKt: number | null;
  precipitationMm: number | null;
  /** WMO weather interpretation code. */
  code: number | null;
  summary: string;
}

export interface WeatherForecast {
  location: string;
  /** When the forecast provider was polled, ISO-8601 UTC. */
  issuedAt: string;
  source: string;
  /** Current conditions co-located with the daily outlook. */
  current: WeatherCurrent | null;
  days: WeatherForecastDay[];
}

export type MovementDirection = 'arrival' | 'departure';

export type MovementStatus =
  | 'scheduled'
  | 'enroute'
  | 'departed'
  | 'arrived'
  | 'cancelled';

/**
 * A scheduled or observed IFR movement at YKDD. The published rows come from
 * the public FlightAware airport board; when the board is unavailable the
 * ADS-B worker records observed ground/air transitions with `source: 'adsb'`.
 * YKDD is a low-traffic FIFO aerodrome, so the board generally exposes only
 * the next movement in each direction.
 */
export interface AirportMovement {
  id: string;
  ident: string;
  direction: MovementDirection;
  aircraftType?: string;
  /** ICAO of the other aerodrome (YPPH, YANG, ...). */
  counterpartIcao?: string;
  counterpartLabel: string;
  /**
   * Arrival time at YKDD for arrivals, departure time from YKDD for
   * departures. ISO-8601 UTC.
   */
  scheduledAt: string;
  status: MovementStatus;
  /**
   * Where the row came from. `flightaware` is the published timetable;
   * `adsb` is an observed arrival/departure derived while the board is down.
   */
  source?: 'flightaware' | 'adsb';
  url?: string;
  updatedAt: string; // ISO-8601 UTC
}

export type FeedStatus = 'ok' | 'stale' | 'error';

/** One day of the published fire danger outlook. */
export interface FireDangerDay {
  /** Catastrophic | Extreme | Severe | High | Moderate | Low | No Rating. */
  rating: string;
  behaviourIndex: number | null;
  /** AWST calendar date the rating applies to (YYYY-MM-DD). */
  forecastFor: string;
}

/** Today's official fire danger rating for the YKDD fire weather area. */
export interface FireDangerRating {
  /** Emergency WA fire weather area code, e.g. WA_FW047. */
  area: string;
  areaName: string;
  /** Catastrophic | Extreme | Severe | High | Moderate | Low | No Rating. */
  rating: string;
  behaviourIndex: number | null;
  /** When Emergency WA issued the rating set, ISO-8601 UTC. */
  issuedAt: string;
  /** AWST calendar date the day-0 rating applies to (YYYY-MM-DD). */
  forecastFor: string;
  /** Next day's rating for the same area, when published. */
  tomorrow: FireDangerDay | null;
  source: string;
}

export interface FeedHealth {
  source: string;
  label: string;
  status: FeedStatus;
  lastSuccessAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  itemCount: number;
}

export interface DashboardState {
  generatedAt: string;
  mockMode: boolean;
  incidents: OpsIncident[];
  aircraft: RescueAircraft[];
  movements: AirportMovement[];
  /** Look-ahead used to populate `movements`, in hours. */
  movementWindowHours: number;
  weather: WeatherTelemetry[];
  forecast: WeatherForecast | null;
  fireDanger: FireDangerRating | null;
  health: FeedHealth[];
}
