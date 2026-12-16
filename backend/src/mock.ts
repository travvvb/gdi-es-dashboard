/**
 * MOCK_MODE seed + simulator.
 *
 * Gives reviewers a fully populated, moving Pilbara picture
 * without touching upstream feeds. Real workers are not started in this mode.
 */
import { config } from './config';
import {
  ensureFeed,
  recordFeedHealth,
  syncAircraft,
  upsertFireDanger,
  upsertForecast,
  upsertIncidents,
  upsertMovements,
  upsertWeather,
} from './db';
import type { IncidentRecord } from './db';
import type {
  AirportMovement,
  FireDangerRating,
  OperatorCategory,
  RescueAircraft,
  WeatherForecast,
  WeatherTelemetry,
} from './schema';
import {
  circlePolygon,
  destinationPoint,
  haversineKm,
  initialBearingDeg,
} from './utils/geo';
import type { LatLon } from './utils/geo';
import { hashText } from './utils/hash';
import { metarToTelemetry } from './utils/metar';

const ykdd: LatLon = { lat: config.ykdd.lat, lon: config.ykdd.lon };
const TICK_MS = 5000;
const INBOUND_ANGLE_TOLERANCE_DEG = 15;

const FEEDS = [
  { source: 'adsb', label: 'ADS-B · 3 mirrors merged', staleAfterMs: 120_000 },
  { source: 'emergency_wa', label: 'Emergency WA', staleAfterMs: 600_000 },
  { source: 'emergency_wa_fire_danger', label: 'Fire danger · Central Pilbara', staleAfterMs: 3_600_000 },
  { source: 'bom_warning', label: 'BoM WA warnings', staleAfterMs: 600_000 },
  { source: 'main_roads_wa', label: 'Main Roads WA', staleAfterMs: 1_800_000 },
  { source: 'bom_weather', label: 'METAR · YKDD / Pilbara', staleAfterMs: 900_000 },
  { source: 'weather_forecast', label: 'Forecast · YKDD 4-day', staleAfterMs: 3_600_000 },
  {
    source: 'flightaware_schedule',
    label: 'FlightAware · YKDD movements',
    staleAfterMs: 900_000,
  },
] as const;

/* ---------------------------------- Incidents --------------------------------- */

function incident(
  partial: Omit<IncidentRecord, 'contentHash' | 'updatedAt'> & { updatedAt?: string }
): IncidentRecord {
  const updatedAt =
    partial.updatedAt ?? new Date(Date.now() - 12 * 60_000).toISOString();
  return {
    ...partial,
    updatedAt,
    contentHash: hashText(
      `${partial.id}|${partial.title}|${partial.severity}|${partial.locationLabel}`
    ),
  };
}

const now = Date.now();
const iso = (minutesAgo: number): string =>
  new Date(now - minutesAgo * 60_000).toISOString();

function buildMockIncidents(): IncidentRecord[] {
  const karijini = { lat: -22.47, lon: 118.55 };
  const jigalong = { lat: -23.36, lon: 120.78 };
  const highway = { lat: -23.12, lon: 119.52 };

  const incidents: IncidentRecord[] = [
    incident({
      id: 'mock-fire-karijini',
      source: 'emergency_wa',
      category: 'fire',
      title: 'Bushfire Advice — Karijini National Park',
      summary:
        'DFES advises a bushfire is burning in inaccessible terrain within Karijini National Park, approximately 55 km west of the Gudai-Darri access road. No threat to the mine site or YKDD at this time. Smoke may affect low-level visual operations in the western corridor. Monitor conditions and report any smoke sighted on approach.',
      severity: 'watch',
      geometry: circlePolygon(karijini, 12, 72),
      locationLabel: 'Karijini National Park, WA',
      issuedAt: iso(52),
      updatedAt: iso(9),
      url: 'https://www.emergency.wa.gov.au/',
    }),
    incident({
      id: 'mock-weather-east-pilbara',
      source: 'bom_warning',
      category: 'cyclone_storm',
      title: 'Severe Weather Warning — East Pilbara',
      summary:
        'BoM warns of severe thunderstorms with damaging wind gusts to 100 km/h and heavy rainfall across the East Pilbara. Localised flash flooding possible on unsealed roads. Aviation interest: expect embedded CB, moderate turbulence below 15,000 ft and reduced visibility in heavy precipitation.',
      severity: 'watch',
      geometry: circlePolygon({ lat: -22.35, lon: 119.8 }, 30, 96),
      locationLabel: 'East Pilbara, WA',
      issuedAt: iso(140),
      updatedAt: iso(25),
      url: 'http://www.bom.gov.au/wa/warnings/',
    }),
    incident({
      id: 'mock-flood-gnh',
      source: 'main_roads_wa',
      category: 'flood_road',
      title: 'Flood Watch — Great Northern Highway near Newman',
      summary:
        'Main Roads advises water over the carriageway on Great Northern Highway approximately 28 km north of Newman. Speed restrictions in place; heavy vehicles should expect delays of 20–30 minutes. Do not attempt to cross flooded sections. Mine haulage operators should consider the Roy Hill bypass.',
      severity: 'advisory',
      geometry: { type: 'Point', coordinates: [highway.lon, highway.lat] },
      locationLabel: 'Great Northern Hwy (Pilbara)',
      issuedAt: iso(88),
      updatedAt: iso(21),
      url: 'https://www.mainroads.wa.gov.au/traffic-travel/road-information/travel-map/',
    }),
    incident({
      id: 'mock-medical-jigalong',
      source: 'emergency_wa',
      category: 'medical_rescue',
      title: 'Medical Rescue — RFDS tasked to Jigalong',
      summary:
        'RFDS aircraft tasked for an urgent medical retrieval from Jigalong community. Expect low-level arrival and departure in the YKDD corridor, possible diversion via Newman. Keep the apron and approach paths clear; monitor CTAF 126.9 and the company channel.',
      severity: 'emergency',
      geometry: { type: 'Point', coordinates: [jigalong.lon, jigalong.lat] },
      locationLabel: 'Jigalong, WA',
      issuedAt: iso(6),
      updatedAt: iso(2),
      url: 'https://www.emergency.wa.gov.au/',
    }),
  ];

  return incidents;
}

/* --------------------------------- Aircraft ---------------------------------- */

interface SimState {
  pos: LatLon;
  altFt: number;
}

const rfdsSim: SimState = {
  pos: destinationPoint(ykdd, 315, 45),
  altFt: 12_500,
};
const heliSim: SimState = {
  pos: destinationPoint(ykdd, 150, 78),
  altFt: 3_400,
};
const fokkerSim: SimState = {
  pos: destinationPoint(ykdd, 123, 1.5),
  altFt: 1_600,
};
const staleSim: LatLon = destinationPoint(ykdd, 55, 32);

interface SimAircraft {
  base: Omit<
    RescueAircraft,
    | 'lat'
    | 'lon'
    | 'altitudeFt'
    | 'groundSpeedKt'
    | 'verticalRateFpm'
    | 'headingDeg'
    | 'distanceToYkddKm'
    | 'bearingToYkddDeg'
    | 'isInboundToYkdd'
    | 'isStaleLastKnown'
    | 'isOnGround'
    | 'isStandby'
    | 'trail'
    | 'lastSeenAt'
  >;
  operatorCategory: OperatorCategory;
}

const RFDS_BASE: SimAircraft['base'] = {
  icao24: '7c4a2e',
  callsign: 'FD421',
  registration: 'VH-FDN',
  aircraftType: 'Pilatus PC-12/47E',
  operatorCategory: 'rfds',
  isPriorityRescue: true,
  carrier: 'RFDS',
  originLabel: 'Newman Airport (YNWN)',
  destinationLabel: 'Gudai-Darri (YKDD)',
  originCode: 'YNWN',
  destinationCode: 'YKDD',
};

const HELI_BASE: SimAircraft['base'] = {
  icao24: '7c1b93',
  callsign: 'RESQ651',
  registration: 'VH-WAQ',
  aircraftType: 'AW139',
  operatorCategory: 'rescue_heli',
  isPriorityRescue: true,
  carrier: 'RESCUE',
  originLabel: 'Newman Airport (YNWN)',
  destinationLabel: 'Gudai-Darri (YKDD)',
  originCode: 'YNWN',
  destinationCode: 'YKDD',
};

const FOKKER_BASE: SimAircraft['base'] = {
  icao24: '7c6d11',
  callsign: 'NWK812',
  registration: 'VH-NQE',
  aircraftType: 'Fokker 100',
  operatorCategory: 'commercial_fifo',
  isPriorityRescue: false,
  carrier: 'NETWORK',
  originLabel: 'Gudai-Darri (YKDD)',
  destinationLabel: 'Perth Intl (PER)',
  originCode: 'YKDD',
  destinationCode: 'PER',
  route: {
    direction: 'departure',
    counterpartIcao: 'YPPH',
    counterpartLabel: 'Perth Intl (PER)',
    label: 'YKDD → PER',
  },
};

const STALE_BASE: SimAircraft['base'] = {
  icao24: '7c9f04',
  callsign: 'NWK274',
  registration: 'VH-NQY',
  aircraftType: 'Fokker 100',
  operatorCategory: 'commercial_fifo',
  isPriorityRescue: false,
  carrier: 'NETWORK',
  originLabel: 'Perth Intl (PER)',
  destinationLabel: 'Gudai-Darri (YKDD)',
  originCode: 'PER',
  destinationCode: 'YKDD',
  route: {
    direction: 'arrival',
    counterpartIcao: 'YPPH',
    counterpartLabel: 'Perth Intl (PER)',
    label: 'PER → YKDD',
  },
};

const STANDBY_BASE: SimAircraft['base'] = {
  icao24: 'standby-nwk820',
  callsign: 'NWK820',
  registration: 'VH-NQZ',
  aircraftType: 'Fokker 100',
  operatorCategory: 'commercial_fifo',
  isPriorityRescue: false,
  carrier: 'NETWORK',
  originLabel: 'Gudai-Darri (YKDD)',
  destinationLabel: 'Perth Intl (PER)',
  originCode: 'YKDD',
  destinationCode: 'PER',
  route: {
    direction: 'departure',
    counterpartIcao: 'YPPH',
    counterpartLabel: 'Perth Intl (PER)',
    label: 'YKDD → PER',
  },
};

function finalise(
  base: SimAircraft['base'],
  pos: LatLon,
  altitudeFt: number | null,
  groundSpeedKt: number | null,
  verticalRateFpm: number | null,
  headingDeg: number | null,
  seenAt: Date,
  stale: boolean
): RescueAircraft {
  const distance = haversineKm(ykdd, pos);
  const bearing = initialBearingDeg(pos, ykdd);
  // Only mark inbound/enroute when the simulated route is a confirmed arrival to YKDD.
  // Only mark inbound/enroute when the simulated route is a confirmed arrival to YKDD.
  const inbound =
    !stale &&
    altitudeFt !== 0 &&
    base.route?.direction === 'arrival' &&
    (base.destinationCode === config.ykdd.icao.toUpperCase() ||
      base.destinationLabel === config.ykdd.icao.toUpperCase());

  const trail = headingDeg === null
    ? []
    : Array.from({ length: 8 }, (_, index) => {
        const stepsBack = 8 - index;
        const point = destinationPoint(
          { lat: pos.lat, lon: pos.lon },
          (headingDeg + 180) % 360,
          stepsBack * 2
        );
        return {
          lat: Number(point.lat.toFixed(5)),
          lon: Number(point.lon.toFixed(5)),
          seenAt: new Date(seenAt.getTime() - stepsBack * 30_000).toISOString(),
        };
      });

  return {
    ...base,
    lat: Number(pos.lat.toFixed(5)),
    lon: Number(pos.lon.toFixed(5)),
    altitudeFt: altitudeFt === null ? null : Math.round(altitudeFt),
    groundSpeedKt,
    verticalRateFpm,
    headingDeg: headingDeg === null ? null : Math.round(headingDeg),
    distanceToYkddKm: Math.round(distance * 10) / 10,
    bearingToYkddDeg: Math.round(bearing * 10) / 10,
    isInboundToYkdd: inbound,
    isOnGround: altitudeFt === 0,
    isStandby: altitudeFt === 0,
    isStaleLastKnown: stale,
    trail,
    lastSeenAt: seenAt.toISOString(),
  };
}

function buildMockAircraft(seenAt: Date): RescueAircraft[] {
  // RFDS PC-12: 45 km NW, tracking direct to YKDD, ~900 fpm down.
  const rfdsBearing = initialBearingDeg(rfdsSim.pos, ykdd);
  rfdsSim.pos = destinationPoint(rfdsSim.pos, rfdsBearing, 0.62);
  rfdsSim.altFt -= 75;
  if (haversineKm(rfdsSim.pos, ykdd) < 4 || rfdsSim.altFt < 5_000) {
    rfdsSim.pos = destinationPoint(ykdd, 315, 45);
    rfdsSim.altFt = 12_500;
  }

  // Rescue helicopter from the Newman side, low level, direct.
  const heliBearing = initialBearingDeg(heliSim.pos, ykdd);
  heliSim.pos = destinationPoint(heliSim.pos, heliBearing, 0.34);
  if (haversineKm(heliSim.pos, ykdd) < 5) {
    heliSim.pos = destinationPoint(ykdd, 150, 78);
  }

  // FIFO Fokker 100 departing on runway 12, climbing out to the south-east.
  fokkerSim.pos = destinationPoint(fokkerSim.pos, 123, 0.78);
  fokkerSim.altFt = Math.min(35_000, fokkerSim.altFt + 220);
  if (haversineKm(fokkerSim.pos, ykdd) > 135) {
    fokkerSim.pos = destinationPoint(ykdd, 123, 1.5);
    fokkerSim.altFt = 1_600;
  }

  const staleSeenAt = new Date(seenAt.getTime() - 6 * 60_000);

  return [
    finalise(RFDS_BASE, rfdsSim.pos, rfdsSim.altFt, 210, -900, rfdsBearing, seenAt, false),
    finalise(HELI_BASE, heliSim.pos, heliSim.altFt, 128, 0, heliBearing, seenAt, false),
    finalise(FOKKER_BASE, fokkerSim.pos, fokkerSim.altFt, 290, 2_640, 123, seenAt, false),
    finalise(STALE_BASE, staleSim, 4_500, 105, 0, 240, staleSeenAt, true),
    finalise(
      STANDBY_BASE,
      destinationPoint(ykdd, 42, 0.12),
      0,
      0,
      0,
      null,
      seenAt,
      false
    ),
  ];
}

/* ----------------------------------- Weather --------------------------------- */

function buildMockWeather(): WeatherTelemetry[] {
  return [
    metarToTelemetry(
      'YKDD 110830Z 15006KT 9999 NCD 37/13 Q1009',
      'Gudai-Darri Mine Airport',
      'YKDD'
    ),
    metarToTelemetry(
      'YBRY 110830Z 34008KT 9999 NCD 35/13 Q1011',
      'Barimunya Airport',
      'YBRY'
    ),
    metarToTelemetry(
      'YCHK 110830Z 05007KT 9999 NCD 36/12 Q1010',
      'Christmas Creek Airport',
      'YCHK'
    ),
  ].map((w) => ({
    ...w,
    observedAt: new Date(Date.now() - 18 * 60_000).toISOString(),
  }));
}

/* --------------------------------- Forecast ---------------------------------- */

/** AWST calendar date for a day offset from now (WA is UTC+8 all year). */
function awstDate(offsetDays: number): string {
  return new Date(Date.now() + 8 * 3_600_000 + offsetDays * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

function buildMockForecast(): WeatherForecast {
  return {
    location: 'YKDD · Gudai-Darri Mine Airport',
    issuedAt: new Date(Date.now() - 26 * 60_000).toISOString(),
    source: 'Open-Meteo (simulated)',
    current: {
      observedAt: new Date(Date.now() - 8 * 60_000).toISOString(),
      tempC: 41.2,
      apparentTempC: 43.6,
      humidityPct: 18,
      windDirDeg: 290,
      windSpeedKt: 14.2,
      windGustKt: 22.0,
      precipitationMm: 0,
      code: 0,
      summary: 'Clear',
    },
    days: [
      {
        date: awstDate(0),
        code: 0,
        summary: 'Clear',
        minTempC: 27.4,
        maxTempC: 42.7,
        rainChancePct: 10,
        rainMm: 0,
        windDirDeg: 290,
        windSpeedKt: 13.7,
      },
      {
        date: awstDate(1),
        code: 1,
        summary: 'Mainly clear',
        minTempC: 28.5,
        maxTempC: 45.1,
        rainChancePct: 0,
        rainMm: 0,
        windDirDeg: 287,
        windSpeedKt: 10.3,
      },
      {
        date: awstDate(2),
        code: 2,
        summary: 'Partly cloudy',
        minTempC: 29.3,
        maxTempC: 45.7,
        rainChancePct: 2,
        rainMm: 0,
        windDirDeg: 285,
        windSpeedKt: 15.6,
      },
      {
        date: awstDate(3),
        code: 51,
        summary: 'Drizzle',
        minTempC: 26.0,
        maxTempC: 42.2,
        rainChancePct: 18,
        rainMm: 0.6,
        windDirDeg: 1,
        windSpeedKt: 9.4,
      },
    ],
  };
}

/* -------------------------------- Fire danger -------------------------------- */

function buildMockFireDanger(): FireDangerRating {
  const issued = new Date(Date.now() - 12 * 3_600_000).toISOString();
  const forecastFor = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
  const tomorrowFor = new Date(Date.now() + 8 * 3_600_000 + 86_400_000)
    .toISOString()
    .slice(0, 10);
  return {
    area: 'WA_FW047',
    areaName: 'Central Pilbara',
    rating: 'High',
    behaviourIndex: 27,
    issuedAt: issued,
    forecastFor,
    tomorrow: {
      rating: 'Extreme',
      behaviourIndex: 48,
      forecastFor: tomorrowFor,
    },
    source: 'Emergency WA (simulated)',
  };
}

/* ---------------------------------- Movements --------------------------------- */

function buildMockMovements(): AirportMovement[] {
  const at = (minutesAhead: number): string =>
    new Date(Date.now() + minutesAhead * 60_000).toISOString();
  const stamp = new Date().toISOString();

  return [
    {
      id: 'NWK812-departure-mock',
      ident: 'NWK812',
      direction: 'departure',
      aircraftType: 'F100',
      counterpartIcao: 'YPPH',
      counterpartLabel: 'Perth Intl (PER)',
      scheduledAt: at(45),
      status: 'scheduled',
      url: 'https://www.flightaware.com/live/airport/YKDD',
      updatedAt: stamp,
    },
    {
      id: 'NWK820-departure-mock',
      ident: 'NWK820',
      direction: 'departure',
      aircraftType: 'F100',
      counterpartIcao: 'YPPH',
      counterpartLabel: 'Perth Intl (PER)',
      scheduledAt: at(125),
      status: 'scheduled',
      url: 'https://www.flightaware.com/live/airport/YKDD',
      updatedAt: stamp,
    },
    {
      id: 'NWK274-arrival-mock',
      ident: 'NWK274',
      direction: 'arrival',
      aircraftType: 'F100',
      counterpartIcao: 'YPPH',
      counterpartLabel: 'Perth Intl (PER)',
      scheduledAt: at(170),
      status: 'scheduled',
      url: 'https://www.flightaware.com/live/airport/YKDD',
      updatedAt: stamp,
    },
  ];
}

/* --------------------------------- Simulation -------------------------------- */

let timer: NodeJS.Timeout | null = null;
let seeded = false;

function tick(): void {
  const seenAt = new Date();
  const pollStartedAt = seenAt.toISOString();
  const aircraft = buildMockAircraft(seenAt);
  syncAircraft(aircraft, pollStartedAt);

  for (const feed of FEEDS) {
    ensureFeed(feed.source, feed.label, feed.staleAfterMs);
    const count =
      feed.source === 'adsb'
        ? aircraft.length
        : feed.source === 'bom_weather'
          ? 6
          : feed.source === 'weather_forecast'
            ? 4
            : feed.source === 'emergency_wa'
              ? 2
              : feed.source === 'flightaware_schedule'
                ? 3
                : 1;
    recordFeedHealth({
      source: feed.source,
      label: feed.label,
      ok: true,
      itemCount: count,
      staleAfterMs: feed.staleAfterMs,
    });
  }
}

export function startMockMode(): () => void {
  if (!seeded) {
    upsertIncidents(buildMockIncidents());
    upsertWeather(buildMockWeather());
    upsertForecast(buildMockForecast());
    upsertFireDanger(buildMockFireDanger());
    upsertMovements(buildMockMovements());
    seeded = true;
  }
  tick();
  timer = setInterval(tick, TICK_MS);
  timer.unref?.();
  return () => {
    if (timer) clearInterval(timer);
    timer = null;
  };
}
