/**
 * FlightAware live-track fallback.
 *
 * Community ADS-B has no terrestrial receivers across much of the Pilbara, so
 * aircraft flying around YKDD can be visible on FlightAware (which also uses
 * space-based ADS-B) while every keyless mirror returns an empty sky. This
 * worker polls the public per-flight page for a small watch list and reuses
 * the page's own JSON track poller, which is much lighter than re-downloading
 * the page every cycle. Positions are later clipped to the 100 km ring by the
 * flights worker.
 */
import { config } from '../config';
import { errorMessage, fetchText } from '../utils/http';

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36';

/** The page's token outlives a single poll; refresh well before FlightAware expires it. */
const TOKEN_TTL_MS = 30 * 60_000;

export interface FlightAwareTrackPoint {
  timestamp?: number;
  /** [longitude, latitude] — FlightAware uses GeoJSON order here. */
  coord?: [number, number];
  /** Altitude in hundreds of feet. */
  alt?: number | null;
  /** Ground speed in knots. */
  gs?: number | null;
  type?: string;
}

export interface FlightAwareFlight {
  ident?: string;
  displayIdent?: string;
  flightStatus?: string;
  altitude?: number | null;
  groundspeed?: number | null;
  heading?: number | null;
  timestamp?: number | null;
  hexid?: string | null;
  blocked?: boolean;
  aircraft?: { tail?: string; type?: string };
  origin?: { icao?: string; friendlyName?: string };
  destination?: { icao?: string; friendlyName?: string };
  track?: FlightAwareTrackPoint[] | null;
}

interface TrackpollResponse {
  version?: string;
  flights?: Record<string, FlightAwareFlight>;
  trackpoll_disabled?: boolean;
}

interface IdentState {
  token: string;
  fetchedAt: number;
}

export interface FlightAwareTrackResult {
  flights: FlightAwareFlight[];
  errors: string[];
  attempted: number;
  succeeded: number;
  refreshed: boolean;
}

const tokens = new Map<string, IdentState>();
let cache:
  | {
      key: string;
      fetchedAt: number;
      flights: FlightAwareFlight[];
      errors: string[];
      attempted: number;
      succeeded: number;
    }
  | null = null;

function trackPageUrl(ident: string): string {
  return config.flight.flightawareTrackUrl.replace(
    '{ident}',
    encodeURIComponent(ident)
  );
}

async function fetchPageToken(ident: string): Promise<string> {
  const html = await fetchText(trackPageUrl(ident), {
    timeoutMs: config.flight.timeoutMs,
    attempts: 1,
    headers: { 'user-agent': BROWSER_UA },
  });
  const token = html.match(/"TOKEN":"([^"]+)"/)?.[1];
  if (!token) {
    throw new Error(`FlightAware track token missing for ${ident}`);
  }
  return token;
}

/** Returns null when the token is stale or the endpoint answered with HTML. */
async function pollToken(
  ident: string,
  token: string
): Promise<FlightAwareFlight[] | null> {
  const url = config.flight.flightawarePollUrl.replace(
    '{token}',
    encodeURIComponent(token)
  );
  const text = await fetchText(url, {
    timeoutMs: config.flight.timeoutMs,
    attempts: 1,
    headers: {
      'user-agent': BROWSER_UA,
      accept: 'application/json, text/javascript, */*; q=0.01',
      'x-requested-with': 'XMLHttpRequest',
      referer: trackPageUrl(ident),
    },
  });

  try {
    const data = JSON.parse(text) as TrackpollResponse;
    if (data.trackpoll_disabled) return null;
    return Object.values(data.flights ?? {}).filter(
      (flight): flight is FlightAwareFlight =>
        Boolean(flight) && typeof flight === 'object'
    );
  } catch {
    return null;
  }
}

async function fetchIdent(ident: string): Promise<FlightAwareFlight[]> {
  let state = tokens.get(ident);
  if (!state || Date.now() - state.fetchedAt > TOKEN_TTL_MS) {
    state = { token: await fetchPageToken(ident), fetchedAt: Date.now() };
    tokens.set(ident, state);
  }

  const flights = await pollToken(ident, state.token);
  if (flights !== null) return flights;

  // Expired token or an HTML interstitial: buy a fresh token once.
  state = { token: await fetchPageToken(ident), fetchedAt: Date.now() };
  tokens.set(ident, state);
  const retried = await pollToken(ident, state.token);
  if (retried === null) {
    throw new Error(`FlightAware track poll rejected for ${ident}`);
  }
  return retried;
}

function identOf(flight: FlightAwareFlight): string {
  return (flight.displayIdent ?? flight.ident ?? '').trim().toUpperCase();
}

/**
 * Poll the watch list on the configured cadence. A failed ident keeps its last
 * good flight so a single transient 503 does not blank the map.
 */
export async function getFlightAwareTrackFlights(
  watch: string[]
): Promise<FlightAwareTrackResult> {
  const idents = [...new Set(watch.map((s) => s.trim().toUpperCase()))]
    .filter(Boolean)
    .sort();

  if (!config.flight.flightawareTrackEnabled || idents.length === 0) {
    return {
      flights: [],
      errors: [],
      attempted: 0,
      succeeded: 0,
      refreshed: false,
    };
  }

  const key = idents.join('|');
  const due =
    cache === null ||
    cache.key !== key ||
    Date.now() - cache.fetchedAt >= config.flight.flightawareTrackSec * 1_000;

  if (!due && cache) {
    return {
      flights: cache.flights,
      errors: cache.errors,
      attempted: cache.attempted,
      succeeded: cache.succeeded,
      refreshed: false,
    };
  }

  const results = await Promise.all(
    idents.map(async (ident) => {
      try {
        return {
          ident,
          flights: await fetchIdent(ident),
          error: null as string | null,
        };
      } catch (err) {
        return {
          ident,
          flights: [] as FlightAwareFlight[],
          error: errorMessage(err),
        };
      }
    })
  );

  const flights = results.flatMap((result) => result.flights);
  const errors = results
    .filter((result) => result.error !== null)
    .map((result) => `${result.ident}: ${result.error}`);

  if (cache) {
    for (const result of results) {
      if (result.error === null) continue;
      flights.push(
        ...cache.flights.filter((flight) => identOf(flight) === result.ident)
      );
    }
  }

  const succeeded = results.filter((result) => result.error === null).length;
  cache = {
    key,
    fetchedAt: Date.now(),
    flights,
    errors,
    attempted: idents.length,
    succeeded,
  };

  return {
    flights,
    errors,
    attempted: idents.length,
    succeeded,
    refreshed: true,
  };
}

/** Test hook: forget cached tokens and flights. */
export function resetFlightAwareTrackCache(): void {
  tokens.clear();
  cache = null;
}
