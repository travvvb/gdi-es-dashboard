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

  /** Only stations inside the 100 km ring are requested or displayed. */
  weatherStations: envList('WEATHER_STATIONS', ['YKDD', 'YBRY', 'YCHK']),

  flight: {
    pollSec: envNumber('FLIGHT_POLL_SEC', 15),
    retentionMin: envNumber('FLIGHT_RETENTION_MIN', 10),
    /** How much recent track history is kept for the aircraft tail, minutes. */
    trailMin: envNumber('FLIGHT_TRAIL_MIN', 20),
    /** Operational scope radius around YKDD, kilometres (outer range ring). */
    radiusKm: envNumber('FLIGHT_RADIUS_KM', 100),
    timeoutMs: envNumber('FLIGHT_API_TIMEOUT_MS', 12000),
    /**
     * Keyless ADS-B mirrors, polled concurrently and merged by ICAO address.
     * adsb.lol and adsb.fi are independent tar1090-style feeds. OpenSky is
     * polled on a slower cadence because anonymous access is rate-limited.
     */
    apiUrls: [
      envString(
        'FLIGHT_API_URL',
        'https://api.adsb.lol/v2/point/{lat}/{lon}/{radiusNm}'
      ),
      envString(
        'FLIGHT_API_FALLBACK_URL',
        'https://opendata.adsb.fi/api/v2/lat/{lat}/lon/{lon}/dist/{radiusNm}'
      ),
    ].filter(Boolean),
    /** Independent fallback with a different response shape and rate limit. */
    openskyUrl: envString(
      'FLIGHT_OPENSKY_URL',
      'https://opensky-network.org/api/states/all?lamin={lamin}&lomin={lomin}&lamax={lamax}&lomax={lomax}'
    ),
    openskyIntervalSec: envNumber('FLIGHT_OPENSKY_SEC', 300),
    /** How long a target missing from a poll stays "live" before LAST KNOWN. */
    staleGraceSec: envNumber('FLIGHT_STALE_GRACE_SEC', 90),
    /**
     * FlightAware per-tail live-track fallback. Community ADS-B has no
     * terrestrial receivers across much of the Pilbara, so locally important
     * aircraft (and current YKDD board flights) are polled from FlightAware's
     * public live-track endpoint and clipped to the 100 km ring.
     */
    flightawareTrackEnabled: envBool('FLIGHTAWARE_TRACK_ENABLED', true),
    flightawareTrackSec: envNumber('FLIGHTAWARE_TRACK_SEC', 60),
    flightawareWatch: envList('FLIGHTAWARE_WATCH', []),
    flightawareTrackUrl: envString(
      'FLIGHTAWARE_TRACK_URL',
      'https://www.flightaware.com/live/flight/{ident}'
    ),
    /** Public JSON poller behind the FlightAware flight page map. */
    flightawarePollUrl: envString(
      'FLIGHTAWARE_POLL_URL',
      'https://www.flightaware.com/ajax/trackpoll.rvt?token={token}&locale=en_US&summary=0'
    ),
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
    /** Strict radius: anything outside the outer 100 km ring is dropped. */
    maxDistanceKm: envNumber('EMERGENCY_MAX_DISTANCE_KM', 100),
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

  /**
   * Current fire danger rating. Emergency WA publishes the official WA fire
   * weather area ratings (day 0 = today) through the same public API as the
   * incident feed. YKDD falls in the Central Pilbara forecast area.
   */
  fireDanger: {
    pollSec: envNumber('FIRE_DANGER_POLL_SEC', 1800),
    url: envString(
      'FIRE_DANGER_URL',
      'https://api.emergency.wa.gov.au/v1/fire-danger-ratings'
    ),
    area: envString('FIRE_DANGER_AREA', 'WA_FW047'),
    areaName: envString('FIRE_DANGER_AREA_NAME', 'Central Pilbara'),
    timeoutMs: envNumber('FIRE_DANGER_TIMEOUT_MS', 20000),
  },

  /**
   * Satellite bushfire hotspots from MyFireWatch (Landgate). The public map
   * exposes a WMS layer rather than a queryable vector service, so the backend
   * renders the 100 km scope bounding box to a transparent PNG and serves it
   * through the API. The frontend clips it to the outer range ring.
   */
  hotspots: {
    pollSec: envNumber('HOTSPOTS_POLL_SEC', 300),
    wmsUrl: envString(
      'MYFIREWATCH_WMS_URL',
      'https://srss-ows-2.landgate.wa.gov.au/mapproxy/myfirewatch/service'
    ),
    /**
     * Default MyFireWatch layer(s): detected hotspots in the last 0-24 hours.
     * The public WMS does not expose a single 0-24h layer name reliably, so we
     * request the 0-12h and 12-24h layers together.
     */
    layer: envString(
      'MYFIREWATCH_LAYER',
      'layer7_fhs_last_0_12.shp,layer7_fhs_last_12_24.shp'
    ),
    timeoutMs: envNumber('HOTSPOTS_TIMEOUT_MS', 20000),
    imagePx: envNumber('HOTSPOTS_IMAGE_PX', 1024),
  },

  weather: {
    pollSec: envNumber('WEATHER_POLL_SEC', 600),
    urlTemplate: envString(
      'WEATHER_URL',
      'https://aviationweather.gov/api/data/metar?ids={ids}&format=json&hours=2'
    ),
    /**
     * Per-station raw METAR fallbacks, tried in order. The public VATSIM mirror
     * carries the Australian ADACS reports (including YKDD) that
     * aviationweather.gov omits; the AWC single-station endpoint and the NOAA
     * text archive are independent fallbacks for the larger Pilbara fields.
     */
    fallbackUrlTemplates: [
      envString('WEATHER_FALLBACK_URL', 'https://metar.vatsim.net/{id}'),
      envString(
        'WEATHER_FALLBACK_URL_2',
        'https://aviationweather.gov/api/data/metar?ids={id}&format=raw&hours=2'
      ),
      envString(
        'WEATHER_FALLBACK_URL_3',
        'https://tgftp.nws.noaa.gov/data/observations/metar/stations/{id}.TXT'
      ),
      envString('WEATHER_FALLBACK_URL_4', 'https://metar.vatsim.net/metar.php?id={id}'),
    ].filter(Boolean),
    /**
     * BoM publishes the same ADACS METARs (including YKDD) as a Western
     * Australia HTML board. It is a second batch source independent of both
     * aviationweather.gov and VATSIM, so one blocked host cannot blank the HUD.
     */
    bomUrl: envString(
      'WEATHER_BOM_URL',
      'https://www.bom.gov.au/aviation/php/process.php'
    ),
    bomState: envString('WEATHER_BOM_STATE', 'Western-Australia'),
    timeoutMs: envNumber('WEATHER_FETCH_TIMEOUT_MS', 15000),
  },

  /**
   * Daily area forecast for the YKDD coordinates. Open-Meteo is keyless and
   * returns WMO codes, temperature range, rain probability and peak wind for
   * the aerodrome; the BoM public API blocks non-browser clients.
   */
  forecast: {
    pollSec: envNumber('FORECAST_POLL_SEC', 1800),
    urlTemplate: envString(
      'FORECAST_URL',
      'https://api.open-meteo.com/v1/forecast?latitude={lat}&longitude={lon}&daily=weather_code,temperature_2m_min,temperature_2m_max,precipitation_probability_max,precipitation_sum,wind_speed_10m_max,wind_direction_10m_dominant&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,is_day&timezone=Australia%2FPerth&forecast_days={days}&wind_speed_unit=kn'
    ),
    days: envNumber('FORECAST_DAYS', 4),
    timeoutMs: envNumber('FORECAST_TIMEOUT_MS', 15000),
  },

  /**
   * Scheduled IFR movements at YKDD. The only keyless source with upcoming
   * arrivals/departures for this private aerodrome is the public FlightAware
   * airport board, so this is a best-effort HTML scrape. When the board is
   * unavailable (Cloudflare 503, layout change) the ADS-B worker derives
   * observed movements from ground/air transitions at YKDD instead.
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
    /** Alternate host, tried when the primary board returns an error. */
    fallbackUrlTemplate: envString(
      'FLIGHTAWARE_AIRPORT_FALLBACK_URL',
      'https://flightaware.com/live/airport/{icao}'
    ),
    /** Derive observed movements from ADS-B while FlightAware is unavailable. */
    adsbFallback: envBool('SCHEDULE_ADSB_FALLBACK', true),
    timeoutMs: envNumber('SCHEDULE_FETCH_TIMEOUT_MS', 20000),
  },
} as const;

export type AppConfig = typeof config;
