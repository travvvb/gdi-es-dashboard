import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AboutPanel } from './components/AboutPanel';
import { AircraftPanel } from './components/AircraftPanel';
import { HealthFooter } from './components/HealthFooter';
import { IncidentFeed } from './components/IncidentFeed';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MovementsPanel } from './components/MovementsPanel';
import { NearbyAlert } from './components/NearbyAlert';
import type { NearbyIncident } from './components/NearbyAlert';
import { TacticalMap } from './components/TacticalMap';
import { TopHud } from './components/TopHud';
import { useOpsStream } from './hooks/useOpsStream';
import {
  AIRSTRIPS,
  ALERT_RADIUS_KM,
  distanceToGeometryKm,
  geometryAnchor,
  PLACES,
  WEATHER_STATIONS,
} from './lib/geo';
import type { HotspotCluster } from './lib/hotspots';
import type { EntityRef, FlyTarget, LayerState } from './types';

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
  const { state, connected, error } = useOpsStream();
  const [selection, setSelection] = useState<EntityRef | null>(null);
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [hotspots, setHotspots] = useState<HotspotCluster[]>([]);
  const [soundOn, setSoundOn] = useState(false);
  const [dismissedAlert, setDismissedAlert] = useState<string | null>(null);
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

  /* Refresh the whole view hourly so a wall display never drifts. */
  useEffect(() => {
    const timer = window.setInterval(() => window.location.reload(), 3_600_000);
    return () => window.clearInterval(timer);
  }, []);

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
    return state.incidents
      .filter((incident) => incident.source === 'emergency_wa')
      .map((incident) => ({
        incident,
        km: distanceToGeometryKm(incident.geometry),
      }))
      .filter(
        (entry): entry is NearbyIncident =>
          entry.km !== null && entry.km <= ALERT_RADIUS_KM
      )
      .sort((a, b) => a.km - b.km);
  }, [state]);

  const nearbyHotspots = useMemo(
    () => hotspots.filter((hotspot) => hotspot.km <= ALERT_RADIUS_KM),
    [hotspots]
  );

  const alertSignature = useMemo(
    () =>
      [
        ...nearbyIncidents.map(
          ({ incident }) => `i:${incident.id}:${incident.severity}`
        ),
        ...nearbyHotspots.map(
          (hotspot) => `h:${hotspot.lat.toFixed(2)}:${hotspot.lon.toFixed(2)}`
        ),
      ].join('|'),
    [nearbyIncidents, nearbyHotspots]
  );

  useEffect(() => {
    if (!alertSignature) {
      lastAlertRef.current = '';
      return;
    }
    const ctx = audioCtxRef.current;
    if (!soundOn || !ctx || alertSignature === lastAlertRef.current) return;
    lastAlertRef.current = alertSignature;
    playAlertTone(ctx);
  }, [alertSignature, soundOn]);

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

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSelection(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const selectedAircraftId = selection?.kind === 'aircraft' ? selection.id : null;
  const selectedIncidentId = selection?.kind === 'incident' ? selection.id : null;

  return (
    <div className="app">
      <TopHud state={state} connected={connected} onOpenAbout={() => setAboutOpen(true)} />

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
            onSelect={focusEntity}
            onClearSelection={() => setSelection(null)}
            onLayersChange={patchLayers}
            onHotspots={setHotspots}
          />

          {alertSignature && alertSignature !== dismissedAlert && (
            <NearbyAlert
              incidents={nearbyIncidents}
              hotspots={nearbyHotspots}
              soundOn={soundOn}
              onToggleSound={toggleSound}
              onSelectIncident={(id) => focusEntity({ kind: 'incident', id })}
              onDismiss={() => setDismissedAlert(alertSignature)}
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
          onClose={() => setSelection(null)}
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
