import { useNow } from '../hooks/useNow';
import { SEVERITY_COLOR, timeAgo } from '../lib/format';
import type { Severity } from '../types';

/** One alert the operator has acknowledged, kept as a small local log. */
export interface AcknowledgedAlert {
  /** Matches the live trigger signature (`i:<id>:<severity>` or `h:<lat>:<lon>`). */
  key: string;
  kind: 'incident' | 'hotspot';
  title: string;
  detail: string;
  km: number;
  severity: Severity | null;
  incidentId?: string;
  ackedAt: string;
}

interface AcknowledgedAlertsProps {
  entries: AcknowledgedAlert[];
  activeKeys: ReadonlySet<string>;
  onSelectIncident: (id: string) => void;
  onRemove: (key: string) => void;
  onClear: () => void;
}

export function AcknowledgedAlerts({
  entries,
  activeKeys,
  onSelectIncident,
  onRemove,
  onClear,
}: AcknowledgedAlertsProps) {
  const now = useNow(30_000);

  return (
    <section className="ack-panel" aria-label="Acknowledged alerts">
      <div className="ack-head">
        <span className="ack-kicker">ACKNOWLEDGED</span>
        <span className="ack-count">{entries.length}</span>
        {entries.length > 0 && (
          <button type="button" className="ack-clear" onClick={onClear}>
            CLEAR
          </button>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="ack-empty">NO ACKNOWLEDGED ALERTS</div>
      ) : (
        <div className="ack-list">
          {entries.map((entry) => {
            const active = activeKeys.has(entry.key);
            return (
              <div
                className={`ack-row ${active ? 'is-active' : 'is-cleared'}`}
                key={entry.key}
              >
                <span
                  className="ack-spine"
                  style={{
                    background: entry.severity
                      ? SEVERITY_COLOR[entry.severity]
                      : '#f97316',
                  }}
                />
                <button
                  type="button"
                  className="ack-main"
                  disabled={!entry.incidentId}
                  onClick={() => {
                    if (entry.incidentId) onSelectIncident(entry.incidentId);
                  }}
                  title={entry.incidentId ? 'Open incident' : 'Satellite hotspot'}
                >
                  <span className="ack-title">{entry.title}</span>
                  <span className="ack-meta">
                    {entry.km.toFixed(1)} KM · {entry.detail} · {timeAgo(entry.ackedAt, now)} AGO
                  </span>
                </button>
                <span className="ack-state">{active ? 'ACTIVE' : 'CLEARED'}</span>
                <button
                  type="button"
                  className="ack-remove"
                  onClick={() => onRemove(entry.key)}
                  title="Remove acknowledgement"
                  aria-label="Remove acknowledgement"
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
