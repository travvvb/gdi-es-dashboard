# syntax=docker/dockerfile:1.7

# ---------------------------------------------------------------------------
# Build: TypeScript -> dist.
#
# Deliberately contains NO apt-get:
#   * `node:22-bookworm` (non-slim) already carries the build toolchain.
#   * better-sqlite3 13 installs a prebuilt binary on linux amd64/arm64, so a
#     compiler is normally never invoked. If a prebuild is missing, the full
#     image still has gcc/g++/make for the node-gyp fallback.
# This keeps the build working on hosts where apt mirrors are unreachable.
# ---------------------------------------------------------------------------
FROM node:22-bookworm AS build

WORKDIR /app

ENV NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# Optional: point the build at a mirror, e.g.
#   docker compose build --build-arg NPM_REGISTRY=https://npmproxy.local/
ARG NPM_REGISTRY=

COPY package.json package-lock.json .npmrc ./

RUN if [ -n "$NPM_REGISTRY" ]; then npm config set registry "$NPM_REGISTRY"; fi \
    && echo "node $(node -v) / npm $(npm -v) / registry $(npm config get registry)" \
    && (npm ci --no-audit --no-fund --foreground-scripts \
        || { echo "--- npm ci failed, retrying with npm install ---"; \
             rm -rf node_modules; \
             npm install --no-audit --no-fund --foreground-scripts; })

COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
    && npm prune --omit=dev

# ---------------------------------------------------------------------------
# Runtime: no package manager, no compiler, non-root user.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runtime

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3001 \
    DATA_DIR=/app/data

WORKDIR /app

# Trust store for outbound HTTPS (BoM, ADS-B, aviationweather, scrapers).
# Copied from the build image so the runtime layer needs no apt.
COPY --from=build /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt

COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3001
VOLUME ["/app/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3001)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Node registers SIGTERM/SIGINT handlers in src/index.ts, so no init wrapper
# is required; the process is the only child of PID 1.
CMD ["node", "dist/index.js"]
