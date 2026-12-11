/**
 * Minimal, dependency-free METAR parser + flight category calculation.
 * Designed for YNWN / YPPD / YTEF style Australian METARs but tolerant of
 * most ICAO forms.
 */
import type { FlightCategory, WeatherTelemetry } from '../schema';

export interface ParsedMetar {
  stationId: string | null;
  observedAt: string | null;
  tempC: number | null;
  dewpointC: number | null;
  windDirDeg: number | null;
  windSpeedKt: number | null;
  windGustKt: number | null;
  visibilityKm: number | null;
  ceilingFt: number | null;
  qnhHpa: number | null;
  flightCategory: FlightCategory;
}

function toNumber(value: string | undefined): number | null {
  if (value === undefined) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function signedTemp(token: string): number | null {
  if (!token) return null;
  if (token.startsWith('M')) {
    const n = Number(token.slice(1));
    return Number.isFinite(n) ? -n : null;
  }
  const n = Number(token);
  return Number.isFinite(n) ? n : null;
}

/** Build an ISO timestamp from a METAR DDHHMMZ group, anchored to `now`. */
export function metarTimeToIso(
  ddhhnn: string,
  now: Date = new Date()
): string | null {
  const match = /^(\d{2})(\d{2})(\d{2})Z?$/.exec(ddhhnn.trim());
  if (!match) return null;
  const day = Number(match[1]);
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (day < 1 || day > 31 || hour > 23 || minute > 59) return null;

  const candidate = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, hour, minute, 0)
  );
  // METAR day rolls over at month boundaries: if the observation appears to be
  // in the future, it belongs to the previous month.
  if (candidate.getTime() > now.getTime() + 3 * 60 * 60 * 1000) {
    candidate.setUTCMonth(candidate.getUTCMonth() - 1);
  }
  return candidate.toISOString();
}

/**
 * ICAO flight category from visibility (km) and ceiling (ft AGL).
 * LIFR: vis < 1 SM or ceiling < 500 ft
 * IFR : vis < 3 SM or ceiling < 1000 ft
 * MVFR: vis < 5 SM or ceiling < 3000 ft
 */
export function computeFlightCategory(
  visibilityKm: number | null,
  ceilingFt: number | null
): FlightCategory {
  if (visibilityKm === null && ceilingFt === null) return 'UNKNOWN';
  const vis = visibilityKm ?? 10;
  const ceiling = ceilingFt ?? 20000;
  if (vis < 1.609 || ceiling < 500) return 'LIFR';
  if (vis < 4.828 || ceiling < 1000) return 'IFR';
  if (vis < 8.047 || ceiling < 3000) return 'MVFR';
  return 'VFR';
}

const CLOUD_RE = /^(FEW|SCT|BKN|OVC|VV)(\d{3}|\/\/\/)(CB|TCU)?$/;
const WIND_RE = /^(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)$/;
const TEMP_RE = /^(M?\d{2})\/(M?\d{2})$/;

export function parseMetar(raw: string, fallbackStation = ''): ParsedMetar {
  const text = raw.replace(/\s+/g, ' ').trim();
  const tokens = text.split(' ');
  const result: ParsedMetar = {
    stationId: null,
    observedAt: null,
    tempC: null,
    dewpointC: null,
    windDirDeg: null,
    windSpeedKt: null,
    windGustKt: null,
    visibilityKm: null,
    ceilingFt: null,
    qnhHpa: null,
    flightCategory: 'UNKNOWN',
  };

  if (tokens.length === 0) return result;

  if (/^[A-Z]{4}$/.test(tokens[0])) {
    result.stationId = tokens[0];
  } else if (fallbackStation) {
    result.stationId = fallbackStation.toUpperCase();
  }

  const timeToken = tokens.find((t) => /^\d{6}Z$/.test(t));
  if (timeToken) {
    result.observedAt = metarTimeToIso(timeToken.replace(/Z$/, ''));
  }

  let i = 0;
  for (; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === 'AUTO' || token === 'COR' || token === 'NIL') continue;

    const wind = WIND_RE.exec(token);
    if (wind && result.windSpeedKt === null) {
      const unit = wind[4];
      const factor = unit === 'MPS' ? 1.94384 : 1;
      result.windDirDeg = wind[1] === 'VRB' ? null : Math.round(Number(wind[1]) % 360);
      result.windSpeedKt = Math.round(Number(wind[2]) * factor);
      result.windGustKt = wind[3] ? Math.round(Number(wind[3]) * factor) : null;
      continue;
    }

    if (token === 'CAVOK') {
      result.visibilityKm = 10;
      continue;
    }

    const cloud = CLOUD_RE.exec(token);
    if (cloud) {
      const height = cloud[2];
      if (height !== '///' && (cloud[1] === 'BKN' || cloud[1] === 'OVC' || cloud[1] === 'VV')) {
        const base = Number(height) * 100;
        if (result.ceilingFt === null || base < result.ceilingFt) {
          result.ceilingFt = base;
        }
      }
      continue;
    }

    const temp = TEMP_RE.exec(token);
    if (temp && result.tempC === null) {
      result.tempC = signedTemp(temp[1]);
      result.dewpointC = signedTemp(temp[2]);
      continue;
    }

    const qnh = /^Q(\d{4})$/.exec(token);
    if (qnh) {
      result.qnhHpa = Number(qnh[1]);
      continue;
    }
    const altimeter = /^A(\d{4})$/.exec(token);
    if (altimeter) {
      result.qnhHpa = Math.round(Number(altimeter[1]) * 0.01 * 33.8639 * 10) / 10;
      continue;
    }

    const smVis = /^P?(\d{1,2})SM$/.exec(token);
    if (smVis && result.visibilityKm === null) {
      result.visibilityKm = Number(smVis[1]) * 1.60934;
      continue;
    }
    const fracVis = /^(\d)\/(\d)SM$/.exec(token);
    if (fracVis && result.visibilityKm === null) {
      result.visibilityKm = (Number(fracVis[1]) / Number(fracVis[2])) * 1.60934;
      continue;
    }

    if (/^\d{4}$/.test(token) && result.visibilityKm === null) {
      const meters = Number(token);
      if (meters >= 0 && meters <= 9999) {
        result.visibilityKm = meters === 9999 ? 10 : meters / 1000;
        continue;
      }
    }
  }

  result.flightCategory = computeFlightCategory(
    result.visibilityKm,
    result.ceilingFt
  );
  return result;
}

/** Convert a parsed METAR into the shared WeatherTelemetry contract. */
export function metarToTelemetry(
  raw: string,
  stationName: string,
  fallbackStation = ''
): WeatherTelemetry {
  const parsed = parseMetar(raw, fallbackStation);
  const stationId = (parsed.stationId ?? fallbackStation ?? 'UNKNOWN').toUpperCase();
  return {
    stationId,
    stationName,
    observedAt: parsed.observedAt ?? new Date().toISOString(),
    tempC: parsed.tempC,
    dewpointC: parsed.dewpointC,
    windDirDeg: parsed.windDirDeg,
    windSpeedKt: parsed.windSpeedKt,
    windGustKt: parsed.windGustKt,
    visibilityKm:
      parsed.visibilityKm === null ? null : Math.round(parsed.visibilityKm * 10) / 10,
    qnhHpa: parsed.qnhHpa,
    flightCategory: parsed.flightCategory,
    rawMetar: raw,
  };
}
