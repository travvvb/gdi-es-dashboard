/**
 * Mirrors backend/src/schema.ts. Update both files together.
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
  geometry: Geometry | null;
  locationLabel: string;
  issuedAt: string;
  updatedAt: string;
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
  seenAt: string;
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
  /** Parked at YKDD waiting for a scheduled departure. */
  isStandby: boolean;
  isStaleLastKnown: boolean;
  /** Recent observed positions, oldest first. */
  trail: AircraftTrackPoint[];
  lastSeenAt: string;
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

/** Scheduled IFR movement at YKDD, from the public FlightAware board. */
export interface AirportMovement {
  id: string;
  ident: string;
  direction: MovementDirection;
  aircraftType?: string;
  counterpartIcao?: string;
  counterpartLabel: string;
  /** Arrival time at YKDD, or departure time from YKDD. ISO-8601 UTC. */
  scheduledAt: string;
  status: MovementStatus;
  /** `flightaware` = published board; `adsb` = observed fallback row. */
  source?: 'flightaware' | 'adsb';
  url?: string;
  updatedAt: string;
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
  area: string;
  areaName: string;
  rating: string;
  behaviourIndex: number | null;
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
  movementWindowHours: number;
  weather: WeatherTelemetry[];
  forecast: WeatherForecast | null;
  fireDanger: FireDangerRating | null;
  health: FeedHealth[];
}

/* ----------------------------- UI-only types ----------------------------- */

export interface EntityRef {
  kind: 'aircraft' | 'incident' | 'station' | 'airstrip' | 'place';
  id: string;
}

export interface FlyTarget {
  lon: number;
  lat: number;
  zoom: number;
  nonce: number;
}

export type TrafficFilter = 'all' | 'rescue';

export interface LayerState {
  satellite: boolean;
  rings: boolean;
  warnings: boolean;
  roads: boolean;
  railways: boolean;
  hotspots: boolean;
  places: boolean;
  mines: boolean;
  airstrips: boolean;
  traffic: TrafficFilter;
}
