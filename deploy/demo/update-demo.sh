#!/bin/sh
# Homewick 0.8.6 demo security update. Run from the preview Compose folder.
set -eu
image=homewick-demo:0.8.6-a2f8c72
base=https://raw.githubusercontent.com/MrRobot-0101/Homewick/demo/0.8.6-a2f8c72/deploy/demo
digest=ef11b0fa03074d0245caf4fbb3ee41d93e5359b36a3ee7e2e203ab7c7a9313aa
export PREVIEW_IMAGE="$image"
preview() {
    docker compose -p homewick-preview --env-file preview.env -f docker-compose.preview.yml "$@"
}
if [ ! -f preview.env ] || [ ! -f docker-compose.preview.yml ]; then
    echo 'Run this from the preview folder containing preview.env and docker-compose.preview.yml.' >&2
    exit 1
fi
if [ "$(preview config --images homewick-preview)" != "$image" ]; then
    echo 'The homewick-preview service must use PREVIEW_IMAGE. No changes made.' >&2
    exit 1
fi
if ! docker inspect homewick-preview --format '{{range .Config.Env}}{{println .}}{{end}}' | grep -qx 'HEARTH_DEMO=1'; then
    echo 'Could not confirm an existing demo container. No changes made.' >&2
    exit 1
fi
case "$(docker version --format '{{.Server.Os}}/{{.Server.Arch}}')" in
    linux/amd64|linux/arm64) ;;
    *) echo 'This update supports Linux amd64 and arm64 Docker hosts.' >&2; exit 1 ;;
esac
bundle=$(mktemp)
trap 'rm -f "$bundle"' EXIT
curl -fsSL --retry 3 "$base/homewick-demo-build.tar.gz" -o "$bundle"
printf '%s  %s\n' "$digest" "$bundle" | sha256sum -c -
docker build -t "$image" - < "$bundle"
preview up -d --no-deps --pull never --wait --wait-timeout 240 homewick-preview
test "$(docker inspect homewick-preview --format '{{.Image}}')" = "$(docker image inspect "$image" --format '{{.Id}}')"
docker exec homewick-preview node -e '
(async () => {
  const root = "http://127.0.0.1:4000/api/";
  const status = await (await fetch(root + "auth/status")).json();
  if (!status.demo) throw Error("No active demo household. Check the preview logs and HEARTH_DEMO_SETUP.");
  const result = await fetch(root + "admin/export", {method:"HEAD"});
  if (result.status !== 403) throw Error("Demo export protection could not be confirmed.");
  console.log("Homewick demo updated. The demo household is running and export is blocked.");
})();'
echo "To retain this build for future Compose runs, set PREVIEW_IMAGE=$image in preview.env and use up -d --pull never."
