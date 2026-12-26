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
#                 Python, in /opt/council-bins. Adds roughly 340 MB to the image.
ARG COUNCIL_BINS=0
# The helper needs Python 3.12 or newer. Debian 12 ("bookworm", the usual base
# above) only has 3.11, so an image built with COUNCIL_BINS=1 runs on the
# Debian 13 ("trixie") build of the same Node instead, whose Python is 3.13.
ARG COUNCIL_BINS_NODE_IMAGE=node:24-trixie-slim

# ── How the image is laid out ────────────────────────────────────────────────
# An update downloads every layer that changed, and Docker's older way of storing images also
# downloads every layer above one that changed. So, from bottom to top: Node.js, the council helper
# (only with COUNCIL_BINS=1), the server's packages, and last Homewick itself. An ordinary release
# changes only the last part, a few MB (scripts/image-layers.test.mjs keeps it that way).
#
# A release is built with nothing kept from the one before, so a layer counts as unchanged only if
# building it again gives exactly the same files. Everything below Homewick itself therefore:
#   - has no version number of Homewick in it (the manifests stage takes them out);
#   - has a fixed date on every file it adds (LAYER_DATE) and leaves no logs or caches behind.
# Homewick's own files keep their real dates: browsers are told a page changed by the date of its file.
ARG LAYER_DATE=2020-01-01T00:00:00Z

# ── manifests: what to install, without Homewick's own version number ────────
# A new version number alone must not install every package again. Only package-lock.json decides
# what is installed; the real package.json files are copied in at the end.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS manifests
WORKDIR /app
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY server/package.json server/
COPY web/package.json web/
RUN node -e ' \
  const fs = require("node:fs"); \
  const edit = (file, change) => { const json = JSON.parse(fs.readFileSync(file, "utf8")); change(json); fs.writeFileSync(file, JSON.stringify(json, null, 2)); }; \
  const own = ["", ...JSON.parse(fs.readFileSync("package.json", "utf8")).workspaces]; \
  for (const dir of own) edit("./" + dir + "/package.json", (json) => { json.version = "0.0.0"; }); \
  edit("package-lock.json", (json) => { json.version = "0.0.0"; for (const dir of own) json.packages[dir].version = "0.0.0"; });'

# ── build: the web app's dependencies (no native server modules), then the web app ──
# The built web app is the same on every platform, so it is built once on the build machine's own
# platform, even when the image is for another (no slow emulation for a multi-platform release).
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
COPY --from=manifests /app ./
RUN npm ci --workspace web
COPY tsconfig.base.json ./
COPY packages packages
COPY web web
RUN npm run build -w web

# ── server-packages: what the server needs, downloaded for the platform the image is for ──
# This only downloads and unpacks files, so it too runs on the build machine's own platform: emulating a Raspberry
# Pi for it takes many times longer. (Docker says amd64 where npm says x64; the other names are the same.)
# better-sqlite3 and sharp ship prebuilt binaries for amd64 and arm64. sharp's comes with npm ci, which checks it
# against package-lock.json. better-sqlite3's own is fetched after it, with a few tries, and used only when it has the
# SHA-256 kept in server/better-sqlite3.sha256 (scripts/fetch-better-sqlite3.mjs): a file that differs stops the
# build. If it cannot be had at all, the next stage compiles it, which is slow and gives a slightly different file,
# so everybody would download the packages again.
FROM --platform=$BUILDPLATFORM ${NODE_IMAGE} AS server-packages
WORKDIR /image/app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_AUDIT=false
ARG TARGETARCH
COPY --from=manifests /app ./
RUN --mount=type=bind,source=scripts/fetch-better-sqlite3.mjs,target=/mnt/fetch-better-sqlite3.mjs \
    --mount=type=bind,source=server/better-sqlite3.sha256,target=/mnt/better-sqlite3.sha256 \
    cpu="$(echo "${TARGETARCH}" | sed 's/^amd64$/x64/')" \
 && npm ci --omit=dev --workspace server --ignore-scripts --os=linux --cpu="${cpu}" \
 && cd node_modules/better-sqlite3 \
 && NODE_USE_ENV_PROXY=1 node /mnt/fetch-better-sqlite3.mjs /mnt/better-sqlite3.sha256 "${cpu}"

# ── prod-deps: only what the server needs at run time ────────────────────────
# On the image's own platform. If a prebuilt binary is ever missing for the platform being
# built, compile it here (this stage is thrown away, so the compiler never reaches the final
# image). It is compiled with the package's "build-release" script, which only compiles. Then
# esbuild's own install step, and a check that all three can be used.
#
# Then leave out what a running server never opens: SQLite's source code (it is compiled in already),
# the image library for Alpine Linux (npm installs both kinds), type declarations and source maps. The
# package files go too: the real ones come with the app. Licence files stay.
# /data and /backups are made here, owned by the "node" user (uid 1000), as they never change either.
#
# It is all one step on purpose: esbuild's install step stores its program once under two names, and
# changing its date in a later step would store it twice.
FROM ${NODE_IMAGE} AS prod-deps
WORKDIR /image/app
ENV NPM_CONFIG_UPDATE_NOTIFIER=false
ARG LAYER_DATE
COPY --from=server-packages /image/app ./
RUN { [ -e node_modules/better-sqlite3/build/Release/better_sqlite3.node ] \
      || { echo "Prebuilt native modules unavailable for $(uname -m) - compiling from source" \
           && apt-get update \
           && apt-get install -y --no-install-recommends python3 make g++ \
           && rm -rf /var/lib/apt/lists/* \
           && (cd node_modules/better-sqlite3 && npm run build-release) \
           && find node_modules/better-sqlite3/build -type f ! -name better_sqlite3.node -delete; }; } \
 && npm rebuild esbuild \
 && node -e 'new (require("better-sqlite3"))(":memory:"); require("sharp"); require("esbuild").transformSync("1")' \
 && rm -rf node_modules/better-sqlite3/deps node_modules/better-sqlite3/src node_modules/.package-lock.json \
 && { [ -e /etc/alpine-release ] || rm -rf node_modules/@img/*-linuxmusl-*; } \
 && find . -path '*/node_modules/*' -type f \( -name '*.map' -o -name '*.d.ts' -o -name '*.d.mts' -o -name '*.d.cts' \) -delete \
 && rm -rf web package.json package-lock.json server/package.json packages/shared/package.json \
 && mkdir /image/data /image/backups && chown node:node /image/data /image/backups \
 && find /image -exec touch -h -d "${LAYER_DATE}" {} +

# ── council-bins: the optional council helper (only built with COUNCIL_BINS=1) ──
# Homewick looks for it at /opt/council-bins/bin/python by itself - nothing else to configure.
#
# Exactly what is installed is listed in server/council-helper/requirements.txt: every
# package, its version and the checksum of every file allowed for it. pip stops the
# build if anything differs, takes ready-made files only (so no package's own code
# runs during the build) and adds nothing that is not on the list. To move to newer
# versions, see "Updating the helper's packages" in docs/INTEGRATIONS.md.
#
# Then what the helper never uses is left out: pip itself, pandas' own tests, and Selenium's programs
# for Windows and macOS. Python's compiled files are made after the dates are fixed, because each one
# notes the date of the file it was made from.
FROM ${COUNCIL_BINS_NODE_IMAGE} AS council-bins
ARG LAYER_DATE
RUN --mount=type=bind,source=server/council-helper/requirements.txt,target=/mnt/council-helper/requirements.txt \
    apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv ca-certificates \
 && python3 -m venv /opt/council-bins \
 && /opt/council-bins/bin/pip install --no-cache-dir --no-compile --require-hashes --no-deps --only-binary :all: \
      -r /mnt/council-helper/requirements.txt \
 && /opt/council-bins/bin/pip uninstall --yes pip \
 && cd /opt/council-bins/lib/python3*/site-packages \
 && rm -rf pandas/tests selenium/webdriver/common/macos selenium/webdriver/common/windows \
 && chmod -R a+rX /opt/council-bins \
 && mkdir -p /image/opt && mv /opt/council-bins /image/opt/ \
 && find /image -name __pycache__ -prune -exec rm -rf {} + \
 && find /image -exec touch -h -d "${LAYER_DATE}" {} + \
 && { python3 -m compileall -q -s /image /image/opt/council-bins/lib || echo "Some files could not be compiled ahead"; } \
 && find /image -exec touch -h -d "${LAYER_DATE}" {} +

# ── runtime ──────────────────────────────────────────────────────────────────
# Which base the final image stands on: -0 without the council helper, -1 with
# it. BuildKit (Docker's standard builder) only downloads and builds the one that is used.
FROM ${NODE_IMAGE} AS runtime-base-0

# The helper, then the Python that runs it, both installed as root: the "node" user only needs to read and
# run them. The Python line comes second because Debian's security updates change it more often. Its last
# step checks that the helper really can be found (it does not run it).
FROM ${COUNCIL_BINS_NODE_IMAGE} AS runtime-base-1
ARG LAYER_DATE
COPY --from=council-bins /image/ /
RUN start="$(date '+%F %T.%N')" \
 && apt-get update \
 && apt-get install -y --no-install-recommends python3 ca-certificates tzdata \
 && /opt/council-bins/bin/python -B -c "import importlib.util, sys; sys.exit(0 if importlib.util.find_spec('uk_bin_collection') else 1)" \
 && rm -rf /var/lib/apt/lists/* /var/cache/apt/*.bin /var/cache/ldconfig/aux-cache /var/cache/debconf/*-old /var/log/apt /var/log/dpkg.log /var/log/alternatives.log \
 && find / -xdev -newermt "${start}" ! -path /etc/hosts ! -path /etc/resolv.conf -exec touch -h -d "${LAYER_DATE}" {} +

FROM runtime-base-${COUNCIL_BINS} AS runtime
# node_modules (including the @homewick/shared workspace link), /data and /backups.
COPY --from=prod-deps /image/ /

# From here on: Homewick itself, which changes with every release.
WORKDIR /app
COPY package.json tsconfig.base.json LICENSE THIRD_PARTY_NOTICES.md ./
COPY packages packages
# The server runs straight from TypeScript with tsx.
COPY server server
# The built web app, served by the server.
COPY web/package.json web/
COPY --from=build /app/web/dist web/dist

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=4000 \
    DATA_DIR=/data \
    WEB_DIST=/app/web/dist \
    NPM_CONFIG_UPDATE_NOTIFIER=false
# Which release this is (set by the Release workflow; "dev" for a local build).
ARG HOMEWICK_VERSION=dev
ARG HOMEWICK_REVISION=
LABEL org.opencontainers.image.title="Homewick" \
      org.opencontainers.image.licenses="Elastic-2.0" \
      org.opencontainers.image.version="${HOMEWICK_VERSION}" \
      org.opencontainers.image.revision="${HOMEWICK_REVISION}"

# All state lives in /data (homewick.db + photos/ + attachments/; an install from
# before 0.8.7 also keeps its original hearth.db there, see docs/BACKUP.md). Homewick's own
# nightly backups go to /backups when BACKUP_DIR=/backups (compose.yaml
# mounts a separate volume there); otherwise to /data/backups. Run as the
# unprivileged "node" user (uid 1000) that the base image provides.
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
