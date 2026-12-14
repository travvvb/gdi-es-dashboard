import { useNow } from '../hooks/useNow';
import { carrierFor, fmtTime, timeAgo } from '../lib/format';
import type { AirportMovement } from '../types';

interface MovementsPanelProps {
  movements: AirportMovement[];
  windowHours: number;
}

const STATUS_LABEL: Record<AirportMovement['status'], string> = {
  scheduled: 'SCHEDULED',
  enroute: 'ENROUTE',
  departed: 'DEPARTED',
  arrived: 'ARRIVED',
  cancelled: 'CANCELLED',
};

function airportCode(movement: AirportMovement): string {
  const fromLabel = movement.counterpartLabel.match(/\(([A-Z0-9]{3,4})\)/)?.[1];
  return fromLabel ?? movement.counterpartIcao ?? '—';
}

function countdown(iso: string, now: number): string {
  const diff = new Date(iso).getTime() - now;
  if (!Number.isFinite(diff)) return '—';
  if (diff <= -5 * 60_000) return 'PAST';
  if (diff < 60_000) return 'DUE';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `IN ${minutes}M`;
  const hours = Math.floor(minutes / 60);
  return `IN ${hours}H${String(minutes % 60).padStart(2, '0')}`;
}

export function MovementsPanel({ movements, windowHours }: MovementsPanelProps) {
  const now = useNow(15_000);
  const sorted = [...movements].sort(
    (a, b) => new Date(a.scheduledAt).getTime() - new Date(b.scheduledAt).getTime()
  );
  const hasObserved = sorted.some((m) => m.source === 'adsb');

  const arrivals = sorted.filter((m) => m.direction === 'arrival').length;
  const departures = sorted.filter((m) => m.direction === 'departure').length;
  const lastUpdated = sorted.reduce<string | null>((latest, m) => {
    if (!latest) return m.updatedAt;
    return new Date(m.updatedAt).getTime() > new Date(latest).getTime() ? m.updatedAt : latest;
  }, null);

  return (
    <section className="panel-block movements-panel">
      <div className="panel-heading">
        <div>
          <span className="panel-kicker">
            YKDD // {hasObserved ? 'FLIGHTAWARE + ADS-B' : 'FLIGHTAWARE'}
          </span>
          <h2>SCHEDULED MOVEMENTS</h2>
        </div>
        <div className="panel-stats">
          <span className="stat stat-inbound">{arrivals} ARR</span>
          <span className="stat stat-outbound">{departures} DEP</span>
        </div>
      </div>

      <div className="movement-list">
        {sorted.length === 0 ? (
          <div className="empty-state">
            <span className="empty-cross">+</span>
            NO SCHEDULED MOVEMENTS · NEXT {windowHours}H
          </div>
        ) : (
          sorted.map((movement) => {
            const observed = movement.source === 'adsb';
            const route = observed
              ? movement.direction === 'arrival'
                ? 'UNKNOWN → YKDD'
                : 'YKDD → UNKNOWN'
              : movement.direction === 'arrival'
                ? `${airportCode(movement)} → YKDD`
                : `YKDD → ${airportCode(movement)}`;
            const carrier = carrierFor(movement.ident);
            const time = fmtTime(new Date(movement.scheduledAt), 'Australia/Perth');
            const title = [
              `${movement.ident} · ${movement.direction.toUpperCase()}`,
              `${carrier ? `${carrier} · ` : ''}${movement.counterpartLabel} · ${movement.aircraftType ?? 'TYPE UNKNOWN'}`,
              `${time} AWST (${movement.scheduledAt})`,
              STATUS_LABEL[movement.status],
              observed ? 'OBSERVED VIA ADS-B' : 'FLIGHTAWARE SCHEDULE',
            ].join('\n');

            const body = (
              <>
                <div className="mv-time-block">
                  <span className="mv-dir">
                    {movement.direction === 'arrival' ? 'ARR' : 'DEP'}
                  </span>
                  <span className="mv-time">{time}</span>
                </div>
                <div className="mv-body">
                  <div className="mv-title">
                    <span className="mv-ident">{movement.ident}</span>
                    <span className="mv-type">{movement.aircraftType ?? '—'}</span>
                    {movement.source === 'adsb' ? (
                      <span className="mv-source">ADS-B</span>
                    ) : null}
                  </div>
                  <div className="mv-route">{route}</div>
                  {carrier && <div className="mv-route">{carrier}</div>}
                </div>
                <div className="mv-right">
                  <span className="mv-count">
                    {observed ? 'OBSERVED' : countdown(movement.scheduledAt, now)}
                  </span>
                  <span className={`mv-status st-${movement.status}`}>
                    {STATUS_LABEL[movement.status]}
                  </span>
                </div>
              </>
            );

            const className = `movement-row mv-${movement.direction}`;

            return movement.url ? (
              <a
                key={movement.id}
                className={className}
                href={movement.url}
                target="_blank"
                rel="noreferrer"
                title={title}
              >
                {body}
              </a>
            ) : (
              <div key={movement.id} className={className} title={title}>
                {body}
              </div>
            );
          })
        )}
      </div>

      <div className="movement-note">
        NEXT {windowHours} H · {hasObserved ? 'SCHEDULE + ADS-B OBSERVED' : 'SCHEDULE ONLY'}
        {lastUpdated ? ` · UPD ${timeAgo(lastUpdated, now)}` : ''}
      </div>
    </section>
  );
}
