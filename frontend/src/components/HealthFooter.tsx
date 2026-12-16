import { fmtClock } from '../lib/format';
import type { FeedHealth } from '../types';

interface HealthFooterProps {
  health: FeedHealth[];
  connected: boolean;
  mockMode: boolean;
  generatedAt: string | null;
  error: string | null;
}

const SHORT_LABEL: Record<string, string> = {
  adsb: 'ADS-B',
  emergency_wa: 'EMERGENCY',
  bom_warning: 'BOM',
  bom_weather: 'WEATHER',
  weather_forecast: 'FORECAST',
  emergency_wa_fire_danger: 'FIRE DANGER',
  main_roads_wa: 'ROADS',
  flightaware_schedule: 'FLIGHTAWARE (SCHED)',
  flightaware_track: 'FLIGHTAWARE (LIVE)',
  myfirewatch_hotspots: 'HOTSPOTS',
};

const STATUS_LABEL: Record<string, string> = {
  ok: 'OK',
  stale: 'STALE',
  error: 'ERROR',
};

function buildStamp(): string {
  const date = new Date(__BUILD_STAMP__);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Perth',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(date)
    .toUpperCase();
}

export function HealthFooter({
  health,
  connected,
  mockMode,
  generatedAt,
  error,
}: HealthFooterProps) {

  return (
    <footer className="health-footer">
      <div className="health-left">
        <span className={`stream-pill ${connected ? 'is-live' : 'is-down'}`}>
          <i />
          {connected ? 'STREAM LIVE' : 'RECONNECTING'}
        </span>
        {mockMode && <span className="mock-pill">MOCK DATA</span>}
      </div>

      <div className="health-feeds">
        {health.length === 0 && <span className="health-waiting">WAITING FOR FEED HEALTH…</span>}
        {health.map((feed) => (
          <span
            key={feed.source}
            className={`feed-pill st-${feed.status}`}
            title={[
              SHORT_LABEL[feed.source] ?? feed.source,
              `STATUS ${STATUS_LABEL[feed.status] ?? feed.status.toUpperCase()}`,
              `ITEMS ${feed.itemCount}`,
              feed.lastSuccessAt ? `LAST OK ${new Date(feed.lastSuccessAt).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Australia/Perth' })} AWST` : 'NO SUCCESS YET',
              feed.lastError ? `ERROR ${feed.lastError}` : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          >
            <i />
            <span className="feed-name">{SHORT_LABEL[feed.source] ?? feed.source}</span>
            <span className="feed-status">{STATUS_LABEL[feed.status] ?? feed.status.toUpperCase()}</span>
          </span>
        ))}
      </div>

      <div className="health-right">
        {error && (
          <span className="health-error" title={error}>
            DEGRADED
          </span>
        )}
        <span className="health-build" title={`Frontend build ${__BUILD_STAMP__}`}>
          BUILD {buildStamp()}
        </span>
        <span className="health-updated">
          {generatedAt
            ? `SYNC ${fmtClock(new Date(generatedAt), 'Australia/Perth')} AWST`
            : 'SYNC —'}
        </span>
      </div>
    </footer>
  );
}
