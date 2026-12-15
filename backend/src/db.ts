/**
 * SQLite persistence (better-sqlite3, WAL mode) + change notification bus.
 *
 * Every mutation that is visible to operators emits a single `change` event so
 * the SSE hub can push a fresh DashboardState without polling loops.
 */
import Database from 'better-sqlite3';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config';
import {
  destinationPoint,
  distanceToGeometryKm,
  haversineKm,
  initialBearingDeg,
} from './utils/geo';
import {
  carrierFromCallsign,
  operatorCategoryFromCallsign,
} from './utils/carrier';
import type {
  AircraftRoute,
  AircraftTrackPoint,
  AirportMovement,
  DashboardState,
  FeedHealth,
  FeedStatus,
  FireDangerRating,
  OpsIncident,
  RescueAircraft,
  WeatherCurrent,
  WeatherForecast,
  WeatherForecastDay,
  WeatherTelemetry,
} from './schema';

export interface IncidentRecord extends OpsIncident {
  /** SHA-256 of the normalised content; updatedAt only moves when this changes. */
  contentHash: string;
}

const SCHEMA_SQL = `
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS incidents (
  id             TEXT PRIMARY KEY,
  source         TEXT NOT NULL,
  category       TEXT NOT NULL,
  title          TEXT NOT NULL,
  summary        TEXT NOT NULL DEFAULT '',
  severity       TEXT NOT NULL,
  geometry       TEXT,
  location_label TEXT NOT NULL DEFAULT '',
  issued_at      TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  url            TEXT,
  content_hash   TEXT NOT NULL,
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_incidents_issued ON incidents (issued_at DESC);
CREATE INDEX IF NOT EXISTS idx_incidents_severity ON incidents (severity);

CREATE TABLE IF NOT EXISTS aircraft (
  icao24             TEXT PRIMARY KEY,
  callsign           TEXT NOT NULL,
  registration       TEXT,
  aircraft_type      TEXT,
  operator_category  TEXT NOT NULL,
  is_priority_rescue INTEGER NOT NULL DEFAULT 0,
  lat                REAL NOT NULL,
  lon                REAL NOT NULL,
  altitude_ft        REAL,
  ground_speed_kt    REAL,
  vertical_rate_fpm  REAL,
  heading_deg        REAL,
  distance_km        REAL NOT NULL,
  bearing_deg        REAL NOT NULL,
  is_inbound         INTEGER NOT NULL DEFAULT 0,
  is_stale           INTEGER NOT NULL DEFAULT 0,
  origin_label       TEXT,
  destination_label  TEXT,
  origin_code        TEXT,
  destination_code   TEXT,
  carrier            TEXT,
  is_on_ground       INTEGER NOT NULL DEFAULT 0,
  is_standby         INTEGER NOT NULL DEFAULT 0,
  last_seen_at       TEXT NOT NULL,
  last_live_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_aircraft_last_live ON aircraft (last_live_at);

CREATE TABLE IF NOT EXISTS aircraft_tracks (
  icao24  TEXT NOT NULL,
  seen_at TEXT NOT NULL,
  lat     REAL NOT NULL,
  lon     REAL NOT NULL,
  PRIMARY KEY (icao24, seen_at)
);
CREATE INDEX IF NOT EXISTS idx_aircraft_tracks_seen ON aircraft_tracks (seen_at);

CREATE TABLE IF NOT EXISTS weather (
  station_id      TEXT PRIMARY KEY,
  station_name    TEXT NOT NULL,
  observed_at     TEXT NOT NULL,
  temp_c          REAL,
  dewpoint_c      REAL,
  wind_dir_deg    REAL,
  wind_speed_kt   REAL,
  wind_gust_kt    REAL,
  visibility_km   REAL,
  qnh_hpa         REAL,
  flight_category TEXT NOT NULL,
  raw_metar       TEXT,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS movements (
  id                TEXT PRIMARY KEY,
  ident             TEXT NOT NULL,
  direction         TEXT NOT NULL,
  aircraft_type     TEXT,
  counterpart_icao  TEXT,
  counterpart_label TEXT NOT NULL DEFAULT '',
  scheduled_at      TEXT NOT NULL,
  status            TEXT NOT NULL,
  source            TEXT,
  url               TEXT,
  updated_at        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_movements_scheduled ON movements (scheduled_at);

CREATE TABLE IF NOT EXISTS fire_danger (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  area            TEXT NOT NULL,
  area_name       TEXT NOT NULL,
  rating          TEXT NOT NULL,
  behaviour_index INTEGER,
  issued_at       TEXT NOT NULL,
  forecast_for    TEXT NOT NULL,
  tomorrow_rating TEXT,
  tomorrow_behaviour_index INTEGER,
  tomorrow_forecast_for    TEXT,
  source          TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS weather_forecast (
  id           INTEGER PRIMARY KEY CHECK (id = 1),
  location     TEXT NOT NULL,
  issued_at    TEXT NOT NULL,
  current_json TEXT,
  days_json    TEXT NOT NULL,
  source       TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feed_health (
  source          TEXT PRIMARY KEY,
  label           TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'ok',
  last_success_at TEXT,
  last_attempt_at TEXT,
  last_error      TEXT,
  item_count      INTEGER NOT NULL DEFAULT 0,
  stale_after_ms  INTEGER NOT NULL DEFAULT 900000,
  updated_at      TEXT NOT NULL
);
`;

const bus = new EventEmitter();
bus.setMaxListeners(50);

let database: Database.Database | null = null;
const statementCache = new Map<string, Database.Statement>();

function getDb(): Database.Database {
  if (!database) throw new Error('Database not initialised — call initDb() first');
  return database;
}

function stmt(sql: string): Database.Statement {
  const cached = statementCache.get(sql);
  if (cached) return cached;
  const prepared = getDb().prepare(sql);
  statementCache.set(sql, prepared);
  return prepared;
}

export function notifyChange(): void {
  bus.emit('change');
}

export function onDatabaseChange(listener: () => void): () => void {
  bus.on('change', listener);
  return () => {
    bus.off('change', listener);
  };
}

/**
 * Sources that were retired. Their rows can survive in a persisted volume from
 * an earlier release, so drop them on startup instead of showing them forever.
 */
const RETIRED_SOURCES = ['shire_east_pilbara'];

function purgeRetiredSources(): void {
  if (!database) return;
  const placeholders = RETIRED_SOURCES.map(() => '?').join(', ');
  database
    .prepare(`DELETE FROM incidents WHERE source IN (${placeholders})`)
    .run(...RETIRED_SOURCES);
  database
    .prepare(`DELETE FROM feed_health WHERE source IN (${placeholders})`)
    .run(...RETIRED_SOURCES);
}

export function initDb(): void {
  if (database) return;
  if (config.dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
  }
  database = new Database(config.dbPath);
  database.pragma('journal_mode = WAL');
  database.pragma('synchronous = NORMAL');
  database.pragma('busy_timeout = 5000');
  database.exec(SCHEMA_SQL);
  migrateForecastColumns(database);
  migrateFireDangerColumns(database);
  migrateMovementColumns(database);
  migrateAircraftColumns(database);
  purgeRetiredSources();
}

/**
 * Additive migration for volumes created before current conditions were part
 * of the forecast contract. CREATE TABLE IF NOT EXISTS does not add columns.
 */
function migrateForecastColumns(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(weather_forecast)').all() as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === 'current_json')) {
    db.exec('ALTER TABLE weather_forecast ADD COLUMN current_json TEXT');
  }
}

/**
 * Additive migration for volumes created before movements recorded their
 * source (FlightAware board vs ADS-B observed fallback).
 */
function migrateMovementColumns(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(movements)').all() as Array<{
    name: string;
  }>;
  if (!columns.some((column) => column.name === 'source')) {
    db.exec('ALTER TABLE movements ADD COLUMN source TEXT');
  }
}

/**
 * Additive migration for volumes created before aircraft gained route,
 * carrier and on-ground/standby fields.
 */
function migrateAircraftColumns(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(aircraft)').all() as Array<{
    name: string;
  }>;
  const existing = new Set(columns.map((column) => column.name));
  const additions: Array<[string, string]> = [
    ['origin_label', 'TEXT'],
    ['destination_label', 'TEXT'],
    ['origin_code', 'TEXT'],
    ['destination_code', 'TEXT'],
    ['carrier', 'TEXT'],
    ['is_on_ground', 'INTEGER NOT NULL DEFAULT 0'],
    ['is_standby', 'INTEGER NOT NULL DEFAULT 0'],
  ];
  for (const [name, type] of additions) {
    if (!existing.has(name)) {
      db.exec(`ALTER TABLE aircraft ADD COLUMN ${name} ${type}`);
    }
  }
}

/**
 * Additive migration for volumes created before tomorrow's fire danger was
 * part of the contract.
 */
function migrateFireDangerColumns(db: Database.Database): void {
  const columns = db.prepare('PRAGMA table_info(fire_danger)').all() as Array<{
    name: string;
  }>;
  const existing = new Set(columns.map((column) => column.name));
  if (!existing.has('tomorrow_rating')) {
    db.exec('ALTER TABLE fire_danger ADD COLUMN tomorrow_rating TEXT');
  }
  if (!existing.has('tomorrow_behaviour_index')) {
    db.exec('ALTER TABLE fire_danger ADD COLUMN tomorrow_behaviour_index INTEGER');
  }
  if (!existing.has('tomorrow_forecast_for')) {
    db.exec('ALTER TABLE fire_danger ADD COLUMN tomorrow_forecast_for TEXT');
  }
}

export function closeDb(): void {
  statementCache.clear();
  if (database) {
    try {
      database.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* best effort */
    }
    database.close();
    database = null;
  }
}

/* ------------------------------- Incidents ------------------------------- */

interface IncidentRow {
  id: string;
  source: OpsIncident['source'];
  category: OpsIncident['category'];
  title: string;
  summary: string;
  severity: OpsIncident['severity'];
  geometry: string | null;
  location_label: string;
  issued_at: string;
  updated_at: string;
  url: string | null;
}

function mapIncident(row: IncidentRow): OpsIncident {
  let geometry: OpsIncident['geometry'] = null;
  if (row.geometry) {
    try {
      geometry = JSON.parse(row.geometry) as OpsIncident['geometry'];
    } catch {
      geometry = null;
    }
  }
  return {
    id: row.id,
    source: row.source,
    category: row.category,
    title: row.title,
    summary: row.summary,
    severity: row.severity,
    geometry,
    locationLabel: row.location_label,
    issuedAt: row.issued_at,
    updatedAt: row.updated_at,
    ...(row.url ? { url: row.url } : {}),
  };
}

const UPSERT_INCIDENT_SQL = `
INSERT INTO incidents (
  id, source, category, title, summary, severity, geometry, location_label,
  issued_at, updated_at, url, content_hash, first_seen_at, last_seen_at
) VALUES (
  @id, @source, @category, @title, @summary, @severity, @geometry, @locationLabel,
  @issuedAt, @updatedAt, @url, @contentHash, @now, @now
)
ON CONFLICT(id) DO UPDATE SET
  source         = excluded.source,
  category       = excluded.category,
  title          = excluded.title,
  summary        = excluded.summary,
  severity       = excluded.severity,
  geometry       = excluded.geometry,
  location_label = excluded.location_label,
  issued_at      = excluded.issued_at,
  updated_at     = CASE
                     WHEN incidents.content_hash = excluded.content_hash
                     THEN incidents.updated_at
                     ELSE excluded.updated_at
                   END,
  url            = excluded.url,
  content_hash   = excluded.content_hash,
  last_seen_at   = excluded.last_seen_at
`;

export function upsertIncidents(
  items: IncidentRecord[]
): { inserted: number; updated: number; seenAt: string } {
  const db = getDb();
  const now = new Date().toISOString();
  if (items.length === 0) return { inserted: 0, updated: 0, seenAt: now };
  const selectHash = stmt('SELECT content_hash FROM incidents WHERE id = ?');
  const upsert = stmt(UPSERT_INCIDENT_SQL);

  let inserted = 0;
  let updated = 0;

  const run = db.transaction((records: IncidentRecord[]) => {
    for (const item of records) {
      const existing = selectHash.get(item.id) as { content_hash: string } | undefined;
      if (!existing) inserted += 1;
      else if (existing.content_hash !== item.contentHash) updated += 1;

      upsert.run({
        id: item.id,
        source: item.source,
        category: item.category,
        title: item.title,
        summary: item.summary,
        severity: item.severity,
        geometry: item.geometry ? JSON.stringify(item.geometry) : null,
        locationLabel: item.locationLabel,
        issuedAt: item.issuedAt,
        updatedAt: item.updatedAt,
        url: item.url ?? null,
        contentHash: item.contentHash,
        now,
      });
    }
  });
  run(items);

  if (inserted + updated > 0) notifyChange();
  return { inserted, updated, seenAt: now };
}

/**
 * Remove incidents for a source that were not present in the latest successful
 * fetch. `seenAt` must be the timestamp returned by `upsertIncidents` for that
 * fetch so only rows missed by this run are deleted.
 */
export function reconcileIncidentSource(
  source: IncidentRecord['source'],
  seenAt: string
): number {
  const removed = stmt(
    'DELETE FROM incidents WHERE source = ? AND last_seen_at < ?'
  ).run(source, seenAt).changes;
  if (removed > 0) notifyChange();
  return removed;
}

/* -------------------------------- Aircraft -------------------------------- */

interface AircraftTrackRow {
  icao24: string;
  seen_at: string;
  lat: number;
  lon: number;
}

interface AircraftRow {
  icao24: string;
  callsign: string;
  registration: string | null;
  aircraft_type: string | null;
  operator_category: RescueAircraft['operatorCategory'];
  is_priority_rescue: number;
  lat: number;
  lon: number;
  altitude_ft: number | null;
  ground_speed_kt: number | null;
  vertical_rate_fpm: number | null;
  heading_deg: number | null;
  distance_km: number;
  bearing_deg: number;
  is_inbound: number;
  is_stale: number;
  origin_label: string | null;
  destination_label: string | null;
  origin_code: string | null;
  destination_code: string | null;
  carrier: string | null;
  is_on_ground: number;
  is_standby: number;
  last_seen_at: string;
}

function mapAircraft(
  row: AircraftRow,
  trail: AircraftTrackPoint[] = []
): RescueAircraft {
  return {
    icao24: row.icao24,
    callsign: row.callsign,
    ...(row.registration ? { registration: row.registration } : {}),
    ...(row.aircraft_type ? { aircraftType: row.aircraft_type } : {}),
    ...(row.carrier ? { carrier: row.carrier } : {}),
    operatorCategory: row.operator_category,
    isPriorityRescue: row.is_priority_rescue === 1,
    lat: row.lat,
    lon: row.lon,
    altitudeFt: row.altitude_ft,
    groundSpeedKt: row.ground_speed_kt,
    verticalRateFpm: row.vertical_rate_fpm,
    headingDeg: row.heading_deg,
    distanceToYkddKm: Math.round(row.distance_km * 10) / 10,
    bearingToYkddDeg: Math.round(row.bearing_deg * 10) / 10,
    isInboundToYkdd: row.is_inbound === 1,
    ...(row.origin_label ? { originLabel: row.origin_label } : {}),
    ...(row.destination_label ? { destinationLabel: row.destination_label } : {}),
    ...(row.origin_code ? { originCode: row.origin_code } : {}),
    ...(row.destination_code ? { destinationCode: row.destination_code } : {}),
    isOnGround: row.is_on_ground === 1,
    isStandby: row.is_standby === 1,
    isStaleLastKnown: row.is_stale === 1,
    trail,
    lastSeenAt: row.last_seen_at,
  };
}

const UPSERT_AIRCRAFT_SQL = `
INSERT INTO aircraft (
  icao24, callsign, registration, aircraft_type, operator_category,
  is_priority_rescue, lat, lon, altitude_ft, ground_speed_kt, vertical_rate_fpm,
  heading_deg, distance_km, bearing_deg, is_inbound, is_stale,
  origin_label, destination_label, origin_code, destination_code, carrier,
  is_on_ground, is_standby, last_seen_at, last_live_at
) VALUES (
  @icao24, @callsign, @registration, @aircraftType, @operatorCategory,
  @isPriorityRescue, @lat, @lon, @altitudeFt, @groundSpeedKt, @verticalRateFpm,
  @headingDeg, @distanceKm, @bearingDeg, @isInbound, @isStale,
  @originLabel, @destinationLabel, @originCode, @destinationCode, @carrier,
  @isOnGround, @isStandby, @lastSeenAt, @lastSeenAt
)
ON CONFLICT(icao24) DO UPDATE SET
  callsign           = excluded.callsign,
  registration       = excluded.registration,
  aircraft_type      = excluded.aircraft_type,
  operator_category  = excluded.operator_category,
  is_priority_rescue = excluded.is_priority_rescue,
  lat                = excluded.lat,
  lon                = excluded.lon,
  altitude_ft        = excluded.altitude_ft,
  ground_speed_kt    = excluded.ground_speed_kt,
  vertical_rate_fpm  = excluded.vertical_rate_fpm,
  heading_deg        = excluded.heading_deg,
  distance_km        = excluded.distance_km,
  bearing_deg        = excluded.bearing_deg,
  is_inbound         = excluded.is_inbound,
  is_stale           = excluded.is_stale,
  origin_label       = excluded.origin_label,
  destination_label  = excluded.destination_label,
  origin_code        = excluded.origin_code,
  destination_code   = excluded.destination_code,
  carrier            = excluded.carrier,
  is_on_ground       = excluded.is_on_ground,
  is_standby         = excluded.is_standby,
  last_seen_at       = excluded.last_seen_at,
  last_live_at       = MAX(aircraft.last_live_at, excluded.last_live_at)
`;

const INSERT_TRACK_SQL = `
INSERT INTO aircraft_tracks (icao24, seen_at, lat, lon)
VALUES (@icao24, @seenAt, @lat, @lon)
ON CONFLICT(icao24, seen_at) DO UPDATE SET lat = excluded.lat, lon = excluded.lon
`;

const DELETE_OLD_TRACKS_SQL = 'DELETE FROM aircraft_tracks WHERE seen_at < ?';

/**
 * Persist the current live picture and apply the 10-minute LAST KNOWN rule.
 *
 * @param live          aircraft observed in this successful poll
 * @param pollStartedAt ISO timestamp captured before the poll began
 */
export function syncAircraft(live: RescueAircraft[], pollStartedAt: string): number {
  const db = getDb();
  const upsert = stmt(UPSERT_AIRCRAFT_SQL);
  const insertTrack = stmt(INSERT_TRACK_SQL);
  const staleCutoff = new Date(
    new Date(pollStartedAt).getTime() -
      Math.max(config.flight.staleGraceSec, config.flight.pollSec * 2) * 1_000
  ).toISOString();
  const markStale = stmt(
    'UPDATE aircraft SET is_stale = 1 WHERE is_stale = 0 AND last_live_at < ?'
  );
  const retentionCutoff = new Date(
    Date.now() - config.flight.retentionMin * 60_000
  ).toISOString();
  const trailCutoff = new Date(
    Date.now() - config.flight.trailMin * 60_000
  ).toISOString();
  const prune = stmt('DELETE FROM aircraft WHERE last_live_at < ?');
  const pruneTracks = stmt(DELETE_OLD_TRACKS_SQL);

  const run = db.transaction((items: RescueAircraft[]) => {
    for (const ac of items) {
      upsert.run({
        icao24: ac.icao24,
        callsign: ac.callsign,
        registration: ac.registration ?? null,
        aircraftType: ac.aircraftType ?? null,
        operatorCategory: ac.operatorCategory,
        isPriorityRescue: ac.isPriorityRescue ? 1 : 0,
        lat: ac.lat,
        lon: ac.lon,
        altitudeFt: ac.altitudeFt,
        groundSpeedKt: ac.groundSpeedKt,
        verticalRateFpm: ac.verticalRateFpm,
        headingDeg: ac.headingDeg,
        distanceKm: ac.distanceToYkddKm,
        bearingDeg: ac.bearingToYkddDeg,
        isInbound: ac.isInboundToYkdd ? 1 : 0,
        isStale: ac.isStaleLastKnown ? 1 : 0,
        originLabel: ac.originLabel ?? null,
        destinationLabel: ac.destinationLabel ?? null,
        originCode: ac.originCode ?? null,
        destinationCode: ac.destinationCode ?? null,
        carrier: ac.carrier ?? null,
        isOnGround: ac.isOnGround ? 1 : 0,
        isStandby: ac.isStandby ? 1 : 0,
        lastSeenAt: ac.lastSeenAt,
      });
      insertTrack.run({
        icao24: ac.icao24,
        seenAt: ac.lastSeenAt,
        lat: ac.lat,
        lon: ac.lon,
      });
      // A provider may already supply a recent trail (used by mock mode);
      // persist it too so the tail survives a snapshot reload.
      for (const point of ac.trail) {
        insertTrack.run({
          icao24: ac.icao24,
          seenAt: point.seenAt,
          lat: point.lat,
          lon: point.lon,
        });
      }
    }
    markStale.run(staleCutoff);
    prune.run(retentionCutoff);
    pruneTracks.run(trailCutoff);
  });
  run(live);
  notifyChange();
  return live.length;
}

/* --------------------------------- Weather -------------------------------- */

interface WeatherRow {
  station_id: string;
  station_name: string;
  observed_at: string;
  temp_c: number | null;
  dewpoint_c: number | null;
  wind_dir_deg: number | null;
  wind_speed_kt: number | null;
  wind_gust_kt: number | null;
  visibility_km: number | null;
  qnh_hpa: number | null;
  flight_category: WeatherTelemetry['flightCategory'];
  raw_metar: string | null;
}

function mapWeather(row: WeatherRow): WeatherTelemetry {
  return {
    stationId: row.station_id,
    stationName: row.station_name,
    observedAt: row.observed_at,
    tempC: row.temp_c,
    dewpointC: row.dewpoint_c,
    windDirDeg: row.wind_dir_deg,
    windSpeedKt: row.wind_speed_kt,
    windGustKt: row.wind_gust_kt,
    visibilityKm: row.visibility_km,
    qnhHpa: row.qnh_hpa,
    flightCategory: row.flight_category,
    ...(row.raw_metar ? { rawMetar: row.raw_metar } : {}),
  };
}

const UPSERT_WEATHER_SQL = `
INSERT INTO weather (
  station_id, station_name, observed_at, temp_c, dewpoint_c, wind_dir_deg,
  wind_speed_kt, wind_gust_kt, visibility_km, qnh_hpa, flight_category,
  raw_metar, updated_at
) VALUES (
  @stationId, @stationName, @observedAt, @tempC, @dewpointC, @windDirDeg,
  @windSpeedKt, @windGustKt, @visibilityKm, @qnhHpa, @flightCategory,
  @rawMetar, @now
)
ON CONFLICT(station_id) DO UPDATE SET
  station_name    = excluded.station_name,
  observed_at     = excluded.observed_at,
  temp_c          = excluded.temp_c,
  dewpoint_c      = excluded.dewpoint_c,
  wind_dir_deg    = excluded.wind_dir_deg,
  wind_speed_kt   = excluded.wind_speed_kt,
  wind_gust_kt    = excluded.wind_gust_kt,
  visibility_km   = excluded.visibility_km,
  qnh_hpa         = excluded.qnh_hpa,
  flight_category = excluded.flight_category,
  raw_metar       = excluded.raw_metar,
  updated_at      = excluded.updated_at
`;

export function upsertWeather(items: WeatherTelemetry[]): number {
  if (items.length === 0) return 0;
  const db = getDb();
  const upsert = stmt(UPSERT_WEATHER_SQL);
  const now = new Date().toISOString();
  const run = db.transaction((records: WeatherTelemetry[]) => {
    for (const w of records) {
      upsert.run({
        stationId: w.stationId,
        stationName: w.stationName,
        observedAt: w.observedAt,
        tempC: w.tempC,
        dewpointC: w.dewpointC,
        windDirDeg: w.windDirDeg,
        windSpeedKt: w.windSpeedKt,
        windGustKt: w.windGustKt,
        visibilityKm: w.visibilityKm,
        qnhHpa: w.qnhHpa,
        flightCategory: w.flightCategory,
        rawMetar: w.rawMetar ?? null,
        now,
      });
    }
  });
  run(items);
  notifyChange();
  return items.length;
}

/* ---------------------------- Weather forecast ---------------------------- */

interface ForecastRow {
  location: string;
  issued_at: string;
  current_json: string | null;
  days_json: string;
  source: string;
}

const UPSERT_FORECAST_SQL = `
INSERT INTO weather_forecast (
  id, location, issued_at, current_json, days_json, source, updated_at
) VALUES (
  1, @location, @issuedAt, @currentJson, @daysJson, @source, @now
)
ON CONFLICT(id) DO UPDATE SET
  location     = excluded.location,
  issued_at    = excluded.issued_at,
  current_json = excluded.current_json,
  days_json    = excluded.days_json,
  source       = excluded.source,
  updated_at   = excluded.updated_at
`;

export function upsertForecast(forecast: WeatherForecast): void {
  stmt(UPSERT_FORECAST_SQL).run({
    location: forecast.location,
    issuedAt: forecast.issuedAt,
    currentJson: forecast.current ? JSON.stringify(forecast.current) : null,
    daysJson: JSON.stringify(forecast.days),
    source: forecast.source,
    now: new Date().toISOString(),
  });
  notifyChange();
}

export function getForecast(): WeatherForecast | null {
  const row = stmt(
    `SELECT location, issued_at, current_json, days_json, source
     FROM weather_forecast WHERE id = 1`
  ).get() as ForecastRow | undefined;
  if (!row) return null;

  let days: WeatherForecastDay[] = [];
  try {
    const parsed = JSON.parse(row.days_json) as unknown;
    if (Array.isArray(parsed)) days = parsed as WeatherForecastDay[];
  } catch {
    return null;
  }
  if (days.length === 0) return null;

  let current: WeatherCurrent | null = null;
  if (row.current_json) {
    try {
      const parsed = JSON.parse(row.current_json) as unknown;
      if (parsed && typeof parsed === 'object') current = parsed as WeatherCurrent;
    } catch {
      current = null;
    }
  }

  return {
    location: row.location,
    issuedAt: row.issued_at,
    source: row.source,
    current,
    days,
  };
}

/* ------------------------------- Fire danger ------------------------------ */

interface FireDangerRow {
  area: string;
  area_name: string;
  rating: string;
  behaviour_index: number | null;
  issued_at: string;
  forecast_for: string;
  tomorrow_rating: string | null;
  tomorrow_behaviour_index: number | null;
  tomorrow_forecast_for: string | null;
  source: string;
}

const UPSERT_FIRE_DANGER_SQL = `
INSERT INTO fire_danger (
  id, area, area_name, rating, behaviour_index, issued_at, forecast_for,
  tomorrow_rating, tomorrow_behaviour_index, tomorrow_forecast_for,
  source, updated_at
) VALUES (
  1, @area, @areaName, @rating, @behaviourIndex, @issuedAt, @forecastFor,
  @tomorrowRating, @tomorrowBehaviourIndex, @tomorrowForecastFor,
  @source, @now
)
ON CONFLICT(id) DO UPDATE SET
  area                      = excluded.area,
  area_name                 = excluded.area_name,
  rating                    = excluded.rating,
  behaviour_index           = excluded.behaviour_index,
  issued_at                 = excluded.issued_at,
  forecast_for              = excluded.forecast_for,
  tomorrow_rating           = excluded.tomorrow_rating,
  tomorrow_behaviour_index  = excluded.tomorrow_behaviour_index,
  tomorrow_forecast_for     = excluded.tomorrow_forecast_for,
  source                    = excluded.source,
  updated_at                = excluded.updated_at
`;

export function upsertFireDanger(rating: FireDangerRating): void {
  stmt(UPSERT_FIRE_DANGER_SQL).run({
    area: rating.area,
    areaName: rating.areaName,
    rating: rating.rating,
    behaviourIndex: rating.behaviourIndex,
    issuedAt: rating.issuedAt,
    forecastFor: rating.forecastFor,
    tomorrowRating: rating.tomorrow?.rating ?? null,
    tomorrowBehaviourIndex: rating.tomorrow?.behaviourIndex ?? null,
    tomorrowForecastFor: rating.tomorrow?.forecastFor ?? null,
    source: rating.source,
    now: new Date().toISOString(),
  });
  notifyChange();
}

export function getFireDanger(): FireDangerRating | null {
  const row = stmt(
    `SELECT area, area_name, rating, behaviour_index, issued_at, forecast_for,
            tomorrow_rating, tomorrow_behaviour_index, tomorrow_forecast_for, source
     FROM fire_danger WHERE id = 1`
  ).get() as FireDangerRow | undefined;
  if (!row) return null;
  return {
    area: row.area,
    areaName: row.area_name,
    rating: row.rating,
    behaviourIndex: row.behaviour_index,
    issuedAt: row.issued_at,
    forecastFor: row.forecast_for,
    tomorrow:
      row.tomorrow_rating && row.tomorrow_forecast_for
        ? {
            rating: row.tomorrow_rating,
            behaviourIndex: row.tomorrow_behaviour_index,
            forecastFor: row.tomorrow_forecast_for,
          }
        : null,
    source: row.source,
  };
}

/* -------------------------------- Movements ------------------------------- */

interface MovementRow {
  id: string;
  ident: string;
  direction: AirportMovement['direction'];
  aircraft_type: string | null;
  counterpart_icao: string | null;
  counterpart_label: string;
  scheduled_at: string;
  status: AirportMovement['status'];
  source: AirportMovement['source'] | null;
  url: string | null;
  updated_at: string;
}

function mapMovement(row: MovementRow): AirportMovement {
  return {
    id: row.id,
    ident: row.ident,
    direction: row.direction,
    ...(row.aircraft_type ? { aircraftType: row.aircraft_type } : {}),
    ...(row.counterpart_icao ? { counterpartIcao: row.counterpart_icao } : {}),
    counterpartLabel: row.counterpart_label,
    scheduledAt: row.scheduled_at,
    status: row.status,
    ...(row.source ? { source: row.source } : {}),
    ...(row.url ? { url: row.url } : {}),
    updatedAt: row.updated_at,
  };
}

const UPSERT_MOVEMENT_SQL = `
INSERT INTO movements (
  id, ident, direction, aircraft_type, counterpart_icao, counterpart_label,
  scheduled_at, status, source, url, updated_at
) VALUES (
  @id, @ident, @direction, @aircraftType, @counterpartIcao, @counterpartLabel,
  @scheduledAt, @status, @source, @url, @updatedAt
)
ON CONFLICT(id) DO UPDATE SET
  ident             = excluded.ident,
  direction         = excluded.direction,
  aircraft_type     = excluded.aircraft_type,
  counterpart_icao  = excluded.counterpart_icao,
  counterpart_label = excluded.counterpart_label,
  scheduled_at      = excluded.scheduled_at,
  status            = excluded.status,
  source            = excluded.source,
  url               = excluded.url,
  updated_at        = excluded.updated_at
`;

export function upsertMovements(items: AirportMovement[]): number {
  if (items.length === 0) return 0;
  const db = getDb();
  const upsert = stmt(UPSERT_MOVEMENT_SQL);
  const run = db.transaction((records: AirportMovement[]) => {
    for (const m of records) {
      upsert.run({
        id: m.id,
        ident: m.ident,
        direction: m.direction,
        aircraftType: m.aircraftType ?? null,
        counterpartIcao: m.counterpartIcao ?? null,
        counterpartLabel: m.counterpartLabel,
        scheduledAt: m.scheduledAt,
        status: m.status,
        source: m.source ?? null,
        url: m.url ?? null,
        updatedAt: m.updatedAt,
      });
    }
  });
  run(items);
  notifyChange();
  return items.length;
}

/** Remove ADS-B-derived fallback rows once the published board is healthy. */
export function deleteAdsbMovements(): number {
  const result = stmt("DELETE FROM movements WHERE source = 'adsb'").run();
  if (result.changes > 0) notifyChange();
  return result.changes;
}

/** How many ADS-B-derived movements are currently retained. */
export function countAdsbMovements(): number {
  const row = stmt(
    "SELECT COUNT(*) AS n FROM movements WHERE source = 'adsb' AND scheduled_at >= ?"
  ).get(new Date(Date.now() - 12 * 3_600_000).toISOString()) as { n: number };
  return row.n;
}

/**
 * True when the same airframe already has an observed movement of this
 * direction inside the look-back window. Prevents a process restart from
 * re-reporting an aircraft that is still sitting on the apron.
 */
export function hasRecentAdsbMovement(
  ident: string,
  direction: AirportMovement['direction'],
  windowMinutes = 180
): boolean {
  const from = new Date(Date.now() - windowMinutes * 60_000).toISOString();
  const row = stmt(
    `SELECT 1 AS hit FROM movements
     WHERE ident = ? AND direction = ? AND source = 'adsb' AND scheduled_at >= ?
     LIMIT 1`
  ).get(ident, direction, from) as { hit: number } | undefined;
  return row !== undefined;
}

/**
 * Movements inside the operational look-ahead window, plus anything that
 * departed in the last 15 minutes so the panel does not drop a flight the
 * moment it goes airborne.
 */
export function getUpcomingMovements(windowHours: number): AirportMovement[] {
  const from = new Date(Date.now() - 15 * 60_000).toISOString();
  const to = new Date(Date.now() + windowHours * 3_600_000).toISOString();
  return (
    stmt(
      `SELECT * FROM movements
       WHERE scheduled_at >= ? AND scheduled_at <= ? AND status != 'cancelled'
       ORDER BY scheduled_at ASC`
    ).all(from, to) as MovementRow[]
  ).map(mapMovement);
}

export function getMovementIdentsForTracking(
  behindMin = 30,
  aheadMin = 120
): string[] {
  const from = new Date(Date.now() - behindMin * 60_000).toISOString();
  const to = new Date(Date.now() + aheadMin * 60_000).toISOString();
  const rows = stmt(
    `SELECT DISTINCT ident FROM movements
     WHERE scheduled_at >= ? AND scheduled_at <= ?
       AND status IN ('scheduled', 'enroute', 'departed')
       AND (source IS NULL OR source != 'adsb')`
  ).all(from, to) as Array<{ ident: string }>;
  return rows
    .map((row) => row.ident.trim().toUpperCase())
    .filter((ident) => ident.length > 0);
}

/* ------------------------------- Feed health ------------------------------- */

export interface FeedHealthInput {
  source: string;
  label: string;
  ok: boolean;
  itemCount?: number;
  error?: string | null;
  staleAfterMs?: number;
}

const UPSERT_FEED_SQL = `
INSERT INTO feed_health (
  source, label, status, last_success_at, last_attempt_at, last_error,
  item_count, stale_after_ms, updated_at
) VALUES (
  @source, @label, @status, @lastSuccessAt, @lastAttemptAt, @lastError,
  @itemCount, @staleAfterMs, @now
)
ON CONFLICT(source) DO UPDATE SET
  label           = excluded.label,
  status          = excluded.status,
  last_success_at = COALESCE(excluded.last_success_at, feed_health.last_success_at),
  last_attempt_at = excluded.last_attempt_at,
  last_error      = excluded.last_error,
  updated_at      = excluded.updated_at,
  item_count      = excluded.item_count,
  stale_after_ms  = excluded.stale_after_ms
`;

export function recordFeedHealth(input: FeedHealthInput): void {
  const now = new Date().toISOString();
  stmt(UPSERT_FEED_SQL).run({
    source: input.source,
    label: input.label,
    status: input.ok ? 'ok' : 'error',
    lastSuccessAt: input.ok ? now : null,
    lastAttemptAt: now,
    lastError: input.ok ? null : (input.error ?? 'Unknown error'),
    itemCount: input.itemCount ?? 0,
    staleAfterMs: input.staleAfterMs ?? 900_000,
    now,
  });
  notifyChange();
}

export function ensureFeed(source: string, label: string, staleAfterMs: number): void {
  stmt(
    `INSERT INTO feed_health (source, label, status, item_count, stale_after_ms, updated_at)
     VALUES (?, ?, 'ok', 0, ?, ?)
     ON CONFLICT(source) DO UPDATE SET label = excluded.label, stale_after_ms = excluded.stale_after_ms`
  ).run(source, label, staleAfterMs, new Date().toISOString());
}

/** Drop a transient feed row (used when the ADS-B movement fallback ends). */
export function removeFeedHealth(source: string): void {
  const result = stmt('DELETE FROM feed_health WHERE source = ?').run(source);
  if (result.changes > 0) notifyChange();
}

interface FeedHealthRow {
  source: string;
  label: string;
  last_success_at: string | null;
  last_attempt_at: string | null;
  last_error: string | null;
  item_count: number;
  stale_after_ms: number;
}

export function getFeedHealth(): FeedHealth[] {
  const rows = stmt(
    'SELECT source, label, last_success_at, last_attempt_at, last_error, item_count, stale_after_ms FROM feed_health ORDER BY source'
  ).all() as FeedHealthRow[];
  const now = Date.now();
  return rows.map((row) => {
    const age = row.last_success_at
      ? now - new Date(row.last_success_at).getTime()
      : Number.POSITIVE_INFINITY;
    let status: FeedStatus = 'ok';
    if (row.last_error) status = 'error';
    else if (!row.last_success_at) status = 'error';
    else if (age > row.stale_after_ms) status = 'stale';
    return {
      source: row.source,
      label: row.label,
      status,
      lastSuccessAt: row.last_success_at,
      lastAttemptAt: row.last_attempt_at,
      lastError: row.last_error,
      itemCount: row.item_count,
    };
  });
}

/* --------------------------------- State ---------------------------------- */

function normaliseIdent(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function movementAirportCode(movement: {
  counterpartIcao?: string;
  counterpartLabel: string;
}): string {
  const labelCode = movement.counterpartLabel.match(/\(([A-Z0-9]{3,4})\)/)?.[1];
  if (labelCode) return labelCode;
  if (movement.counterpartIcao) return movement.counterpartIcao;
  return movement.counterpartLabel;
}

function movementRoute(movement: AirportMovement): AircraftRoute {
  const code = movementAirportCode(movement);
  return {
    direction: movement.direction,
    ...(movement.counterpartIcao ? { counterpartIcao: movement.counterpartIcao } : {}),
    counterpartLabel: movement.counterpartLabel,
    label: movement.direction === 'arrival' ? `${code} → YKDD` : `YKDD → ${code}`,
  };
}

export function getState(): DashboardState {
  const incidents = (
    stmt('SELECT * FROM incidents ORDER BY issued_at DESC LIMIT 250').all() as IncidentRow[]
  )
    .map(mapIncident)
    // Old deployments stored a wider scope. Drop anything outside the current
    // outer ring at read time so stale rows cannot reappear on the map.
    .filter((incident) => {
      if (!incident.geometry) return true;
      const distance = distanceToGeometryKm(incident.geometry, config.ykdd);
      return distance === null || distance <= config.flight.radiusKm;
    });

  const trailCutoff = new Date(
    Date.now() - config.flight.trailMin * 60_000
  ).toISOString();
  const trackRows = stmt(
    `SELECT icao24, seen_at, lat, lon FROM aircraft_tracks
     WHERE seen_at >= ? ORDER BY icao24 ASC, seen_at ASC`
  ).all(trailCutoff) as AircraftTrackRow[];
  const trails = new Map<string, AircraftTrackPoint[]>();
  for (const track of trackRows) {
    const list = trails.get(track.icao24) ?? [];
    list.push({ lat: track.lat, lon: track.lon, seenAt: track.seen_at });
    trails.set(track.icao24, list);
  }

  const aircraft = (
    stmt(
      `SELECT * FROM aircraft
       ORDER BY is_priority_rescue DESC, is_inbound DESC, distance_km ASC`
    ).all() as AircraftRow[]
  )
    .map((row) => mapAircraft(row, trails.get(row.icao24) ?? []))
    .filter((ac) => ac.distanceToYkddKm <= config.flight.radiusKm);

  const movements = getUpcomingMovements(config.schedule.windowHours);

  // Attach the scheduled FlightAware route to a live track when the callsign
  // matches the movement ident, so the map can show PER → YKDD / YKDD → PER.
  // ADS-B-derived rows have no counterpart, so they never supply a route.
  const routesByIdent = new Map<string, AircraftRoute>();
  for (const movement of movements) {
    if (movement.source === 'adsb') continue;
    const key = normaliseIdent(movement.ident);
    if (!routesByIdent.has(key)) routesByIdent.set(key, movementRoute(movement));
  }
  for (const ac of aircraft) {
    if (!ac.carrier) {
      const carrier = carrierFromCallsign(ac.callsign);
      if (carrier) ac.carrier = carrier;
    }
    const route = routesByIdent.get(normaliseIdent(ac.callsign));
    if (!route) continue;
    ac.route = route;
    if (!ac.originLabel) {
      ac.originLabel =
        route.direction === 'departure'
          ? config.ykdd.icao.toUpperCase()
          : route.counterpartLabel;
    }
    if (!ac.destinationLabel) {
      ac.destinationLabel =
        route.direction === 'departure'
          ? route.counterpartLabel
          : config.ykdd.icao.toUpperCase();
    }
    if (!ac.originCode) {
      ac.originCode =
        route.direction === 'departure'
          ? config.ykdd.icao.toUpperCase()
          : movementAirportCode({
              counterpartIcao: route.counterpartIcao,
              counterpartLabel: route.counterpartLabel,
            });
    }
    if (!ac.destinationCode) {
      ac.destinationCode =
        route.direction === 'departure'
          ? movementAirportCode({
              counterpartIcao: route.counterpartIcao,
              counterpartLabel: route.counterpartLabel,
            })
          : config.ykdd.icao.toUpperCase();
    }
  }

  // Aircraft sitting at YKDD waiting for a published departure. The board
  // knows the flight is due but a terrestrial receiver may not see an apron
  // transponder, so synthesise a clearly-marked standby marker at the apron.
  const liveIdents = new Set(aircraft.map((ac) => normaliseIdent(ac.callsign)));
  const nowMs = Date.now();
  let standbyCount = 0;
  for (const movement of movements) {
    if (standbyCount >= 4) break;
    if (movement.direction !== 'departure') continue;
    if (movement.source === 'adsb') continue;
    if (movement.status !== 'scheduled' && movement.status !== 'enroute') continue;
    const identKey = normaliseIdent(movement.ident);
    if (!identKey || liveIdents.has(identKey)) continue;
    const scheduledMs = Date.parse(movement.scheduledAt);
    if (!Number.isFinite(scheduledMs)) continue;
    if (
      scheduledMs < nowMs - 30 * 60_000 ||
      scheduledMs > nowMs + 8 * 3_600_000
    ) {
      continue;
    }

    const seed = [...identKey].reduce(
      (sum, char) => sum + char.charCodeAt(0),
      0
    );
    const parkingBearing = 30 + ((seed * 47) % 300);
    const parkingSpot = destinationPoint(
      config.ykdd,
      parkingBearing,
      0.09 + (seed % 4) * 0.02
    );
    const distanceKm = haversineKm(config.ykdd, parkingSpot);
    const route = movementRoute(movement);
    const operatorCategory = operatorCategoryFromCallsign(movement.ident);
    const carrier = carrierFromCallsign(movement.ident);
    const counterpartCode = movementAirportCode(movement);

    aircraft.push({
      icao24: `standby-${identKey.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      callsign: movement.ident,
      ...(movement.aircraftType ? { aircraftType: movement.aircraftType } : {}),
      ...(carrier ? { carrier } : {}),
      operatorCategory,
      isPriorityRescue:
        operatorCategory === 'rfds' ||
        operatorCategory === 'rescue_heli' ||
        operatorCategory === 'dfes_air',
      lat: Number(parkingSpot.lat.toFixed(5)),
      lon: Number(parkingSpot.lon.toFixed(5)),
      altitudeFt: 0,
      groundSpeedKt: 0,
      verticalRateFpm: null,
      headingDeg: null,
      distanceToYkddKm: Math.round(distanceKm * 10) / 10,
      bearingToYkddDeg:
        Math.round(initialBearingDeg(parkingSpot, config.ykdd) * 10) / 10,
      isInboundToYkdd: false,
      route,
      originLabel: config.ykdd.icao.toUpperCase(),
      destinationLabel: route.counterpartLabel,
      originCode: config.ykdd.icao.toUpperCase(),
      destinationCode: counterpartCode,
      isOnGround: true,
      isStandby: true,
      isStaleLastKnown: false,
      trail: [],
      lastSeenAt: movement.updatedAt,
    });
    liveIdents.add(identKey);
    standbyCount += 1;
  }

  const weather = (
    stmt('SELECT * FROM weather').all() as WeatherRow[]
  )
    .map(mapWeather)
    // Drop rows left behind by older, wider-scope deployments or by explicit
    // station lists that no longer include them.
    .filter((station) => config.weatherStations.includes(station.stationId));
  weather.sort((a, b) => {
    if (a.stationId === config.ykdd.icao) return -1;
    if (b.stationId === config.ykdd.icao) return 1;
    if (a.stationId === config.ynwn.icao) return -1;
    if (b.stationId === config.ynwn.icao) return 1;
    return a.stationId.localeCompare(b.stationId);
  });

  return {
    generatedAt: new Date().toISOString(),
    mockMode: config.mockMode,
    incidents,
    aircraft,
    movements,
    movementWindowHours: config.schedule.windowHours,
    weather,
    forecast: getForecast(),
    fireDanger: getFireDanger(),
    health: getFeedHealth(),
  };
}

/* --------------------------------- Pruning -------------------------------- */

export function pruneAll(): {
  incidents: number;
  aircraft: number;
  movements: number;
} {
  const unseenCutoff = new Date(
    Date.now() - config.incidentExpireHours * 3_600_000
  ).toISOString();
  const aircraftCutoff = new Date(
    Date.now() - config.flight.retentionMin * 60_000
  ).toISOString();
  const trailCutoff = new Date(
    Date.now() - config.flight.trailMin * 60_000
  ).toISOString();
  const movementCutoff = new Date(Date.now() - 12 * 3_600_000).toISOString();

  const incidents = stmt('DELETE FROM incidents WHERE last_seen_at < ?').run(
    unseenCutoff
  ).changes;
  const aircraft = stmt('DELETE FROM aircraft WHERE last_live_at < ?').run(
    aircraftCutoff
  ).changes;
  stmt(DELETE_OLD_TRACKS_SQL).run(trailCutoff);
  const movements = stmt('DELETE FROM movements WHERE scheduled_at < ?').run(
    movementCutoff
  ).changes;
  if (incidents || aircraft || movements) notifyChange();
  return { incidents, aircraft, movements };
}
