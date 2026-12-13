# Demo security update for Homewick 0.8.6

This standalone build uses the public Homewick 0.8.6 runtime with the demo changes in commit `a2f8c72`. It runs the showcase supervisor and sets `HEARTH_DEMO=1`. Keep the demo on its own volumes. Never point it at a real household.

## Update an existing preview

Run these commands in the folder containing `docker-compose.preview.yml` and `preview.env` on your Docker host. The updater needs Docker Compose v2, curl and sha256sum.

```sh
curl -fL https://github.com/MrRobot-0101/Homewick/releases/download/demo-0.8.6-a2f8c72/update-demo.sh -o update-demo.sh
sh update-demo.sh
```

The updater checks the download, installs the image locally and starts only the `homewick-preview` service. It keeps the original volumes, port, URL and reset schedule. The normal demo reset still clears sample changes. Keep `HEARTH_DEMO_SETUP=0` for the seeded showcase.

The image is local. To keep it selected for subsequent Compose runs, set the following in `preview.env` and use `up -d --pull never` without running `compose pull`.

```dotenv
PREVIEW_IMAGE=homewick-demo:0.8.6-a2f8c72
```

## Manual installation

The release includes a small Docker build context with the compiled web app and patched server files. Check it against the published SHA256SUMS before building. Docker picks the Linux amd64 or arm64 runtime using the pinned multi-platform digest. No npm installation is needed.

```sh
docker build -t homewick-demo:0.8.6-a2f8c72 - < homewick-demo-build.tar.gz
PREVIEW_IMAGE=homewick-demo:0.8.6-a2f8c72 docker compose -p homewick-preview --env-file preview.env -f docker-compose.preview.yml up -d --pull never --no-deps homewick-preview
```

Check that **Back up now** and **Add photos** are disabled. The app may still display 0.8.6. The image revision label identifies the patched build. The demo remains shared, so keep personal information out of sample records and chats. See [demo protections](SECURITY.md#the-demo-household) for proxy settings and limits.
