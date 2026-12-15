import { useNow } from '../hooks/useNow';
import {
  categoryColor,
  fireDangerColor,
  fmtClock,
  fmtDateShort,
  fmtDateTime,
  fmtDeg,
  fmtKt,
  fmtQnh,
  fmtWeekday,
} from '../lib/format';
import type { DashboardState } from '../types';

interface TopHudProps {
  state: DashboardState | null;
  connected: boolean;
  soundOn: boolean;
  onToggleSound: () => void;
  refreshing: boolean;
  refreshError: string | null;
  lastRefreshAt: string | null;
  onRefresh: () => void;
  onOpenAbout: () => void;
}

/** Very short condition token so three forecast days fit in the HUD strip. */
function shortCondition(code: number | null): string {
  if (code === null) return '—';
  if (code === 0) return 'CLEAR';
  if (code === 1) return 'M/CLEAR';
  if (code === 2) return 'P/CLOUD';
  if (code === 3) return 'OVERCAST';
  if (code === 45 || code === 48) return 'FOG';
  if (code >= 51 && code <= 57) return 'DRIZZLE';
  if (code >= 61 && code <= 67) return 'RAIN';
  if (code >= 71 && code <= 77) return 'SNOW';
  if (code >= 80 && code <= 82) return 'SHOWERS';
  if (code === 85 || code === 86) return 'SNOW';
  if (code >= 95) return 'STORM';
  return '—';
}

function Counter({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'crimson' | 'amber' | 'sky' | 'plain';
}) {
  return (
    <div className={`hud-counter tone-${tone} ${value > 0 ? 'is-active' : ''}`}>
      <span className="hud-counter-value">{String(value).padStart(2, '0')}</span>
      <span className="hud-counter-label">{label}</span>
    </div>
  );
}

export function TopHud({
  state,
  connected,
  soundOn,
  onToggleSound,
  refreshing,
  refreshError,
  lastRefreshAt,
  onRefresh,
  onOpenAbout,
}: TopHudProps) {
  const now = useNow(1000);
  const date = new Date(now);
  // Prefer the on-aerodrome METAR; otherwise use the first in-scope station.
  // Stations outside the 100 km ring are never requested or displayed.
  const wx =
    state?.weather.find((station) => station.stationId === 'YKDD') ??
    state?.weather[0] ??
    null;

  const emergency = state?.incidents.filter((i) => i.severity === 'emergency').length ?? 0;
  const watch = state?.incidents.filter((i) => i.severity === 'watch').length ?? 0;
  const rescue = state?.aircraft.filter((a) => a.isPriorityRescue).length ?? 0;
  const inbound = state?.aircraft.filter((a) => a.isInboundToYkdd).length ?? 0;

  const windRotation =
    wx?.windDirDeg === null || wx?.windDirDeg === undefined ? 0 : wx.windDirDeg + 180;

  const fireDanger = state?.fireDanger ?? null;
  const fireColor = fireDangerColor(fireDanger?.rating);
  const tomorrowColor = fireDangerColor(fireDanger?.tomorrow?.rating);
  const forecast = state?.forecast ?? null;
  const current = forecast?.current ?? null;

  return (
    <header className="hud">
      <div className="hud-brand">
        <div className="brand-mark" aria-hidden="true">
          <span />
        </div>
        <div className="brand-text">
          <h1>
            GUDAI-DARRI <span className="brand-slash">//</span>{' '}
            <span className="brand-accent">YKDD / OOD</span> OPS
            <span
              className={`link-dot ${connected ? 'is-live' : 'is-down'}`}
              title={connected ? 'Telemetry stream live' : 'Reconnecting to telemetry stream'}
            />
          </h1>
          <div className="brand-sub">
            YKDD ALSO KNOWN AS OOD · EAST PILBARA · WESTERN AUSTRALIA · 100 KM TACTICAL SCOPE
          </div>
        </div>
        <div className="hud-actions">
          <button
            type="button"
            className={`hud-action ${refreshError ? 'is-error' : ''}`}
            onClick={onRefresh}
            disabled={refreshing}
            title={refreshError ? `Refresh failed: ${refreshError}` : 'Fetch a fresh snapshot of all live feeds without moving the map'}
          >
            {refreshing ? 'SYNCING…' : 'REFRESH'}
          </button>
          {(refreshing || refreshError || lastRefreshAt) && (
            <span className="hud-refresh-meta" aria-live="polite" title={refreshError ?? undefined}>
              {refreshing
                ? 'Refreshing all feeds…'
                : refreshError
                  ? 'Refresh failed'
                  : `Updated ${new Date(lastRefreshAt as string).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Australia/Perth' })} AWST`}
            </span>
          )}
          <button
            type="button"
            className={`hud-action ${soundOn ? 'is-on' : ''}`}
            onClick={onToggleSound}
            aria-pressed={soundOn}
            title={soundOn ? 'Mute audible alerts' : 'Enable audible alerts'}
          >
            {soundOn ? 'SOUND ON' : 'SOUND OFF'}
          </button>
          <button type="button" className="hud-action" onClick={onOpenAbout}>
            ABOUT
          </button>
        </div>
      </div>

      <div className="hud-clocks">
        <div className="clock">
          <div className="clock-tz">AWST</div>
          <div className="clock-time">{fmtClock(date, 'Australia/Perth')}</div>
          <div className="clock-date">{fmtDateShort(date, 'Australia/Perth')}</div>
        </div>
      </div>

      <div className="hud-weather">
        {wx ? (
          <div
            className="wx-pill"
            title={`${wx.stationId} ${wx.flightCategory}${wx.rawMetar ? ` — ${wx.rawMetar}` : ''}`}
          >
            <div className="wx-wind">
              <svg viewBox="0 0 24 24" style={{ transform: `rotate(${windRotation}deg)` }}>
                <path d="M12 3v17M12 3l-4.5 6.5M12 3l4.5 6.5" />
              </svg>
              <span>
                {fmtDeg(wx.windDirDeg)} {fmtKt(wx.windSpeedKt)}
              </span>
            </div>
            <div className="wx-main">
              <span className="wx-temp">
                {wx.tempC === null ? '—' : `${Math.round(wx.tempC)}°`}
              </span>
              <span className="wx-station">
                {wx.stationId} {wx.stationId === 'YKDD' ? 'GUDAI-DARRI / OOD' : wx.stationName.toUpperCase()}
              </span>
            </div>
            <div className="wx-meta">
              <span>{fmtQnh(wx.qnhHpa)}</span>
              <span
                className="wx-cat"
                style={{ color: categoryColor(wx.flightCategory) }}
              >
                {wx.flightCategory}
              </span>
            </div>
            {current && (
              <div
                className="wx-condition"
                title={`Open-Meteo current conditions · observed ${fmtDateTime(current.observedAt)}`}
              >
                <span className="wx-condition-text">{current.summary.toUpperCase()}</span>
                {current.apparentTempC !== null && (
                  <span>FEELS {Math.round(current.apparentTempC)}°</span>
                )}
                {current.humidityPct !== null && (
                  <span>{Math.round(current.humidityPct)}% RH</span>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="wx-pill is-empty">YKDD // NO METAR</div>
        )}
      </div>

      <div className="hud-forecast" title={forecast ? `${forecast.location} · ${forecast.source}` : 'No forecast available'}>
        <div className="forecast-head">
          <span className="forecast-kicker">FORECAST</span>
          <span className="forecast-source">{forecast ? forecast.source : 'NO DATA'}</span>
        </div>
        {forecast && forecast.days.length > 0 ? (
          <div className="forecast-days">
            {forecast.days.slice(0, 3).map((day, index) => (
              <div
                className={`forecast-day ${index === 0 ? 'is-today' : ''}`}
                key={day.date}
                title={`${day.summary} · ${day.rainChancePct === null ? '—' : `${Math.round(day.rainChancePct)}%`} rain · ${day.rainMm === null ? '—' : `${day.rainMm.toFixed(1)} mm`}`}
              >
                <span className="forecast-date">
                  {index === 0 ? 'TODAY' : fmtWeekday(day.date)}
                </span>
                <span className="forecast-cond">{shortCondition(day.code)}</span>
                <span className="forecast-temp">
                  <span className="forecast-max">
                    {day.maxTempC === null ? '—' : `${Math.round(day.maxTempC)}°`}
                  </span>
                  <span className="forecast-min">
                    {day.minTempC === null ? '—' : `${Math.round(day.minTempC)}°`}
                  </span>
                </span>
                <span className="forecast-rain">
                  {day.rainChancePct === null ? '—' : `${Math.round(day.rainChancePct)}%`}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="forecast-empty">NO FORECAST</div>
        )}
      </div>

      <div className="hud-fire" title={fireDanger ? `Issued ${fireDanger.issuedAt} · ${fireDanger.source}` : 'No fire danger rating available'}>
        <span className="fire-kicker">FIRE DANGER</span>
        <span className="fire-rating" style={{ color: fireColor }}>
          {fireDanger ? fireDanger.rating.toUpperCase() : 'NO RATING'}
        </span>
        <span className="fire-area">
          {fireDanger
            ? `${fireDanger.areaName.toUpperCase()} · BI ${fireDanger.behaviourIndex ?? '—'}`
            : 'CENTRAL PILBARA'}
        </span>
        {fireDanger?.tomorrow && (
          <span
            className="fire-tomorrow"
            title={`Tomorrow · ${fireDanger.tomorrow.forecastFor} · behaviour index ${fireDanger.tomorrow.behaviourIndex ?? '—'}`}
          >
            TMR{' '}
            <b style={{ color: tomorrowColor }}>
              {fireDanger.tomorrow.rating.toUpperCase()}
            </b>
          </span>
        )}
      </div>

      <div className="hud-counters">
        <Counter label="EMERGENCY" value={emergency} tone="crimson" />
        <Counter label="WATCH" value={watch} tone="amber" />
        <Counter label="RESCUE" value={rescue} tone="sky" />
        <Counter label="INBOUND" value={inbound} tone="plain" />
      </div>
    </header>
  );
}
