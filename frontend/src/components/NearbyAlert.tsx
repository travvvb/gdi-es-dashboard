import { compass } from '../lib/format';
import { bearingDeg, geometryAnchor, YKDD } from '../lib/geo';
import type { HotspotCluster } from '../lib/hotspots';
import type { OpsIncident } from '../types';

export interface NearbyIncident {
  incident: OpsIncident;
  km: number;
}

interface NearbyAlertProps {
  incidents: NearbyIncident[];
  hotspots: HotspotCluster[];
  soundOn: boolean;
  onToggleSound: () => void;
  onSelectIncident: (id: string) => void;
  onDismiss: () => void;
}

function bearingLabel(lat: number, lon: number): string {
  const bearing = Math.round(bearingDeg(YKDD, { lat, lon }));
  return `${bearing}° ${compass(bearing)}`;
}

export function NearbyAlert({
  incidents,
  hotspots,
  soundOn,
  onToggleSound,
  onSelectIncident,
  onDismiss,
}: NearbyAlertProps) {
  const total = incidents.length + hotspots.length;
  if (total === 0) return null;

  const nearestIncident = incidents[0] ?? null;
  const nearestHotspot = hotspots[0] ?? null;
  const useIncident =
    nearestIncident !== null &&
    (nearestHotspot === null || nearestIncident.km <= nearestHotspot.km);

  const anchor = nearestIncident ? geometryAnchor(nearestIncident.incident.geometry) : null;
  const title = useIncident
    ? nearestIncident.incident.title
    : 'BUSHFIRE HOTSPOT DETECTED';
  const km = useIncident ? nearestIncident.km : nearestHotspot?.km ?? 0;
  const bearing =
    useIncident && anchor
      ? bearingLabel(anchor.lat, anchor.lon)
      : nearestHotspot
        ? bearingLabel(nearestHotspot.lat, nearestHotspot.lon)
        : '—';
  const emergency = incidents.some((entry) => entry.incident.severity === 'emergency');

  return (
    <div
      className={`nearby-alert ${emergency ? 'is-emergency' : ''}`}
      role="alert"
      aria-live="polite"
    >
      <span className="nearby-alert-pulse" aria-hidden="true" />
      <div className="nearby-alert-body">
        <div className="nearby-alert-kicker">
          60 KM ALERT · {total} {total === 1 ? 'TRIGGER' : 'TRIGGERS'} · NEAREST {km.toFixed(1)} KM {bearing}
        </div>
        <div className="nearby-alert-title">{title}</div>
        <div className="nearby-alert-sub">
          {useIncident
            ? `${nearestIncident.incident.locationLabel} · ${nearestIncident.incident.severity.toUpperCase()}`
            : 'MyFireWatch 72 h satellite hotspot · verify before tasking'}
          {total > 1 ? ` · +${total - 1} more inside 60 km` : ''}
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
          className={`alert-btn ${soundOn ? 'is-on' : ''}`}
          onClick={onToggleSound}
          title={soundOn ? 'Mute audible alerts' : 'Enable audible alerts'}
        >
          {soundOn ? 'SOUND ON' : 'SOUND OFF'}
        </button>
        <button type="button" className="alert-btn alert-ack" onClick={onDismiss}>
          ACK
        </button>
      </div>
    </div>
  );
}
