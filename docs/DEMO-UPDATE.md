This demo-only update blocks backups, restores, file uploads, imports, exports and sensitive settings. It limits repeated requests and live connections. Ordinary sample interactions remain shared. This is a standalone build of [a2f8c72](https://github.com/MrRobot-0101/Homewick/commit/a2f8c72ee1ebac70cedb67ac11e6b0d4b4302b8e) on the public 0.8.6 runtime. Production image tags are unchanged.

## Update an existing demo

Run this in the folder containing `docker-compose.preview.yml` and `preview.env` on the Docker host. It needs Docker Compose v2, curl and sha256sum.

```sh
curl -fsSL https://raw.githubusercontent.com/MrRobot-0101/Homewick/demo/0.8.6-a2f8c72/deploy/demo/update-demo.sh -o update-demo.sh && sh update-demo.sh
```

The [updater](https://github.com/MrRobot-0101/Homewick/blob/demo/0.8.6-a2f8c72/deploy/demo/update-demo.sh) checks the existing demo container and the bundle checksum. Docker chooses the pinned Linux amd64 or arm64 base and copies in the compiled interface and server changes. No npm install or GitHub Actions run is required. The updater recreates only the preview service, checks its health and verifies the demo restrictions. Existing volumes and the normal demo reset schedule stay in place. Leave `HEARTH_DEMO_SETUP=0` for the sample household.

For future Compose commands, set `PREVIEW_IMAGE=homewick-demo:0.8.6-a2f8c72` in `preview.env` and use `up -d --pull never`. This local image is unavailable through `compose pull`.

## Manual installation

Download the [Docker build bundle](https://raw.githubusercontent.com/MrRobot-0101/Homewick/demo/0.8.6-a2f8c72/deploy/demo/homewick-demo-build.tar.gz) into the preview folder. Use only the dedicated demo volumes.

```sh
echo 'ef11b0fa03074d0245caf4fbb3ee41d93e5359b36a3ee7e2e203ab7c7a9313aa  homewick-demo-build.tar.gz' | sha256sum -c - &&
docker build -t homewick-demo:0.8.6-a2f8c72 - < homewick-demo-build.tar.gz &&
PREVIEW_IMAGE=homewick-demo:0.8.6-a2f8c72 docker compose -p homewick-preview --env-file preview.env -f docker-compose.preview.yml up -d --pull never --no-deps homewick-preview
```

Check **Back up now** and **Add photos** are greyed out. Homewick may still display 0.8.6. The image revision label identifies the patched build. Keep personal information out of sample records and chats. See [demo protections](https://github.com/MrRobot-0101/Homewick/blob/demo-0.8.6-a2f8c72/docs/SECURITY.md#the-demo-household) for proxy settings and limits.
