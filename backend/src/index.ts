/**
 * Gudai-Darri (YKDD) operations API.
 *
 *   GET /api/state   – full DashboardState snapshot
 *   GET /api/health  – feed health summary (used by Docker healthcheck)
 *   GET /api/stream  – SSE: `state` on connect, `update` on every change,
 *                      keep-alive comments every 15 s
 */
import cors from '@fastify/cors';
import Fastify from 'fastify';
import type { FastifyBaseLogger } from 'fastify';
import type { ServerResponse } from 'node:http';
import { config } from './config';
import {
  closeDb,
  getFeedHealth,
  getState,
  initDb,
  onDatabaseChange,
  pruneAll,
} from './db';
import { startMockMode } from './mock';
import { pollEmergencyFeeds } from './workers/emergencyWa';
import { pollFireDanger } from './workers/fireDanger';
import { pollFlights } from './workers/flights';
import { pollForecast } from './workers/forecast';
import { ensureHotspotOverlay, pollHotspots } from './workers/hotspots';
import { pollRoads } from './workers/roadsScraper';
import { pollSchedule } from './workers/schedule';
import { pollWeather } from './workers/weather';

type PollFn = (log: FastifyBaseLogger) => Promise<void>;

interface PollerHandle {
  stop: () => void;
  trigger: () => Promise<void>;
  name: string;
}

function startPoller(
  name: string,
  intervalSec: number,
  fn: PollFn,
  initialDelayMs: number,
  log: FastifyBaseLogger
): PollerHandle {
  let stopped = false;
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  const schedule = (): void => {
    if (stopped) return;
    timer = setTimeout(() => {
      void run();
    }, Math.max(5_000, intervalSec * 1000));
  };

  const run = async (): Promise<void> => {
    if (stopped || running) return;
    running = true;
    try {
      await fn(log);
    } catch (err) {
      log.error({ err }, `${name} poller threw unexpectedly`);
    } finally {
      running = false;
      schedule();
    }
  };

  const trigger = async (): Promise<void> => {
    if (stopped || running) {
      log.info({ name, running, stopped }, 'refresh skipped poller');
      return;
    }
    running = true;
    const started = Date.now();
    try {
      await fn(log);
      log.info({ name, ms: Date.now() - started }, 'manual refresh poll ok');
    } catch (err) {
      log.error({ err, name }, 'manual refresh poll failed');
      throw err;
    } finally {
      running = false;
      // reset schedule so we don't immediately double-poll
      if (timer) clearTimeout(timer);
      schedule();
    }
  };

  timer = setTimeout(() => {
    void run();
  }, initialDelayMs);

  return {
    name,
    trigger,
    stop: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}

async function main(): Promise<void> {
  initDb();

  const app = Fastify({
    logger: { level: config.logLevel },
    trustProxy: true,
    disableRequestLogging: true,
  });

  /* ------------------------------- SSE hub ------------------------------- */

  const clients = new Set<ServerResponse>();
  let broadcastTimer: NodeJS.Timeout | null = null;

  const pushState = (event: 'state' | 'update', res: ServerResponse): void => {
    const payload = JSON.stringify(getState());
    res.write(`event: ${event}\ndata: ${payload}\n\n`);
  };

  const scheduleBroadcast = (): void => {
    if (broadcastTimer) return;
    broadcastTimer = setTimeout(() => {
      broadcastTimer = null;
      for (const res of clients) {
        if (res.writableEnded || res.destroyed) {
          clients.delete(res);
          continue;
        }
        try {
          pushState('update', res);
        } catch {
          clients.delete(res);
        }
      }
    }, 250);
  };

  onDatabaseChange(scheduleBroadcast);

  const keepAlive = setInterval(() => {
    for (const res of clients) {
      if (res.writableEnded || res.destroyed) {
        clients.delete(res);
        continue;
      }
      try {
        res.write(': keep-alive\n\n');
      } catch {
        clients.delete(res);
      }
    }
  }, 15_000);
  keepAlive.unref?.();

  /* -------------------------------- Routes ------------------------------- */

  if (config.env !== 'production' || config.allowedOrigins.length > 0) {
    await app.register(cors, {
      origin: config.allowedOrigins.length > 0 ? config.allowedOrigins : true,
    });
  }

  app.get('/api/state', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    return getState();
  });

  async function runManualRefresh(): Promise<{ ok: boolean; results: Array<{ name: string; ok: boolean; error?: string }>; refreshedAt: string }> {
    if (config.mockMode) {
      return { ok: true, results: [], refreshedAt: new Date().toISOString() };
    }
    const started = Date.now();
    app.log.info({ sources: pollers.map((p) => p.name) }, 'manual refresh started');
    const results = await Promise.all(
      pollers.map(async (poller) => {
        try {
          await poller.trigger();
          return { name: poller.name, ok: true };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          app.log.error({ err: message, source: poller.name }, 'manual refresh source failed');
          return { name: poller.name, ok: false, error: message };
        }
      })
    );
    const ok = results.every((r) => r.ok);
    try { pruneAll(); } catch (err) { app.log.warn({ err }, 'prune after manual refresh failed'); }
    app.log.info({ ok, ms: Date.now() - started, results }, 'manual refresh completed');
    return { ok, results, refreshedAt: new Date().toISOString() };
  }

  app.post('/api/refresh', async (_req, reply) => {
    reply.header('cache-control', 'no-store');
    const outcome = await runManualRefresh();
    return outcome;
  });

  app.get('/api/health', async (_req, reply) => {
    const feeds = getFeedHealth();
    const degraded = feeds.some((feed) => feed.status !== 'ok');
    reply.header('cache-control', 'no-store');
    return {
      status: degraded ? 'degraded' : 'ok',
      service: 'gudai-darri-ops',
      uptimeSec: Math.round(process.uptime()),
      mockMode: config.mockMode,
      generatedAt: new Date().toISOString(),
      feeds,
    };
  });

  app.get('/api/stream', (req, reply) => {
    reply.hijack();
    const res = reply.raw;

    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.flushHeaders?.();
    res.socket?.setNoDelay(true);
    res.socket?.setTimeout(0);

    res.write('retry: 3000\n\n');
    res.write(`event: state\ndata: ${JSON.stringify(getState())}\n\n`);
    clients.add(res);

    req.raw.on('close', () => {
      clients.delete(res);
      if (!res.writableEnded) {
        try {
          res.end();
        } catch {
          /* already closed */
        }
      }
    });
  });

  app.get('/api/hotspots.png', async (_req, reply) => {
    if (config.mockMode) {
      return reply.code(404).send({
        error: 'mock_mode',
        message: 'Live MyFireWatch hotspots are disabled in MOCK_MODE',
      });
    }
    const overlay = await ensureHotspotOverlay(app.log);
    if (!overlay) {
      return reply.code(503).send({
        error: 'hotspots_unavailable',
        message: 'MyFireWatch hotspot overlay is not available yet',
      });
    }
    reply.header('cache-control', 'no-store');
    reply.header('x-scope-bbox', overlay.bbox.map((v) => v.toFixed(6)).join(','));
    reply.header('x-hotspots-fetched-at', overlay.fetchedAt);
    reply.type('image/png');
    return reply.send(overlay.png);
  });

  app.setNotFoundHandler((req, reply) => {
    reply.code(404).send({
      error: 'not_found',
      message: `No route for ${req.method} ${req.url}`,
    });
  });

  /* ------------------------------- Workers ------------------------------- */

  const pollers: PollerHandle[] = [];
  let stopMock: (() => void) | null = null;

  if (config.mockMode) {
    stopMock = startMockMode();
    app.log.warn(
      'MOCK_MODE=true — simulated Pilbara data is being served; live ingest workers are disabled'
    );
  } else {
    pollers.push(startPoller('weather', config.weather.pollSec, pollWeather, 700, app.log));
    pollers.push(startPoller('adsb', config.flight.pollSec, pollFlights, 1_500, app.log));
    pollers.push(
      startPoller('emergency', config.emergency.pollSec, pollEmergencyFeeds, 2_500, app.log)
    );
    pollers.push(
      startPoller('fire-danger', config.fireDanger.pollSec, pollFireDanger, 3_200, app.log)
    );
    pollers.push(
      startPoller('forecast', config.forecast.pollSec, pollForecast, 3_600, app.log)
    );
    pollers.push(startPoller('roads', config.roads.pollSec, pollRoads, 4_000, app.log));
    pollers.push(
      startPoller('hotspots', config.hotspots.pollSec, pollHotspots, 5_000, app.log)
    );
    if (config.schedule.enabled) {
      pollers.push(
        startPoller('schedule', config.schedule.pollSec, pollSchedule, 6_000, app.log)
      );
    }
  }

  const pruneTimer = setInterval(() => {
    try {
      const removed = pruneAll();
      if (removed.incidents || removed.aircraft || removed.movements) {
        app.log.info(removed, 'pruned stale records');
      }
    } catch (err) {
      app.log.error({ err }, 'prune failed');
    }
  }, 10 * 60_000);
  pruneTimer.unref?.();

  /* ------------------------------ Lifecycle ------------------------------ */

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    clearInterval(keepAlive);
    clearInterval(pruneTimer);
    if (broadcastTimer) clearTimeout(broadcastTimer);
    for (const poller of pollers) poller.stop();
    if (stopMock) stopMock();
    for (const res of clients) {
      try {
        res.end();
      } catch {
        /* ignore */
      }
    }
    clients.clear();
    try {
      await app.close();
    } finally {
      closeDb();
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    app.log.error({ err: reason }, 'unhandled rejection');
  });
  process.on('uncaughtException', (err) => {
    app.log.fatal({ err }, 'uncaught exception — exiting');
    process.exit(1);
  });

  await app.listen({ port: config.port, host: config.host });
  app.log.info(
    {
      ykdd: config.ykdd,
      mockMode: config.mockMode,
      dbPath: config.dbPath,
      scopeKm: config.flight.radiusKm,
    },
    `Gudai-Darri Ops API listening on ${config.host}:${config.port}`
  );
}

main().catch((err) => {
  // The Fastify logger may not exist if startup failed before listen().
  // eslint-disable-next-line no-console
  console.error('Fatal startup error:', err);
  process.exit(1);
});
