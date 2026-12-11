import { useEffect, useRef, useState } from 'react';
import type { DashboardState } from '../types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '');

export interface OpsStream {
  state: DashboardState | null;
  connected: boolean;
  error: string | null;
  lastEventAt: string | null;
}

/**
 * Fetch the initial snapshot from /api/state, then follow /api/stream.
 * EventSource reconnects automatically; a 15 s snapshot poll covers the gap
 * while the stream is down (also makes the UI work if a proxy buffers SSE).
 */
export function useOpsStream(): OpsStream {
  const [state, setState] = useState<DashboardState | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastEventAt, setLastEventAt] = useState<string | null>(null);
  const liveRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let source: EventSource | null = null;

    const apply = (next: unknown): void => {
      if (cancelled || !next || typeof next !== 'object') return;
      const candidate = next as DashboardState;
      if (!Array.isArray(candidate.incidents) || !Array.isArray(candidate.aircraft)) return;
      setState(candidate);
      setLastEventAt(new Date().toISOString());
      setConnected(true);
      setError(null);
    };

    const loadSnapshot = async (): Promise<void> => {
      try {
        const res = await fetch(`${API_BASE}/api/state`, {
          headers: { accept: 'application/json' },
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`state HTTP ${res.status}`);
        apply(await res.json());
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to reach /api/state');
        }
      }
    };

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
      cancelled = true;
      window.clearInterval(fallback);
      source?.close();
    };
  }, []);

  return { state, connected, error, lastEventAt };
}
