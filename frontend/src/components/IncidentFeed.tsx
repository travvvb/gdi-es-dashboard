import { useMemo, useState } from 'react';
import type { CSSProperties } from 'react';
import { useNow } from '../hooks/useNow';
import {
  CATEGORY_COLOR,
  CATEGORY_LABEL,
  SEVERITY_COLOR,
  SEVERITY_LABEL,
  SOURCE_LABEL,
  timeAgo,
} from '../lib/format';
import type {
  EntityRef,
  IncidentCategory,
  OpsIncident,
  Severity,
} from '../types';

interface IncidentFeedProps {
  incidents: OpsIncident[];
  selectedId: string | null;
  onSelect: (ref: EntityRef) => void;
}

const SEVERITY_ORDER: Severity[] = ['emergency', 'watch', 'advisory', 'info'];
const CATEGORY_ORDER: IncidentCategory[] = [
  'fire',
  'flood_road',
  'cyclone_storm',
  'medical_rescue',
  'council_notice',
];

export function IncidentFeed({ incidents, selectedId, onSelect }: IncidentFeedProps) {
  const now = useNow(1000);
  const [severity, setSeverity] = useState<Severity | 'all'>('all');
  const [category, setCategory] = useState<IncidentCategory | 'all'>('all');

  const counts = useMemo(() => {
    const map = new Map<Severity, number>();
    for (const incident of incidents) {
      map.set(incident.severity, (map.get(incident.severity) ?? 0) + 1);
    }
    return map;
  }, [incidents]);

  const filtered = useMemo(
    () =>
      incidents
        .filter((i) => (severity === 'all' ? true : i.severity === severity))
        .filter((i) => (category === 'all' ? true : i.category === category))
        .sort(
          (a, b) =>
            SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
            new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
        ),
    [incidents, severity, category]
  );

  return (
    <section className="panel-block incident-panel">
      <div className="panel-heading">
        <div>
          <span className="panel-kicker">REGIONAL</span>
          <h2>ALERTS &amp; NOTICES</h2>
        </div>
        <span className="panel-count">{filtered.length}</span>
      </div>

      <div className="filter-bar">
        <div className="filter-chips">
          <button
            type="button"
            className={`chip ${severity === 'all' ? 'is-on' : ''}`}
            onClick={() => setSeverity('all')}
          >
            ALL
          </button>
          {SEVERITY_ORDER.map((level) => {
            const count = counts.get(level) ?? 0;
            return (
              <button
                key={level}
                type="button"
                className={`chip sev-chip ${severity === level ? 'is-on' : ''} ${count === 0 ? 'is-zero' : ''}`}
                style={{ '--chip': SEVERITY_COLOR[level] } as CSSProperties}
                onClick={() => setSeverity(severity === level ? 'all' : level)}
              >
                {SEVERITY_LABEL[level].slice(0, 4)}
                {count > 0 && <em>{count}</em>}
              </button>
            );
          })}
        </div>
        <select
          className="category-select"
          value={category}
          onChange={(event) => setCategory(event.target.value as IncidentCategory | 'all')}
          aria-label="Filter by category"
        >
          <option value="all">ALL CATEGORIES</option>
          {CATEGORY_ORDER.map((cat) => (
            <option key={cat} value={cat}>
              {CATEGORY_LABEL[cat]}
            </option>
          ))}
        </select>
      </div>

      <div className="incident-list">
        {filtered.length === 0 ? (
          <div className="empty-state">
            <span className="empty-cross">+</span>
            NO ACTIVE ALERTS MATCH FILTER
          </div>
        ) : (
          filtered.map((incident) => (
            <button
              key={incident.id}
              type="button"
              className={`incident-row sev-${incident.severity} ${selectedId === incident.id ? 'is-selected' : ''}`}
              onClick={() => onSelect({ kind: 'incident', id: incident.id })}
            >
              <span className="severity-spine" />
              <div className="incident-row-top">
                <span
                  className="severity-tag"
                  style={{ color: SEVERITY_COLOR[incident.severity] }}
                >
                  {SEVERITY_LABEL[incident.severity]}
                </span>
                <span className="incident-cat" style={{ color: CATEGORY_COLOR[incident.category] }}>
                  {CATEGORY_LABEL[incident.category]}
                </span>
                <span className="incident-age">{timeAgo(incident.updatedAt, now)}</span>
              </div>
              <div className="incident-title">{incident.title}</div>
              <div className="incident-meta">
                <span>{incident.locationLabel}</span>
                <span className="dot-sep">·</span>
                <span>{SOURCE_LABEL[incident.source]}</span>
              </div>
            </button>
          ))
        )}
      </div>
    </section>
  );
}
