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
  fmtWeekday,
  OPERATOR_LABEL,
  SEVERITY_COLOR,
  SEVERITY_LABEL,
  SOURCE_LABEL,
  timeAgo,
  trendGlyph,
} from '../lib/format';
import {
  AIRSTRIPS,
  bearingDeg,
  geometryAnchor,
  haversineKm,
  PLACES,
  YKDD,
} from '../lib/geo';
import type { Airstrip, Place } from '../lib/geo';
import type { ReactNode } from 'react';
import type {
  DashboardState,
  EntityRef,
  OpsIncident,
  RescueAircraft,
  WeatherForecast,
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
        {aircraft.isStandby && <span className="badge badge-standby">STANDBY AT YKDD</span>}
        {!aircraft.isStandby && aircraft.isOnGround && <span className="badge badge-standby">ON GROUND</span>}
        {aircraft.isInboundToYkdd && <span className="badge badge-inbound">INBOUND YKDD</span>}
        {aircraft.isStaleLastKnown && <span className="badge badge-stale">LAST KNOWN</span>}
      </div>

      {aircraft.isStaleLastKnown && (
        <div className="callout callout-amber">
          <strong>LAST KNOWN — TRANSPONDER LOST</strong>
          <p>
            No ADS-B contact for {timeAgo(aircraft.lastSeenAt, now)}. Position, heading and
            altitude are frozen at last contact and retained for 10 minutes inside the 100 km
            scope under the low-altitude Pilbara coverage rule.
          </p>
        </div>
      )}

      <Rows
        rows={[
          ['CARRIER', aircraft.carrier ?? '—'],
          ['DEPARTURE', aircraft.originLabel ?? '—'],
          ['DESTINATION', aircraft.destinationLabel ?? '—'],
          ...(aircraft.route
            ? [[
                'SCHEDULE',
                `${aircraft.route.label} · ${aircraft.route.direction === 'departure' ? 'DEPARTURE' : 'ARRIVAL'}`,
              ] as [string, string]]
            : []),
          ['STATUS', aircraft.isStandby ? 'STANDBY AT YKDD' : aircraft.isOnGround ? 'ON GROUND' : 'AIRBORNE'],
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

function StationDetail({
  station,
  now,
  forecast,
}: {
  station: WeatherTelemetry;
  now: number;
  forecast: WeatherForecast | null;
}) {
  // The Open-Meteo current block is co-located with the YKDD forecast, so it is
  // only meaningful for the aerodrome station itself.
  const current = station.stationId === 'YKDD' ? forecast?.current ?? null : null;
  const currentRows: Array<[string, string]> = current
    ? [
        ['CONDITION', current.summary.toUpperCase()],
        [
          'FEELS LIKE',
          current.apparentTempC === null ? '—' : `${current.apparentTempC.toFixed(1)}°C`,
        ],
        [
          'HUMIDITY',
          current.humidityPct === null ? '—' : `${Math.round(current.humidityPct)}%`,
        ],
      ]
    : [];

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
          ...currentRows,
          ['TEMPERATURE', station.tempC === null ? '—' : `${station.tempC.toFixed(1)}°C`],
          ['DEWPOINT', station.dewpointC === null ? '—' : `${station.dewpointC.toFixed(1)}°C`],
          ['WIND', `${fmtDeg(station.windDirDeg)} / ${fmtKt(station.windSpeedKt)}`],
          ['GUSTS', fmtKt(station.windGustKt)],
          ['VISIBILITY', station.visibilityKm === null ? '—' : `${station.visibilityKm.toFixed(1)} KM`],
          ['QNH', fmtQnh(station.qnhHpa)],
          ['FLIGHT CATEGORY', station.flightCategory],
        ]}
      />

      {station.stationId === 'YKDD' && forecast && forecast.days.length > 0 && (
        <div className="drawer-section">
          <span className="section-label">YKDD 4-DAY FORECAST</span>
          <div className="forecast-table">
            {forecast.days.map((day, index) => (
              <div className="forecast-table-row" key={day.date}>
                <span className={`forecast-table-day ${index === 0 ? 'is-today' : ''}`}>
                  {index === 0 ? 'TODAY' : fmtWeekday(day.date)}
                </span>
                <span className="forecast-table-summary">{day.summary}</span>
                <span className="forecast-table-temp">
                  {day.maxTempC === null ? '—' : `${Math.round(day.maxTempC)}°`}
                  <span className="forecast-table-min">
                    {day.minTempC === null ? '—' : `${Math.round(day.minTempC)}°`}
                  </span>
                </span>
                <span className="forecast-table-rain">
                  {day.rainChancePct === null ? '—' : `${Math.round(day.rainChancePct)}%`}
                </span>
                <span className="forecast-table-wind">
                  {fmtDeg(day.windDirDeg)} {fmtKt(day.windSpeedKt)}
                </span>
              </div>
            ))}
          </div>
          <div className="forecast-foot">
            {forecast.source} · issued {fmtDateTime(forecast.issuedAt)}
          </div>
        </div>
      )}

      {station.rawMetar && (
        <div className="drawer-section">
          <span className="section-label">RAW METAR</span>
          <pre className="raw-metar">{station.rawMetar}</pre>
        </div>
      )}

      <div className="drawer-note">
        <span className="note-title">AVIATION WEATHER</span>
        YKDD reports its own METAR. Only stations inside the 100 km operating ring are shown;
        local terrain, dust and convective activity can still differ from the aerodrome
        report.
      </div>
    </>
  );
}

function AirstripDetail({ airstrip }: { airstrip: Airstrip }) {
  const distanceKm = haversineKm(YKDD, airstrip);
  const bearing = bearingDeg(YKDD, airstrip);

  return (
    <>
      <div className="drawer-badges">
        <span className="badge badge-op">AIRSTRIP</span>
        <span className="badge badge-op">WITHIN 100 KM</span>
      </div>

      <Rows
        rows={[
          ['IDENT', airstrip.ident],
          ['ICAO', airstrip.icao ?? '—'],
          ['NAME', airstrip.name],
          ['ELEVATION', airstrip.elevationFt ? `${airstrip.elevationFt} FT` : '—'],
          ['DIST TO YKDD', fmtDistance(distanceKm)],
          ['BRG FROM YKDD', `${fmtDeg(bearing)} ${compass(bearing)}`],
          ['COORDINATES', fmtCoord(airstrip.lat, airstrip.lon)],
        ]}
      />

      <div className="drawer-note">
        <span className="note-title">AIRSTRIP USE</span>
        Private, mining and station strips in the Pilbara may be unlicensed, unlit or closed
        without notice. Strip condition, access and PPR requirements must be confirmed with the
        operator before use.
      </div>
    </>
  );
}

function PlaceDetail({ place }: { place: Place }) {
  const distanceKm = haversineKm(YKDD, place);
  const bearing = bearingDeg(YKDD, place);
  const typeLabel =
    place.kind === 'mine'
      ? 'MINESITE'
      : place.kind === 'community'
        ? 'ABORIGINAL COMMUNITY'
        : 'TRAVELLER SERVICES';

  return (
    <>
      <div className="drawer-badges">
        <span className="badge badge-op">{typeLabel}</span>
        <span className="badge badge-op">WITHIN 100 KM</span>
      </div>

      <Rows
        rows={[
          ['NAME', place.name],
          ['TYPE', typeLabel],
          ...(place.operator ? [['OPERATOR', place.operator] as [string, string]] : []),
          ['DIST TO YKDD', fmtDistance(distanceKm)],
          ['BRG FROM YKDD', `${fmtDeg(bearing)} ${compass(bearing)}`],
          ['COORDINATES', fmtCoord(place.lat, place.lon)],
        ]}
      />

      <div className="drawer-note">
        <span className="note-title">
          {place.kind === 'mine' ? 'MINESITE REFERENCE' : 'LOCAL WAYPOINT'}
        </span>
        {place.note}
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
    } else if (selection.kind === 'station') {
      const station = state.weather.find((w) => w.stationId === selection.id);
      kindLabel = 'WEATHER // METAR';
      if (station) {
        title = `${station.stationId} · ${station.stationName}`;
        subtitle = `FLIGHT CATEGORY ${station.flightCategory}`;
        body = <StationDetail station={station} now={now} forecast={state.forecast} />;
      } else {
        title = 'STATION UNAVAILABLE';
        subtitle = 'No observation stored';
      }
    } else if (selection.kind === 'place') {
      const place = PLACES.find((p) => p.id === selection.id);
      kindLabel =
        place?.kind === 'mine' ? 'MINESITE // 100 KM SCOPE' : 'PLACE // LOCAL WAYPOINT';
      if (place) {
        title = place.name;
        const role =
          place.kind === 'mine'
            ? place.operator?.toUpperCase() ?? 'MINESITE'
            : place.kind === 'community'
              ? 'COMMUNITY'
              : 'ROADHOUSE';
        subtitle = `${role} · ${fmtDistance(haversineKm(YKDD, place))} FROM YKDD`;
        body = <PlaceDetail place={place} />;
      } else {
        title = 'PLACE NOT FOUND';
        subtitle = 'Static waypoint dataset updated?';
      }
    } else {
      const airstrip = AIRSTRIPS.find((a) => a.ident === selection.id);
      kindLabel = 'AIRSTRIP // 100 KM SCOPE';
      if (airstrip) {
        title = airstrip.name;
        subtitle = `${airstrip.ident} · ${fmtDistance(haversineKm(YKDD, airstrip))} FROM YKDD`;
        body = <AirstripDetail airstrip={airstrip} />;
      } else {
        title = 'AIRSTRIP NOT FOUND';
        subtitle = 'Static dataset updated?';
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
