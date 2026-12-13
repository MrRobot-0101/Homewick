#!/bin/sh
# Switching an existing Docker Compose install to the 0.8.7 compose.yaml.
#
# Before 0.8.7 the compose.yaml called its service "hearth" and its volumes "hearth-data" and
# "hearth-backups". The 0.8.7 file uses Homewick names, so on its own it would start with new,
# empty volumes. Run this once, in the folder with compose.yaml, before "docker compose up": it
# finds your existing volumes and writes compose.override.yaml, which Docker Compose reads
# along with compose.yaml, so the 0.8.7 file uses them. The volumes are marked "external": Compose
# attaches them by name and never creates, empties or removes them. Nothing is copied, renamed
# or deleted.
#
#   sh deploy/use-existing-volumes.sh            # project named after this folder, as Compose does
#   sh deploy/use-existing-volumes.sh -p NAME    # if you run Compose with -p NAME or COMPOSE_PROJECT_NAME
#
# Full steps: "Switching to the 0.8.7 compose.yaml" in docs/INSTALL.md.
set -eu

project="${COMPOSE_PROJECT_NAME:-}"
if [ "${1:-}" = "-p" ] && [ -n "${2:-}" ]; then project="$2"; fi
if [ -z "$project" ]; then
  # Compose's default project name: the folder's name, lower case, other characters dropped.
  project=$(basename "$PWD" | tr 'A-Z' 'a-z' | sed 's/[^a-z0-9_-]//g')
fi
env_file=.env
override=compose.override.yaml

say() { printf '%s\n' "$*"; }
# A setting from the environment or .env, as compose.yaml reads it.
setting() {
  v=$(printenv "$1" || true)
  if [ -z "$v" ] && [ -f "$env_file" ]; then v=$(sed -n "s/^$1=//p" "$env_file" | tail -n 1); fi
  printf '%s' "$v"
}
# Look inside volumes with the Homewick image this install already uses, so nothing else is downloaded.
repo=$(setting HOMEWICK_IMAGE); tag=$(setting HOMEWICK_TAG)
image="${repo:-ghcr.io/mrrobot-0101/homewick-server}:${tag:-latest}$(setting HOMEWICK_VARIANT)"
volume_exists() { docker volume inspect "$1" >/dev/null 2>&1; }
# True when a volume holds anything at all (and when it can't be looked into: never treated as empty).
volume_has_files() { out=$(docker run --rm --entrypoint sh -v "$1":/v:ro "$image" -c 'ls -A /v' 2>/dev/null) || return 0; [ -n "$out" ]; }
# True when a data volume holds a household: family members in its database, or any photos or
# attachments. A volume made by starting the 0.8.7 compose.yaml by mistake has a database with nobody
# in it yet. (Also true when it can't be looked into.)
volume_has_household() {
  out=$(docker run --rm --entrypoint node -w /app/server -v "$1":/v "$image" -e '
    const fs = require("fs"); const Database = require("better-sqlite3"); let n = 0;
    for (const f of ["homewick.db", "hearth.db"]) {
      if (!fs.existsSync("/v/" + f)) continue;
      try { const db = new Database("/v/" + f, { readonly: true, fileMustExist: true }); n += db.prepare("SELECT COUNT(*) AS n FROM members").get().n; db.close(); } catch { n += 1; }
    }
    for (const d of ["photos", "attachments"]) { try { if (fs.readdirSync("/v/" + d).length) n += 1; } catch {} }
    process.stdout.write(String(n));' 2>/dev/null) || return 0
  [ "$out" != "0" ]
}

old_data="${project}_hearth-data"
old_backups="${project}_hearth-backups"
new_data="${project}_homewick-data"
new_backups="${project}_homewick-backups"

if [ -f "$override" ] && grep -q "$old_data" "$override"; then
  say "$override already uses $old_data. Nothing to do."
  exit 0
fi

if ! volume_exists "$old_data"; then
  others=$(docker volume ls -q | grep '_hearth-data$' || true)
  if [ -n "$others" ]; then
    say "There is no volume called $old_data, but these look like Homewick data volumes:"
    say "$others"
    say "Run this again with -p and the part before _hearth-data, e.g.  sh deploy/use-existing-volumes.sh -p homewick"
    exit 1
  fi
  say "No existing Homewick volume ($old_data) was found, so there is nothing to carry over: the 0.8.7 compose.yaml starts a new household."
  exit 0
fi

running=$(docker ps -q --filter "volume=$old_data")
if [ -n "$running" ]; then
  say "$old_data is in use by a running container ($(docker ps --filter "volume=$old_data" --format '{{.Names}}'))."
  say "Stop it first, with the compose.yaml it was started with:  docker compose down"
  say "(or, if that file has already been replaced:  docker stop hearth && docker rm hearth)"
  exit 1
fi

if volume_exists "$new_data" && volume_has_household "$new_data"; then
  say "Both $old_data and $new_data hold a household, so this script won't choose between them."
  say "See \"Switching to the 0.8.7 compose.yaml\" in docs/INSTALL.md."
  exit 2
fi
if volume_exists "$old_backups" && volume_exists "$new_backups" && volume_has_files "$new_backups"; then
  say "Both $old_backups and $new_backups hold backups, so this script won't choose between them."
  say "See \"Switching to the 0.8.7 compose.yaml\" in docs/INSTALL.md."
  exit 2
fi

lines=$(
  echo "# Written by deploy/use-existing-volumes.sh: the 0.8.7 compose.yaml uses this install's volumes"
  echo "# from before 0.9. \"external\": Compose attaches them by name and never creates or removes them."
  echo "volumes:"
  echo "  homewick-data:"
  echo "    name: $old_data"
  echo "    external: true"
  if volume_exists "$old_backups"; then
    echo "  homewick-backups:"
    echo "    name: $old_backups"
    echo "    external: true"
  fi
)

if [ -f "$override" ]; then
  say "There is already a $override here, so this script won't change it. Add this to it yourself:"
  say ""
  say "$lines"
  exit 1
fi
printf '%s\n' "$lines" >"$override"

say "Wrote $override:"
cat "$override"
if volume_exists "$new_data"; then say "($new_data also exists, with no household in it: it is not used, and can be removed with  docker volume rm $new_data)"; fi
say ""
say "Next:"
say "  docker compose up -d"
say "  docker compose logs homewick     # should show your household starting, not a new one"
say "A reverse proxy that pointed at hearth:4000 (deploy/Caddyfile, a Pangolin resource) now needs homewick:4000."
