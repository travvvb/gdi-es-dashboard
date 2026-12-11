# syntax=docker/dockerfile:1.7

# ---------------------------------------------------------------------------
# Build the Vite bundle.
#
# Why this stage looks the way it does:
#   * `node:22-bookworm` (full, not slim) already contains python3/make/g++, so
#     no `apt-get` is ever needed. Hosts with broken apt mirrors still build.
#   * glibc matches the `@esbuild/linux-x64` and `@rollup/rollup-linux-x64-gnu`
#     optional packages recorded in package-lock.json (musl is also present,
#     but gnu is the safer pairing).
#   * `.npmrc` sets fetch retries/timeouts so a slow or flaky registry does not
#     fail the build outright.
#   * If `npm ci` still rejects the lockfile (e.g. it drifted from package.json),
#     the build falls back to `npm install` instead of dying.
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

COPY tsconfig.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build

# ---------------------------------------------------------------------------
# Serve static assets + reverse-proxy /api to the backend container.
# ---------------------------------------------------------------------------
FROM nginx:1.27-alpine AS runtime

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1/healthz || exit 1

CMD ["nginx", "-g", "daemon off;"]
