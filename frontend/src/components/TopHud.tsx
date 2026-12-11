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
  const ynwn = state?.weather.find((station) => station.stationId === 'YNWN') ?? null;

  const emergency = state?.incidents.filter((i) => i.severity === 'emergency').length ?? 0;
  const watch = state?.incidents.filter((i) => i.severity === 'watch').length ?? 0;
  const rescue = state?.aircraft.filter((a) => a.isPriorityRescue).length ?? 0;
  const inbound = state?.aircraft.filter((a) => a.isInboundToYkdd).length ?? 0;

  const windRotation =
    ynwn?.windDirDeg === null || ynwn?.windDirDeg === undefined
      ? 0
      : ynwn.windDirDeg + 180;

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
        <div className="clock-rule" />
        <div className="clock">
          <div className="clock-tz">UTC</div>
          <div className="clock-time is-dim">{fmtClock(date, 'UTC')}</div>
          <div className="clock-date">{fmtDateShort(date, 'UTC')}</div>
        </div>
      </div>

      <div className="hud-weather">
        {ynwn ? (
          <div
            className="wx-pill"
            title={`${ynwn.stationId} ${ynwn.flightCategory}${ynwn.rawMetar ? ` — ${ynwn.rawMetar}` : ''}`}
          >
            <div className="wx-wind">
              <svg viewBox="0 0 24 24" style={{ transform: `rotate(${windRotation}deg)` }}>
                <path d="M12 3v17M12 3l-4.5 6.5M12 3l4.5 6.5" />
              </svg>
              <span>
                {fmtDeg(ynwn.windDirDeg)} {fmtKt(ynwn.windSpeedKt)}
              </span>
            </div>
            <div className="wx-main">
              <span className="wx-temp">
                {ynwn.tempC === null ? '—' : `${Math.round(ynwn.tempC)}°`}
              </span>
              <span className="wx-station">YNWN NEWMAN</span>
            </div>
            <div className="wx-meta">
              <span>{fmtQnh(ynwn.qnhHpa)}</span>
              <span
                className="wx-cat"
                style={{ color: categoryColor(ynwn.flightCategory) }}
              >
                {ynwn.flightCategory}
              </span>
            </div>
          </div>
        ) : (
          <div className="wx-pill is-empty">YNWN // NO METAR</div>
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
