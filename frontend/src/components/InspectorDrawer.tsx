import { useNow } from '../hooks/useNow';
import {
  CATEGORY_COLOR,
  CATEGORY_LABEL,
  categoryColor,
  compass,
  fmtAlt,
  fmtCoord,
  fmtDateTime,
  fmtDeg,
  fmtDistance,
  fmtFpm,
  fmtKt,
  fmtQnh,
  OPERATOR_LABEL,
  SEVERITY_COLOR,
  SEVERITY_LABEL,
  SOURCE_LABEL,
  timeAgo,
  trendGlyph,
} from '../lib/format';
import { geometryAnchor } from '../lib/geo';
import type { ReactNode } from 'react';
import type {
  DashboardState,
  EntityRef,
  OpsIncident,
  RescueAircraft,
  WeatherTelemetry,
} from '../types';

interface InspectorDrawerProps {
  state: DashboardState | null;
  selection: EntityRef | null;
  onClose: () => void;
}

function Rows({ rows }: { rows: Array<[string, string, string?]> }) {
  return (
    <dl className="detail-grid">
      {rows.map(([label, value, tone]) => (
        <div className="detail-row" key={label}>
          <dt>{label}</dt>
          <dd className={tone ? `tone-${tone}` : undefined}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function AircraftDetail({ aircraft, now }: { aircraft: RescueAircraft; now: number }) {
  return (
    <>
      <div className="drawer-badges">
        <span className="badge badge-op">{OPERATOR_LABEL[aircraft.operatorCategory]}</span>
        {aircraft.isPriorityRescue && <span className="badge badge-rescue">PRIORITY RESCUE</span>}
        {aircraft.isInboundToYkdd && <span className="badge badge-inbound">INBOUND YKDD</span>}
        {aircraft.isStaleLastKnown && <span className="badge badge-stale">LAST KNOWN</span>}
      </div>

      {aircraft.isStaleLastKnown && (
        <div className="callout callout-amber">
          <strong>LAST KNOWN — TRANSPONDER LOST</strong>
          <p>
            No ADS-B contact for {timeAgo(aircraft.lastSeenAt, now)}. Position, heading and
            altitude are frozen at last contact and retained for 10 minutes inside the 150 km
            scope under the low-altitude Pilbara coverage rule.
          </p>
        </div>
      )}

      <Rows
        rows={[
          ['ALTITUDE', fmtAlt(aircraft.altitudeFt)],
          ['GROUND SPEED', fmtKt(aircraft.groundSpeedKt)],
          ['VERTICAL RATE', `${trendGlyph(aircraft.verticalRateFpm)} ${fmtFpm(aircraft.verticalRateFpm)}`],
          ['HEADING', `${fmtDeg(aircraft.headingDeg)} ${compass(aircraft.headingDeg)}`],
          ['DIST TO YKDD', fmtDistance(aircraft.distanceToYkddKm)],
          ['BRG TO YKDD', `${fmtDeg(aircraft.bearingToYkddDeg)} ${compass(aircraft.bearingToYkddDeg)}`],
          ['POSITION', fmtCoord(aircraft.lat, aircraft.lon)],
          ['REGISTRATION', aircraft.registration ?? '—'],
          ['AIRCRAFT TYPE', aircraft.aircraftType ?? '—'],
          ['ICAO 24-BIT', aircraft.icao24.toUpperCase()],
          ['LAST SEEN', `${fmtDateTime(aircraft.lastSeenAt)} · ${timeAgo(aircraft.lastSeenAt, now)}`],
        ]}
      />

      <div className="drawer-note">
        <span className="note-title">ADS-B COVERAGE</span>
        Terrestrial receivers in the East Pilbara lose low-altitude targets below roughly
        5,000–10,000 ft. A target disappearing near YKDD is not evidence of a crash; check
        company radio, CTAF 126.9 and the operator before escalating.
      </div>
    </>
  );
}

function IncidentDetail({ incident, now }: { incident: OpsIncident; now: number }) {
  const anchor = geometryAnchor(incident.geometry);

  return (
    <>
      <div className="drawer-badges">
        <span
          className="badge badge-sev"
          style={{ color: SEVERITY_COLOR[incident.severity], borderColor: SEVERITY_COLOR[incident.severity] }}
        >
          {SEVERITY_LABEL[incident.severity]}
        </span>
        <span className="badge badge-op" style={{ color: CATEGORY_COLOR[incident.category] }}>
          {CATEGORY_LABEL[incident.category]}
        </span>
        <span className="badge badge-op">{SOURCE_LABEL[incident.source]}</span>
      </div>

      <Rows
        rows={[
          ['LOCATION', incident.locationLabel],
          ['ISSUED', fmtDateTime(incident.issuedAt)],
          ['UPDATED', `${fmtDateTime(incident.updatedAt)} · ${timeAgo(incident.updatedAt, now)}`],
          ['COORDINATES', anchor ? fmtCoord(anchor.lat, anchor.lon) : 'NO GEOMETRY'],
          ['GEOMETRY', incident.geometry ? incident.geometry.type.toUpperCase() : 'TEXT ONLY'],
        ]}
      />

      <div className="drawer-section">
        <span className="section-label">FULL ALERT TEXT</span>
        <p className="alert-body">{incident.summary || incident.title}</p>
      </div>

      {incident.url && (
        <a className="source-link" href={incident.url} target="_blank" rel="noreferrer">
          OPEN SOURCE RECORD ↗
        </a>
      )}
    </>
  );
}

function StationDetail({ station, now }: { station: WeatherTelemetry; now: number }) {
  return (
    <>
      <div className="drawer-badges">
        <span
          className="badge badge-sev"
          style={{ color: categoryColor(station.flightCategory), borderColor: categoryColor(station.flightCategory) }}
        >
          {station.flightCategory}
        </span>
        <span className="badge badge-op">METAR</span>
      </div>

      <Rows
        rows={[
          ['STATION', `${station.stationId} · ${station.stationName}`],
          ['OBSERVED', `${fmtDateTime(station.observedAt)} · ${timeAgo(station.observedAt, now)}`],
          ['TEMPERATURE', station.tempC === null ? '—' : `${station.tempC.toFixed(1)}°C`],
          ['DEWPOINT', station.dewpointC === null ? '—' : `${station.dewpointC.toFixed(1)}°C`],
          ['WIND', `${fmtDeg(station.windDirDeg)} / ${fmtKt(station.windSpeedKt)}`],
          ['GUSTS', fmtKt(station.windGustKt)],
          ['VISIBILITY', station.visibilityKm === null ? '—' : `${station.visibilityKm.toFixed(1)} KM`],
          ['QNH', fmtQnh(station.qnhHpa)],
          ['FLIGHT CATEGORY', station.flightCategory],
        ]}
      />

      {station.rawMetar && (
        <div className="drawer-section">
          <span className="section-label">RAW METAR</span>
          <pre className="raw-metar">{station.rawMetar}</pre>
        </div>
      )}

      <div className="drawer-note">
        Aviation weather reference is YNWN Newman, approximately 126 km south-east of YKDD.
        Local terrain, dust and convective activity can differ materially from the aerodrome
        report.
      </div>
    </>
  );
}

export function InspectorDrawer({ state, selection, onClose }: InspectorDrawerProps) {
  const now = useNow(1000);
  const open = Boolean(state && selection);

  let kindLabel = '';
  let title = '';
  let subtitle = '';
  let body: ReactNode = null;

  if (state && selection) {
    if (selection.kind === 'aircraft') {
      const aircraft = state.aircraft.find((a) => a.icao24 === selection.id);
      kindLabel = 'AIR TRACK // ADS-B';
      if (aircraft) {
        title = aircraft.callsign;
        subtitle = `${aircraft.aircraftType ?? 'UNKNOWN TYPE'} · ${aircraft.registration ?? aircraft.icao24.toUpperCase()}`;
        body = <AircraftDetail aircraft={aircraft} now={now} />;
      } else {
        title = 'TRACK NO LONGER AVAILABLE';
        subtitle = 'Target expired outside the retention window';
      }
    } else if (selection.kind === 'incident') {
      const incident = state.incidents.find((i) => i.id === selection.id);
      kindLabel = 'ALERT // REGIONAL FEED';
      if (incident) {
        title = incident.title;
        subtitle = incident.locationLabel;
        body = <IncidentDetail incident={incident} now={now} />;
      } else {
        title = 'ALERT NO LONGER ACTIVE';
        subtitle = 'Record expired from the local store';
      }
    } else {
      const station = state.weather.find((w) => w.stationId === selection.id);
      kindLabel = 'WEATHER // METAR';
      if (station) {
        title = `${station.stationId} · ${station.stationName}`;
        subtitle = `FLIGHT CATEGORY ${station.flightCategory}`;
        body = <StationDetail station={station} now={now} />;
      } else {
        title = 'STATION UNAVAILABLE';
        subtitle = 'No observation stored';
      }
    }
  }

  return (
    <aside className={`drawer ${open ? 'is-open' : ''}`} aria-hidden={!open}>
      {open && (
        <div className="drawer-inner">
          <header className="drawer-head">
            <div className="drawer-kicker">{kindLabel}</div>
            <button type="button" className="drawer-close" onClick={onClose} aria-label="Close inspector">
              ✕
            </button>
            <h2>{title}</h2>
            <div className="drawer-sub">{subtitle}</div>
          </header>
          <div className="drawer-body">{body}</div>
        </div>
      )}
    </aside>
  );
}
