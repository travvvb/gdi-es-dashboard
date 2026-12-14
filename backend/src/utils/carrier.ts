/**
 * Best-effort operator identification from an ICAO callsign.
 *
 * The public feeds do not reliably publish an operator name, but the callsign
 * prefix is a stable and well-known ICAO airline designator. Unknown prefixes
 * return `undefined` so the UI can simply omit the field instead of guessing.
 */
import type { OperatorCategory } from '../schema';

interface CarrierRule {
  /** ICAO three-letter airline designator. */
  prefix: string;
  /** Compact display name that fits in a map tag. */
  name: string;
  category?: OperatorCategory;
}

const RULES: CarrierRule[] = [
  { prefix: 'QFA', name: 'QANTAS' },
  { prefix: 'QLK', name: 'QANTASLINK' },
  { prefix: 'QJE', name: 'QANTASLINK' },
  { prefix: 'NWK', name: 'NETWORK', category: 'commercial_fifo' },
  { prefix: 'VOZ', name: 'VIRGIN' },
  { prefix: 'UTY', name: 'ALLIANCE' },
  { prefix: 'RXA', name: 'REX' },
  { prefix: 'ANO', name: 'AIRNORTH' },
  { prefix: 'MAR', name: 'MAROO MBA' },
  { prefix: 'XMS', name: 'SKIPPERS' },
  { prefix: 'NVX', name: 'NOVO AIR' },
  { prefix: 'FIFO', name: 'FIFO' },
  { prefix: 'AIC', name: 'AIR INDIA' },
  { prefix: 'JST', name: 'JETSTAR' },
  { prefix: 'SIA', name: 'SINGAPORE' },
  { prefix: 'MAS', name: 'MALAYSIA' },
  { prefix: 'CPA', name: 'CATHAY' },
  { prefix: 'QTR', name: 'QATAR' },
  { prefix: 'UAE', name: 'EMIRATES' },
  { prefix: 'ETD', name: 'ETIHAD' },
  { prefix: 'THA', name: 'THAI' },
  { prefix: 'CSN', name: 'CHINA SOUTHERN' },
  { prefix: 'CES', name: 'CHINA EASTERN' },
  { prefix: 'CCA', name: 'AIR CHINA' },
  { prefix: 'FD', name: 'RFDS', category: 'rfds' },
  { prefix: 'RFDS', name: 'RFDS', category: 'rfds' },
  { prefix: 'RESQ', name: 'RESCUE', category: 'rescue_heli' },
  { prefix: 'POLAIR', name: 'POLICE AIR', category: 'rescue_heli' },
  { prefix: 'HELI', name: 'RESCUE', category: 'rescue_heli' },
  { prefix: 'BOMBER', name: 'DFES AIR', category: 'dfes_air' },
  { prefix: 'BIRDD', name: 'DFES AIR', category: 'dfes_air' },
  { prefix: 'FIRE', name: 'DFES AIR', category: 'dfes_air' },
  { prefix: 'SCAN', name: 'DFES AIR', category: 'dfes_air' },
];

/** Match longest prefix first so `RFDS` beats `FD`. */
const SORTED_RULES = [...RULES].sort(
  (a, b) => b.prefix.length - a.prefix.length
);

function normaliseCallsign(callsign: string): string {
  return callsign.toUpperCase().replace(/[\s-]+/g, '');
}

/** Compact carrier name, or `undefined` when the prefix is not recognised. */
export function carrierFromCallsign(callsign: string): string | undefined {
  const value = normaliseCallsign(callsign);
  if (!value) return undefined;
  return SORTED_RULES.find((rule) => value.startsWith(rule.prefix))?.name;
}

/** Operator bucket used for rescue prioritisation and badges. */
export function operatorCategoryFromCallsign(
  callsign: string
): OperatorCategory {
  const value = normaliseCallsign(callsign);
  if (!value) return 'unknown';
  return (
    SORTED_RULES.find(
      (rule) => rule.category !== undefined && value.startsWith(rule.prefix)
    )?.category ?? 'unknown'
  );
}
