import { useCallback, useEffect, useRef, useState } from 'react';
import type { DashboardState } from '../types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

export interface RefreshResult {
  ok: boolean;
  refreshedAt: string | null;
  error: string | null;
  results?: Array<{ name: string; ok: boolean; error?: string }>;
}

export interface OpsStream {
  state: DashboardState | null;
  connected: boolean;
  error: string | null;
  lastEventAt: string | null;
  /** Trigger full backend refresh of all feeds, then load a fresh snapshot. */
  refresh: () => Promise<RefreshResult>;
}

/**
 * Fetch the initial snapshot from /api/state, then follow /api/stream.
 * EventSource reconnects automatically; a 15 s snapshot poll covers the gap
 * while the stream is down (also makes the UI work if a proxy buffers SSE).
 * `refresh()` forces the same snapshot fetch on demand from the HUD.
 */
export function useOpsStream(): OpsStream {
  const [state, setState] = useState<DashboardState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const mountedRef = useRef(true);

  const apply = useCallback((next: unknown): void => {
    if (!mountedRef.current || !next || typeof next !== 'object') return;
    const candidate = next as DashboardState;
    if (!Array.isArray(candidate.incidents) || !Array.isArray(candidate.aircraft)) return;
    setState(candidate);
    setLastEventAt(new Date().toISOString());
    setConnected(true);
    setError(null);
  }, []);

  const loadSnapshot = useCallback(async (): Promise<void> => {
    try {
      const res = await fetch(`${API_BASE}/api/state`, {
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`state HTTP ${res.status}`);
      apply(await res.json());
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to reach /api/state');
      }
    }
  }, [apply]);

  const refresh = useCallback(async (): Promise<RefreshResult> => {
    try {
      const res = await fetch(`${API_BASE}/api/refresh`, {
        method: 'POST',
        headers: { accept: 'application/json' },
        cache: 'no-store',
      });
      const data = (await res.json().catch(() => ({}))) as Partial<RefreshResult> & { error?: string };
      if (!res.ok) {
        const message = data.error || `refresh HTTP ${res.status}`;
        if (mountedRef.current) setError(message);
        return { ok: false, refreshedAt: null, error: message, results: data.results };
      }
      await loadSnapshot();
      return {
        ok: data.ok !== false,
        refreshedAt: typeof data.refreshedAt === 'string' ? data.refreshedAt : new Date().toISOString(),
        error: data.ok === false ? 'One or more sources failed to refresh' : null,
        results: data.results,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Refresh failed';
      if (mountedRef.current) setError(message);
      return { ok: false, refreshedAt: null, error: message };
    }
  }, [loadSnapshot]);

  useEffect(() => {
    mountedRef.current = true;
    let source: EventSource | null = null;
    const liveRef = { current: false };

    void loadSnapshot();

    try {
      source = new EventSource(`${API_BASE}/api/stream`);
      source.onopen = () => {
        liveRef.current = true;
        setConnected(true);
        setError(null);
      };
      source.onerror = () => {
        liveRef.current = false;
        setConnected(false);
        setError('Telemetry stream interrupted — reconnecting');
      };
      source.addEventListener('state', (event) => {
        try {
          apply(JSON.parse((event as MessageEvent<string>).data));
        } catch {
          /* ignore malformed frame — next frame will recover */
        }
      });
      source.addEventListener('update', (event) => {
        try {
          apply(JSON.parse((event as MessageEvent<string>).data));
        } catch {
          /* ignore malformed frame */
        }
      });
    } catch {
      setError('EventSource unavailable — falling back to polling');
    }

    const fallback = window.setInterval(() => {
      if (!liveRef.current) void loadSnapshot();
    }, 15_000);

    return () => {
      mountedRef.current = false;
      window.clearInterval(fallback);
      source?.close();
    };
  }, [apply, loadSnapshot]);

  return { state, connected, error, lastEventAt, refresh };
}
