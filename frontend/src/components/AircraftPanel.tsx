import { useNow } from '../hooks/useNow';
import {
  fmtAlt,
  fmtDistance,
  fmtFpm,
  fmtKt,
  OPERATOR_LABEL,
  timeAgo,
  trendGlyph,
} from '../lib/format';
import type { EntityRef, RescueAircraft } from '../types';

interface AircraftPanelProps {
  aircraft: RescueAircraft[];
  selectedId: string | null;
  onSelect: (ref: EntityRef) => void;
}

function scoreAircraft(ac: RescueAircraft): number {
  return (
    (ac.isPriorityRescue ? 0 : 3) +
    (ac.isInboundToYkdd ? 0 : 1.5) +
    (ac.isStaleLastKnown ? 1 : 0)
  );
}

function PlaneGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M12 1.8 14.3 9l7.2 3v2.1l-7.1-1.1-.8 6.2 2.6 1.9v1.6L12 21.5l-4.2 1.2v-1.6l2.6-1.9-.8-6.2L2.5 14v-2.1l7.2-3L12 1.8Z" />
    </svg>
  );
}

export function AircraftPanel({ aircraft, selectedId, onSelect }: AircraftPanelProps) {
  const now = useNow(1000);
  const sorted = [...aircraft].sort((a, b) => {
    const delta = scoreAircraft(a) - scoreAircraft(b);
    return delta !== 0 ? delta : a.distanceToYkddKm - b.distanceToYkddKm;
  });
  const rescueCount = aircraft.filter((a) => a.isPriorityRescue).length;
  const inboundCount = aircraft.filter((a) => a.isInboundToYkdd).length;
  const standbyCount = aircraft.filter((a) => a.isStandby).length;

  return (
    <section className="panel-block aircraft-panel">
      <div className="panel-heading">
        <div>
          <span className="panel-kicker">AIRSPACE</span>
          <h2>RESCUE &amp; INBOUND</h2>
        </div>
        <div className="panel-stats">
          <span className="stat stat-rescue">{rescueCount} RESCUE</span>
          <span className="stat stat-inbound">{inboundCount} INBOUND</span>
          {standbyCount > 0 && <span className="stat stat-standby">{standbyCount} STANDBY</span>}
        </div>
      </div>

      <div className="aircraft-list">
        {sorted.length === 0 ? (
          <div className="empty-state">
            <span className="empty-cross">+</span>
            NO TRACKED TRAFFIC INSIDE 100 KM
          </div>
        ) : (
          sorted.map((ac) => {
            const selected = selectedId === ac.icao24;
            const operator =
              ac.carrier ??
              (ac.operatorCategory === 'unknown'
                ? undefined
                : OPERATOR_LABEL[ac.operatorCategory]);
            const classes = [
              'ac-row',
              ac.isPriorityRescue ? 'is-rescue' : '',
              ac.isInboundToYkdd ? 'is-inbound' : '',
              ac.isStaleLastKnown ? 'is-stale' : '',
              ac.isStandby ? 'is-standby' : '',
              selected ? 'is-selected' : '',
            ]
              .filter(Boolean)
              .join(' ');

            return (
              <button
                key={ac.icao24}
                type="button"
                className={classes}
                onClick={() => onSelect({ kind: 'aircraft', id: ac.icao24 })}
              >
                <div className="ac-row-glyph">
                  <span
                    className="ac-row-plane"
                    style={{ transform: `rotate(${ac.headingDeg ?? 0}deg)` }}
                  >
                    <PlaneGlyph />
                  </span>
                </div>

                <div className="ac-row-body">
                  <div className="ac-row-title">
                    <span className="callsign">{ac.callsign}</span>
                    {ac.isPriorityRescue && <span className="badge badge-rescue">RESCUE</span>}
                    {ac.isStandby && <span className="badge badge-standby">STANDBY</span>}
                    {!ac.isStandby && ac.isOnGround && (
                      <span className="badge badge-standby">ON GROUND</span>
                    )}
                    {ac.isInboundToYkdd && <span className="badge badge-inbound">INBOUND</span>}
                    {ac.isStaleLastKnown && (
                      <span className="badge badge-stale">LAST KNOWN</span>
                    )}
                  </div>
                  <div className="ac-row-sub">
                    <span>{ac.aircraftType ?? 'TYPE UNKN'}</span>
                    <span className="dot-sep">·</span>
                    <span>{ac.registration ?? ac.icao24.toUpperCase()}</span>
                    {operator && (
                      <>
                        <span className="dot-sep">·</span>
                        <span>{operator}</span>
                      </>
                    )}
                    {(ac.originCode || ac.destinationCode) && (
                      <>
                        <span className="dot-sep">·</span>
                        <span>
                          {ac.originCode ?? '—'} → {ac.destinationCode ?? '—'}
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <div className="ac-row-metrics">
                  <div className="metric-primary">
                    <span>{fmtAlt(ac.altitudeFt)}</span>
                    <span className="metric-dist">{fmtDistance(ac.distanceToYkddKm)}</span>
                  </div>
                  <div className="metric-secondary">
                    <span>
                      {trendGlyph(ac.verticalRateFpm)} {fmtFpm(ac.verticalRateFpm)}
                    </span>
                    <span>{fmtKt(ac.groundSpeedKt)}</span>
                    <span className="metric-age">
                      {ac.isStaleLastKnown ? 'LAST ' : ''}
                      {timeAgo(ac.lastSeenAt, now)}
                    </span>
                  </div>
                </div>
              </button>
            );
          })
        )}
      </div>

      {aircraft.some((a) => a.isStaleLastKnown) && (
        <div className="retention-note">
          <span className="retention-dot" />
          LAST KNOWN POSITIONS RETAINED 10 MIN AFTER TRANSPONDER LOSS
        </div>
      )}
    </section>
  );
}
