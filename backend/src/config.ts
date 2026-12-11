import 'dotenv/config';
import path from 'node:path';

function envString(name: string, fallback = ''): string {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const trimmed = raw.trim();
  return trimmed === '' ? fallback : trimmed;
}

function envNumber(name: string, fallback: number): number {
  const raw = envString(name);
  if (raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

function envBool(name: string, fallback: boolean): boolean {
  const raw = envString(name).toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  return fallback;
}

function envList(name: string, fallback: string[]): string[] {
  const raw = envString(name);
  if (raw === '') return fallback;
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

const dataDir = envString('DATA_DIR', path.resolve(process.cwd(), 'data'));

export const config = {
  env: envString('NODE_ENV', 'development'),
  port: envNumber('PORT', 3001),
  host: envString('HOST', '0.0.0.0'),
  logLevel: envString('LOG_LEVEL', 'info'),
  mockMode: envBool('MOCK_MODE', false),
  dataDir,
  dbPath: envString('DB_PATH', path.join(dataDir, 'ops.db')),
  incidentExpireHours: envNumber('INCIDENT_EXPIRE_HOURS', 24),
  allowedOrigins: envList('ALLOWED_ORIGINS', []),

  /** Primary anchor: Gudai-Darri / Koodaideri Mine Airport. */
  ykdd: {
    icao: 'YKDD',
    name: 'Gudai-Darri / Koodaideri Mine Airport',
    lat: envNumber('YKDD_LAT', -22.5043),
    lon: envNumber('YKDD_LON', 119.0768),
    runway: '12/30',
  },

  /** Closest aviation weather reference (Newman Airport). */
  ynwn: {
    icao: 'YNWN',
    name: 'Newman Airport',
    lat: -23.4178,
    lon: 119.803,
  },

  weatherStations: envList('WEATHER_STATIONS', [
    'YKDD',
    'YBRY',
    'YCHK',
    'YNWN',
    'YPPD',
    'YTEF',
  ]),

  flight: {
    pollSec: envNumber('FLIGHT_POLL_SEC', 15),
    retentionMin: envNumber('FLIGHT_RETENTION_MIN', 10),
    /** How much recent track history is kept for the aircraft tail, minutes. */
    trailMin: envNumber('FLIGHT_TRAIL_MIN', 20),
    /** Operational scope radius around YKDD, kilometres. */
    radiusKm: envNumber('FLIGHT_RADIUS_KM', 150),
    timeoutMs: envNumber('FLIGHT_API_TIMEOUT_MS', 12000),
    apiUrls: [
      envString(
        'FLIGHT_API_URL',
        'https://api.airplanes.live/v2/point/{lat}/{lon}/{radiusNm}'
      ),
      envString(
        'FLIGHT_API_FALLBACK_URL',
        'https://api.adsb.lol/v2/point/{lat}/{lon}/{radiusNm}'
      ),
    ].filter(Boolean),
  },

  emergency: {
    pollSec: envNumber('EMERGENCY_POLL_SEC', 180),
    /** Emergency WA public JSON API (incidents + warnings). */
    incidentsUrl: envString(
      'EMERGENCY_WA_INCIDENTS_URL',
      'https://api.emergency.wa.gov.au/v1/incidents'
    ),
    warningsUrl: envString(
      'EMERGENCY_WA_WARNINGS_URL',
      'https://api.emergency.wa.gov.au/v1/warnings'
    ),
    /** Optional BoM CAP/RSS warning feed. */
    bomFeedUrl: envString(
      'BOM_WA_WARNINGS_FEED_URL',
      'https://www.bom.gov.au/fwo/IDZ00060.warnings_wa.xml'
    ),
    timeoutMs: envNumber('EMERGENCY_FEED_TIMEOUT_MS', 15000),
    /** Only incidents within this radius of YKDD (or matching Pilbara text). */
    maxDistanceKm: envNumber('EMERGENCY_MAX_DISTANCE_KM', 300),
  },

  roads: {
    pollSec: envNumber('ROADS_POLL_SEC', 900),
    /** Main Roads WA WebEOC road incidents (public ArcGIS feature service). */
    mainRoadsUrl: envString(
      'MAIN_ROADS_URL',
      'https://services2.arcgis.com/cHGEnmsJ165IBJRM/arcgis/rest/services/WebEoc_RoadIncidents/FeatureServer/1/query'
    ),
    timeoutMs: envNumber('ROADS_FETCH_TIMEOUT_MS', 20000),
  },

  weather: {
    pollSec: envNumber('WEATHER_POLL_SEC', 600),
    urlTemplate: envString(
      'WEATHER_URL',
      'https://aviationweather.gov/api/data/metar?ids={ids}&format=json&hours=2'
    ),
    /**
     * Per-station raw METAR fallback. The public VATSIM mirror carries the
     * Australian ADACS reports (including YKDD) that aviationweather.gov omits.
     */
    fallbackUrlTemplate: envString(
      'WEATHER_FALLBACK_URL',
      'https://metar.vatsim.net/{id}'
    ),
    timeoutMs: envNumber('WEATHER_FETCH_TIMEOUT_MS', 15000),
  },

  /**
   * Scheduled IFR movements at YKDD. The only keyless source with upcoming
   * arrivals/departures for this private aerodrome is the public FlightAware
   * airport board, so this is a best-effort HTML scrape.
   */
  schedule: {
    enabled: envBool('SCHEDULE_ENABLED', true),
    pollSec: envNumber('SCHEDULE_POLL_SEC', 300),
    windowHours: envNumber('SCHEDULE_WINDOW_HOURS', 12),
    airport: envString('SCHEDULE_AIRPORT_ICAO', 'YKDD'),
    urlTemplate: envString(
      'FLIGHTAWARE_AIRPORT_URL',
      'https://www.flightaware.com/live/airport/{icao}'
    ),
    timeoutMs: envNumber('SCHEDULE_FETCH_TIMEOUT_MS', 20000),
  },
} as const;

export type AppConfig = typeof config;
