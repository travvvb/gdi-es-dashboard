import { useNow } from '../hooks/useNow';
import {
  categoryColor,
  fmtClock,
  fmtDateShort,
  fmtDeg,
  fmtKt,
  fmtQnh,
} from '../lib/format';
import type { DashboardState } from '../types';

interface TopHudProps {
  state: DashboardState | null;
  connected: boolean;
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

export function TopHud({ state, connected }: TopHudProps) {
  const now = useNow(1000);
  const date = new Date(now);
  const ykdd = state?.weather.find((station) => station.stationId === 'YKDD') ?? null;
  const ynwn = state?.weather.find((station) => station.stationId === 'YNWN') ?? null;
  // Prefer the on-aerodrome METAR; Newman is the fallback reference.
  const wx = ykdd ?? ynwn;

  const emergency = state?.incidents.filter((i) => i.severity === 'emergency').length ?? 0;
  const watch = state?.incidents.filter((i) => i.severity === 'watch').length ?? 0;
  const rescue = state?.aircraft.filter((a) => a.isPriorityRescue).length ?? 0;
  const inbound = state?.aircraft.filter((a) => a.isInboundToYkdd).length ?? 0;

  const windRotation =
    wx?.windDirDeg === null || wx?.windDirDeg === undefined ? 0 : wx.windDirDeg + 180;

  return (
    <header className="hud">
      <div className="hud-brand">
        <div className="brand-mark" aria-hidden="true">
          <span />
        </div>
        <div className="brand-text">
          <h1>
            GUDAI-DARRI <span className="brand-slash">//</span>{' '}
            <span className="brand-accent">YKDD OPS</span>
            <span
              className={`link-dot ${connected ? 'is-live' : 'is-down'}`}
              title={connected ? 'Telemetry stream live' : 'Reconnecting to telemetry stream'}
            />
          </h1>
          <div className="brand-sub">
            EAST PILBARA · WESTERN AUSTRALIA · 150 KM TACTICAL SCOPE
          </div>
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
                {wx.stationId} {wx.stationId === 'YKDD' ? 'GUDAI-DARRI' : 'NEWMAN'}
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
          </div>
        ) : (
          <div className="wx-pill is-empty">YKDD // NO METAR</div>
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
