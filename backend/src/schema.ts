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
  | 'shire_east_pilbara'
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

export interface RescueAircraft {
  icao24: string;
  callsign: string;
  registration?: string;
  aircraftType?: string;
  operatorCategory: OperatorCategory;
  isPriorityRescue: boolean;
  lat: number;
  lon: number;
  altitudeFt: number | null;
  groundSpeedKt: number | null;
  verticalRateFpm: number | null;
  headingDeg: number | null;
  distanceToYkddKm: number;
  bearingToYkddDeg: number;
  isInboundToYkdd: boolean;
  /**
   * True when the transponder has been out of contact for up to
   * FLIGHT_RETENTION_MIN minutes (default 10) inside the 150 km scope.
   * Position/heading/altitude are the last known values.
   */
  isStaleLastKnown: boolean;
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

export type FeedStatus = 'ok' | 'stale' | 'error';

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
  weather: WeatherTelemetry[];
  health: FeedHealth[];
}
