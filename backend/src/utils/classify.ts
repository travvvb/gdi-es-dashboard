/** Shared heuristics: incident categorisation, severity mapping, text cleanup. */
import type { IncidentCategory, IncidentSource, Severity } from '../schema';

const SEVERITY_RANK: Record<Severity, number> = {
  info: 0,
  advisory: 1,
  watch: 2,
  emergency: 3,
};

export function maxSeverity(a: Severity, b: Severity): Severity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

export function severityFromText(text: string, base: Severity = 'info'): Severity {
  const t = text.toLowerCase();
  let level: Severity = base;

  if (
    /emergency warning|catastrophic|evacuate (now|immediately)|out of control|danger to life|life[- ]threatening/.test(
      t
    )
  ) {
    level = 'emergency';
  } else if (
    /watch and act|prepare (to leave|now|to act)|severe (weather|thunderstorm|fire) warning|damaging winds|destructive|cyclone|flood warning|bushfire (watch|warning)/.test(
      t
    )
  ) {
    level = 'watch';
  } else if (
    /advice|advisory|monitor conditions|road closed|road closure|flood watch|smoke (alert|haze)|reduced visibility/.test(
      t
    )
  ) {
    level = 'advisory';
  }

  return level;
}

export function severityFromCap(
  capSeverity: string | undefined,
  urgency: string | undefined,
  text: string
): Severity {
  let level: Severity = 'info';
  const severity = (capSeverity ?? '').toLowerCase();
  const urgencyText = (urgency ?? '').toLowerCase();
  if (severity.startsWith('extreme')) {
    level = 'emergency';
  } else if (severity.startsWith('severe')) {
    level = 'watch';
  } else if (severity.startsWith('moderate')) {
    level = 'advisory';
  } else if (severity.startsWith('minor')) {
    level = 'info';
  }
  // "All clear" / "Past - no action required" publications are informational
  // even when the CAP severity is still Moderate.
  if (urgencyText.includes('past') || /all clear/i.test(text)) {
    level = 'info';
  } else if (urgencyText.includes('immediate') && level === 'info') {
    level = 'advisory';
  }
  return severityFromText(text, level);
}

export function inferCategory(
  text: string,
  source?: IncidentSource
): IncidentCategory {
  const t = text.toLowerCase();

  if (/bushfire|\bfire\b|smoke|blaze|burning|scrub fire|grass fire/.test(t)) {
    return 'fire';
  }
  if (/medical|medevac|rescue|ambulance|search and rescue|missing (person|hiker|walker)/.test(t)) {
    return 'medical_rescue';
  }
  if (
    /flood|road (closed|closure|works)|highway|bridge|water over|pothole|detour|traffic (alert|hazard)|great northern hwy|marble bar rd/.test(
      t
    )
  ) {
    return 'flood_road';
  }
  if (/cyclone|tropical low|severe (weather|thunderstorm)|storm|damaging winds|gale|hail|lightning|heavy rain/.test(t)) {
    return 'cyclone_storm';
  }

  if (source === 'main_roads_wa') return 'flood_road';
  if (source === 'bom_warning') return 'cyclone_storm';
  return 'council_notice';
}

/** Strip HTML tags and common entities from feed descriptions. */
export function stripHtml(input: string | undefined | null): string {
  if (!input) return '';
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/&#8217;/g, '\u2019')
    .replace(/\s+/g, ' ')
    .trim();
}

export function truncateText(input: string, max = 2400): string {
  if (input.length <= max) return input;
  return `${input.slice(0, max - 1).trimEnd()}…`;
}

const MONTHS: Record<string, number> = {
  jan: 0,
  january: 0,
  feb: 1,
  february: 1,
  mar: 2,
  march: 2,
  apr: 3,
  april: 3,
  may: 4,
  jun: 5,
  june: 5,
  jul: 6,
  july: 6,
  aug: 7,
  august: 7,
  sep: 8,
  sept: 8,
  september: 8,
  oct: 9,
  october: 9,
  nov: 10,
  november: 10,
  dec: 11,
  december: 11,
};

/** Tolerant date parser for RSS / scraped content. Returns ISO UTC or null. */
export function parseDateLoose(input: string | null | undefined): string | null {
  if (!input) return null;
  const text = input.trim();
  if (!text) return null;

  const direct = new Date(text);
  if (!Number.isNaN(direct.getTime())) return direct.toISOString();

  const dmy = /(\d{1,2})\s+([A-Za-z]{3,9})\.?\s+(\d{4})(?:[ ,]+(\d{1,2}):(\d{2}))?/i.exec(text);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = MONTHS[dmy[2].toLowerCase()];
    const year = Number(dmy[3]);
    const hour = dmy[4] ? Number(dmy[4]) : 0;
    const minute = dmy[5] ? Number(dmy[5]) : 0;
    if (month !== undefined) {
      const dt = new Date(Date.UTC(year, month, day, hour, minute));
      if (!Number.isNaN(dt.getTime())) return dt.toISOString();
    }
  }

  const mdy = /([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})/i.exec(text);
  if (mdy) {
    const month = MONTHS[mdy[1].toLowerCase()];
    if (month !== undefined) {
      const dt = new Date(Date.UTC(Number(mdy[3]), month, Number(mdy[2])));
      if (!Number.isNaN(dt.getTime())) return dt.toISOString();
    }
  }

  return null;
}
