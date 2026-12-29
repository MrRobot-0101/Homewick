# Installing Homewick

This guide gets Homewick running on a computer at home and reachable from the
family's phones. It is written for someone comfortable following instructions
in a terminal, not for an expert.

- [What you need](#what-you-need)
- [Route A: Docker](#route-a-docker-recommended) (recommended)
- [Route B: Node.js and systemd](#route-b-nodejs-and-systemd)
- [HTTPS: needed for phones](#https-needed-for-phones)
- [Setting PUBLIC_URL](#setting-public_url)
- [Ports](#ports)
- [Backups](#backups)
- [Updating](#updating)
- [Checking it is healthy](#checking-it-is-healthy)
- [Troubleshooting](#troubleshooting)

## What you need

- **A computer that stays on.** Any of these is fine:
  - a Raspberry Pi 4 or 5 (2 GB of memory or more) running the **64-bit**
    Raspberry Pi OS — the 32-bit OS is not supported;
  - a NAS that can run Docker containers (Synology, QNAP, Unraid, TrueNAS…)
    with an Intel/AMD or 64-bit ARM processor;
  - any Linux PC, mini PC or old laptop.
- **Somewhere safe for the data.** A Raspberry Pi's SD card will do to begin
  with, but an SSD is kinder to a database and to your photos. Whatever you
  use, set up a backup ([BACKUP.md](BACKUP.md)).
- **About ten minutes**, plus a few more for the first build on a Pi.

Homewick uses very little: a few hundred megabytes of memory and next to no
processor time when idle. Disk space is mostly your photos.

## Route A: Docker (recommended)

### 1. Install Docker

On Raspberry Pi OS, Debian or Ubuntu:

```sh
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER
```

Log out and back in so the second line takes effect. On a NAS, install the
vendor's container app instead (Synology calls it Container Manager).

### 2. Download Homewick and start it

```sh
mkdir homewick && cd homewick
curl -fsSLO https://raw.githubusercontent.com/MrRobot-0101/homewick/main/compose.yaml
docker compose up -d
```

Docker downloads the ready-made image for your machine (ordinary PCs and NAS
boxes, 64-bit Raspberry Pis and Apple Silicon Macs) and starts it. Nothing is
compiled, and you do not need Node.js. Compose 2.24 or newer is needed (any
Docker installed in the last couple of years has it).

Optional settings go in a file called `.env` next to `compose.yaml`; the
defaults are fine to start with. [`.env.example`](../.env.example) lists them
all. If you keep passwords or keys in it, stop other accounts on the machine
reading it: `chmod 600 .env`.

These are worth knowing about:

- **`HOMEWICK_UMASK`** sets who on the machine can read the files Homewick makes
  (the database, backups and photos). The default, `027`, lets Homewick's own user
  and group read them and nobody else. Set `022` if another account has to read the
  backups directly.
- **`NODE_OPTIONS=--max-old-space-size=256`** is for a small machine such as a
  Raspberry Pi with 1 GB. It caps the memory the server's JavaScript may use before it
  tidies up harder. Homewick normally needs about 100 MB. Leave it unset unless memory
  is tight.
- **`HOMEWICK_SETUP_TOKEN`** lets you choose your own setup code (see
  [Open it](#3-open-it)).
- **Maps for events.** Searching for a place and choosing it on a map uses
  OpenStreetMap, credited on the map as "© OpenStreetMap contributors". Place search
  and the map work as soon as Homewick can reach the internet; an admin can switch
  either off in **Settings → Integrations**. To use a tile service of your own instead, set
  **`HOMEWICK_MAP_TILE_URL`** to an `https://` address containing `{z}`, `{x}` and
  `{y}`, **`HOMEWICK_MAP_TILE_ATTRIBUTION`** to the credit it needs (`text` or
  `text|https://link`) and, if it stops short of zoom 19, **`HOMEWICK_MAP_MAX_ZOOM`**.
  Following that service's terms is up to you. **`HOMEWICK_MAPS_PROXY=http://host:port`**
  sends place search and map tiles through a CONNECT proxy, for a server with no direct
  internet access. Only that exact form is used.
  **`HOMEWICK_DATA_PROXY=http://host:port`** does the same for the weather forecast,
  postcode search, bank holidays and council bin days. Leave both unset on a normal
  self-hosted server: everything then connects directly, as it always has.

`compose.yaml` also keeps Docker's own log of Homewick small, with up to three
files of 10 MB each, so it cannot fill an SD card over the years.

It also limits what the container may do, in case something in it ever goes wrong
(see [Limits on the container](SECURITY.md#limits-on-the-container)). To switch that
off, put a `#` in front of the `cap_drop` line in `compose.yaml`.

One more setting is worth knowing about from the start: Homewick can fetch
your bin days from your council through an optional helper. To use it, put
`HOMEWICK_VARIANT=-council` in `.env` and run `docker compose up -d` again; that
image is about 340 MB bigger. See
[Bin days from your council](INTEGRATIONS.md#bin-days-from-your-council).

Google Calendar, Ticketmaster and a few other extras need a key from another company:
see [Optional integrations](#optional-integrations). You can add them any time.

### 3. Open it

**We recommend setting up `https://` first.** Follow
[HTTPS](#https-needed-for-phones) below, then open Homewick at the `https://`
address and carry on here. PINs and sign-ins are then private from the start,
and phones do not have to sign in again at a new address later. You can also
start on the plain address and add `https://` afterwards.

On any device on the same network, open `http://<name-or-address>:4000` — for
a Raspberry Pi with the default name that is `http://raspberrypi.local:4000`.
You should see "Welcome to Homewick". Fill it in, choosing a PIN, and you are the
family admin. Every grown-up has a PIN of at least 6 digits; children's are optional. If something is missing or
wrong, the page says so under that box.

The page asks for a **setup code**, so that nobody else who can reach the address
sets the household up before you do. Homewick prints the code in its log each time
it starts, until the household is set up:

```sh
docker compose logs homewick | grep "Setup code"
```

Type it as shown (capitals and the dash do not matter). To choose your own code
instead, set `HOMEWICK_SETUP_TOKEN` in `.env` before the first start.

### Where the data is

Compose keeps everything in a Docker volume called `homewick-data` (shown as
`<folder>_homewick-data` in `docker volume ls`, after the folder holding `compose.yaml`). If you would rather have it in an
ordinary folder — easier to see and back up — edit `compose.yaml` as its
comments describe, replacing the volume line with:

```yaml
      - ./data:/data
```

and make the folder writable by the user Homewick runs as inside the container:

```sh
mkdir -p data
sudo chown -R 1000:1000 data
```

Homewick's own nightly backups go to a second volume, `homewick-backups`
(`<folder>_homewick-backups` in `docker volume ls`), mounted at `/backups` inside
the container. Compose sets `BACKUP_DIR=/backups` for you. See
[Backups](#backups) for putting them on another disk.

### On a NAS

Most NAS container apps can create a "project" from a `compose.yaml` file.
Put `compose.yaml` (and `.env`, if you use one) in a folder on the NAS and
create the project from that folder. Map the data volume to a shared folder that your
NAS already backs up.

### Without Compose

```sh
docker run -d --name homewick --init --restart unless-stopped \
  -p 4000:4000 -v homewick-data:/data -v homewick-backups:/backups -e BACKUP_DIR=/backups \
  ghcr.io/mrrobot-0101/homewick-server:latest
```

(`latest` is the newest stable release. Name a version such as `:0.9.8` to stay on one.)

To build the image yourself from a copy of this repository instead:
`docker build -t homewick .` (add `--build-arg COUNCIL_BINS=1` for the council
helper).

## Route B: Node.js and systemd

Use this if you would rather not run Docker. The steps are for Raspberry Pi
OS, Debian or Ubuntu.

### 1. Install Node.js 24

```sh
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs git
node --version    # should print v24
```

Already on Node.js 22? Homewick still runs on it. See
[Moving from Node.js 22 to 24](#moving-from-nodejs-22-to-24) for when and how to move.

### 2. Create a user and fetch the code

```sh
sudo useradd --system --create-home --home-dir /var/lib/homewick --shell /usr/sbin/nologin homewick
sudo mkdir -p /opt/homewick
sudo chown homewick:homewick /opt/homewick
sudo -u homewick -H git clone https://github.com/MrRobot-0101/homewick.git /opt/homewick
```

### 3. Install and build

```sh
cd /opt/homewick
sudo -u homewick -H npm ci
sudo -u homewick -H npm run build
sudo -u homewick -H cp .env.example .env
sudo -u homewick -H chmod 600 .env
```

The last line stops other accounts on the machine reading your settings, which can
include passwords and keys.

`npm ci` downloads ready-made builds of the two native components Homewick
uses (the database and the image resizer). If it stops with a compiler error
instead, install the build tools and run it again:

```sh
sudo apt-get install -y build-essential python3
```

With Node.js 24, `npm ci` may also say that some packages have install scripts "not yet covered". That is only a
notice: nothing needs doing.

Edit `/opt/homewick/.env` if you want to change anything (`sudoedit
/opt/homewick/.env`). With this route the data lives in `/var/lib/homewick/data`
unless you set `DATA_DIR` there, and the nightly backups go to
`/var/lib/homewick/data/backups` unless you set `BACKUP_DIR` (see
[Backups](#backups)).

Optional: to have Homewick fetch bin days for councils it cannot look up by
itself, install the council helper as well (it needs Python 3.12 or newer) —
the four commands are under
[Bin days from your council](INTEGRATIONS.md#switching-on-the-helper).

### 4. Run it as a service

```sh
sudo cp deploy/homewick.service /etc/systemd/system/homewick.service
sudo systemctl daemon-reload
sudo systemctl enable --now homewick
```

Homewick now starts on boot and restarts if it ever stops. Set up
[HTTPS](#https-needed-for-phones) first if you can, then open Homewick at that
address. The plain address, `http://<name-or-address>:4000`, works too.

```sh
systemctl status homewick     # is it running?
journalctl -u homewick -f     # watch the log
```

The service file assumes npm is at `/usr/bin/npm` (run `which npm` to check)
and that the code is in `/opt/homewick`. If either differs, edit the copy in
`/etc/systemd/system/` and run `sudo systemctl daemon-reload` again.

(For the demo family, run this once before step 4:
`sudo -u homewick -H env DATA_DIR=/var/lib/homewick/data npm run seed`. It
shows the two made-up grown-ups' new PINs once, at the end: write them down.)

### Just trying it out

No service needed:

```sh
npm ci
npm run build
npm start
```

Homewick does not read `.env` by itself when started this way. To use one:

```sh
set -a; . ./.env; set +a; npm start
```

## HTTPS: needed for phones

Up to here Homewick is on a plain `http://` address. It works, but nothing sent
to it is encrypted: someone else on your network with the right tools could
read PINs as they are typed, and copy a sign-in and use it as their own. That
is true on a laptop and a wall display as well as a phone. See
[SECURITY.md](SECURITY.md#plain-http-addresses).

Phones also insist on a secure `https://` address before they will:

- **install Homewick as an app** (rather than a mere bookmark),
- **show notifications**,
- **share location**, for "time to leave" and place reminders,
- **receive photos from the share sheet**.

So do one of the following first, before you choose PINs and add phones. If you
are already using the plain address, it keeps working, and you can move at any
time.

### Option 1: Tailscale (easiest, and private)

[Tailscale](https://tailscale.com) joins your own devices into a private
network that works at home and away, and gives the Homewick computer a proper
HTTPS address that only your devices can reach. Nothing is opened to the
internet and you do not need a domain name. It is free for personal use.

1. Create a Tailscale account and install Tailscale on the Homewick computer:

   ```sh
   curl -fsSL https://tailscale.com/install.sh | sh
   sudo tailscale up
   ```

2. In the Tailscale admin console, on the **DNS** page, make sure **MagicDNS**
   is on and enable **HTTPS Certificates**.
3. Tell Tailscale to serve Homewick over HTTPS:

   ```sh
   sudo tailscale serve --bg 4000
   ```

   It prints the address, which looks like
   `https://raspberrypi.your-tailnet.ts.net`. (`tailscale serve status` shows
   it again; `sudo tailscale serve reset` turns it off.)

   **Docker route only:** Tailscale on the host reaches the Homewick container
   through Docker's network, not as "this machine", so tell Homewick to
   believe it. First change the `ports:` line in `compose.yaml` to
   `"127.0.0.1:4000:4000"` (Tailscale on this machine still reaches it; a wall
   display on the home network then needs the Tailscale address too). Then
   uncomment the `networks:` block at the bottom of `compose.yaml` (it gives the
   Compose network the fixed range `172.30.57.0/24`, whose gateway `172.30.57.1`
   is this machine), set `HOMEWICK_TRUST_PROXY=172.30.57.1` in `.env`, and run
   `docker compose down && docker compose up -d`. (The Node.js route needs
   nothing: Tailscale is on the same machine.)
4. Put that address in `.env` as `PUBLIC_URL` and restart Homewick — see
   [below](#setting-public_url).
5. Install the Tailscale app on each family phone and sign in to the same
   Tailscale account (or invite family members to your tailnet). Homewick now
   opens at the `https://…ts.net` address, at home or out and about, as long
   as Tailscale is switched on on the phone.

Two things to know:

- A device without Tailscale cannot reach that address at all. That is the
  point, but it includes Google's servers — so Google Calendar cannot
  subscribe to Homewick's calendar feed through a Tailscale-only address. See
  [PHONES.md](PHONES.md#seeing-homewick-events-in-google-calendar) for ways
  round it.
- A wall display is safest on the `https://` address too, with Tailscale
  installed on it. If it cannot run Tailscale, it can keep using the plain
  `http://…:4000` address, but others on your network could then read what it
  shows and any PIN typed on it. See [WALL-DISPLAY.md](WALL-DISPLAY.md).

### Option 2: Caddy with your own domain

If you own a domain name and are happy for Homewick to be reachable from the
internet, [Caddy](https://caddyserver.com) will fetch and renew a free
certificate for you automatically.

1. Create a DNS record (for example `homewick.example.com`) pointing at your
   home's public IP address. If that address changes from time to time, use
   your router's or DNS provider's dynamic DNS feature.
2. On your router, forward ports **80** and **443** to the Homewick computer.
3. Copy the example configuration and put your domain in it:

   ```sh
   cp deploy/Caddyfile.example deploy/Caddyfile
   ```

4. Set `PUBLIC_URL=https://homewick.example.com` in `.env`.
5. **Docker:** in `compose.yaml`, uncomment the `caddy` service (including
   its `networks:` lines), the two `caddy-…` volumes and the `networks:`
   block at the bottom, and **remove the `ports:` section from the `homewick`
   service** so Homewick is only reachable through Caddy, not directly on
   port 4000. Set `HOMEWICK_TRUST_PROXY=172.30.57.10` in `.env` (Caddy's fixed
   address on that network), then run `docker compose down && docker compose up -d`.
   **Node.js route:** install Caddy from its website, copy the file to
   `/etc/caddy/Caddyfile`, change `homewick:4000` to `127.0.0.1:4000` in it, and
   run `sudo systemctl reload caddy`.

Because this puts Homewick on the public internet, keep invite links and
display links to yourselves, and keep Homewick updated. (Every adult already has
a PIN: Homewick asks for one.)

### Option 3: Pangolin (your own tunnel and login gate)

If you already run [Pangolin](https://github.com/fosrl/pangolin), Homewick sits
behind it like any other resource. Pangolin supplies the `https://` address
and an extra sign-in in front of Homewick, and nothing needs opening on your
router.

1. **Connect the machine as a site.** If the machine running Homewick is not
   already a Pangolin site, create one in the Pangolin dashboard and run its
   connector next to Homewick. `compose.yaml` has a commented-out `newt`
   service for this: put the three values the dashboard gives you into `.env`
   (`PANGOLIN_ENDPOINT`, `NEWT_ID`, `NEWT_SECRET`), uncomment the service
   (including its `networks:` lines) and the `networks:` block at the bottom, set `HOMEWICK_TRUST_PROXY=172.30.57.11`
   in `.env` (the connector's fixed address), and run
   `docker compose down && docker compose up -d`. (Pangolin is moving from
   Newt to its `pangolin-cli` connector; use whichever your dashboard offers —
   the target below is the same.) A connector running elsewhere — on the host
   outside Docker, or on another machine — is trusted by its own address
   instead: `127.0.0.1` needs nothing for the Node.js route; otherwise list
   the address Homewick's log names ([how to find it](#finding-your-proxys-address)), e.g.
   `HOMEWICK_TRUST_PROXY=192.168.1.30`. Never list a whole range just to make
   the warning go away.
2. **Create a public HTTP resource** for Homewick, e.g. `homewick.example.com`,
   with the target `homewick` port `4000` over plain `http` when the connector
   runs in the same Compose project (otherwise the machine's LAN address and
   the published port). If the connector cannot reach `homewick` by name, use
   the host's address and port instead.
3. **Set `PUBLIC_URL=https://homewick.example.com`** in `.env` and restart
   Homewick, so invite links, display links and the calendar feed use it.
4. **Choose how people get through Pangolin's gate.** In the resource's
   authentication settings:
   - *Browsers* (the installable web app, the wall display): sign in through
     Pangolin's own login page the first time; the browser then remembers it.
   - *Pangolin's access tokens and Header Auth* need an extra header on every request, which a
     browser cannot add, so use the login page instead.
5. **Let outside services reach the two things they need** (only if you use
   them). Under the resource's **Rules** tab add *Bypass Auth* rules of type
   Path:
   - `ical/*` — the read-only calendar feed that Google Calendar or another
     calendar app subscribes to. The long secret in the address is its
     protection.
   - `api/gcal/callback` — where Google returns after someone connects their
     Google Calendar. Connecting has to finish in the same browser where they
     pressed **Connect**.
   - `manifest.webmanifest` and `icons/*` — the app's name and icons, which
     Chrome reads when you choose *Install*. Neither holds anything private.
     Without them Chrome may show a plain letter for an icon and say *This app
     cannot be installed*.

   Leave everything else behind the gate.
6. Pangolin decides who can reach Homewick; each person's Homewick PIN decides who
   is who (every adult has one).
7. **Check it from Homewick (optional).** Put `HOMEWICK_DIAGNOSTICS=1` in `.env` and
   restart Homewick. Open Homewick once through the Pangolin address, then look at
   **Settings → Integrations → Server diagnostics** (admins). **Remote access**
   says whether requests are arriving through your `PUBLIC_URL`
   over `https`. That is all Homewick can see: it cannot test the tunnel itself.
   Take the line out again when you are done.

These details come from Pangolin's documentation at the time of writing and
have not been tested against a live Pangolin; menu names may differ between
versions. Two things to check on your own setup: that live updates keep
flowing (Homewick holds `/api/stream`, `/api/stream/device` and
`/api/assistant/chat` open), and that photo uploads of up to 40 MB get through.

### Other ways

Any reverse proxy or tunnel that gives you an `https://` address will work
(nginx, Traefik, a Cloudflare Tunnel, your NAS's built-in reverse proxy), as
long as it:

- passes on the `X-Forwarded-For`, `X-Forwarded-Proto` and `X-Forwarded-Host`
  headers, so Homewick knows who is connecting and that it is over HTTPS;
- is one Homewick trusts. By default that is only a proxy on the same machine,
  outside Docker. Any other proxy — in Docker, or elsewhere on your network (a
  NAS, say) — must be listed by its own address in `HOMEWICK_TRUST_PROXY` in
  `.env`, for example `HOMEWICK_TRUST_PROXY=192.168.1.20`. Homewick can
  [name the address](#finding-your-proxys-address) for you. See "Reverse
  proxies" in [SECURITY.md](SECURITY.md) for a table of common set-ups;
- does not buffer responses from `/api/stream`, `/api/stream/device` and
  `/api/assistant/chat` (these are long-lived live streams). If it does, Ember's
  replies still arrive, but all at once, and new devices can still be approved,
  but take longer to notice: a few seconds at first, and up to about a minute
  if they have been waiting for a long time;
- does not close a connection that has been quiet for less than 30 seconds;
- allows large uploads — photos can be up to 40 MB each.

Homewick already sends the app's own files compressed, so the proxy does not need to compress them. Proxies
such as Caddy and nginx see that and pass them on as they are.

### Finding your proxy's address

When one of your trusted devices comes through a proxy that Homewick does not
trust, Homewick's log names the proxy's address:

```sh
docker compose logs homewick | grep HOMEWICK_TRUST_PROXY   # Docker
journalctl -u homewick | grep HOMEWICK_TRUST_PROXY         # Node.js route
```

To see the same in the app, put `HOMEWICK_DIAGNOSTICS=1` in `.env`, restart, and
look at **Settings → Integrations → Server diagnostics** (admins), under **Remote
access** (it is listed once `PUBLIC_URL` is set). List the address only if it is your own proxy.

## Setting PUBLIC_URL

`PUBLIC_URL` is the address the family uses to reach Homewick, with no slash on
the end, for example `PUBLIC_URL=https://raspberrypi.your-tailnet.ts.net`.
Homewick uses it whenever it writes a link for you: invite links and QR codes,
wall-display pairing links and the calendar feed address. Without it, Homewick
uses whatever address the link was created from, which is usually right but
can come out as `http://` or as a local address.

Set it in `.env`, then restart:

```sh
docker compose up -d            # Docker (re-reads .env)
sudo systemctl restart homewick   # Node.js route
```

Open Homewick through that address from then on. A phone signed in at the old
`http://…:4000` address will need signing in again at the new one, because
browsers treat them as different sites — an invite from **Settings → Family**
is the quickest way. Once everyone has moved, remove the old entries in
**Settings → Trusted devices** and choose new PINs
([why](SECURITY.md#plain-http-addresses)).

## Optional integrations

Homewick works without any of these. Each needs an account with another company,
and a line in `.env` on the server:

| Setting | What it adds | Account |
| --- | --- | --- |
| `TICKETMASTER_API_KEY` | Concerts, theatre and family shows near you | Free. For your own household only, not commercial use |
| `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` | Google Calendar, two ways. Set both | Free Google Cloud project. Needs `PUBLIC_URL` with `https://` |
| `DVLA_API_KEY` | A car's details from its registration | Free. Approval can take a few days |
| `ANTHROPIC_API_KEY` (and `ANTHROPIC_MODEL`) | Ember's AI chat, with Claude | You pay Anthropic for use |

All four need Homewick Plus. [`.env.example`](../.env.example) has a line ready for each,
and [INTEGRATIONS.md](INTEGRATIONS.md) says how to get them and what is sent.

After a change, restart Homewick:

```sh
docker compose up -d              # Docker (re-reads .env; "docker compose restart" does not)
sudo systemctl restart homewick   # Node.js route
```

An empty line means the integration isn't shown in the app and nothing is asked
of that company. To switch one off, empty its line and restart.

**Keys you entered in the app before 0.9.21 still work**, and are used before the ones
in `.env`. To move them, see
[Keys you saved in the app](INTEGRATIONS.md#keys-you-saved-in-the-app-before-0921).

Other settings for whoever runs the server, such as `HOMEWICK_DIAGNOSTICS=1`, are in
[For whoever runs the server](INTEGRATIONS.md#for-whoever-runs-the-server).

## Ports

| Port | Used for | Needs opening? |
| --- | --- | --- |
| 4000 | Homewick itself (plain HTTP) | Only within your home network. Never forward it from your router. Change the host side with `HOMEWICK_PORT` in `.env` (Docker) or `PORT` (Node.js route). |
| 80 and 443 | Caddy, if you chose Option 2 | Yes — forwarded from the router to the Homewick computer |
| none | Tailscale | No ports to open or forward |

If the computer runs a firewall, allow port 4000 from the local network, for
example `sudo ufw allow from 192.168.0.0/16 to any port 4000 proto tcp`.

## Backups

Homewick backs itself up every night, checks every copy, and once a week makes
sure the newest one can really be restored. An admin can see how it is going,
press **Back up now** or **Test a restore**, and change the timing under
**Settings → Backups**. The full details are in
[BACKUP.md](BACKUP.md#homewicks-built-in-backups).

**Where they are stored**

| Install | Folder |
| --- | --- |
| Docker Compose | `/backups` in the container: the `homewick-backups` volume |
| Docker without Compose, or Node.js | `backups` inside the data folder (`/data/backups` in a container, `/var/lib/homewick/data/backups` with the Node.js route) |

Each backup is a folder named like `homewick-backup-2026-12-07-023112`, holding
`homewick.db`, `photos/`, `attachments/`, a `manifest.json` with a checksum for
every file, and a `verified.json` that is only written once the copy has
passed its checks.

Anyone who has the folder can read it. If it goes to a disk that could be lost,
see [Protecting backups with a passphrase](BACKUP.md#protecting-backups-with-a-passphrase).

**A different disk is much better.** A backup on the same disk does not
survive that disk failing, and the Backups page warns you when that is the
case. For Docker Compose, replace `homewick-backups:/backups` in
`compose.yaml` with a folder on the other disk and make it writable by
uid 1000:

```sh
sudo mkdir -p /mnt/usb/homewick-backups
sudo chown -R 1000:1000 /mnt/usb/homewick-backups
# in compose.yaml:  - /mnt/usb/homewick-backups:/backups
docker compose up -d
```

For the Node.js route, set `BACKUP_DIR` in `.env` to a folder the `homewick`
user can write to and restart. Keep it outside `/home`: the service file
stops Homewick reaching anything under `/home`.

**Settings in `.env`** (all optional; once an admin saves **Settings →
Backups**, their choices win):

| Setting | Default | What it does |
| --- | --- | --- |
| `BACKUP_DIR` | `backups` inside `DATA_DIR` (Compose: `/backups`) | Where backups are written. Cannot be changed in the app. |
| `BACKUP_ENABLED` | `1` | `0` = no nightly backups until an admin switches them on. |
| `BACKUP_TIME` | `02:30` | Household time after which the nightly backup runs. |
| `BACKUP_KEEP_NIGHTLY` | `7` | Days of nightly backups to keep (1–60). |
| `BACKUP_KEEP_WEEKLY` | `4` | Weekly backups to keep as well (up to 52). |
| `HOMEWICK_RESTORE_IN_APP` | `1` in `compose.yaml` and `homewick.service` from 0.9.14 on, otherwise off | `1` = an admin can restore from **Settings → Backups**. See [Restoring from Settings](BACKUP.md#restoring-from-settings). |

**Restoring.** Where it is switched on, an admin can do it from **Settings →
Backups**. By hand: a backup folder has the same layout as the data folder, so
restoring is: stop Homewick, run its restore command on the backup, give the
files to the user Homewick runs as, and start Homewick. The command checks the
backup before it changes anything, keeps the data it replaces and signs everyone
out. Homewick
applies any newer database updates as it starts. The exact commands for Docker and for the
Node.js route are in
[Restoring a built-in backup](BACKUP.md#restoring-a-built-in-backup).

Your `.env`, `compose.yaml` and `deploy/Caddyfile` are not in the
backups: keep your own copy of them. `.env` holds any keys you set there.

## Updating

Read [CHANGELOG.md](../CHANGELOG.md) for what changes.

**Hearing about new versions.** Only the newest version gets security fixes, so it helps to be told. Either or both:

- **By email, from GitHub.** Sign in to GitHub, open the [Homewick page](https://github.com/MrRobot-0101/Homewick),
  then **Watch → Custom → Releases → Apply**. GitHub emails you about each release. Homewick is not involved.
- **In Homewick.** Switch on **Settings → About Homewick → Tell admins about new versions**. Admins are also asked
  once, on Today. It is off until an admin says yes. Admins then see a card on Today when a new version is out, with
  the command to run. What is sent is in
  [Looking for new versions](INTEGRATIONS.md#looking-for-new-versions).

**Installed before 0.8.7?** Nothing needs renaming. In a `compose.yaml` from before 0.8.7 the service is called
`hearth` rather than `homewick`: use that name in the commands on this page. With the Node.js route, the
older guide used `/opt/hearth`, `/var/lib/hearth`, the user `hearth` and the service `hearth`: use those. The
first time 0.8.7 or later starts, it copies the database file `hearth.db` to `homewick.db`, checks the copy,
and leaves `hearth.db` as it was (see [The database file](BACKUP.md#the-database-file)).

### Docker: pull the new image

Each release publishes a ready-made image (for ordinary PCs and NAS boxes, and for 64-bit Raspberry Pis and
Apple Silicon Macs). `compose.yaml` follows **latest**, which always points at the newest approved
release, so updating is one line, from the folder that holds `compose.yaml`:

```sh
docker compose pull && docker compose up -d
```

There is no script to run and nothing to check out. Updating to 0.9.5 needs no action: its new database
migrations only add indexes, which Homewick builds itself when it starts. As the new version starts, **before it changes anything**:

1. Homewick looks at which version last ran on your household's data.
2. If it was an older version, it makes a backup in its backup folder (the `homewick-backups` volume, or wherever
   [Backups](#backups) point) and **verifies it** exactly as it verifies the nightly backups: the copy is
   re-opened, its integrity is checked, and every table and file is compared with the manifest. The backup is
   listed in **Settings → Backups** as **Before updating to 0.5** (with its folder name), and retention keeps
   the two newest of these apart from the nightly and weekly copies.
3. Only then does it update the database. If the backup cannot be made (for example, the backup disk is full),
   Homewick **does not start and does not touch the data**. `docker compose logs homewick` says why; Docker
   keeps trying again, so fixing the cause (freeing some space) is enough, or go back to the version you had
   (below). If the log says the database copy failed its integrity check, freeing space does not help: see
   [If the database fails its check](BACKUP.md#if-the-database-fails-its-check).
4. Admins see a one-time **Updated to 0.5** card on Today, linking to what's new and saying when a backup was
   made first.

While Homewick backs up, it does not answer yet: with many photos that can take a few minutes. Phones, wall
displays and calendar subscriptions carry on afterwards: sign-ins, pairings and feed addresses are all kept.
To see that it worked: **Settings → About Homewick** shows the version, and **Settings → Backups** lists the backup.

**With the council helper,** `HOMEWICK_VARIANT=-council` in `.env` keeps you on the image that includes it
(`:latest-council`).

**Staying on one release.** To stop following the newest release, name one in `.env`, for example
`HOMEWICK_TAG=0.9.23`; `docker compose pull` then only ever fetches that one. Remove the line to follow the
newest release again.

**`latest` is always the newest stable release.** It only moves when a stable release is published, and never
backwards: publishing a fix for an older version does not change what `latest` points to.

**Pre-releases (testing versions).** Before a big release, test versions named like `1.0.0-beta.1` (alpha, beta or
rc, then a number) may be published as their own images and as GitHub pre-releases. They are opt-in: `latest`,
`latest-council`, and the update steps above never install one, and the app never offers one as an update. To try
one, name it exactly in `.env` (add `HOMEWICK_VARIANT=-council` too if you use the council helper), make a backup first
(**Settings → Backups → Back up now**), then pull:

```sh
echo "HOMEWICK_TAG=1.0.0-beta.1" >> .env
docker compose pull && docker compose up -d
```

Homewick makes a verified backup before it updates the data. It then refuses to start an older version on that data,
so **to go back to stable**, restore the backup made before the update, following
[Going back to the previous version](#going-back-to-the-previous-version) below (pin the stable release you had,
for example `HOMEWICK_TAG=0.9.8`), then remove the `HOMEWICK_TAG` line to follow `latest` again. Do not run a
pre-release on data you cannot afford to lose.

### Removing old versions

Docker keeps the version you had before each update. Nothing removes it for you, so on a small SD card the old
versions add up. An ordinary update adds roughly 20 MB. One that also brings a newer Node.js or newer building
blocks adds more: up to about 460 MB, or 910 MB with the council helper. Versions up to 0.9.10 added at least 150 MB
each, or 500 MB with the council helper. If the card fills up, Homewick can no longer make its nightly backup, and it
does not start a new version without one.

Every few updates, once you have seen that the new version works (**Settings → About Homewick**), run:

```sh
docker image prune --filter label=org.opencontainers.image.title=Homewick
```

Docker asks before it removes anything. This removes only versions of Homewick that an update has replaced and
nothing uses any more. It does not touch the version you are running, your other containers, or your household's
data and backups. If you go back later, Docker downloads the older version again.

**If you name releases with `HOMEWICK_TAG`,** the command above leaves them alone. List them, then remove the
ones you no longer want by name (Docker refuses to remove the one in use):

```sh
docker image ls ghcr.io/mrrobot-0101/homewick-server
docker image rm ghcr.io/mrrobot-0101/homewick-server:0.9.7
```

**Do not use** `docker volume prune`, `docker system prune --volumes` or `docker compose down -v` to make room. Your
household's data and backups are in Docker volumes, and those commands can delete them. To see what is using the
space, run `docker system df`.

### Going back to the previous version

If something is wrong after an update, go back to the release you had (if you have a local copy or it is still available) and restore the backup Homewick made
just before it updated the data. Anything recorded in Homewick since the update is lost, so do it soon.

**1. Find the backup.** It is the newest one labelled **Before updating to 0.5** in **Settings → Backups**,
which shows its folder name (`homewick-backup-<date>-<time>`, or `hearth-backup-…` for one made before 0.8.7); the Today card names it too. If Homewick does not
start, list the backups made before an update from the server:

```sh
docker compose run --rm --no-deps homewick sh -c 'grep -ls "\"kind\": \"pre-upgrade\"" /backups/*-backup-*/manifest.json /backups/*-backup-*/protected.json'
```

**2. Restore the backup**, as in
[Restoring a built-in backup](BACKUP.md#restoring-a-built-in-backup), with the folder name from step 1. Do this
before you change the release, so the newer version's restore command does the work:

```sh
docker compose stop homewick
docker compose run --rm --no-deps --user root homewick \
  sh -c 'node --import tsx src/cli.ts restore /backups/homewick-backup-2026-12-08-101500 && chown -R node:node /data'
```

This works even when the newer version will not start: the command does not start Homewick. It checks the backup
first, and asks for the passphrase or recovery key if the backup is protected. If it says nothing was restored,
stop here: your data has not changed. (On 0.9.9 or
earlier there is no such command: see [What the restore command does](BACKUP.md#what-the-restore-command-does).)

The restore signs everyone out. Phones, computers and wall displays stay trusted as they are now: people sign
in again with their PIN, and wall displays come back by themselves. See
[Afterwards](BACKUP.md#afterwards).

**3. Pin the previous release** by adding a line to `.env` (keep `HOMEWICK_VARIANT=-council` if you have it), and
start it on the restored data:

```sh
echo "HOMEWICK_TAG=0.4" >> .env
docker compose pull homewick      # downloads the 0.4 image again if this machine no longer has it
docker compose up -d
```

**If the update stopped because the backup could not be made,** the data was never changed: step 3 is
enough.

**Going back from 0.8.7 or later to 0.8.6 or earlier.** Those releases read `hearth.db` and only the `HEARTH_`
names of settings. Restore the **Before updating to 0.8.7** backup as above, then give its database the older name
before step 3: `docker compose run --rm --no-deps --user root homewick mv /data/homewick.db /data/hearth.db`. The
restore has also moved the old `hearth.db` and `database-migration.json` aside, so when
you update again the restored `hearth.db` is copied afresh. If your `.env` uses the newer names
(`HOMEWICK_TRUST_PROXY`, `HOMEWICK_SETUP_TOKEN`, …), add the `HEARTH_` line for each with the same value
before starting the older release: both names may be set as long as they agree. A `compose.yaml` from 0.8.7
works with older images too.

**Always restore, never just pin.** From 0.5 on, Homewick refuses to start on data that a newer version has
already updated, and says so in `docker compose logs homewick`, naming the backup to restore. 0.4 and earlier
do not check this, so going back to them without restoring the backup is not safe. (`HOMEWICK_ALLOW_DOWNGRADE=1`
in `.env` starts anyway; only use it if you know the newer version changed nothing the older one relies on.)

**To follow the newest release again,** remove the `HOMEWICK_TAG` line from `.env` once a fixed release is
out, then `docker compose pull && docker compose up -d`. Homewick makes a fresh backup before it updates the
data again.

### Special cases

- **A newer `compose.yaml`:** the changelog says when a release changes it. Download it again over yours
  (keep `.env` and any services you added). Your current file is from before 0.8.7 if its service is called
  `hearth`: then follow [Switching to the 0.8.7 compose.yaml](#switching-to-the-087-composeyaml) first, or your
  household would start on new, empty volumes.

### Switching to the 0.8.7 compose.yaml

Optional: a `compose.yaml` from before 0.8.7 keeps working with every release, and updating never needs a new
one. The 0.8.7 file names its service `homewick` and its volumes `homewick-data` and `homewick-backups`; your
data is in the volumes your old file made, `<folder>_hearth-data` and `<folder>_hearth-backups`. To switch,
from the folder holding `compose.yaml`:

```sh
docker compose down                         # with the old compose.yaml, so the hearth container stops
cp compose.yaml compose.yaml.before-0.8.7     # keep the old file to go back to
curl -fsSLO https://raw.githubusercontent.com/MrRobot-0101/Homewick/main/compose.yaml
curl -fsSL -o use-existing-volumes.sh https://raw.githubusercontent.com/MrRobot-0101/Homewick/main/deploy/use-existing-volumes.sh
sh use-existing-volumes.sh                  # writes compose.override.yaml naming your existing volumes
docker compose up -d
docker compose logs homewick                # your household, not "No household data … yet"
```

The script finds your existing volumes and writes `compose.override.yaml`, which Docker Compose reads along
with `compose.yaml`. It names the volumes as `external`, so Compose uses them as they are and never creates,
empties or removes them (not even with `docker compose down -v`): nothing is copied, renamed or deleted. It
stops instead if the old container is still running, or if a new `homewick-` volume already holds a household
(it won't choose between them). If you started the new file by mistake and saw the set-up page, nothing was
lost: `docker compose down`, run the script, and start again. (A NAS app that only reads `compose.yaml`: add
the script's `volumes:` lines to `compose.yaml` itself.)

Two things to update by hand if you use them: a reverse proxy that points at `hearth:4000` (your
`deploy/Caddyfile`, or the target of a Pangolin resource) now needs `homewick:4000`, and services you added to
the old file need copying across. Your `.env` settings carry on as they are.

To go back to the old file: `docker compose down`, `mv compose.yaml.before-0.8.7 compose.yaml`, remove
`compose.override.yaml`, and `docker compose up -d`.
- **Backups somewhere else:** see [Backups](#backups). Homewick's own backup before an update goes wherever
  its backups go.

### Node.js route

```sh
cd /opt/homewick
sudo -u homewick -H git fetch --tags origin
sudo -u homewick -H git checkout --detach v0.8.5      # the release you want
sudo -u homewick -H npm ci
sudo -u homewick -H npm run build
sudo systemctl restart homewick
```

As with Docker, Homewick makes and verifies a backup (in `BACKUP_DIR`) before it updates its database, and
does not start if it cannot; `journalctl -u homewick` says why. To go back, stop Homewick and restore that backup
as in [Restoring a built-in backup](BACKUP.md#restoring-a-built-in-backup) but do not start it yet, then check out
the previous release, `npm ci && npm run build`, and start it.

If you use the optional council helper for bin days, see
[When a council changes its website](INTEGRATIONS.md#when-a-council-changes-its-website) to fetch the newest
copy of it.

Homewick upgrades its own database when it starts; there is nothing to run by hand. Phones and wall displays
pick up the new version of the app by themselves, usually within the hour or the next time they are opened.

### Moving from Node.js 22 to 24

**With Docker there is nothing to do.** Node.js is inside the image, and the image moves to Node.js 24 with an
ordinary update. Your data stays as it is.

**Without Docker you update Node.js yourself.** Homewick works on both versions, so choose a quiet moment. The
dates are when the Node.js project stops fixing security problems:

| Node.js | Security fixes until |
| --- | --- |
| 22 | 30 April 2027 |
| 24 | 30 April 2028 |

Please move before 30 April 2027. First [update Homewick](#nodejs-route) and check that it starts. Then check that
this release has a database component ready for Node.js 24:

```sh
grep '"version"' /opt/homewick/node_modules/better-sqlite3/package.json
```

The number must start with 12 or higher, which Homewick 0.9.14 and newer have. **If it starts with 11, stop here and
stay on Node.js 22,** even if you have the newest release. Homewick 0.9.10 and older are not ready for Node.js 24, and
Homewick might not start again. Try again after the next release.

If it is 12 or higher, make a backup (**Settings → Backups → Back up now**) and run:

```sh
sudo systemctl stop homewick
curl -fsSL https://deb.nodesource.com/setup_24.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version    # should print v24
cd /opt/homewick
sudo -u homewick -H npm ci
sudo systemctl start homewick
```

Do not skip `npm ci`. It fetches the database component made for the new Node.js. Without it Homewick does not
start, and `journalctl -u homewick` mentions `NODE_MODULE_VERSION`. Running `npm ci` and starting Homewick again
puts that right. Your data is not touched.

To go back to Node.js 22, follow the same steps with `setup_22.x`, and run `sudo apt-get remove -y nodejs` just
before the `apt-get install` line. If you later go back to an older Homewick release, go back to Node.js 22 first.

**One thing that is stricter in Node.js 24,** with or without Docker: it refuses an `https://` address whose
certificate uses an old, short key (RSA below 2048 bits). A certificate from Tailscale, Caddy or Let's Encrypt is
fine. If Home Assistant, a home device or a calendar with its own old certificate stops connecting, give it a new
certificate with a 2048-bit key. Adding the old one with `NODE_EXTRA_CA_CERTS` does not help.

## Checking it is healthy

```sh
curl http://localhost:4000/api/health
```

should answer `{"ok":true,"name":"hearth"}`. With Docker, `docker compose ps`
shows `healthy` once Homewick has been up for a minute, and
`docker compose logs -f homewick` shows its log. Inside the app,
**Settings → About Homewick** shows "Server connected". Admins can also look at
**Settings → Integrations**, which says when something you use isn't working,
and **Settings → Backups**, which shows the last
checked backup and the last restore test. For how each outside service is doing,
switch on [server diagnostics](INTEGRATIONS.md#server-diagnostics).

## Troubleshooting

**"Welcome to Homewick" never appears / the page will not load.** Check that
Homewick is running (previous section), that you are using `http://` rather
than `https://` on port 4000, and that the device is on the same network.

**Docker: the container keeps restarting with a permissions error.** The data
folder is not writable by Homewick, which runs as user 1000 inside the
container. Run `sudo chown -R 1000:1000 data` on the folder you mapped.

**Docker: "Operation not permitted" or "Permission denied" from a command run with
`--user root`.** Look for `cap_drop: [ALL]` in your `compose.yaml`. The backup and restore
commands also need this line under it (the newest `compose.yaml` has it):

```yaml
    cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, FSETID]
```

Or put a `#` in front of `cap_drop`. Then run the command again.

**Docker: "exec …: operation not permitted" and Homewick never starts.** Your
`compose.yaml` has `no-new-privileges` switched on, and your Docker is Ubuntu's "snap"
version, which cannot start Homewick that way. Put a `#` in front of the
`security_opt` line, then run `docker compose up -d`.

**Docker: "can't set distinct values on 'pids_limit' and 'deploy.resources.limits.pids'".**
You switched on `pids_limit` in `compose.yaml`, and you also have limits under `deploy`, there or
in `compose.override.yaml`. Put a `#` in front of `pids_limit`, and add `pids: 512` beside your
other limits if you want one.

**Docker: "env file .env not found".** Run `cp .env.example .env`.

**"Port 4000 is already in use".** Something else has it. Set `HOMEWICK_PORT`
(Docker) or `PORT` (Node.js route) in `.env` to another number, such as 4080.

**Raspberry Pi: the build fails or the image will not start.** Check you are
on the 64-bit OS: `uname -m` should print `aarch64`. If it prints `armv7l`,
re-install Raspberry Pi OS (64-bit).

**The phone will not offer to install the app, or notifications are greyed
out.** The phone is on an `http://` address. See
[HTTPS](#https-needed-for-phones).

**Chrome says "This app cannot be installed" and shows a plain letter as the
icon.** Something in front of Homewick (a login gate such as Pangolin) answered
Chrome's request for the app's name and icons with its own login page. Let
`manifest.webmanifest` and `icons/*` through without the login (see
[Pangolin](#option-3-pangolin-your-own-tunnel-and-login-gate), step 5), then
reload the page and try again.

**Invite links or the calendar link show the wrong address.** Set
[`PUBLIC_URL`](#setting-public_url).

**A phone, tablet or computer says "This device needs approval".** Every new
device must be approved by a family admin before it can be used, so that knowing
your Homewick address is not enough to get in. On the new device choose **Show
a code for a family admin**; an admin types the code in **Settings → Trusted
devices** and confirms with their PIN. (Or choose **Ask with my name and PIN**:
the admins get a notification to approve it.) See
[SECURITY.md](SECURITY.md#trusted-devices).

**Someone has forgotten their PIN.** A family admin opens **Settings →
Family**, taps the pencil next to them and chooses **Send a PIN reset link**.
The link works once, for 24 hours; it lets them choose a new PIN and signs out
their other devices.

**The only admin has forgotten their PIN (or is locked out).** Make a reset
link from the server itself, using the person's name as it appears in Homewick:

```sh
# Docker
docker compose exec homewick node --import tsx src/cli.ts reset-pin "Kate"

# Node.js route
cd /opt/homewick/server
sudo -u homewick -H env DATA_DIR=/var/lib/homewick/data node --import tsx src/cli.ts reset-pin "Kate"
```

It prints a one-time link (24 hours; 30 minutes for an admin). Open it on the
admin's phone or computer and choose a new PIN. For an admin it is a **recovery
link**: the device it is opened on becomes a trusted device straight away, so
use it when no admin can use any trusted device any more, or after restoring a
backup at a new address. Keep it private: whoever opens it gets in as
that admin. Without `PUBLIC_URL` set, the link starts
`http://<your Homewick address>`: put in the address you normally use. Run it
with `members` instead of `reset-pin "…"` to list everyone's names. Homewick can
keep running meanwhile.

The command only needs the database, so it also works if Homewick itself will
not start. Docker runs it inside the running container; if the container is
stopped, use `docker compose run --rm homewick node --import tsx src/cli.ts
reset-pin "Kate"` instead.

**"Too many wrong PINs".** After five wrong PINs for one person, signing in as
them pauses for a minute, then longer each time it happens again (up to an
hour); many wrong PINs from one device pause that device. Wait, or use a reset
link. Admins can see failed attempts in **Settings → Activity**.

**After updating, a grown-up is asked to "Please update your PIN".** Grown-ups'
PINs must now be at least 6 digits and not easy to guess. They type their
current PIN; if it is too short or too easy they choose a new one. Updating
signs nobody out, but choosing a new PIN signs that person out on their other
devices. Nothing else changes. Browsers that were signed in before the update
become trusted devices automatically.

**After updating, a grown-up is asked to "Set your PIN".** Homewick now needs a
PIN for every adult. They stay signed in, but must choose one before they can
change anything. Anyone who is signed out and has no PIN is greyed out on the
sign-in screen: an admin sends them a sign-in link from **Settings → Family**.

**The Backups page says a backup failed, or warns about the disk.** The
message on the page says what went wrong; the admins also get a
notification. The usual causes are a full disk or a backup folder Homewick
cannot write to: with Docker the folder must belong to uid 1000
(`sudo chown -R 1000:1000 <folder>`), with the Node.js route to the `homewick`
user. A backup that fails its checks is deleted, so it is never mistaken for
a good one.

**Starting again from scratch.** Stop Homewick and remove its data: for Docker,
`docker compose down -v` (this deletes the `homewick-data` volume — your
calendar and photos — for good); for the Node.js route, stop the service and
delete the data folder.
