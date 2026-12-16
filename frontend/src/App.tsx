import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AboutPanel } from './components/AboutPanel';
import { AircraftPanel } from './components/AircraftPanel';
import type { AcknowledgedAlert } from './components/AcknowledgedAlerts';
import { HealthFooter } from './components/HealthFooter';
import { IncidentFeed } from './components/IncidentFeed';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MovementsPanel } from './components/MovementsPanel';
import { NearbyAlert } from './components/NearbyAlert';
import type {
  NearbyHotspot,
  NearbyIncident,
  SquawkAlert,
} from './components/NearbyAlert';
import { TacticalMap } from './components/TacticalMap';
import { TopHud } from './components/TopHud';
import { useOpsStream } from './hooks/useOpsStream';
import {
  AIRSTRIPS,
  ALERT_ZONES,
  distanceToGeometryKm,
  geometryAnchor,
  haversineKm,
  PLACES,
  WEATHER_STATIONS,
} from './lib/geo';
import type { AlertZone } from './lib/geo';
import type { HotspotCluster } from './lib/hotspots';
import type { EntityRef, FlyTarget, LayerState, OpsIncident } from './types';

const ACK_STORAGE_KEY = 'gddd.acknowledgedAlerts.v1';
const SOUND_STORAGE_KEY = 'gddd.soundOn.v1';
/** Acknowledged alerts drop off the local log after 12 hours. */
const ACK_TTL_MS = 12 * 3_600_000;

const SQUAWK_MEANINGS: Record<string, string> = {
  '7500': 'HIJACK / UNLAWFUL INTERFERENCE (7500)',
  '7600': 'RADIO COMMUNICATION FAILURE (7600)',
  '7700': 'GENERAL EMERGENCY (7700)',
};

function loadSoundPreference(): boolean {
  try {
    const raw = window.localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw === '0') return false;
    if (raw === '1') return true;
  } catch {
    /* ignore */
  }
  // Default ON (actual audio playback still requires a user gesture to unlock).
  return true;
}

function incidentAlertKey(incident: OpsIncident): string {
  return `i:${incident.id}:${incident.severity}`;
}

function hotspotAlertKey(hotspot: HotspotCluster): string {
  return `h:${hotspot.lat.toFixed(2)}:${hotspot.lon.toFixed(2)}`;
}

function isAcknowledgedAlert(value: unknown): value is AcknowledgedAlert {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<AcknowledgedAlert>;
  return (
    typeof entry.key === 'string' &&
    (entry.kind === 'incident' || entry.kind === 'hotspot') &&
    typeof entry.title === 'string' &&
    typeof entry.detail === 'string' &&
    typeof entry.km === 'number' &&
    (entry.severity === null ||
      entry.severity === 'info' ||
      entry.severity === 'advisory' ||
      entry.severity === 'watch' ||
      entry.severity === 'emergency') &&
    (entry.incidentId === undefined || typeof entry.incidentId === 'string') &&
    typeof entry.ackedAt === 'string' &&
    !Number.isNaN(Date.parse(entry.ackedAt))
  );
}

function loadAcknowledgedAlerts(): AcknowledgedAlert[] {
  try {
    const raw = window.localStorage.getItem(ACK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const cutoff = Date.now() - ACK_TTL_MS;
    return parsed
      .filter(isAcknowledgedAlert)
      .filter((entry) => Date.parse(entry.ackedAt) >= cutoff)
      .sort((a, b) => b.ackedAt.localeCompare(a.ackedAt))
      .slice(0, 50);
  } catch {
    return [];
  }
}

/**
 * Pick the most specific alert ring containing the trigger: Youngaleena's
 * 10 km community ring or Auski's 20 km roadhouse ring take precedence over
 * the broad 60 km YKDD operational ring.
 */
function matchAlertZone(
  candidates: Array<{ zone: AlertZone; km: number }>
): { zone: AlertZone; km: number } | null {
  let best: { zone: AlertZone; km: number } | null = null;
  for (const candidate of candidates) {
    if (candidate.km > candidate.zone.radiusKm) continue;
    if (
      !best ||
      candidate.zone.radiusKm < best.zone.radiusKm ||
      (candidate.zone.radiusKm === best.zone.radiusKm &&
        candidate.km < best.km)
    ) {
      best = candidate;
    }
  }
  return best;
}

/** Three short tones; created lazily after a user gesture unlocks audio. */
function playAlertTone(ctx: AudioContext): void {
  const start = ctx.currentTime;
  const tones = [660, 660, 880];
  tones.forEach((frequency, index) => {
    const at = start + index * 0.22;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.16, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.18);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.2);
  });
}

export default function App() {
  const { state, connected, error, refresh } = useOpsStream();
  const [selection, setSelection] = useState<EntityRef | null>(null);
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(null);
  const [recenterNonce, setRecenterNonce] = useState(0);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [hotspots, setHotspots] = useState<HotspotCluster[]>([]);
  const [soundOn, setSoundOn] = useState<boolean>(loadSoundPreference);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState<AcknowledgedAlert[]>(
    loadAcknowledgedAlerts
  );
  const audioCtxRef = useRef<AudioContext | null>(null);
  const lastAlertRef = useRef('');
  const [layers, setLayers] = useState<LayerState>({
    satellite: false,
    rings: true,
    warnings: true,
    roads: true,
    railways: true,
    hotspots: true,
    places: true,
    mines: true,
    airstrips: true,
    traffic: 'all',
  });

  /* Persist acknowledgements so a manual refresh keeps the local log. */
  useEffect(() => {
    try {
      window.localStorage.setItem(ACK_STORAGE_KEY, JSON.stringify(acknowledged));
    } catch {
      /* storage may be unavailable in private mode — keep in memory only */
    }
  }, [acknowledged]);

  useEffect(() => {
    try {
      window.localStorage.setItem(SOUND_STORAGE_KEY, soundOn ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [soundOn]);

  // Browsers require a user gesture before audio can play. If sound is enabled by
  // default, unlock/resume the AudioContext on the first interaction.
  useEffect(() => {
    if (!soundOn) return;
    const Ctor =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return;
    const unlock = () => {
      const ctx = audioCtxRef.current ?? new Ctor();
      audioCtxRef.current = ctx;
      void ctx.resume().catch(() => {});
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    window.addEventListener('keydown', unlock, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }, [soundOn]);

  /* Drop acknowledgements that have aged out while the page stays open. */
  useEffect(() => {
    const timer = window.setInterval(() => {
      const cutoff = Date.now() - ACK_TTL_MS;
      setAcknowledged((current) => {
        const next = current.filter((entry) => Date.parse(entry.ackedAt) >= cutoff);
        return next.length === current.length ? current : next;
      });
    }, 5 * 60_000);
    return () => window.clearInterval(timer);
  }, []);

  const handleRefresh = useCallback(() => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshError(null);
    console.info('[refresh] manual refresh started');
    void refresh()
      .then((result) => {
        if (!result.ok) {
          setRefreshError(result.error ?? 'One or more sources failed to refresh');
          console.warn('[refresh] manual refresh failed', result);
        } else {
          setRefreshError(null);
          console.info('[refresh] manual refresh completed', result);
        }
      })
      .catch((err) => {
        const message = err instanceof Error ? err.message : 'Refresh failed';
        setRefreshError(message);
        console.error('[refresh] manual refresh error', err);
      })
      .finally(() => {
        setRefreshing(false);
        // Nudge map overlays (hotspots) to refresh after manual data refresh.
        window.dispatchEvent(new Event('gdi:hotspots-refresh'));
      });
  }, [refresh, refreshing]);

  const toggleSound = useCallback(() => {
    setSoundOn((current) => {
      if (current) return false;
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (Ctor) {
        const ctx = audioCtxRef.current ?? new Ctor();
        audioCtxRef.current = ctx;
        void ctx.resume();
      }
      return true;
    });
  }, []);

  const nearbyIncidents = useMemo<NearbyIncident[]>(() => {
    if (!state) return [];
    const out: NearbyIncident[] = [];
    for (const incident of state.incidents) {
      if (incident.source !== 'emergency_wa') continue;
      const match = matchAlertZone(
        ALERT_ZONES.map((zone) => ({
          zone,
          km: distanceToGeometryKm(incident.geometry, zone) ?? Number.POSITIVE_INFINITY,
        }))
      );
      if (!match) continue;
      out.push({ incident, km: match.km, zone: match.zone });
    }
    return out.sort((a, b) => a.km - b.km);
  }, [state]);

  const nearbyHotspots = useMemo<NearbyHotspot[]>(() => {
    const out: NearbyHotspot[] = [];
    for (const hotspot of hotspots) {
      const match = matchAlertZone(
        ALERT_ZONES.map((zone) => ({
          zone,
          km: haversineKm(zone, hotspot),
        }))
      );
      if (!match) continue;
      out.push({ ...hotspot, km: match.km, zone: match.zone });
    }
    return out.sort((a, b) => a.km - b.km);
  }, [hotspots]);

  const squawkAlerts = useMemo<SquawkAlert[]>(() => {
    if (!state) return [];
    const out: SquawkAlert[] = [];
    for (const ac of state.aircraft) {
      const code = (ac.squawk ?? '').trim();
      const meaning = SQUAWK_MEANINGS[code];
      if (!meaning) continue;
      out.push({ aircraft: ac, code, meaning });
    }
    return out.sort((a, b) => a.aircraft.distanceToYkddKm - b.aircraft.distanceToYkddKm);
  }, [state]);

  const acknowledgedKeys = useMemo(
    () => new Set(acknowledged.map((entry) => entry.key)),
    [acknowledged]
  );

  const pendingIncidents = useMemo(
    () =>
      nearbyIncidents.filter(
        ({ incident }) => !acknowledgedKeys.has(incidentAlertKey(incident))
      ),
    [nearbyIncidents, acknowledgedKeys]
  );

  const pendingHotspots = useMemo(
    () =>
      nearbyHotspots.filter(
        (hotspot) => !acknowledgedKeys.has(hotspotAlertKey(hotspot))
      ),
    [nearbyHotspots, acknowledgedKeys]
  );

  const squawkAlertKey = (a: SquawkAlert) => `sq:${a.aircraft.icao24}:${a.code}`;

  const pendingSquawks = useMemo(
    () => squawkAlerts.filter((a) => !acknowledgedKeys.has(squawkAlertKey(a))),
    [squawkAlerts, acknowledgedKeys]
  );

  const activeAlertKeys = useMemo(
    () =>
      new Set([
        ...nearbyIncidents.map(({ incident }) => incidentAlertKey(incident)),
        ...nearbyHotspots.map((hotspot) => hotspotAlertKey(hotspot)),
        ...squawkAlerts.map((a) => squawkAlertKey(a)),
      ]),
    [nearbyIncidents, nearbyHotspots, squawkAlerts]
  );

  const pendingSignature = useMemo(
    () =>
      [
        ...pendingIncidents.map(
          ({ incident, zone }) => `${zone.id}:${incidentAlertKey(incident)}`
        ),
        ...pendingHotspots.map(
          (hotspot) => `${hotspot.zone.id}:${hotspotAlertKey(hotspot)}`
        ),
        ...pendingSquawks.map((a) => squawkAlertKey(a)),
      ].join('|'),
    [pendingIncidents, pendingHotspots, pendingSquawks]
  );

  const acknowledgeAlerts = useCallback(
    (zoneId: string) => {
      const zoneIncidents = pendingIncidents.filter(
        ({ zone }) => zone.id === zoneId
      );
      const zoneHotspots = pendingHotspots.filter(
        ({ zone }) => zone.id === zoneId
      );
      if (zoneIncidents.length === 0 && zoneHotspots.length === 0) return;
      const ackedAt = new Date().toISOString();
      const entries: AcknowledgedAlert[] = [
        ...zoneIncidents.map(({ incident, km, zone }) => ({
          key: incidentAlertKey(incident),
          kind: 'incident' as const,
          title: incident.title,
          detail: `${incident.locationLabel} · ${incident.severity.toUpperCase()} · ${zone.short}`,
          km,
          severity: incident.severity,
          incidentId: incident.id,
          ackedAt,
        })),
        ...zoneHotspots.map((hotspot) => ({
          key: hotspotAlertKey(hotspot),
          kind: 'hotspot' as const,
          title: 'Bushfire hotspot',
          detail: `MYFIREWATCH 0-24H ? ${hotspot.zone.short}`,
          km: hotspot.km,
          severity: null,
          ackedAt,
        })),
      ];
      setAcknowledged((current) => {
        const byKey = new Map(current.map((entry) => [entry.key, entry]));
        for (const entry of entries) byKey.set(entry.key, entry);
        return [...byKey.values()]
          .sort((a, b) => b.ackedAt.localeCompare(a.ackedAt))
          .slice(0, 50);
      });
    },
    [pendingIncidents, pendingHotspots]
  );

  const acknowledgeSquawk = useCallback((key: string) => {
    const alert = pendingSquawks.find((a) => `sq:${a.aircraft.icao24}:${a.code}` === key);
    if (!alert) return;
    const ackedAt = new Date().toISOString();
    const entry: AcknowledgedAlert = {
      key,
      kind: 'incident',
      title: `Squawk ${alert.code}`,
      detail: `${alert.meaning} · ${alert.aircraft.callsign}`,
      km: alert.aircraft.distanceToYkddKm,
      severity: 'emergency',
      ackedAt,
    };
    setAcknowledged((current) => {
      const byKey = new Map(current.map((e) => [e.key, e]));
      byKey.set(entry.key, entry);
      return [...byKey.values()].sort((a, b) => b.ackedAt.localeCompare(a.ackedAt)).slice(0, 50);
    });
  }, [pendingSquawks]);

  const removeAcknowledged = useCallback((key: string) => {
    setAcknowledged((current) => current.filter((entry) => entry.key !== key));
  }, []);

  const clearAcknowledged = useCallback(() => setAcknowledged([]), []);

  useEffect(() => {
    if (!pendingSignature) {
      lastAlertRef.current = '';
      return;
    }
    const ctx = audioCtxRef.current;
    if (!soundOn || !ctx || pendingSignature === lastAlertRef.current) return;
    lastAlertRef.current = pendingSignature;
    playAlertTone(ctx);
  }, [pendingSignature, soundOn]);

  const patchLayers = useCallback((patch: Partial<LayerState>) => {
    setLayers((current) => ({ ...current, ...patch }));
  }, []);

  const focusEntity = useCallback(
    (ref: EntityRef) => {
      setSelection(ref);
      if (!state) return;

      let coords: { lat: number; lon: number } | null = null;
      let zoom = 9.8;

      if (ref.kind === 'aircraft') {
        const aircraft = state.aircraft.find((a) => a.icao24 === ref.id);
        if (aircraft) {
          coords = { lat: aircraft.lat, lon: aircraft.lon };
          zoom = 10.8;
        }
      } else if (ref.kind === 'incident') {
        const incident = state.incidents.find((i) => i.id === ref.id);
        if (incident) {
          coords = geometryAnchor(incident.geometry);
          zoom = 9.4;
        }
      } else if (ref.kind === 'airstrip') {
        const airstrip = AIRSTRIPS.find((a) => a.ident === ref.id);
        if (airstrip) {
          coords = { lat: airstrip.lat, lon: airstrip.lon };
          zoom = 10.2;
        }
      } else if (ref.kind === 'place') {
        const place = PLACES.find((p) => p.id === ref.id);
        if (place) {
          coords = { lat: place.lat, lon: place.lon };
          zoom = 11.2;
        }
      } else {
        coords = WEATHER_STATIONS[ref.id] ?? null;
        zoom = 8.8;
      }

      if (coords) {
        setFlyTarget({ ...coords, zoom, nonce: Date.now() });
      }
    },
    [state]
  );

  const clearSelection = useCallback(() => {
    setSelection(null);
    // Returning to the default picture after closing a selection keeps the
    // operator oriented to the 60 km alert ring.
    setRecenterNonce((current) => current + 1);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && selection) clearSelection();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selection, clearSelection]);

  const selectedAircraftId = selection?.kind === 'aircraft' ? selection.id : null;
  const selectedIncidentId = selection?.kind === 'incident' ? selection.id : null;

  return (
    <div className="app">
      <TopHud
        state={state}
        connected={connected}
        soundOn={soundOn}
        onToggleSound={toggleSound}
        refreshing={refreshing}
        refreshError={refreshError}
        onRefresh={handleRefresh}
        onOpenAbout={() => setAboutOpen(true)}
      />

      <div className="workspace">
        <aside className="left-panel">
          <AircraftPanel
            aircraft={state?.aircraft ?? []}
            selectedId={selectedAircraftId}
            onSelect={focusEntity}
          />
          <MovementsPanel
            movements={state?.movements ?? []}
            windowHours={state?.movementWindowHours ?? 12}
          />
          <IncidentFeed
            incidents={state?.incidents ?? []}
            selectedId={selectedIncidentId}
            onSelect={focusEntity}
          />
        </aside>

        <main className="map-area">
          <TacticalMap
            state={state}
            layers={layers}
            selection={selection}
            flyTarget={flyTarget}
            recenterNonce={recenterNonce}
            onSelect={focusEntity}
            onClearSelection={clearSelection}
            onLayersChange={patchLayers}
            onHotspots={setHotspots}
            acknowledged={acknowledged}
            acknowledgedActiveKeys={activeAlertKeys}
            onRemoveAcknowledged={removeAcknowledged}
            onClearAcknowledged={clearAcknowledged}
          />

          {(pendingIncidents.length + pendingHotspots.length + pendingSquawks.length) > 0 && (
            <NearbyAlert
              incidents={pendingIncidents}
              hotspots={pendingHotspots}
              squawkAlerts={pendingSquawks}
              onSelectIncident={(id) => focusEntity({ kind: 'incident', id })}
              onAcknowledgeZone={acknowledgeAlerts}
              onSelectAircraft={(icao24) => focusEntity({ kind: 'aircraft', id: icao24 })}
              onAcknowledgeSquawk={acknowledgeSquawk}
            />
          )}

          {!state && (
            <div className="boot-overlay">
              <div className="boot-spinner" />
              <div>ACQUIRING TACTICAL PICTURE…</div>
              {error && <div className="boot-error">{error}</div>}
            </div>
          )}

          {state?.mockMode && <div className="mock-watermark">SIMULATED DATA — MOCK_MODE</div>}
        </main>

        <InspectorDrawer
          state={state}
          selection={selection}
          onClose={clearSelection}
        />
      </div>

      <HealthFooter
        health={state?.health ?? []}
        connected={connected}
        mockMode={state?.mockMode ?? false}
        generatedAt={state?.generatedAt ?? null}
        error={error}
      />

      <AboutPanel open={aboutOpen} onClose={() => setAboutOpen(false)} />
    </div>
  );
}
