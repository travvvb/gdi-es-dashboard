import { useCallback, useEffect, useState } from 'react';
import { AircraftPanel } from './components/AircraftPanel';
import { HealthFooter } from './components/HealthFooter';
import { IncidentFeed } from './components/IncidentFeed';
import { InspectorDrawer } from './components/InspectorDrawer';
import { MovementsPanel } from './components/MovementsPanel';
import { TacticalMap } from './components/TacticalMap';
import { TopHud } from './components/TopHud';
import { useOpsStream } from './hooks/useOpsStream';
import { AIRSTRIPS, geometryAnchor, PLACES, WEATHER_STATIONS } from './lib/geo';
import type { EntityRef, FlyTarget, LayerState } from './types';

export default function App() {
  const { state, connected, error } = useOpsStream();
  const [selection, setSelection] = useState<EntityRef | null>(null);
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(null);
  const [layers, setLayers] = useState<LayerState>({
    satellite: false,
    rings: true,
    warnings: true,
    roads: true,
    hotspots: true,
    places: true,
    mines: true,
    airstrips: true,
    traffic: 'all',
  });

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
      <TopHud state={state} connected={connected} />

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
          />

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
    </div>
  );
}
