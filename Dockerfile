# syntax=docker/dockerfile:1
#
# Homewick: one small image holding the Node server and the built web app.
# Releases publish it for amd64 and arm64 (.github/workflows/release.yml); compose.yaml uses that.
#
#   docker build -t homewick .
#   docker run -d --name homewick --init -p 4000:4000 -v homewick-data:/data homewick
#
# Works on amd64 (PCs, most NAS boxes) and arm64 (Raspberry Pi 4/5 running a
# 64-bit OS). To build both at once:
#   docker buildx build --platform linux/amd64,linux/arm64 -t <registry>/homewick-server --push .
#
# Optional: bin days from ~350 more councils (see "Bin days from your council"
# in docs/INTEGRATIONS.md). Off unless asked for:
#   docker build --build-arg COUNCIL_BINS=1 -t homewick .
# With Docker Compose, use the ready-made image instead: HOMEWICK_VARIANT=-council in .env.

# The two Node images below are always the same major version, and so is the Node that
# .github/workflows use (scripts/node-versions.test.mjs checks). Node 24 gets security
# fixes until 30 April 2028. Without Docker, Node 22 works too: see package.json "engines".
ARG NODE_IMAGE=node:24-bookworm-slim

# COUNCIL_BINS must be exactly 0 or 1 (it picks one of the two "runtime-base"
# stages below, so any other value stops the build with "stage not found").
#   0 (default) - nothing extra.
#   1           - also install the community-maintained uk-bin-collection helper
#                 (MIT, https://github.com/robbrad/UKBinCollectionData) with its own
#                 Python, in /opt/council-bins. Adds roughly 300 MB to the image.
ARG COUNCIL_BINS=0
# The helper needs Python 3.12 or newer. Debian 12 ("bookworm", the usual base
# above) only has 3.11, so an image built with COUNCIL_BINS=1 runs on the
# Debian 13 ("trixie") build of the same Node instead, whose Python is 3.13.
ARG COUNCIL_BINS_NODE_IMAGE=node:24-trixie-slim

# ── base: just the package manifests, so dependency layers cache well ────────
FROM ${NODE_IMAGE} AS base
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY web/package.json web/

# ── build: the web app's dependencies (no native server modules), then the web app ──
# The built web app is the same on every platform, so it is built once on the build machine's own
# platform, even when the image is for another (no slow emulation for a multi-platform release).
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --workspace web
COPY tsconfig.base.json ./
COPY packages packages
COPY web web
RUN npm run build -w web

# ── prod-deps: only what the server needs at run time ────────────────────────
# better-sqlite3 and sharp ship prebuilt binaries for amd64 and arm64, so no
# compiler is normally needed. If a prebuilt binary is ever missing for the
# platform being built, fall back to compiling it here (this stage is thrown
# away, so the compiler never reaches the final image).
FROM base AS prod-deps
RUN npm ci --omit=dev --workspace server \
 || ( echo "Prebuilt native modules unavailable for $(uname -m) - compiling from source" \
      && apt-get update \
      && apt-get install -y --no-install-recommends python3 make g++ \
      && rm -rf /var/lib/apt/lists/* \
      && npm ci --omit=dev --workspace server )

# ── runtime ──────────────────────────────────────────────────────────────────
# Which base the final image stands on: -0 without the council helper, -1 with
# it. BuildKit (Docker's standard builder) only downloads the one that is used.
FROM ${NODE_IMAGE} AS runtime-base-0
FROM ${COUNCIL_BINS_NODE_IMAGE} AS runtime-base-1

FROM runtime-base-${COUNCIL_BINS} AS runtime
# Which release this is (set by the Release workflow; "dev" for a local build).
ARG HOMEWICK_VERSION=dev
ARG HOMEWICK_REVISION=
LABEL org.opencontainers.image.title="Homewick" \
      org.opencontainers.image.licenses="Elastic-2.0" \
      org.opencontainers.image.version="${HOMEWICK_VERSION}" \
      org.opencontainers.image.revision="${HOMEWICK_REVISION}"
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    DATA_DIR=/data \
    WEB_DIST=/app/web/dist \
    NPM_CONFIG_UPDATE_NOTIFIER=false

# The optional council helper. Installed as root, before the app is copied in
# (so changing Homewick's code does not download it again) and before the switch
# to the "node" user, who only needs to read and run it. Homewick looks for it at
# /opt/council-bins/bin/python by itself - nothing else to configure.
#
# Exactly what is installed is listed in server/council-helper/requirements.txt: every
# package, its version and the checksum of every file allowed for it. pip stops the
# build if anything differs, takes ready-made files only (so no package's own code
# runs during the build) and adds nothing that is not on the list. To move to newer
# versions, see "Updating the helper's packages" in docs/INTEGRATIONS.md.
#
# The last line checks that the helper really can be found (it does not run it).
ARG COUNCIL_BINS
RUN --mount=type=bind,source=server/council-helper,target=/mnt/council-helper \
    if [ "${COUNCIL_BINS}" = "1" ]; then \
      apt-get update \
      && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates tzdata \
      && rm -rf /var/lib/apt/lists/* \
      && python3 -m venv /opt/council-bins \
      && /opt/council-bins/bin/pip install --no-cache-dir --require-hashes --no-deps --only-binary :all: \
           -r /mnt/council-helper/requirements.txt \
      && chmod -R a+rX /opt/council-bins \
      && /opt/council-bins/bin/python -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('uk_bin_collection') else 1)"; \
    fi

# Manifests + node_modules (including the @homewick/shared workspace link).
COPY --from=prod-deps /app ./
# Source: the server runs straight from TypeScript with tsx.
COPY tsconfig.base.json ./
COPY packages packages
COPY server server
# The built web app, served by the server.
COPY --from=build /app/web/dist web/dist
# The licence and the third-party notices travel with the image.
COPY LICENSE THIRD_PARTY_NOTICES.md ./

# All state lives in /data (homewick.db + photos/ + attachments/; an install from
# before 0.8.7 also keeps its original hearth.db there, see docs/BACKUP.md). Homewick's own
# nightly backups go to /backups when BACKUP_DIR=/backups (compose.yaml
# mounts a separate volume there); otherwise to /data/backups. Run as the
# unprivileged "node" user (uid 1000) that the base image provides.
RUN mkdir -p /data /backups && chown node:node /data /backups
USER node
VOLUME /data
EXPOSE 4000

# tsx takes a few seconds to start on a Raspberry Pi; give it time before the first check counts.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# This is exactly what `npm run start -w server` runs (`tsx src/index.ts` from
# the server folder), started directly rather than through npm: npm does not
# pass SIGTERM on to its child, so `docker stop` would wait and then kill the
# server instead of letting it shut down promptly.
# `npm run seed` still works here, e.g. `docker compose run --rm homewick npm run seed`.
WORKDIR /app/server
CMD ["/app/node_modules/.bin/tsx", "src/index.ts"]
