import type {
  FlightCategory,
  IncidentCategory,
  IncidentSource,
  OperatorCategory,
  Severity,
} from '../types';

/** "12M AGO" style relative age, capped at day granularity. */
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '—';
  const timestamp = new Date(iso).getTime();
  if (Number.isNaN(timestamp)) return '—';
  const diff = Math.max(0, now - timestamp);
  if (diff < 10_000) return 'NOW';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return `${seconds}S AGO`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}M AGO`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}H ${String(minutes % 60).padStart(2, '0')}M AGO`;
  return `${Math.floor(hours / 24)}D ${hours % 24}H AGO`;
}

export function fmtClock(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function fmtDateShort(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  })
    .format(date)
    .toUpperCase();
}

export function fmtTime(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

/** Short weekday label for an AWST calendar date (YYYY-MM-DD). */
export function fmtWeekday(dateStr: string): string {
  const date = new Date(`${dateStr}T00:00:00+08:00`);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Perth',
    weekday: 'short',
  })
    .format(date)
    .toUpperCase();
}

export function fmtDateTime(iso: string | null | undefined, timeZone = 'Australia/Perth'): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${new Intl.DateTimeFormat('en-AU', {
    timeZone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)} AWST`;
}

export function fmtAlt(ft: number | null): string {
  if (ft === null) return '—';
  if (ft <= 0) return 'GND';
  return `${Math.round(ft).toLocaleString('en-AU')} FT`;
}

export function fmtKt(kt: number | null): string {
  if (kt === null) return '—';
  return `${Math.round(kt)} KT`;
}

export function fmtFpm(fpm: number | null): string {
  if (fpm === null) return '—';
  const rounded = Math.round(fpm);
  return `${rounded > 0 ? '+' : ''}${rounded} FPM`;
}

export function fmtDistance(km: number | null): string {
  if (km === null) return '—';
  return km < 10 ? `${km.toFixed(1)} KM` : `${Math.round(km)} KM`;
}

export function fmtDeg(deg: number | null): string {
  if (deg === null) return '—';
  return `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
}

export function compass(deg: number | null): string {
  if (deg === null) return '—';
  const points = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  return points[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];
}

export function fmtCoord(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${Math.abs(lat).toFixed(4)}°${ns} ${Math.abs(lon).toFixed(4)}°${ew}`;
}

export function fmtQnh(hpa: number | null): string {
  return hpa === null ? '—' : `${Math.round(hpa)} HPA`;
}

export const SEVERITY_COLOR: Record<Severity, string> = {
  emergency: '#EF4444',
  watch: '#F59E0B',
  advisory: '#38BDF8',
  info: '#64748B',
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  emergency: 'EMERGENCY',
  watch: 'WATCH',
  advisory: 'ADVISORY',
  info: 'INFO',
};

export const CATEGORY_LABEL: Record<IncidentCategory, string> = {
  fire: 'BUSH FIRE',
  cyclone_storm: 'STORM',
  flood_road: 'ROAD / FLOOD',
  medical_rescue: 'MEDICAL / RESCUE',
  council_notice: 'COUNCIL',
};

export const SOURCE_LABEL: Record<IncidentSource, string> = {
  emergency_wa: 'EMERGENCY WA',
  main_roads_wa: 'MAIN ROADS WA',
  bom_warning: 'BOM WARNING',
};

export const OPERATOR_LABEL: Record<OperatorCategory, string> = {
  rfds: 'RFDS',
  rescue_heli: 'RESCUE HELI',
  dfes_air: 'DFES AIR',
  commercial_fifo: 'FIFO / CHARTER',
  unknown: 'UNKNOWN',
};

/** Compact carrier name from an ICAO callsign prefix (UI mirror of the backend). */
const CARRIER_PREFIXES: Array<[string, string]> = [
  ['QFA', 'QANTAS'],
  ['QLK', 'QANTASLINK'],
  ['QJE', 'QANTASLINK'],
  ['NWK', 'NETWORK'],
  ['VOZ', 'VIRGIN'],
  ['UTY', 'ALLIANCE'],
  ['RXA', 'REX'],
  ['ANO', 'AIRNORTH'],
  ['MAR', 'MAROO MBA'],
  ['XMS', 'SKIPPERS'],
  ['NVX', 'NOVO AIR'],
  ['FIFO', 'FIFO'],
  ['AIC', 'AIR INDIA'],
  ['JST', 'JETSTAR'],
  ['SIA', 'SINGAPORE'],
  ['MAS', 'MALAYSIA'],
  ['CPA', 'CATHAY'],
  ['QTR', 'QATAR'],
  ['UAE', 'EMIRATES'],
  ['ETD', 'ETIHAD'],
  ['THA', 'THAI'],
  ['CSN', 'CHINA SOUTHERN'],
  ['CES', 'CHINA EASTERN'],
  ['CCA', 'AIR CHINA'],
  ['RFDS', 'RFDS'],
  ['FD', 'RFDS'],
  ['RESQ', 'RESCUE'],
  ['POLAIR', 'POLICE AIR'],
  ['HELI', 'RESCUE'],
  ['BOMBER', 'DFES AIR'],
  ['BIRDD', 'DFES AIR'],
  ['FIRE', 'DFES AIR'],
  ['SCAN', 'DFES AIR'],
];

export function carrierFor(callsign: string | null | undefined): string | undefined {
  const value = (callsign ?? '').toUpperCase().replace(/[\s-]+/g, '');
  if (!value) return undefined;
  return [...CARRIER_PREFIXES]
    .sort((a, b) => b[0].length - a[0].length)
    .find(([prefix]) => value.startsWith(prefix))?.[1];
}

/** WA fire danger rating colours (Emergency WA aligned). */
export function fireDangerColor(rating: string | null | undefined): string {
  switch ((rating ?? '').trim().toLowerCase()) {
    case 'catastrophic':
      return '#E53935'; // red
    case 'extreme':
      return '#F97316'; // orange
    case 'high':
      return '#FACC15'; // yellow
    case 'moderate':
      return '#22C55E'; // green
    case 'no rating':
    case 'norating':
    case 'none':
    case '':
      return '#FFFFFF'; // white
    default:
      return '#FFFFFF';
  }
}

export const CATEGORY_COLOR: Record<IncidentCategory, string> = {
  fire: '#F97316',
  cyclone_storm: '#A78BFA',
  flood_road: '#38BDF8',
  medical_rescue: '#F43F5E',
  council_notice: '#94A3B8',
};

export function categoryColor(category: FlightCategory): string {
  switch (category) {
    case 'VFR':
      return '#10B981';
    case 'MVFR':
      return '#38BDF8';
    case 'IFR':
      return '#F59E0B';
    case 'LIFR':
      return '#EF4444';
    default:
      return '#64748B';
  }
}

export function trendGlyph(fpm: number | null): string {
  if (fpm === null || fpm === 0) return '→';
  return fpm > 0 ? '▲' : '▼';
}
