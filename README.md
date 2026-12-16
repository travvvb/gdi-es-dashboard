# GUDAI-DARRI // YKDD / OOD ES OPS

[![Release](https://img.shields.io/github/v/release/travvvb/gdi-es-dashboard?display_name=tag&sort=semver)](https://github.com/travvvb/gdi-es-dashboard/releases)
[![Issues](https://img.shields.io/github/issues/travvvb/gdi-es-dashboard)](https://github.com/travvvb/gdi-es-dashboard/issues)
[![Roadmap](https://img.shields.io/badge/Roadmap-View-blue)](ROADMAP.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Self-hosted tactical situational awareness dashboard for **Gudai-Darri / Koodaideri Mine Airport (YKDD / OOD)**, East Pilbara, Western Australia.

One origin, two containers: a Fastify API that ingests ADS-B, BoM, Emergency WA, fire-danger, satellite hotspot and Main Roads feeds into SQLite, and a React/MapLibre frontend that streams the tactical picture over SSE. Deploy with Docker Compose; an identity-aware proxy can sit in front if the view is exposed beyond a trusted network. The first public release is tagged `v1.0.0`.

| Tactical map, alerts and acknowledged log | About, sources and issues |
| --- | --- |
| ![Dashboard with alert banner](docs/screenshots/dashboard.jpg) | ![About panel](docs/screenshots/about.jpg) |

*Screenshots use the built-in mock dataset; no live operational data is shown.*

```
 Anchors      YKDD / OOD  -22.5043, 119.0768   RWY 12/30   rings 20 / 40 / 60 / 80 / 100 km
 View         Opens framed to the 60 km ring; RECENTRE returns to that view
 Scope        All ingested and displayed data sits inside the 100 km ring
 Weather      YKDD METAR on-aerodrome; YBRY and YCHK in-ring stations
 Now          YKDD current condition, feels-like and humidity (Open-Meteo)
 Forecast     YKDD 4-day Open-Meteo outlook (condition, temps, rain, wind)
 Fire danger  Emergency WA rating for Central Pilbara (WA_FW047) + tomorrow
 Hotspots     MyFireWatch satellite detections, clipped to the 100 km ring
 Alerts       Emergency WA + hotspots: 40 km YKDD, 20 km Auski, 10 km Youngaleena
 Alert log    Acknowledged triggers persist locally for 12 hours
 Refresh      Manual REFRESH button; no automatic page reload
 Sound        SOUND ON by default (browser gesture unlocks audio); toggleable
 Clock        AWST (UTC+8), live
 Retention    Lost ADS-B targets stay as LAST KNOWN for 10 minutes
 Track        20 minutes of recent ADS-B positions drawn as an aircraft tail
 Routes       Departure, destination and carrier on every matched flight
 Standby      Aircraft scheduled to depart YKDD shown waiting at the apron
 Fallbacks    FlightAware → ADS-B observed movements; AWC → BoM → VATSIM METAR
 Airstrips    All registered strips within the 100 km ring
 Roads        Static OSM major-road overlay, highlighted inside 80 km
 Railways     Static OSM rail network, highlighted inside 80 km
 Places       Auski Roadhouse, Youngaleena Bunlima Community
 Minesites    14 in-ring Pilbara iron ore operations incl. Gudai-Darri
```

---

## 1. Architecture

```
                    TLS reverse proxy
                  (optional, identity-aware)
                              │
                    ┌─────────▼──────────┐
   browser ────────▶│  frontend (nginx)  │  <host-ip>:8085  →  80
                    │  static Vite bundle│
                    │  /api/ ────────────┼──┐
                    └────────────────────┘  │
                                            │  docker network: gd-ops-internal
                    ┌───────────────────────▼──────────────────────┐
                    │  backend (Fastify, Node 22)                  │
                    │  GET /api/state   snapshot                   │
                    │  GET /api/health  feed summary               │
                    │  GET /api/hotspots.png 100 km raster         │
                    │  GET /api/stream  SSE (15 s keepalive)       │
                    │                                              │
                    │  workers:                                    │
                    │   flights      15 s  adsb.lol+adsb.fi+OpenSky│
                    │                      + FlightAware watch     │
                    │   emergency   180 s  Emergency WA/BoM        │
                    │   fire danger 1800 s Emergency WA            │
                    │   hotspots    300 s  MyFireWatch WMS         │
                    │   roads       900 s  Main Roads WA           │
                    │   weather     600 s  AWC+BoM+VATSIM          │
                    │   schedule    300 s  FlightAware→ADS-B       │
                    │                                              │
                    │  SQLite WAL ── volume gd_ops_data            │
                    └──────────────────────────────────────────────┘
```

- Only the frontend publishes a host port: `8085` on all interfaces, so a headless host is reachable from the LAN at `http://<host-ip>:8085`. The backend is never exposed.
- The backend is reachable solely over the internal bridge network.
- SSE is proxied with HTTP/1.1, `Connection ''`, `proxy_buffering off`, `proxy_read_timeout 3600s`, and a 15-second `: keep-alive` comment from the API.
- SQLite (WAL mode) is the single source of truth; the API is stateless apart from the SSE client set.

### Repository layout

```
.
├── docker-compose.yml          # two services + named volume + healthchecks
├── .env.example                # every tunable, safe defaults, MOCK_MODE=false last
├── LICENSE                     # MIT
├── docs/screenshots/           # dashboard and about screenshots used above
├── backend/
│   ├── Dockerfile              # node:22-bookworm build, slim runtime, non-root
│   ├── src/
│   │   ├── index.ts            # Fastify, REST, SSE hub, poller scheduler
│   │   ├── db.ts               # SQLite schema, upserts, retention, change bus
│   │   ├── schema.ts           # shared data contracts (source of truth)
│   │   ├── config.ts           # env parsing + defaults
│   │   ├── mock.ts             # deterministic simulated Pilbara picture
│   │   ├── workers/            # flights, emergencyWa, fireDanger, forecast, hotspots, roads, weather, schedule
│   │   └── utils/              # geo, metar, classify, carrier, http, hash
│   └── tsconfig.json           # CommonJS output (better-sqlite3 friendly)
└── frontend/
    ├── Dockerfile              # node:22-alpine build → nginx:1.27-alpine
    ├── nginx.conf              # SPA + /api reverse proxy tuned for SSE
    ├── src/
    │   ├── components/         # TopHud, TacticalMap, feeds, drawer, footer
    │   ├── hooks/              # useOpsStream (SSE + fallback), useNow
    │   ├── lib/                # geo math, formatting, severity palette
    │   └── types.ts            # mirror of backend/src/schema.ts
    └── vite.config.ts
```

---

## 2. Data contracts

Defined once in [`backend/src/schema.ts`](backend/src/schema.ts) and mirrored in [`frontend/src/types.ts`](frontend/src/types.ts). Keep both in sync.

| Type | Purpose |
| --- | --- |
| `OpsIncident` | Regional alert/notice. `severity: info \| advisory \| watch \| emergency`, optional GeoJSON `geometry`, `source` (`emergency_wa`, `main_roads_wa`, `bom_warning`), `category`, `issuedAt`, `updatedAt`, `url`. |
| `RescueAircraft` | ADS-B/FlightAware track: identity, `operatorCategory`, `isPriorityRescue`, position, altitude/speed/vertical rate/heading, `distanceToYkddKm`, `bearingToYkddDeg`, `isInboundToYkdd`, optional `route`, `carrier`, `originLabel`/`destinationLabel` and compact `originCode`/`destinationCode`, `isOnGround`, `isStandby`, `isStaleLastKnown`, `trail` (recent observed positions), `lastSeenAt`. |
| `WeatherTelemetry` | Parsed METAR: temp, dewpoint, wind, gusts, visibility, QNH, `flightCategory` (`VFR/MVFR/IFR/LIFR/UNKNOWN`), raw METAR. |
| `WeatherForecast` | Current conditions plus daily outlook for YKDD: `location`, `issuedAt`, `source`, `current` (`observedAt`, temp, feels-like, humidity, wind/gusts, rain, WMO `code`, `summary`), and `days[]` with `date` (AWST), WMO `code`, `summary`, min/max °C, rain chance/sum, dominant wind. |
| `FireDangerRating` | Emergency WA fire danger for the configured fire weather area: `area` (`WA_FW047`), `areaName`, day-0 `rating`, `behaviourIndex`, `issuedAt`, `forecastFor` (AWST date), `tomorrow` (day-1 `rating`, `behaviourIndex`, `forecastFor`, or `null`), `source`. |
| `AirportMovement` | Scheduled or observed YKDD movement: `direction` (`arrival`/`departure`), ident, aircraft type, counterpart aerodrome, `scheduledAt` (arrival or departure time at YKDD), `status` (`scheduled/enroute/departed/arrived/cancelled`), `source` (`flightaware` timetable or `adsb` observed fallback), optional source URL. |
| `FeedHealth` | Per-source `ok \| stale \| error`, last success/attempt, last error, item count. |
| `DashboardState` | `generatedAt`, `mockMode`, `incidents`, `aircraft`, `movements`, `movementWindowHours`, `weather`, `forecast`, `fireDanger`, `health`. |

### API

| Endpoint | Behaviour |
| --- | --- |
| `GET /api/state` | Full `DashboardState` snapshot, `cache-control: no-store`. |
| `GET /api/health` | Always `200`. Body includes `status` (`ok`/`degraded`), `service`, `uptimeSec`, `mockMode`, `generatedAt`, and the per-feed `feeds` array. Used by the container healthcheck. |
| `GET /api/hotspots.png` | Transparent PNG of MyFireWatch hotspots rendered for the 100 km scope bbox. Headers: `x-scope-bbox` (WGS84 west,south,east,north) and `x-hotspots-fetched-at`. `503` while the first render is pending, `404` in mock mode. |
| `GET /api/stream` | `text/event-stream`. Sends `retry: 3000`, an initial `event: state` frame, then `event: update` on every persisted change (debounced 250 ms). `: keep-alive` every 15 s. |

```bash
curl -s http://<host-ip>:8085/api/health | jq .
curl -s http://<host-ip>:8085/api/state  | jq '.aircraft[] | {callsign, distanceToYkddKm}'
curl -N http://<host-ip>:8085/api/stream
```

### Rescue classification

| Category | Matches |
| --- | --- |
| `rfds` | callsign starts `FD`, contains `RFDS`, or registration `VH-F*` / `VH-Y*` / `VH-V*` |
| `rescue_heli` | `RESQ`, `POLAIR`, `HELI`, or `VH-WA*` |
| `dfes_air` | `BOMBER`, `BIRDD`, `FIRE`, `SCAN` |
| priority | any of the above, or squawk `7700` (emergency) / `7600` (radio failure) |

**Inbound/enroute rule:** an aircraft is marked `ENROUTE`/inbound only when its destination is confirmed as YKDD (confirmed scheduled arrival/matched route). Heading-toward-YKDD alone is not used, to avoid false positives from low-flying transiting aircraft near YKDD.

---

## 3. Local development

Requirements: Node 22+ (better-sqlite3 13 requires it), npm 10+.

```bash
# terminal 1 — API with simulated data
cd backend
npm install
MOCK_MODE=true npm run dev          # PowerShell: $env:MOCK_MODE='true'; npm run dev

# terminal 2 — Vite dev server (proxies /api to :3001)
cd frontend
npm install
npm run dev                         # http://localhost:5173
```

Production build check:

```bash
cd backend  && npx tsc -p tsconfig.json --noEmit && npm run build
cd frontend && npx tsc -p tsconfig.json --noEmit && npm run build
```

`MOCK_MODE=true` does **not** start the live ingest workers. It seeds regional incidents, three in-ring METAR observations (YKDD, YBRY, YCHK), a simulated current condition and 4-day YKDD forecast, a simulated `High` Central Pilbara fire danger rating with an `Extreme` day-1 outlook, five aircraft (an inbound RFDS PC-12, a rescue AW139, a departing FIFO Fokker 100, one permanently stale `LAST KNOWN` target and one `STANDBY` aircraft waiting at YKDD) plus three matching FlightAware movements so each FIFO track carries departure, destination and carrier labels, and ticks every 5 seconds so SSE updates and movement are visible immediately.

---

## 4. Docker Compose

```bash
cp .env.example .env
# leave MOCK_MODE=true for a first look, then set MOCK_MODE=false for live feeds
docker compose up -d --build
docker compose ps
curl -s http://<host-ip>:8085/api/health | jq .
```

Open <http://<host-ip>:8085> from any machine on the LAN.

- `gd_ops_data` is a named volume mounted at `/app/data`; SQLite survives `docker compose down` and image rebuilds (it is removed by `docker compose down -v`).
- `frontend` waits for `backend` to pass its healthcheck (`depends_on: condition: service_healthy`).
- The backend runs as the unprivileged `node` user with `no-new-privileges`.
- Change the published port with `ports:` in `docker-compose.yml` if 8085 is taken. There is no app-level login, so on a LAN anyone who can reach the host can read the dashboard — restrict it with a host firewall, and put an identity-aware proxy in front if you expose it beyond the site network.

### Environment

All values are optional; compose supplies the defaults shown.

| Variable | Default | Notes |
| --- | --- | --- |
| `MOCK_MODE` | `false` | `true` = simulated data, live workers disabled. |
| `LOG_LEVEL` | `info` | `debug`/`info`/`warn`/`error`. |
| `FLIGHT_RADIUS_KM` | `100` | Outer operational scope; map rings are 20/40/60/80/100. The 40 km YKDD, 20 km Auski and 10 km Youngaleena rings drive emergency alerting. |
| `FLIGHT_RETENTION_MIN` | `10` | LAST KNOWN retention after transponder loss. |
| `FLIGHT_TRAIL_MIN` | `20` | Observed track kept for the aircraft tail. |
| `FLIGHT_POLL_SEC` | `15` | ADS-B cadence. |
| `FLIGHT_STALE_GRACE_SEC` | `90` | How long a target missing from a poll stays live before LAST KNOWN. |
| `FLIGHTAWARE_TRACK_ENABLED` | `true` | Poll FlightAware live tracks for the watch list and current YKDD board flights when community ADS-B cannot see them. |
| `FLIGHTAWARE_TRACK_SEC` | `60` | FlightAware per-flight track cadence (page token cached for 30 min). |
| `FLIGHTAWARE_WATCH` | `VH-LHV` in Compose | Tails or callsigns to follow even without a community receiver; clipped to the 100 km ring. |
| `EMERGENCY_POLL_SEC` | `180` | Emergency WA / BoM warnings. |
| `FIRE_DANGER_POLL_SEC` | `1800` | Emergency WA fire-danger ratings. |
| `FIRE_DANGER_AREA` / `..._AREA_NAME` | `WA_FW047` / `Central Pilbara` | YKDD fire weather area. |
| `HOTSPOTS_POLL_SEC` | `300` | MyFireWatch WMS raster refresh. |
| `MYFIREWATCH_LAYER` | `layer7_fhs_last_0_12.shp,layer7_fhs_last_12_24.shp` | Hotspot age layers (0-24 h total). |
| `ROADS_POLL_SEC` | `900` | Main Roads WA (SHA-256 change detection). |
| `WEATHER_POLL_SEC` | `600` | METAR cadence. |
| `FORECAST_POLL_SEC` | `1800` | Open-Meteo current conditions and daily outlook cadence. |
| `FORECAST_DAYS` | `4` | Days requested and displayed. |
| `FORECAST_URL` | Open-Meteo current + daily endpoint | `{lat}`, `{lon}`, `{days}` substituted; WMO codes, rain and wind units are fixed by the template. |
| `SCHEDULE_ENABLED` | `true` | Enables the FlightAware YKDD movements worker. |
| `SCHEDULE_POLL_SEC` | `300` | Movements board cadence. |
| `SCHEDULE_WINDOW_HOURS` | `12` | How far ahead the movements panel looks. |
| `SCHEDULE_AIRPORT_ICAO` | `YKDD` | Aerodrome board to scrape. |
| `SCHEDULE_ADSB_FALLBACK` | `true` | Derive observed arrivals/departures from ADS-B while FlightAware is blocked. |
| `FLIGHTAWARE_AIRPORT_URL` / `..._FALLBACK_URL` | FlightAware board hosts | Primary and alternate host, tried in order before the ADS-B fallback. |
| `INCIDENT_EXPIRE_HOURS` | `24` | Alerts unseen for this long are pruned. |
| `WEATHER_STATIONS` | `YKDD,YBRY,YCHK` | In-ring METAR station list. AWC is primary; BoM's WA METAR board and the VATSIM mirror supply stations AWC omits. |
| `WEATHER_BOM_URL` / `..._STATE` | BoM `process.php` / `Western-Australia` | Second batch METAR source, posted as the WA board. |
| `FLIGHT_API_URL` / `..._FALLBACK_URL` | adsb.lol / adsb.fi | Keyless tar1090 mirrors, polled concurrently and merged by ICAO address. `{lat}`, `{lon}`, `{radiusNm}` substituted. |
| `FLIGHT_OPENSKY_URL` / `FLIGHT_OPENSKY_SEC` | OpenSky `states/all` / `300` | Independent keyless fallback with a different response shape; slow cadence respects anonymous rate limits and it is forced early if both fast mirrors fail. |
| `EMERGENCY_WA_INCIDENTS_URL` / `..._WARNINGS_URL` | Emergency WA JSON API | Authoritative incidents and warnings feeds. |
| `BOM_WA_WARNINGS_FEED_URL` | BoM WA XML | Parsed for CAP warnings. |
| `MAIN_ROADS_URL` | ArcGIS feature service | Main Roads WA WebEOC road incidents (public GeoService). |
| `ALLOWED_ORIGINS` | *(blank)* | Only for split-origin dev; leave blank behind nginx. |

> **ADS-B radius note.** The upstream APIs take a radius in nautical miles. The backend requests `ceil(100 / 1.852) = 54 NM` and then filters tracks to the 100 km scope. Higher radii would pull traffic that must never be displayed.

---

## 5. Deploy from GitHub with Dockhand

Dockhand builds a Compose stack from a Git repository. The exact labels vary slightly by Dockhand version; the flow below is the standard "Git-backed stack" path.

1. **Fork or clone the public repository.** The repository root contains `docker-compose.yml`.
   ```bash
   git clone https://github.com/travvvb/gdi-es-dashboard.git
   cd gdi-es-dashboard
   ```
   Do **not** commit `.env` — only `.env.example` is tracked.

2. **Prepare the host.** On the Docker host, confirm Dockhand can reach GitHub, the Docker registry (base images), the npm registry, and GitHub releases (better-sqlite3 prebuilt binaries). Port `8085` must be free.

   The compose file deliberately names **no images**: both services are built locally by Dockhand, so no Docker Hub repository or `docker login` is involved. Do not add `image:` back unless you intend to push and pull from a registry.

3. **Create the stack in Dockhand.**
   - *Stacks → Add stack → Git repository.*
   - Repository URL: `https://github.com/travvvb/gdi-es-dashboard.git` (or your fork).
   - Branch: `main`.
   - Compose file path: `docker-compose.yml`.
   - Project name: `gudai-darri-ops`.
   - If Dockhand asks for a working directory, use the repository root — the compose file references `./backend` and `./frontend`.

4. **Set environment variables** in the stack's env editor (or upload a `.env`). Minimum for a first boot:
   ```
   MOCK_MODE=true
   LOG_LEVEL=info
   ```
   Deploy, then open `http://<host-ip>:8085` from a machine on the LAN. The HUD should show `MOCK DATA` and eight green feed pills.

5. **Switch to live feeds** by setting `MOCK_MODE=false` and redeploying. Watch the backend logs for `Gudai-Darri Ops API listening` and per-worker lines; the footer shows each source's age and status.

6. **Updates.** `git push` to `main`, then *Stacks → gudai-darri-ops → Pull & redeploy* (or enable Dockhand's Git polling/webhook). Compose rebuilds the two images. The `gd_ops_data` volume is untouched.

7. **Backups.** Back up the volume, not the container:
   ```bash
   docker run --rm -v gd_ops_data:/data -v "$PWD":/backup alpine \
     tar czf /backup/gd_ops_data-$(date +%F).tgz -C /data .
   ```

8. **Resource notes.** The backend is small (one Node process, SQLite); 256–512 MB RAM is ample. The frontend is static nginx. No GPU, no external database.

### Troubleshooting

| Symptom | Check |
| --- | --- |
| `pull access denied for gudai-darri-ops-backend` | The compose file used to name images. It no longer does, so Compose builds locally; pull the latest commit and redeploy. |
| `apt-get ... exit code 100` during build | Verify the build host has working egress (VPN/proxy/DNS); the build stage is `node:22-bookworm`, whose toolchain requires no `apt-get`. |
| `frontend` starts before API is ready | `depends_on` healthcheck handles it; confirm `docker inspect gd-ops-backend` is `healthy`. |
| HUD shows `RECONNECTING` forever | `curl -N http://127.0.0.1:8085/api/stream`; if it hangs after `retry: 3000` and no `event: state`, nginx buffering or a middle proxy is at fault. |
| Feed pill is `STALE`/`ERROR` | Hover for `lastError`; upstream sites block non-browser user agents or change markup/fields. Integrations are best-effort. |
| `better-sqlite3` build error | Build on `node:22-bookworm` (the Dockerfile uses the full image, which already has the toolchain; no `apt-get` is needed). |
| No aircraft | ADS-B coverage in the Pilbara is terrestrial and sparse at low altitude; an empty scope is normal outside FIFO banks. |
| Browser still shows an old build after redeploy | `index.html` is served `no-store` and hashed `/assets/` are immutable, so a reload picks up the new bundle. Confirm the `BUILD` stamp in the footer matches the commit time, then hard-refresh (`Ctrl+F5`) to evict a cached shell. |
| `MOVEMENTS` panel empty | YKDD is a low-traffic FIFO strip; 0–2 movements in the next 12 h is normal. Check the `FLIGHTAWARE (SCHED)` feed pill — `STALE`/`ERROR` means FlightAware blocked the scrape or changed markup. |

---

## 6. Exposing beyond the LAN

The app has no login of its own. Keep port `8085` on a trusted network, or front it with a TLS reverse proxy that enforces authentication (an identity-aware proxy, a VPN, or your organisation's standard gateway). Only the frontend needs to be reachable; `/api/` is proxied by nginx to the backend over the internal network.

`docker-compose.yml` also ships an optional `cloudflared` service driven by `CLOUDFLARE_TUNNEL_TOKEN`. Leave the token unset to run LAN-only, or remove the service if you use a different proxy. Nothing else in the stack depends on it.

Two things matter for a proxy in front of this app:

- **Do not buffer SSE.** nginx is already configured with `proxy_buffering off` for `/api/stream`. Disable response buffering and caching for `/api/*` in any additional proxy.
- **Protect the whole hostname.** The dashboard, its API and its stream share one origin, so a path-only rule leaves the data endpoints open.

Verify the path from outside:

```bash
curl -s  https://<hostname>/api/health      # JSON feed summary
curl -N  https://<hostname>/api/stream      # event: state within a few seconds
```

If the stream connects but no `event: state` arrives, an intermediate proxy is buffering. If `/api/health` fails, check that the proxy forwards to `frontend:80` (same compose network) or `127.0.0.1:8085` (published host port).

---

## 7. Frontend behaviour that matters operationally

- **Map**: MapLibre GL, Esri Dark Gray Canvas basemap (keyless) with an Esri satellite toggle, YKDD/OOD airfield cross, runway 12/30, dashed labelled 20/40/60/80/100 km rings, major-road overlay highlighted inside 80 km, OSM railways (brightened inside 80 km), severity-coloured warning polygons, MyFireWatch hotspots clipped to the 100 km ring (with per-cluster distance markers from YKDD; Emergency WA markers take priority on overlap), static Auski Roadhouse / Youngaleena Bunlima waypoints, 14 in-ring minesite markers including Gudai-Darri, and every registered airstrip inside the 100 km ring (OurAirports, closed strips removed). The camera opens framed to the 60 km ring; `RECENTRE 60 KM` returns to that framing, which also happens when a selection is closed.
- **Aircraft**: rotated SVG markers, a 2-minute heading vector derived from ground speed, a 20-minute observed trail drawn behind each track, pulsing rings for rescue traffic, amber dashed styling and a `LAST KNOWN` badge for stale tracks. Every flight shows departure, destination and carrier where known on the map tag, tooltip, list row and inspector. When a live track's callsign matches a scheduled FlightAware movement, the scheduled route is attached. `ENROUTE` is shown only for confirmed YKDD-destination arrivals/matched routes (not for aircraft merely pointing toward YKDD). `STANDBY` is only shown for aircraft physically confirmed on the ground at YKDD from live tracking/confirmed arrival (scheduled-only departures are not synthesized as standby). Rescue classification is whitelist/evidence-based (mapped operator prefixes or emergency squawk) and unknown flights default to neutral. Emergency transponder squawks (`7500/7600/7700`) raise a dashboard alert. Selecting a row or marker opens the inspector and flies the map; incoming SSE updates never steal the camera. Where community ADS-B has no receiver, the FlightAware live-track watch list (`FLIGHTAWARE_WATCH`, plus current YKDD board flights) fills the gap from FlightAware's public track poll, still clipped to the 100 km ring.
- **Weather, forecast and fire danger**: the HUD shows YKDD's own METAR (temperature, wind, QNH, flight category) plus the current Open-Meteo condition, feels-like temperature and humidity, the next three days of the YKDD forecast (condition, max/min C and rain chance) and the Emergency WA fire danger rating for Central Pilbara, with tomorrow's day-1 rating underneath. Fire danger colours are aligned to Emergency WA (No Rating white, Moderate green, High yellow, Extreme orange, Catastrophic red). Opening the YKDD station shows current condition, feels-like, humidity and the full 4-day table (summary, temperatures, rain chance, dominant wind). In-ring stations are also plotted on the map.
- **Hotspots and ring alerting**: the backend renders the MyFireWatch WMS layer for the 100 km bbox and serves a transparent PNG. The frontend clips it to the true ring on canvas before display, so corner detections outside the scope never appear, and decodes the raster pixels into hotspot clusters. Hotspot markers show distance from YKDD (Emergency WA markers take priority when locations overlap). Emergency WA incidents and hotspot clusters raise a banner in the tightest ring that contains them: 40 km around YKDD, 20 km around Auski Roadhouse and 10 km around Youngaleena Bunlima. Each banner shows distance/bearing from its own anchor plus its own ACK action; sound is ON by default (browser gesture required to unlock audio) and plays a three-tone alert when a new trigger appears.
- **Acknowledged alerts**: `ACK` moves a trigger into the `ACKNOWLEDGED` panel under the airport information at the top right and suppresses its banner. Entries persist in `localStorage` for 12 hours and show `ACTIVE` while the trigger is still live or `CLEARED` once it has gone. Remove a row with `×`, or clear the log with `CLEAR`; removing an active entry brings its banner back.
- **Refresh and sound**: live feeds push over SSE; the HUD `REFRESH` button triggers a full backend refresh (`/api/refresh`: re-polls Emergency WA, MyFireWatch, flights, weather, roads and all configured live feeds, then prunes stale rows) and reloads the snapshot without reloading the page or moving the camera. On refresh failure the button turns red (hover for the error). There is no hourly auto-refresh. `SOUND ON/OFF` controls audible alert tones (default ON, persisted in local storage); browsers still require a user gesture before audio can play.
- **Distance tool**: `MEASURE` in the map toolbar turns clicks into a cumulative great-circle trace with a live kilometre readout; `CLEAR` or **Esc** resets it.
- **Selection safety**: selections resolve by id against the latest state, so a target disappearing after retention shows "TRACK NO LONGER AVAILABLE" instead of stale details.
- **Movements**: the left panel lists inbound and outbound YKDD movements for the next 12 h (arrival/departure flag, AWST time, countdown, status, counterpart aerodrome and carrier) from the public FlightAware board. Rows link to the flight's history page. An empty list renders "NO SCHEDULED MOVEMENTS · NEXT 12H" because YKDD is a low-traffic FIFO strip. If FlightAware is blocked, observed ground/air transitions are inserted from ADS-B with an `ADS-B` badge, `OBSERVED` countdown and `SCHEDULE + ADS-B OBSERVED` footer note, then removed automatically when the published board recovers.
- **Health footer**: stream state, `MOCK DATA` when active, a pill per feed with age and status, a `DEGRADED` chip when the stream errors, and a `BUILD` stamp so the deployed bundle can be matched to a commit.
- **Resilience**: `useOpsStream` bootstraps from `/api/state`, then follows `/api/stream`; while the stream is down it polls the snapshot every 15 s. `ABOUT` opens the overview, FAQ, repository link and issue tracker. Report bugs at <https://github.com/travvvb/gdi-es-dashboard/issues>.
- **Escape** closes the inspector, the About panel and an active measurement. Layer toggles cover satellite, rings, roads, railways, hotspots, places, minesites, warnings, airstrips, and all-vs-rescue/inbound traffic. Selecting a minesite marker opens its operator, bearing/distance and site note. The attribution control is compact by default, and the old fixed freshness strip has been removed.

---

## 8. Verification performed

| Check | Result |
| --- | --- |
| `backend`: `npx tsc -p tsconfig.json --noEmit` | clean |
| `backend`: `npm run build` | emits `dist/` (CommonJS) |
| `backend`: `MOCK_MODE=true node dist/index.js` | listening on `:3001` |
| `GET /api/health` | `200`, eight feeds `ok`, `mockMode: true` |
| `GET /api/state` | 3 in-scope incidents, 5 aircraft (1 `STANDBY`, 1 `LAST KNOWN`), 3 movements (`movementWindowHours: 12`), 3 METAR (`YKDD`,`YBRY`,`YCHK`), 4-day forecast, Central Pilbara fire danger, 8 health entries |
| `GET /api/stream` | `200 text/event-stream`, `retry: 3000`, `event: state` frame |
| Live METAR | AWC's batch returned invalid JSON during verification; the BoM WA METAR board supplied all three in-ring stations (`YKDD`, `YBRY`, `YCHK`) with no per-station requests |
| Live Emergency WA | Public JSON API polled with strict 100 km scope; all out-of-ring geometry (e.g. `120.25,-20.86`, ~310 km) dropped |
| Live fire danger | `WA_FW047` Central Pilbara day-0 rating parsed (`Moderate`, behaviour index `19`, forecast `2026-12-12`) with the day-1 outlook persisted alongside it |
| Railway dataset | OSM/Overpass extract clipped to the 100 km ring: 161 lines, 127 also inside 80 km; rendered as 161 source features in a browser run |
| Browser run (Vite preview + mock API) | 5 aircraft (one `STANDBY` at the apron, one `LAST KNOWN`), 3 movement rows (1 ARR / 2 DEP with countdown, status and carrier), 3 incident rows, 8 green feed pills, airstrip markers, 14 minesite markers including Gudai-Darri, five labelled rings with the camera framed to 60 km, a Youngaleena 10 km alert banner at 7.2 km, ACK → acknowledged log with ACTIVE/CLEARED plus remove and CLEAR, SOUND ON/OFF, RECENTRE, `YKDD / OOD` labels, repository/issues links in About, `BUILD` stamp; no console errors (the mock hotspot `404` is expected) |
| Mock contracts | `/api/state` returned day-0 `High` + day-1 `Extreme` fire danger, matched `NWK812`/`NWK274` tracks with `YKDD → YPPH` / `YPPH → YKDD` routes, and a synthesized `NWK820` standby marker at the apron |
| Live forecast | Open-Meteo current condition plus 4-day YKDD outlook parsed (temps, WMO summary, rain chance, wind) |
| Minesite dataset | 14 published Pilbara iron ore sites filtered to the 100 km ring, including Gudai-Darri 5.9 km from YKDD and Marandoo at the outer edge (99.3 km) |
| Live MyFireWatch | WMS `GetMap` rendered for the 100 km bbox, served as `image/png` (6.8 KB), `x-scope-bbox` present |
| Airstrip dataset | 28 registered strips filtered to 17 inside the 100 km ring; YBRY nearest |
| Live ADS-B | `adsb.lol` and `adsb.fi` both returned HTTP 200 and merged by ICAO; OpenSky answered on its slow cadence, keeping the feed `ok` with 0 aircraft in a genuinely quiet scope |
| FlightAware track fallback | `VH-LHV` (C404) was invisible to all three keyless ADS-B mirrors but FlightAware's public track poll returned a fresh 10,100 ft position 32.8 km from YKDD; it was stored as `fa-vhlhv` with a 20-point trail and its own `flightaware_track` health feed |
| Stale grace | A target missing from one poll stayed live, then flipped to LAST KNOWN after the 90 s grace window |
| Movement fallback | Synthetic ground/air transitions produced an ADS-B arrival and departure when the FlightAware flag was failed, with source, status and dedupe persisted |
| `frontend`: `npx tsc -p tsconfig.json --noEmit` | clean |
| `frontend`: `npm run build` | Vite production bundle |

**Deployment note:** Docker Compose and the nginx same-origin proxy were exercised on the deployment host during release acceptance. Run the commands in §4 on your own host as the final acceptance step.

---

## 9. Limitations and safety notes

- **Not for life-safety use.** This is a situational-awareness aid. It is not an air traffic service, not a substitute for CTAF/company radio, and must not be used to make operational go/no-go decisions on its own.
- **ADS-B coverage is terrestrial.** Low-altitude targets in the Pilbara drop out of receiver range. A disappearing track is *not* evidence of an accident — hence the LAST KNOWN retention and the coverage note in the inspector.
- **Feed integrations are best-effort.** Emergency WA API field changes, MyFireWatch WMS changes or Main Roads GeoService changes can break parsing; unconfigured sources report `ok` with 0 items rather than a false error. Emergency WA incidents/warnings and fire-danger ratings come from its public JSON API, road incidents from the Main Roads WebEOC feature service, BoM warnings from the public WA XML feed, bushfire hotspots from the MyFireWatch MapProxy WMS, and aviation weather is METAR from `aviationweather.gov`, then the BoM WA METAR board, then per-station VATSIM/AWC/NOAA mirrors.
- **Community ADS-B is not satellite coverage.** The keyless mirrors depend on volunteer terrestrial receivers, and there are long gaps across the Pilbara; the sky around YKDD can legitimately return zero aircraft while a FlightAware or Flightradar24 user can see a satellite-tracked flight. `FLIGHTAWARE_WATCH` keeps a small list of locally important tails/callsigns visible via FlightAware's public per-flight track poll, with current YKDD board flights added automatically. It is not a full area feed, so unaudited overflights may still be missing. FlightAware data is best-effort and subject to its terms of use.
- **Movements are an indicative timetable, not an AODB.** There is no public API for YKDD, so the worker scrapes the keyless FlightAware airport board (`airportBoard` arrivals/departures/enroute/scheduled tables). It exposes only the handful of rows FlightAware publishes, can lag or flip status late, and is subject to FlightAware's terms of use. When the board is blocked (HTTP 503, bot check, layout change) the ADS-B worker derives observed arrivals/departures from ground/air transitions at YKDD and labels those rows `ADS-B`; last-good published rows are retained until they age out. Treat times as a planning aid and confirm with company radio/ops.
- **METAR stations are fixed.** `WeatherTelemetry` has no coordinates, so the map places the known in-ring stations (`YKDD`, `YBRY`, `YCHK`) from a static table.
- **The forecast is model guidance, not an aerodrome TAF.** Open-Meteo is keyless and returns grid-scale current and daily values for the YKDD coordinates; it does not replace the BoM TAF or the on-aerodrome METAR, and convective cells, dust and local terrain effects can differ materially from the point forecast.
- **Minesite pins are published site locations, not survey control.** Coordinates come from public gazetteers (Wikidata / OpenStreetMap) and mark the general mine area; they are not pit boundaries, access gates, exclusion zones or company-authorised waypoints. Confirm access and PPR with the operator.
- **Hotspots are satellite detections, not confirmed fires.** MyFireWatch pixels can include industry flares, prescribed burns and false positives, and the public service exposes only a WMS raster. Hotspot alerts are derived in the browser from coloured pixels in that raster, so they can lag the WMS cache, miss dim detections or be displaced by up to a pixel cluster (~1–2 km). Treat the layer and its alert as a cue to check official warnings, not as an incident feed.
- **Fire danger is a forecast-area rating.** Emergency WA publishes one rating per day for the whole Central Pilbara area (`WA_FW047`); it is not site-specific and can change when the forecast is reissued. The day-1 value shown under the current rating is the next published outlook, not a YKDD-specific forecast.
- **Single writer.** One backend process owns SQLite (WAL). Do not scale the backend to multiple replicas against the same volume.
- **No application-level auth.** Access control is delegated to your reverse or identity-aware proxy. Port 8085 is published on the host's interfaces for LAN use, so keep the host on a trusted network and firewall the port; never forward it to the internet.
- **Time base.** All stored timestamps are UTC ISO-8601; the UI renders AWST only.

---

## 10. 📋 Roadmap

See the project roadmap here:

➡️ [View Roadmap](ROADMAP.md)

---

## 11. License

MIT. Feed data remains subject to the terms of the originating providers (adsb.lol, adsb.fi, OpenSky, BoM, Emergency WA, Main Roads WA, MyFireWatch / Landgate, Aviation Weather Center, VATSIM, NOAA, OurAirports, FlightAware).
