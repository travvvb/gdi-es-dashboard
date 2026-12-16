import { compass } from '../lib/format';
import {
  bearingDeg,
  geometryAnchor,
} from '../lib/geo';
import type { AlertZone } from '../lib/geo';
import type { HotspotCluster } from '../lib/hotspots';
import type { OpsIncident, RescueAircraft } from '../types';

export interface NearbyIncident {
  incident: OpsIncident;
  km: number;
  zone: AlertZone;
}

export interface NearbyHotspot extends HotspotCluster {
  zone: AlertZone;
}

export interface SquawkAlert {
  aircraft: RescueAircraft;
  code: string;
  meaning: string;
}

interface NearbyAlertProps {
  incidents: NearbyIncident[];
  hotspots: NearbyHotspot[];
  squawkAlerts?: SquawkAlert[];
  onSelectIncident: (id: string) => void;
  onAcknowledgeZone: (zoneId: string) => void;
  onSelectAircraft?: (icao24: string) => void;
  onAcknowledgeSquawk?: (key: string) => void;
}

function bearingLabel(center: AlertZone, lat: number, lon: number): string {
  const bearing = Math.round(bearingDeg(center, { lat, lon }));
  return `${bearing}° ${compass(bearing)}`;
}

interface ZoneGroup {
  zone: AlertZone;
  incidents: NearbyIncident[];
  hotspots: NearbyHotspot[];
  total: number;
  nearestKm: number;
}

function groupByZone(
  incidents: NearbyIncident[],
  hotspots: NearbyHotspot[]
): ZoneGroup[] {
  const groups = new Map<string, ZoneGroup>();
  const groupFor = (zone: AlertZone): ZoneGroup => {
    const existing = groups.get(zone.id);
    if (existing) return existing;
    const created: ZoneGroup = {
      zone,
      incidents: [],
      hotspots: [],
      total: 0,
      nearestKm: Number.POSITIVE_INFINITY,
    };
    groups.set(zone.id, created);
    return created;
  };

  for (const entry of incidents) {
    const group = groupFor(entry.zone);
    group.incidents.push(entry);
    group.total += 1;
    group.nearestKm = Math.min(group.nearestKm, entry.km);
  }
  for (const entry of hotspots) {
    const group = groupFor(entry.zone);
    group.hotspots.push(entry);
    group.total += 1;
    group.nearestKm = Math.min(group.nearestKm, entry.km);
  }

  return [...groups.values()].sort((a, b) => {
    // Most specific local radius first, then the closest trigger.
    if (a.zone.radiusKm !== b.zone.radiusKm) {
      return a.zone.radiusKm - b.zone.radiusKm;
    }
    return a.nearestKm - b.nearestKm;
  });
}

export function NearbyAlert({
  incidents,
  hotspots,
  squawkAlerts = [],
  onSelectIncident,
  onAcknowledgeZone,
  onSelectAircraft,
  onAcknowledgeSquawk,
}: NearbyAlertProps) {
  const groups = groupByZone(incidents, hotspots);
  if (groups.length === 0 && squawkAlerts.length === 0) return null;

  return (
    <div className="nearby-alert-stack">
      {squawkAlerts.map((alert) => (
        <div
          className="nearby-alert is-emergency"
          role="alert"
          aria-live="polite"
          key={`sq:${alert.aircraft.icao24}:${alert.code}`}
        >
          <span className="nearby-alert-pulse" aria-hidden="true" />
          <div className="nearby-alert-body">
            <div className="nearby-alert-kicker">
              TRANSPONDER ALERT · SQUAWK {alert.code} · {alert.aircraft.distanceToYkddKm.toFixed(1)} KM FROM YKDD
            </div>
            <div className="nearby-alert-title">{alert.meaning}</div>
            <div className="nearby-alert-sub">
              {alert.aircraft.callsign}
              {alert.aircraft.registration ? ` · ${alert.aircraft.registration}` : ''}
              {alert.aircraft.aircraftType ? ` · ${alert.aircraft.aircraftType}` : ''}
            </div>
          </div>
          <div className="nearby-alert-actions">
            {onSelectAircraft && (
              <button
                type="button"
                className="alert-btn"
                onClick={() => onSelectAircraft(alert.aircraft.icao24)}
              >
                VIEW
              </button>
            )}
            {onAcknowledgeSquawk && (
              <button
                type="button"
                className="alert-btn alert-ack"
                onClick={() => onAcknowledgeSquawk(`sq:${alert.aircraft.icao24}:${alert.code}`)}
              >
                ACK
              </button>
            )}
          </div>
        </div>
      ))}
      {groups.map((group) => {
        const nearestIncident = group.incidents[0] ?? null;
        const nearestHotspot = group.hotspots[0] ?? null;
        const useIncident =
          nearestIncident !== null &&
          (nearestHotspot === null || nearestIncident.km <= nearestHotspot.km);

        const anchor = nearestIncident
          ? geometryAnchor(nearestIncident.incident.geometry)
          : null;
        const title = useIncident
          ? nearestIncident.incident.title
          : 'BUSHFIRE HOTSPOT DETECTED';
        const km = useIncident ? nearestIncident.km : nearestHotspot?.km ?? 0;
        const bearing =
          useIncident && anchor
            ? bearingLabel(group.zone, anchor.lat, anchor.lon)
            : nearestHotspot
              ? bearingLabel(group.zone, nearestHotspot.lat, nearestHotspot.lon)
              : '—';
        const emergency = group.incidents.some(
          (entry) => entry.incident.severity === 'emergency'
        );

        return (
          <div
            className={`nearby-alert ${emergency ? 'is-emergency' : ''}`}
            role="alert"
            aria-live="polite"
            key={group.zone.id}
          >
            <span className="nearby-alert-pulse" aria-hidden="true" />
            <div className="nearby-alert-body">
              <div className="nearby-alert-kicker">
                {group.zone.short} · {group.zone.radiusKm} KM ALERT · {group.total}{' '}
                {group.total === 1 ? 'TRIGGER' : 'TRIGGERS'} · NEAREST {km.toFixed(1)} KM {bearing}
              </div>
              <div className="nearby-alert-title">{title}</div>
              <div className="nearby-alert-sub">
                {useIncident
                  ? `${nearestIncident.incident.locationLabel} · ${nearestIncident.incident.severity.toUpperCase()}`
                  : 'MyFireWatch 72 h satellite hotspot · verify before tasking'}
                {group.total > 1
                  ? ` · +${group.total - 1} more inside ${group.zone.radiusKm} km`
                  : ''}
              </div>
            </div>
            <div className="nearby-alert-actions">
              {useIncident && (
                <button
                  type="button"
                  className="alert-btn"
                  onClick={() => onSelectIncident(nearestIncident.incident.id)}
                >
                  VIEW
                </button>
              )}
              <button
                type="button"
                className="alert-btn alert-ack"
                onClick={() => onAcknowledgeZone(group.zone.id)}
              >
                ACK
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
