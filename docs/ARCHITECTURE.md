# Homewick — architecture & build contract

Homewick is a self-hosted family hub for one household: shared calendar, lists,
chores, photo albums, bin days, weather, things-to-do suggestions, an AI helper
called **Ember**, and a portrait wall display. One Node server holds the data;
every phone, browser and the wall display are clients of it.

```
packages/shared   TypeScript types for every JSON shape (THE API contract)
server            Fastify 5 + better-sqlite3, run with tsx. Feature modules in src/modules/*
web               React 18 + Vite + TanStack Query PWA. Features in src/features/*
docs              This file + setup guides
```

## Ground rules

- `packages/shared/src/index.ts` is the contract. The server returns exactly
  those shapes and the web app consumes exactly those shapes. Read it before
  writing anything.
- No secrets, no telemetry, and no calls to third-party hosts other than the
  ones a feature documents. Make `fetch` injectable or mocked in tests, and
  never let a failed fetch crash a request.
- A self-hosted server contacts Homewick's own website for one thing only, and
  only after an admin has said yes: reading the public version file to see
  whether a newer version is out (`server/src/core/update-check.ts`). At most
  once a day, with nothing about the household or its version in the request.
  Never on Homewick Cloud or in the demo. Do not add anything to that request,
  and do not switch it on for people.
- UK-first defaults (Europe/London, °C, bank holidays from gov.uk) but nothing
  hard-coded that settings already expose.

## Server

### Module shape

`server/src/modules/<name>/index.ts` default-exports a `HomewickModule`
(`core/types.ts`): `{ name, migrations, register(app) }`. Split into more files
inside your module folder as you like.

```ts
import { z } from 'zod';
import type { HomewickModule } from '../../core/types.js';
import { newId, nowIso, notFound, parse } from '../../core/util.js';

const mod: HomewickModule = {
  name: 'lists',
  migrations: [{ id: 'lists-001-init', sql: `CREATE TABLE lists (...);` }],
  register(app) {
    app.get('/api/lists', async () => { ... });               // signed-in members + displays (GET)
    app.post('/api/lists', { config: { adult: true } }, ...);  // admin/adult only
    app.services.lists = { all: () => ... };                   // cross-module service
  },
};
export default mod;
```

What `app` gives you (see `core/types.ts`):

- `app.db` — better-sqlite3 handle (synchronous). Tables are yours; prefix them
  sensibly. Migration ids are globally unique and append-only. Store arrays as
  JSON text. FK to `members(id)` is fine (`ON DELETE SET NULL`/`CASCADE`).
  Migrations run when the server starts. Before they do, `core/upgrade.ts` compares
  the version recorded in the database (`backup_settings`, key `app-version`) with
  the server's own: an older one gets a verified `pre-upgrade` backup first (no
  backup, no migration), a newer one is refused.
- `req.auth` — `{ sessionId, role, memberId }`; always set on non-public routes.
  `role` is `admin | adult | child | display`; `memberId` is null for displays.
- Route `config`: `{ public: true }` (no session), `{ admin: true }`,
  `{ adult: true }`, `{ displayWritable: true }` (lets a touch wall display call
  a non-GET route). Display sessions are otherwise read-only automatically.
- `app.settings.get()` → full `HouseholdSettings` (timezone, lat/long, units,
  integrations incl. keys). `app.listMembers()`, `app.getMember(id)`.
- `app.bus.publish(topic)` — call after EVERY mutation with the `Topic` whose
  data changed; all clients then refetch queries keyed by that topic.
- `app.scheduler.every(name, ms, fn, { runAtStart })` — background jobs
  (automatically disabled in tests).
- `app.services` — typed cross-module calls (`Services` in `core/types.ts`).
  Assign yours in `register()`. Read others lazily inside handlers/jobs and
  tolerate `undefined` (e.g. `app.services.weather?.forecast()`).
- Errors: `throw notFound('No such list')`, `badRequest(msg)`, `forbidden()`,
  `httpError(status, code, msg)`. Validate bodies with zod via `parse(schema, req.body)`;
  Zod failures become a 400 `ApiError` automatically.
- Time: all "what day is it" logic uses the household timezone:
  `localDate(tz)`, `localTime(tz)`, `zonedToUtc(tz, date, 'HH:mm')`, `addDays`,
  `weekday` from `core/util.ts`. Never use the server's local time.
- Recurrence uses the `rrule` package. Recurring things must keep their
  wall-clock time across DST changes (a 09:00 weekly event stays 09:00).

### Tests

Each module ships `server/src/modules/<name>/<name>.test.ts` (vitest) using
`createTestApp()` from `src/test/helpers.ts` (in-memory DB, admin signed in,
`t.api(method, url, body)`, `t.addMember()`, `t.close()`). Grown-ups must have a
PIN, so the helpers give the admin and every adult `TEST_PIN` (exported from
`helpers.ts`) and sign in with it; children have none. To act on a wall display
with step-up, `t.stepUp(displayCookie, memberId)` returns the header object. Run only your own:
`cd server && npx vitest run src/modules/<name>`. Typecheck:
`cd server && npx tsc -p tsconfig.json 2>&1 | grep modules/<name>`.
Mock `globalThis.fetch` with `vi.stubGlobal` for external APIs.

### Core routes (already built)

`GET /api/auth/status` · `POST /api/auth/setup|login|logout|join` ·
`POST /api/auth/invites` · `GET /api/auth/invites/:code` · `POST /api/auth/step-up` ·
`GET /api/auth/devices`, `DELETE /api/auth/devices/:id`, `POST /api/auth/devices/sign-out-others` ·
`POST /api/members/:id/reset-pin` (admin) · `GET /api/auth/display` (display) ·
`GET|POST /api/auth/display-links`, `PATCH|DELETE /api/auth/display-links/:id`,
`GET /api/auth/display-login?key=` (old links: now only asks for approval) · `GET|POST /api/members`,
`PATCH|DELETE /api/members/:id` · `GET|PATCH /api/settings` · `GET /api/stream` (SSE) ·
`GET /api/health` · `GET /api/auth/who` (whose session this browser has; does not keep it alive).

Trusted devices and parent PINs (see [SECURITY.md](SECURITY.md)): `POST|DELETE /api/auth/device/request` (public:
a device asks with `{ via: 'code', kind }` or `{ via: 'sign-in', name, pin }`) · `GET /api/stream/device` (public, SSE: while
that request waits, `{ status }` at once, every 25 seconds, and last when it is answered; needs the request's cookie; the device then
collects its credential with `GET /api/auth/status`) · `POST /api/auth/pin-upgrade`
`{ currentPin, newPin? }` · admin, each needing `parentPin` in the body: `POST /api/security/devices/:id/approve|reject|revoke`,
`POST /api/security/devices/pair` `{ code, kind, name?, displayLinkId?, place? }`, `POST /api/security/devices/revoke-others`;
admin without PIN: `GET /api/security/devices` → `TrustedDevicesView`, `PATCH /api/security/devices/:id` `{ name }`.
`parentPin` is also required by `PUT /api/admin/backups/settings` when it turns `enabled` off or keeps fewer copies,
`PUT /api/platform/retention` and `PUT /api/admin/ember/config` when they keep things for less time, `DELETE /api/auth/devices/:id`
when `forget` names a device that is neither the one asking nor one only the caller has used, `PATCH /api/auth/display-links/:id`
when it lets the display read more, `DELETE /api/smarthome/connection?forget=1`, `POST /api/members`, `POST /api/auth/invites`, `POST /api/members/:id/reset-pin`,
`DELETE /api/auth/display-links/:id`, `DELETE /api/members/:id`, `POST /api/calendar/export/rotate`, `DELETE /api/calendar/export`,
`POST /api/discover/feeds/household/rotate`, `DELETE /api/discover/feeds/household`, `POST`/`DELETE /api/discover/feeds/personal`, `DELETE /api/discover/feeds/personal/:memberId`, `PATCH /api/members/:id` when it changes a role or someone else's PIN, and
`PATCH /api/settings` when it changes `security`. A session only works from the trusted device it started on
(`homewick_device` cookie); in tests use `t.deviceCookie`, `t.newDevice()` and `t.pairDisplay(name)`.

### Platform routes (core)

Shared by every area. The services behind them (`app.services.activity`,
`.trash`, `.search`, `.health`; contract in `PlatformServices`, `core/types.ts`)
are created before modules register, so a module can register handlers and
providers in `register()`; call them with `?.`. Types are from `@homewick/shared`
(`household.ts`, `admin.ts`, `attachments.ts`).

| Route | Who | Body → result |
| --- | --- | --- |
| `GET /api/activity?limit=&before=&module=&memberId=` | signed-in members (not displays: 403) | → `ActivityPage { entries, nextCursor }`, newest first. `limit` 1–100 (default 30); pass `nextCursor` as `before` for the next page. Every entry is filtered by its `Visibility` for the viewer; entries from switched-off areas are left out. `core/platform/activity.ts` |
| `GET /api/trash` | signed-in members (not displays) | → `DeletedItem[]` the viewer may see |
| `POST /api/trash/:id/restore` | whoever may see it; children only where `childrenMayRestore` | → `DeletedItem`. The area's `restore` handler re-inserts the snapshot in one transaction; a clash with an existing id answers `409` and the item stays. `core/platform/trash.ts` |
| `DELETE /api/trash/:id` | adult | Removes it for good and runs the area's `purge` (files go then). |
| `GET /api/search?q=` | signed-in members (not displays) | → `SearchResults { q, hits }`. Fans out to every enabled area's provider, applies each hit's `Visibility`, ranks exact title, then starts-with, then contains (newest first within a tier); at most 25 per area, 80 in all; `q` up to 100 characters. `core/platform/search.ts` |
| `GET /api/platform/retention` · `PUT` | adult · admin | `PlatformRetention { activityDays, trashDays }` (defaults 365 and 30; limits 30–3650 and 1–365). |
| `GET /api/admin/integrations` | admin, with server diagnostics on (`404` otherwise) | → `IntegrationHealth[]`: the services in use here (`IN_USE` in `core/health.ts`) with what each last reported, or `unknown` when set up but not heard from. Anything not in use is left out. |
| `GET /api/admin/backups` | admin | → `BackupOverview`. `core/backup.ts` |
| `PUT /api/admin/backups/settings` | admin | `BackupSettingsInput` → `BackupOverview`. Turning `enabled` off, or keeping fewer copies, needs `parentPin` (`403 parent_pin_required` without it) and tells the other admins. |
| `POST /api/admin/backups/run` · `POST /api/admin/backups/restore-test` | admin | Start a backup or a restoration test and answer straight away with `BackupOverview`; `409 busy` while one is running. |
| `POST /api/admin/backups/restore` | admin, with their PIN | `BackupRestoreInput` → `{ restore: BackupRestore }` (a protected backup needs `passphrase`, which may be its recovery key: `400 passphrase_required`, `403 wrong_passphrase`), then Homewick stops with exit code 75 and restores as it next starts. Only registered where restoring from Settings is switched on (`HOMEWICK_RESTORE_IN_APP=1`; on Homewick Cloud, the host's own setting). At most three a day. `core/restore.ts` |
| `GET /api/admin/export/summary` | admin | → `ExportSummary` (tables, photo and document counts and sizes). `core/export.ts` |
| `GET /api/admin/export?photos=none\|display\|original&documents=0\|1&keepLocation=0\|1` | admin | Streams `homewick-export-YYYY-MM-DD.tar.gz`: `README.txt`, `household.json`, `csv/<table>.csv`, optional `photos/` and `documents/`. Never credentials. |
| `GET /api/onboarding` · `PUT` | admin | `OnboardingUpdate` → `OnboardingState`: the "Finish setting up" guide, and `checklist`, the short list on Today for a new household (null once it is settled or hidden, and for households set up before it existed). Items are worked out from the household's data on each request; only what was skipped, and which admins opened the installed app on a phone, is stored. `core/onboarding.ts` |
| `GET /api/storage` · `PUT /api/storage/quota` | admin | → `StorageUsage` (by area and person) · `StorageQuotaInput`. `modules/attachments/quota.ts` |
| `GET /api/auth/devices` | signed-in | → `DeviceSession[]` (admins: everyone's; others: their own) |
| `DELETE /api/auth/devices/:id` · `POST /api/auth/devices/sign-out-others` | members (admins: any session; not displays) | Sign out one session, or all of your own but this one. `{ forget: true }` also stops trusting the device (`POST /api/auth/logout` takes it too). Sign-out-others answers `stillTrusted` with the names of those that stay trusted. |
| `PATCH /api/auth/display-links/:id` | admin | `{ name?, config?: DisplayDeviceConfig, parentPin? }` → `DisplayLink` (per-display layout, panels, areas, ticks, step-up: see below). `parentPin` is needed only when the display could then read more areas (by `areas`, `place` or its panels), or when `place` replaces areas chosen by hand. |
| `GET /api/display/layouts` | members (not displays: 403) | → `DisplayLayout[]`, the saved wall layouts. `core/layouts.ts` |
| `POST /api/display/layouts` · `PATCH /:id` · `DELETE /:id` | admin | `DisplayLayoutInput` → `DisplayLayout`. Deleting one sends the displays that used it back to the household default and drops its times of day and kinds of day. |

Realtime topics: activity publishes `activity`, Recently deleted `trash`;
backups, onboarding and retention publish `settings`.

How an area uses them:

- **Activity**: `app.services.activity?.record({ module, action, recordType,
  recordId, summary, changes?, url?, actor: req, ...visibility })` after a
  meaningful change. It never throws. Field names that look secret (`pin`,
  `token`, `key`, `password`, `secret`…) and values that look like
  credentials are refused centrally, but keep sensitive things out anyway.
- **Recently deleted**: register `app.services.trash?.handler(recordType,
  { module, restore(snapshot, by), purge?(snapshot) })` once, then call
  `trash.put({ recordType, recordId, title, snapshot, actor, ...visibility })`
  right after deleting. Restore must put back exactly one copy (same ids).
  Files attached to a trashed record stay until `purge`, which calls
  `attachments.removeFor`.
- **Search**: `app.services.search?.provider(module, (q, viewer) => SearchHit[])`.
  Apply your own rules in the provider and set each hit's `Visibility` too;
  core checks it again, and treats `money`, `house`, `vehicles` and `renewals`
  hits as adults-only whatever they say. `url` must start with `/`.
- **Health**: `app.services.health?.report(name, { status, ok, message,
  verified, detail })` on every success and failure of an outside service.
  `verified: false` unless it has really been run against the live service.
  Messages and details are scrubbed of anything that looks like a credential
  before they are stored. Core lists a name only while it is in use: a module that
  reports a name of its own says when with `health.applies(name, () => boolean)`.
- **Diagnostics**: routes for whoever runs the server, not the household, use
  `diagnosticsRoute(app)` (`core/diagnostics.ts`): admin only, and `404` unless
  `HOMEWICK_DIAGNOSTICS=1`. Never on Homewick Cloud or the demo.
- **What can be offered**: `hostReaches(config, what)` (`core/reach.ts`) says whether this
  Homewick offers a new outside connection. Always true when self-hosted.
- Jobs: `platform-tidy` (daily: prunes activity, purges expired trash) and
  `backup-nightly` (every 10 minutes: backs up when due, then the weekly
  restoration test).

### Storage

Everything lives under `DATA_DIR` (default `data/` next to the code; `/data` in
Docker). These paths are stable: backups, restores and the export rely on them.

| Path | What |
| --- | --- |
| `homewick.db` (+ `-wal`, `-shm`) | The SQLite database: every record, settings and keys. Migrations are recorded in `_migrations`. |
| `hearth.db`, `database-migration.json` | Installs from before 0.8.7 only: the original database, left unchanged when it was copied to `homewick.db` (`core/datafile.ts`), and the record of that copy. |
| `photos/<albumId>/<photoId>.original.<ext>` | The photo as uploaded. Location is removed on the way out unless its private album keeps it and the person asking added the photo. |
| `photos/<albumId>/<photoId>.display.webp`, `.thumb.webp` | Renditions (about 1920 px and 400 px). |
| `attachments/<id>.file` | An attached document, byte for byte (no extension; the type is in the database). |
| `attachments/<id>.thumb.jpg` | Preview, pictures only. |
| `.backup-work-*/` | A readable copy of the database while a protected backup is made or checked. Removed straight after, and at start. |
| `attachments/.tmp/` | Uploads in progress; cleared at start. Files with no row (and not waiting in Recently deleted) older than a day are removed by the `attachments-orphans` job. |
| `backups/homewick-backup-YYYY-MM-DD-HHMMSS/` | Nightly backups, unless `BACKUP_DIR` puts them elsewhere (Docker Compose: `/backups`). Each holds `homewick.db`, `photos/`, `attachments/`, `manifest.json` (version, migrations, row counts, size and SHA-256 of every file), `verified.json` (only once checked) and `README.txt`. Unchanged photos are hard-linked to the previous backup. Backups from before 0.8.7 are `hearth-backup-…` folders holding `hearth.db`, and are listed, verified and restored the same way. With a backup passphrase set, every file is encrypted as `<name>.enc` and `protected.json` says what can be known without the key (`core/backup-protection.ts` has the format). |
| `restore/` | Restores from Settings → Backups: `history.json`, `pending.json` (asked for, waiting for the restart), `applying.json` (under way, with what was there before), `opened-<id>/` (a protected backup, decrypted for the restore that is waiting, then removed) and `rollback-<id>/`, the data a restore replaced, kept for 7 days. `core/restore.ts` |
| `before-restore-<date>-<time>/`, `.restore-swap.json` | Restores by hand: the data one replaced, and the note of one under way. `core/restore-files.ts` |

A restore under way is undone at the next start, before anything else looks at the
data folder and whatever the settings (`core/restore-undo.ts`).

Backup configuration: `BACKUP_DIR` (default `${DATA_DIR}/backups`),
`BACKUP_ENABLED` (default `1`), `BACKUP_TIME` (default `02:30` household
time), `BACKUP_KEEP_NIGHTLY` (7), `BACKUP_KEEP_WEEKLY` (4). All but the folder
can be changed by an admin; those choices are kept in `backup_settings` and
win over the environment. `HOMEWICK_RESTORE_IN_APP=1` lets an admin restore from
Settings → Backups. The key to protected backups is kept in `backup_settings` too
(never the passphrase or recovery key), so that backups run unattended. Homewick
Cloud ignores it.

### Feature routes (the contract — types named are from `@homewick/shared`)

**calendar** (`modules/calendar`, topics `events`, `categories`, `feeds`)
- `GET /api/categories` → `Category[]` · `POST` (adult) · `PATCH /api/categories/:id` (adult) · `DELETE /api/categories/:id` (adult; events fall back to no category). Seeds sensible defaults (Family, School, Work, Health, Sports & clubs, Social, Travel, Birthdays…).
- `GET /api/events?from=&to=[&memberId=][&categoryId=]` → `EventOccurrence[]` — every occurrence overlapping the range (bounds are IsoDate or IsoDateTime), recurring series expanded, sorted by `occurrenceStart`. Includes read-only virtual birthday events for members with a birthday.
- `GET /api/events/:id` → `CalendarEvent` · `POST /api/events` (`EventInput`) → `CalendarEvent`
- `PATCH /api/events/:id[?scope=all|one|following&occurrenceStart=]` (`Partial<EventInput>`) → `CalendarEvent` (for `one`/`following` the series is split and the new event returned)
- `DELETE /api/events/:id[?scope=all|one|following&occurrenceStart=]` → `{ ok: true }`
- `GET /api/calendar/feeds` → `CalendarFeed[]` · `POST` (adult, `CalendarFeedInput`) · `PATCH /:id` · `DELETE /:id` · `POST /api/calendar/feeds/:id/sync` → `CalendarFeed`. Feeds re-sync hourly (once a day for one with more repeating events than can be worked through).
- `POST /api/calendar/import` (multipart field `file`, an .ics) → `{ imported: number }`
- `GET /api/calendar/export` (admin) → `CalendarExportInfo` (addresses null while switched off, and until the first one is made) · `POST /api/calendar/export/rotate` (admin, `parentPin`) → `CalendarExportInfo` · `DELETE /api/calendar/export` (admin, `parentPin`: switch off)
- Discover feeds (admin only, every plan for the security controls): `GET /api/discover/feeds/links` → `DiscoverFeedLinksView` (never makes a link) · `GET /api/discover/feeds` (Plus) → `DiscoverFeedsInfo`
- `GET /ical/:token.ics` (public; secret token) → `text/calendar` of all local events — this is how Google Calendar on Android subscribes.
- Service: `events.occurrences(from, to)`.
- For other server modules: `calendarHooks(app)` (`modules/calendar/hooks.ts`) gives the calendar's `store` and `onLocalChange(listener)`, which reports every event a person saved or deleted through the routes above (`LocalEventChange[]`, after the transaction commits). Writes made straight through `store` are not reported — that is how a sync module stores what it pulled without being told about its own writes.

**gcal** (`modules/gcal`, topics `feeds` for connection/link state, `events` when a pull changes events) — two-way Google Calendar sync, one Google account per adult. The Google client comes from `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, or a pair saved by an earlier version, never one from each (`modules/gcal/client.ts`). Tokens live only in SQLite (`gcal_accounts`) and are never returned or logged.
- `GET /api/gcal/status` → `GoogleSyncStatus` (the caller's own connection; `redirectUri`, for adults and only when Google Calendar is offered, is the address registered with Google)
- `POST /api/gcal/connect` (adult, `GoogleConnectInput`) → `{ url }` — Google's consent page; carries a single-use `state` bound to the caller's session, valid 10 minutes. `409 not_configured` where Google Calendar is not offered.
- `GET /api/gcal/callback?state=&code=` (public; needs a live `state` and the cookie `POST /api/gcal/connect` set in the same browser, with that session still signed in) → `302 /settings/calendars?google=connected` or `?google=error&reason=expired|denied|permission|no_refresh|not_configured|unreachable|exchange|google`
- `DELETE /api/gcal/connection[?keepEvents=1|0]` (adult; default 1 = keep events as ordinary local events) → `{ ok: true, removedEvents }`
- `GET /api/gcal/calendars` (adult) → `GoogleCalendarInfo[]` · `PUT /api/gcal/links` (adult, `GoogleLinksInput` — the complete set of linked calendars; ones left out are unlinked) → `GoogleSyncStatus` · `POST /api/gcal/sync` (adult) → `GoogleSyncStatus`
- Job `gcal-sync` pulls every linked calendar every 5 minutes (once a day for one with too much repeating); local changes are pushed from a queue straight after the edit's response. Two-way events are ordinary `source: 'local'` events plus a row in `gcal_event_links`; events from an import-only link are `source: 'feed'` with `feedId: null` (read-only). Conflict rule: last writer wins (Google `updated` vs Homewick `updatedAt`). See the header of `modules/gcal/sync.ts`.

**lists** (`modules/lists`, topic `lists`)
- `GET /api/lists[?includeArchived=1]` → `List[]` · `POST /api/lists` (`ListInput`) → `List` · `GET /api/lists/:id` → `ListWithItems` · `PATCH /api/lists/:id` → `List` · `DELETE /api/lists/:id`
- `POST /api/lists/:id/items` (`ListItemInput`) → `ListItem` · `PATCH /api/lists/:id/items/:itemId` (`Partial<ListItemInput>`) → `ListItem` · `DELETE /api/lists/:id/items/:itemId` — all three `displayWritable`.
- `POST /api/lists/:id/clear-done` → `{ removed: number }` · `POST /api/lists/:id/reorder` `{ itemIds: ID[] }` → `ListWithItems`
- `GET /api/lists/:id/suggestions?q=` → `string[]` (previously-used item texts for autocomplete, most frequent first)
- Seeds a "Shopping" (shopping) and "To-do" (todo) list. Shopping items auto-assign a `section` (aisle) from a built-in keyword map when none given.
- Service: `lists.all()`. Calls `services.notify` (kind `list`) when someone else adds items.

**chores** (`modules/chores`, topic `chores`)
- `GET /api/chores` → `Chore[]` · `POST` (adult, `ChoreInput`) · `PATCH /api/chores/:id` (adult) · `DELETE /api/chores/:id` (adult)
- `GET /api/chores/schedule?from=&to=` → `ChoreOccurrence[]` (IsoDate bounds, sorted by date)
- `POST /api/chores/:id/complete` `{ date, memberId? }` (displayWritable) → `ChoreOccurrence` · `DELETE /api/chores/:id/complete?date=` → `ChoreOccurrence`
- `GET /api/chores/leaderboard?from=&to=` → `LeaderboardEntry[]` (every member, sorted by points desc)
- Service: `chores.schedule(from, to)`.

**photos** (`modules/photos`, topic `albums`)
- `GET /api/albums` → `Album[]` (newest date first) · `POST` (`AlbumInput`) · `GET /api/albums/:id` → `AlbumWithPhotos` · `PATCH /api/albums/:id` · `DELETE /api/albums/:id`
- `POST /api/albums/:id/photos` (multipart, one or more files in field `photos`) → `Photo[]`. Uses sharp to auto-rotate and write thumb (~400px) + display (~1920px) JPEG/WebP renditions under `config.dataDir/photos`; reads EXIF date with exifr.
- `PATCH /api/photos/:id` `{ caption?, favorite?, albumId? }` → `Photo` · `DELETE /api/photos/:id`
- `GET /api/photos/slideshow?limit=` → `Photo[]` (favourites first, then a mix leaning towards recent ones; the same choice and order for six hours, each display its own) · `GET /api/photos/memories` → `Photo[]` (taken on this day/week in earlier years)
- `GET /media/photos/:id/:variant` (`thumb|medium|display|original`, cookie-authenticated, long cache headers; `medium` is made from `display` when asked for and never stored)

**home** (`modules/home`, topics `weather`, `bins`, `holidays`)
- `GET /api/weather` → `WeatherForecast` (MET Norway Locationforecast `api.met.no/weatherapi/locationforecast/2.0/complete` by default, or Open-Meteo's commercial API `customer-api.open-meteo.com` when licensed; cached ~30 min and never refetched before the provider's `Expires` (waited for at most six hours), `If-Modified-Since` on repeats, stale cache served on failure, `available:false` when no location or no licensed provider; `attribution` names the provider)
- `GET /api/geocode?q=` (public — the setup screen uses it) → `GeocodeResult[]` (Open-Meteo place search `geocoding-api.open-meteo.com` where non-commercial use is allowed, `customer-geocoding-api.open-meteo.com` with the subscription on commercial servers; GB postcodes via `api.postcodes.io`, which also answers town names (`/places`, OS Open Names) where Open-Meteo is not allowed, or as a fallback for a Great Britain household when Open-Meteo finds nothing; BT postcodes are not looked up unless `postcodes-io-ni` is licensed)
- `GET /api/geocode/lookup?q=` (same access) → `GeocodeOutcome`: the same search with a status (`ok`, `no-match`, `invalid`, `disabled`, `offline`, `timeout`, `throttled`, `unavailable`); only `ok` and `no-match` are cached, and the first-run page (nobody signed in) has its own small cache
- `GET /api/admin/providers` → `ProvidersOverview` · `PATCH /api/admin/providers/:id` `{ enabled }` (admin, with server diagnostics on, `404` otherwise; 409 when the licence or deployment does not allow it). The provider registry is `core/providers`: every outbound data request asks `app.providers.permits(id)` first.
- `GET /api/bins` → `Bin[]` · `POST` (adult, `BinInput`) · `PATCH /api/bins/:id` · `DELETE /api/bins/:id`
- `GET /api/bins/upcoming?days=` → `BinCollection[]` · `GET /api/bins/overrides` → `BinOverride[]` · `POST /api/bins/overrides` `{ binId, originalDate, newDate }` · `DELETE /api/bins/overrides/:id`
- `POST /api/bins/out` `{ date }` · `DELETE /api/bins/out?date=` (anyone, and a display with `allowTicks`): the bins are out for today's or tomorrow's collection. Kept in `home_bins_out`, one row per date; `BinCollection.putOut` says who and when.
- `GET /api/holidays?from=&to=` → `Holiday[]` (bank holidays from `https://www.gov.uk/bank-holidays.json` for the configured region, cached in DB, plus `settings.schoolHolidays`)
- Services: `weather`, `geocode`, `bins`, `holidays`.
- A `Bin` may carry `fromCouncil`, `datesUntil` and `knownDates`, and a `BinCollection` may carry `estimated` — all optional, present only when they apply (see "Bin days from the council" below). `Bin.rrule` may be `''` for a bin that gets its dates from the council.

**home → bin days from the council** (`modules/home/council`, topic `bins`; types in the "Council bin days" section of `@homewick/shared`)

| Route | Who | Body → result |
| --- | --- | --- |
| `GET /api/bins/council[?recheck=1]` | anyone signed in | → `CouncilBinsStatus` (`builtinCouncils`, `helper { available, version, browser, councils }`, `connection`). The address fields of `connection` are blank for children and wall displays. `recheck=1` (adults) looks again for the helper without a restart. |
| `GET /api/bins/council/councils` | anyone signed in | → `CouncilInfo[]` — every council, with `provider: 'builtin' \| 'helper'`, the boxes it needs (`fields`), `addressSearch`, `needsBrowser`, `note`. |
| `POST /api/bins/council/addresses` | adult | `CouncilAddressSearchInput { councilId, postcode }` → `CouncilAddress[]` (`{ id, label }`; built-in councils with `addressSearch`). `502 council_<reason>` when the council cannot be asked. |
| `POST /api/bins/council/check` | adult | `CouncilLookupInput` → `CouncilCheckResult`: `{ ok: true, collections, suggestions }` or `{ ok: false, failure }` (still a 200). Saves nothing. |
| `PUT /api/bins/council` | adult | `CouncilConnectionInput` (`CouncilLookupInput` + `mappings?`, `createMissing?`) → `CouncilBinsStatus`. Reuses a check made in the last 10 minutes for the same details; otherwise asks the council, and saves nothing if that fails (`502`). |
| `POST /api/bins/council/refresh` | adult | → `CouncilBinsStatus` (a failed fetch is recorded in `connection.lastError`, not thrown). `404` when not connected. |
| `DELETE /api/bins/council[?keep=1\|0]` | adult | → `CouncilDisconnectResult`. `keep=1` (default) leaves the fetched dates on the bins until they run out; `keep=0` drops them (bins with no repeat of their own are removed). |

`400` messages name the box that is wrong (`postcode: …`, `uprn: …`). `check` and `addresses` answer `429` (`busy` / `slow_down`) rather than queue: one look-up at a time per household, a few seconds apart.

- **Two kinds of provider, one interface.** `builtin` councils are TypeScript using plain `fetch` (`council/builtin/*.ts`, each exporting a `BuiltinCouncil` from `council/types.ts`: `fetchCollections(details, ctx)` and, optionally, `searchAddresses(postcode, ctx)`). `helper` councils go through the optional [uk-bin-collection](https://github.com/robbrad/UKBinCollectionData) Python package run as a child process (`council/helper.ts`). A council id with a built-in provider always uses it; the helper is only needed for the rest, and `CouncilBinsStatus.helper.available` says whether it is installed.
- **Adding a built-in council is one file plus one line**: write `council/builtin/<council>.ts` exporting a `BuiltinCouncil` (throw `LookupFailure(reason, detail)` for anything that goes wrong, use `ctx.fetch` so tests can script the answers) and add it to the array in `council/builtin/index.ts`. The picker, set-up screens, nightly refresh, failure handling and "Works out of the box" tag all come from that list. Give its id the same name the helper uses (e.g. `ExampleCouncil`) and it replaces the helper for that council.
- **The helper is run, never imported or shelled out to**: `spawn(python, ['-m', 'uk_bin_collection.uk_bin_collection.collect_data', <CouncilId>, <url>, '--postcode=…', '--number=…', '--uprn=…', '--skip_get_url', '--web_driver=…'])` with no shell, an environment of only `PATH`, `HOME`, `TMPDIR`, `LANG`, `TZ` (none of Homewick's keys; plus the data relay's proxy variables when one is set), a throwaway working folder, a time limit (`COUNCIL_BINS_TIMEOUT_MS`, default two minutes) after which the whole process group is killed, and a cap on how much output is read. The council id must be on the list and match `^[A-Za-z0-9_]+$`; a pasted web address must be http(s) and on the council's own host. On Linux the command is started through `server/council-helper/launch.py`, which uses Landlock to give up access to everything but Python, the helper's packages, a few files in `/etc` and the throwaway folder, and then becomes the helper. It reports the outcome on file descriptor 3: `isolated`, `partly` (Landlock 1 and 2, Linux 5.13 to 6.1, which cannot stop a file being emptied) or `open` (no Landlock). For the last two the helper still runs and a warning is logged, unless `COUNCIL_BINS_REQUIRE_ISOLATION=1`. The helper is installed only from the hash-locked `server/council-helper/requirements.txt`. Its stdout (`{"bins":[{"type","collectionDate":"DD/MM/YYYY"}]}`) is parsed leniently and normalised to `CouncilCollection[]`.
- **The list of councils** is `council/councils.json`, a snapshot generated from the helper's own `tests/input.json` by `npx tsx server/scripts/build-councils.ts <path to input.json>` (re-run it after a helper release; it refuses to write a file that still contains an example address). When the installed helper's `input.json` can be found on disk it is read instead, so the list always matches the helper that will be run. Config: `COUNCIL_BINS_PYTHON`, `COUNCIL_BINS_WEBDRIVER`, `COUNCIL_BINS_TIMEOUT_MS`, `COUNCIL_BINS_REQUIRE_ISOLATION` (`core/config.ts`).
- **How dates combine** (`bins.ts`): fetched dates are stored per bin (`home_bin_dates`) and are the truth up to the last of them; after that the bin's own `rrule`, if it has one, carries on in step with the last fetched date and is flagged `estimated` while the bin is council-fed; `BinOverride`s apply on top. Reminders, Today, the wall display and Ember read `services.bins.upcoming()` / `GET /api/bins/upcoming` as before, so they follow the council's dates with no changes.
- **Keeping up to date**: a `council-bins` job ticks every 10 minutes and fetches when due — once a night between 02:00 and 05:00 household time, about 6 hours after a failure, or when a fed bin's fetched dates have run out. Failures keep the last dates; after failures on 3 different days the admins get one `system` notification, cleared by the next success.

**discover** (`modules/discover`, topic `discover`)
- `GET /api/discover/events?from=&to=[&category=]` → `NearbyEvent[]` (Ticketmaster Discovery API when a key is configured; `[]` otherwise)
- `GET /api/discover/deals[?kind=]` → `Deal[]` (parsed from the RSS/Atom feeds in `settings.integrations.dealFeeds`, classified by keyword)
- `GET /api/discover/free-days?from=&to=` → `FreeDay[]`
- `GET /api/discover/suggestions[?audience=]` → `Suggestion[]` (rules engine over weather + free days + holidays + nearby events + deals + interests; sorted by score) · `POST /api/discover/suggestions/:id/dismiss`
- `POST /api/discover/refresh` (adult) → `{ ok: true }`
- Service: `discover`.

- `/api/discover/admin/*` (sources, their switches and collection runs): admin, with server diagnostics on, `404` otherwise.

**integrations** (`modules/integrations`; types in `packages/shared/src/integrations.ts`) — Settings → Integrations. The server decides what a household can connect or choose from where Homewick runs, its plan, the areas it has on and what is set up. What is not on offer is left out of the answer, never sent as "off".
- `GET /api/integrations` (admin) → `IntegrationsView` (`issues`, `connections`, `sources`, `pictures`, `lookups`, `savedKeys`, `diagnostics`). The routes below answer with it too, and `404` for anything not in it.
- `PATCH /api/integrations/sources/:id` (admin) `{ on?, addresses? }` · `PATCH /api/integrations/lookups/:id` (admin) `{ on }`: each switches every provider and source behind it together.
- `DELETE /api/integrations/saved-keys/:id` (admin; never on Homewick Cloud): removes a service key saved in the app by an earlier version.
- `GET /api/integrations/credits` → `SourceCredit[]` (everyone): whose information is in use here.

**notifications** (`modules/notifications`, topic `notifications`)
- `GET /api/push/key` → `{ publicKey: string }` · `POST /api/push/subscriptions` `{ subscription: PushSubscriptionJSON }` · `DELETE /api/push/subscriptions` `{ endpoint }`
- `GET /api/notifications[?limit=]` → `AppNotification[]` (for the caller) · `GET /api/notifications/unread-count` → `{ count }` · `POST /api/notifications/read` `{ ids?: ID[] }` (omit = all)
- `GET /api/notifications/prefs` → `NotificationPrefs` · `PUT /api/notifications/prefs` → `NotificationPrefs`
- `GET /api/notifications/upcoming?hours=` → `UpcomingReminder[]` (what will fire for the caller; kept for self-built copies of the retired Android app, which schedule these on the phone)
- `POST /api/notifications/test` → sends the caller a test push
- Service: `notify.send(...)`. Minute job: event reminders, bin-night reminders, chore reminders, daily digest.
- `GET /api/notifications/item/:id` → one `AppNotification` (with its `actions` while it is still waiting) · `POST /api/notifications/act` `{ id, action }` → `{ ok, result: 'done' | 'already', notification }` · `POST /api/notifications/showing` `{ ids }` → `{ close }` (which of the ones a device still shows are over) · `POST /api/notifications/closed` `{ ids }` (the person swept them away by hand)
- Prefs: `notificationActions` (default on) switches buttons off for that person on pushes. The in-app bell and tap bar always show them.

#### Notifications about a thing: subjects and buttons

A notification can say what it is about, and then it clears itself and can carry a button. An area opts in; nothing else changes.

1. **Name the subject.** Pass `about: { type, id, date?, slot? }` (and `expiresAt` when it stops mattering at a known time, such as the end of the local day) to `notify.send`, or on a `DueReminder`. `type` is the area's own word (`chore`, `pet-meal`); `id` is the thing; `date` is the local day when the same thing comes round again; `slot` is which one that day (a time, or a person's turn). A newer notification with the same `about` replaces an older one still waiting for that person. No migration is needed.
2. **Register a handler** in the module's `register`: `handleSubject(app, type, { topics, state, act? })` (`core/notification-subjects.ts`). `topics` are the bus topics after which the thing may have changed; the notifications module re-asks `state` after each (debounced) and every 5 minutes.
3. **`state(about, memberId, cache)` only reads** and is cheap. It returns `{ open: true, actions? }` or `{ open: false, how: 'done' | 'gone' | 'expired', by? }`. Say `open: true` when unsure, and never let a failed read look like done: a reminder that lingers is a nuisance, one that vanishes while a dose is still due is not. It must cope with the thing deleted, the day passed (`expired`), the person removed or no longer allowed, and the thing given to someone else (`gone`).
4. **A button is `actions: [...]` from `state`, and an `act`.** The words are `NotificationActionId` (`done`, `fed`, `given`, `taken`, `renewed`, `used`), labelled by `NOTIFICATION_ACTION_LABELS`. Offer one only when that member may do it now and one tap has one unambiguous meaning, for example exactly one chore, or exactly one medicine at that time. Otherwise offer none; tapping opens the app.
5. **`act(req, about, action)` runs the same code as the app's own route.** Pull the route's body out into a function taking `(req, id, input)` and call it from both, so no rule is copied. Never read `req.body`: build the input from `about`, with the exact date and slot it names, so a stale notification can never act on another day, another dose or a rolled-forward date. Throw an `HttpError` (usually 409) when it can no longer be done; the phone then opens the app.
6. **Publish.** Every mutation that can settle the thing must publish one of the handler's `topics`, or the notification stays until the next 5-minute sweep.
7. **Agenda reminders** (renewals, jobs, vehicle dates, and so on) already carry `about: { type: 'agenda' }` and end by themselves when the area stops listing that item on that date. An area adds only a button: `app.registry.agendaActions(module, { actions(item, memberId), act(req, item, action) })`.
8. **Rules the core keeps.** Clearing pushes never go to Apple endpoints (`mayClearRemotely`): a push that shows nothing can cost an iPhone its permission, so those devices catch up when Homewick is opened or with the next real notification. Buttons are not offered to wall displays. Keep the notification's text, dedupe key and recipients as they were; `about` only adds. Tests: copy `notifications/actions.test.ts`, and call `getRuntime(app).flush()` to run the sweep without waiting.

**location** (`modules/location`, topics `places`, `locations`)
- `GET|PUT /api/location/prefs` → `LocationPrefs` · `POST /api/location` (`LocationUpdate`) → `{ location: MemberLocation | null }` (discarded unless the member opted in)
- `GET /api/location/family` → `MemberLocation[]` · `GET /api/location/travel?eventId=&occurrenceStart=` → `TravelEstimate`
- `GET /api/places` → `Place[]` · `POST` (adult, `PlaceInput`) · `PATCH /api/places/:id` · `DELETE /api/places/:id`
- `GET /api/place-reminders` → `PlaceReminder[]` · `POST` (`PlaceReminderInput`) · `PATCH /:id` · `DELETE /:id`
- Service: `location`. Fires arrive/leave place reminders on location updates and "time to leave" nudges before events.

**assistant** (`modules/assistant`, topic `assistant`)
- `GET /api/assistant/status` → `AssistantStatus`
- `POST /api/assistant/chat` (`ChatInput`) → `text/event-stream` of `AssistantStreamEvent`
- `GET /api/assistant/conversations` → `Conversation[]` (the caller's) · `GET /api/assistant/conversations/:id` → `ConversationWithMessages` · `DELETE /api/assistant/conversations/:id`
- `GET|PUT /api/assistant/prefs` → `AssistantPrefs`
- `GET /api/assistant/briefing?scope=me|household` → `Briefing | null` (latest) · `POST /api/assistant/briefing/generate` `{ kind: BriefingKind, scope?: 'me'|'household' }` → `Briefing`
- Service: `assistant`. Jobs: scheduled briefings pushed through `notify`.

**renewals** (`modules/renewals`, topic `renewals`) — adults only throughout (children and displays get 403 / an empty list)
- `GET /api/renewals[?includeArchived=1]` → `RenewalView[]` (soonest first) · `POST /api/renewals` (`RenewalInput`) → `RenewalView` · `GET /api/renewals/:id` → `RenewalView` · `PATCH /api/renewals/:id` (`Partial<RenewalInput>`) → `RenewalView` · `DELETE /api/renewals/:id`
- `POST /api/renewals/:id/renewed` (`RenewedInput`) → `RenewalView` (records history, rolls the date forward)
- `GET /api/energy/tariff` → `EnergyTariff | null` · `PUT /api/energy/tariff` (`EnergyTariffInput`) → `EnergyTariff`
- `GET /api/energy/comparison` → `EnergyComparison` · `POST /api/energy/comparison/refresh` → `EnergyComparison`
- `GET /api/energy/references` → `EnergyReference[]` · `PUT /api/energy/references/manual` (a hand-entered reference tariff, e.g. a quote) · `DELETE /api/energy/references/manual`
- Daily job: renewal reminders at each `remindDaysBefore` and energy "better deal"/"fix ending" alerts via `notify` (kind `renewal`, pref `renewalReminders`).

## Web

- React 18, react-router v6, TanStack Query v5, date-fns v4, lucide-react
  icons, `rrule`, `clsx`, `qrcode`. Plain CSS files per feature (import them
  from the component), built ONLY from the tokens in `styles/tokens.css`
  (light + dark both must look right — never hard-code colours except
  member/category colours coming from data).
- A feature lives in `web/src/features/<name>/`; its `index.tsx` default-exports
  the component mounted at `/<name>/*` (see `App.tsx`). Use nested `<Routes>`
  inside it for sub-pages. Replace the placeholder, keep the default export.
- Data: `api.get/post/patch/put/delete/upload` from `lib/api.ts` (throws
  `ApiRequestError` with a human message), `qs()` for query strings.
  **The first element of every query key must be the `Topic` it depends on**
  (`['events', from, to]`, `['lists', id]`) — realtime invalidation relies on it.
  After a mutation, invalidate the same way (`qc.invalidateQueries({ queryKey: ['lists'] })`);
  use optimistic updates where it makes ticking things off feel instant.
- Hooks in `lib/hooks.ts`: `useMembers()`, `useMemberMap()`, `useSettings()`,
  `useUpdateSettings()`, `useCategories()`, `useTimeFormatter()`.
  `useAuth()` from `lib/auth.tsx` → `{ me, role, isAdmin, isAdult, isDisplay, status, logout }`.
- UI kit in `ui/index.tsx` (read it — use it instead of inventing parallel
  primitives): `Button`, `IconButton`, `Card`, `Page`, `SectionTitle`,
  `EmptyState`, `Spinner`, `LoadingBlock`, `Modal` (bottom sheet on phones),
  `Field`, `TextInput`, `TextArea`, `Select`, `Switch`, `Checkbox`,
  `SegmentedControl`, `Chip`, `ColorPicker`, `EmojiPicker`, `Avatar`,
  `AvatarStack`, `MemberPicker`, `toast()`, `toastError()`, `confirmDialog()`.
- Layout: phone-first (360–430px wide), fine on tablet/desktop. The shell
  already provides the top bar, bottom tab bar / sidebar and a floating Ember
  button at bottom-right — so **do not place your own floating buttons
  bottom-right**; put the primary action in the `Page` `actions` slot.
  Touch targets ≥ 44px. Every async view has loading, empty and error states.
- Dates: the browser is assumed to be in the household timezone (not on the wall
  display, which uses the household's zone from settings: `features/display/time.ts`).
  Use date-fns with `weekStartsOn` from settings. All-day events use `IsoDate` strings —
  build them with `format(d, 'yyyy-MM-dd')`, parse with `parseISO`.
- Tone: warm, plain British English, sentence case, no exclamation-mark spam.
- Shared components other features own (import them; placeholders exist until
  the owner fills them in — do not edit them unless you own that feature):
  `features/assistant/Ember.tsx` → `<Ember size mood />`,
  `features/assistant/BriefingCard.tsx` → `<BriefingCard variant="card|display" />`,
  `features/assistant/AssistantSettings.tsx`, `features/notifications/NotificationSettings.tsx`,
  `features/notifications/NotificationBell.tsx`, `features/location/LocationSettings.tsx`,
  `features/location/FamilyLocations.tsx` → `<FamilyLocations variant="card|display" />`,
  `pwa/index.ts` → `registerServiceWorker()`, `takeSharedFiles()`.
- A new section or setting in Settings also goes in `features/settings/searchIndex.ts`, with the everyday words
  people would look for it by, so that **Find a setting** finds it. A test fails for a section that is missing.
- Serving the build (`server/src/core/web-files.ts`): `npm run build` ends by writing a `.br` and a `.gz` copy
  of each script, style sheet and other text file (`web/scripts/precompress.mjs`), and the server sends the one
  the browser accepts. Nothing is compressed at request time. `index.html` has no copies: it is small, and the
  page's security policy is worked out from it. Files in `assets/` with a hash in their name may be kept by a
  browser for a year; everything else is sent with `no-cache`, so it is checked each time. Do not put a file that
  changes under a fixed name into `assets/`. API answers, live streams and household files are never compressed
  by Homewick.
- Check your work: `cd web && npx tsc -p tsconfig.json` must be clean. To look
  at it for real, run a backend and Vite side by side
  (`DATA_DIR=… PORT=… npx tsx server/src/index.ts`, then
  `HOMEWICK_API=http://localhost:<port> npx vite --port <port>` from `web/`),
  create a household with `POST /api/auth/setup`, and check it at phone
  (390×844) and desktop (1280×800) sizes.

## When a file of the app fails to download

A change of network or a restart of Homewick can lose a download. The page must not stay empty because of it.

- **The app's own script** (`web/src/boot/`): a small separate script, first in the page, notices the failure
  and reloads. It is a file with a hash in its name, never written into the page, so the security policy stays
  as it is and a browser that has been here before already has it. The page names it twice, first and last
  (`web/scripts/boot-script.ts`): a change of network can lose every download at once, and the second tag
  makes the browser ask for it again. The second copy does nothing if the first one ran; if it is the only
  one, it also looks after the page's `load` event, as it may have missed the failure. It waits until
  `/api/health` answers, and the pause grows with each reload (2, 5, 15 and 60 seconds, then 5 minutes). It
  does nothing once the app has started. After 8 seconds `index.html` itself shows a short message and a **Try
  again** link; that needs no script. That link is all there is when both downloads of the small script are
  lost, which can only happen in a browser that does not have the file yet.
- **Parts loaded when needed** (`lib/lazyPart.tsx`, rules in `lib/loadPart.ts`): use `lazyPart()` instead of
  `React.lazy`. It tries four times over about seven seconds, then shows a message with **Try again**. A
  wall display never gives up and never shows the message; it goes on to one try every half minute.
- **Browsers that remember a failure.** Most browsers in use fail the same import again without asking the
  server, until the page is reloaded: Safari, older versions of Firefox, and Chrome up to 153 at least (tested:
  Chrome 89 and 153 do, Chrome 159 and Firefox 155 do not). So if the server answers and the second try fails too, the page is
  reloaded, unless a dialog is open, somebody is typing or they have moved to another page. The reloads are
  counted in `sessionStorage` (`nextReload()`): a person gets the message instead of a second one on the same page
  within a minute, and on a wall display the pauses between them double from 5 seconds to 5 minutes. This is
  separate from the display's limit for a board that crashes (`features/display/recovery.ts`). Test changes
  here in both kinds of browser: the one Playwright installs and a new Chrome (`PLAYWRIGHT_CHROMIUM_PATH`).
- **A part that went with an old version.** If the page's own script is gone from the server too, there is a
  new version, and `moveToNewVersion()` in `pwa/index.ts` goes to it through the usual update.
- **A part inside a page** (`inside`, for the map): never reloads, because there may be a half-filled form
  around it. In a browser that remembers the failure **Try again** cannot help, so the message also says to
  reload the page afterwards.
- **Stylesheets** (`lib/styles.ts`): asked for again without a reload.

## Offline saving (the outbox)

The installed app opens offline with the last answers the service worker kept. Everyday changes made
without a connection are kept too, and sent when it is back. Three parts; types in
`packages/shared/src/offline.ts`.

**Web: `web/src/lib/outbox/`.**
- `outbox.send(change)` replaces `api.post/patch/delete` for a change that is safe to keep for later.
  A `Change` is `{ method, path, body, label, topic, effect, mergeKey? }`: `label` is plain words for the
  person ("Tick off “Milk” on Shopping"), `effect` says what it does in terms screens understand
  (`list.add`, `list.patch`, `chore.tick`, `pet.fed`). It is written to IndexedDB (`homewick-outbox`)
  first, then sent. `send` resolves with the server's answer, or `null` when it is waiting; it rejects
  with `ApiRequestError` when refused straight away (roll back as before), or `HeldChangeError`
  (`isHeld(err)`) when it is kept for review (roll back, no toast: the outbox explains it).
- Changes go one at a time, oldest first, each with a client-made request id in `X-Homewick-Request-Id`
  (the same id on every attempt). No answer, a 5xx, 408, 429 or `request_in_progress`: stop, keep the
  rest in order, try again after 5 s doubling to a minute, and at once on `online`, on the app becoming
  visible and when the live stream reconnects. A 404 without one of Homewick's error codes (a proxy
  while Homewick restarts) is retried too. 401 / `pin_required`: wait for sign-in. 409
  `edit_conflict`, Homewick's own 404 and other 4xx: kept aside as a problem and the queue carries on.
  A tick whose record has gone is dropped quietly.
- Joining the queue (`model.ts`, `enqueue`): an edit to an item still waiting to be added is folded into
  the add; a change with the same `mergeKey` as a waiting one merges into it (edits keep the oldest
  `base`) or replaces it (ticks). Items added offline have `tmp-…` ids; once the add is sent, later
  changes are pointed at the real id.
- Staying on screen (`overlay.ts`): `api.get` passes every answer (from the network or the service
  worker's cache) through `overlayResponse`, which lays waiting changes over `/api/lists`,
  `/api/lists/:id`, `/api/chores/schedule`, `/api/pets/today`, `/api/pets/feeding` and `/api/pets/:id`.
  So every cache key, page and the wall display agree, through refetches and reloads. A new overlay is
  a pure function plus one line in `overlayResponse`.
- Owner: entries belong to the signed-in member (or `display:<id>`); only theirs are shown and sent.
  Signing out discards them (Settings warns first). Each send carries `X-Homewick-Change-Owner`; if someone
  else is signed in by then, the server answers `401 signed_in_changed` and the entry waits for its owner.
- UI: `shell/OutboxStatus.tsx` (in the app shell and on the wall display) says "You're offline. 2 changes
  waiting to send", "All changes sent" and "1 change wasn't saved — Review", through one polite
  `role="status"`. **Review** shows both versions of each clashing field with **Use mine instead**
  (re-sent without `base`, new request id), **Keep theirs** / **Dismiss**, and **Add it back** for an edit
  to an item that was removed.
- Mutations default to `networkMode: 'always'`, so anything not sent through the outbox fails at once
  offline with "This needs a connection. Nothing was changed" instead of waiting silently in memory.

**What is queued, and what is not.** Queued: adding list items (lists, Today's shopping box, meal plan →
shopping), ticking and editing list items, ticking chores (and undo), "fed" (and undo), on phones and the
wall display. Not queued, by design: money, PINs, sign-in, devices, settings, uploads, and deleting
records (removing a list item, clearing ticked items, deleting anything); also reordering (positions
shift under other people's changes), medicines (a delayed dose could be given twice; they need step-up),
walks (undo needs the walk's server id), calendar events (recurrence scopes and Google sync have their
own conflict rule) and the rest of the household modules. To queue another action, it must be
idempotent with the request id, safe to apply late, and given an `effect` plus an overlay.

**Server: request ids (`core/idempotency.ts`).** A signed-in `POST|PUT|PATCH|DELETE` under `/api/` with
`X-Homewick-Request-Id` (16–64 of `A-Za-z0-9_-`; anything else is `400`) to an address the offline outbox
writes to, or a photo or file upload, has its successful (2xx) answer stored in `request_log` for 14 days (`REQUEST_ID_KEEP_DAYS`; pruned hourly as answers are stored). A
repeat from the same member (or display session), method and URL gets the stored status and body plus
`X-Homewick-Replayed: 1` without running the route; the same id for anything else is `422
request_id_reused`; a copy still being handled is `409 request_in_progress`. Refused requests are not
stored (they changed nothing). The hook runs after sign-in checks, so a revoked session is never
replayed to. Requests without the header are untouched. `request_log` is left out of the export.

**Server: edit conflicts (`core/conflicts.ts`).** An edit may carry `base`: what the changed fields looked
like when the person changed them. `editConflict({ recordType, recordId, current, change, base, fields,
message })` compares field by field: server value still equals `base` → apply; already equals the new
value → apply (same change); otherwise → `409 edit_conflict` with `EditConflictError { conflict: {
recordType, recordId, fields: [{ field, base, yours, theirs }], current } }` and nothing applied. Fields
the edit does not touch never clash, and ticks (`done`) and order are never checked. Used by
`PATCH /api/lists/:id/items/:itemId` (`ListItemPatch`: `text`, `quantity`, `section`, `notes`,
`assigneeId`, `dueDate`). Records have no shared `updated_at` (`list_items` has none), so the check
uses values rather than timestamps: no schema change, and no false alarm when someone else only ticked
the item. `HttpError` takes optional `details`, spread into the error body.

**Compatibility.** Old apps send neither header nor `base`: unchanged behaviour. The new app against an
old server: the header and `base` are ignored (no conflict check, no repeat protection); everything
else works.

## Household modules

Occasions, pets, trips, "our home" (`house`), money, vehicles, meals and smart home
(`smarthome`) are ordinary modules with three shared building blocks.

**One contract file each.** A module's request/response types live in
`packages/shared/src/<module>.ts` (re-exported from the index), so modules never
edit the same file. Shared primitives stay in `index.ts`.

**The household registry** (`server/src/core/registry.ts`, `app.registry`). In
`register()` a module hands over two cheap, synchronous providers:

```ts
app.registry.costs('vehicles', () => CostItem[]);            // what it costs
app.registry.agenda('pets', (from, to) => AgendaItem[]);     // what is coming up
```

Core does the rest: `GET /api/costs` (adults) feeds the money module's budget and
forecasts; `GET /api/agenda?from&to` feeds Today, the wall display and Ember; and
the `agenda-reminders` job sends each item's `remindDaysBefore` notifications
(from 08:30 local, de-duplicated). `hiddenFrom` and `adultOnly` are enforced in
core, so a present never reaches its recipient or a wall display. Modules only
run their own job for time-of-day reminders (a feed, a dose) or live alerts.

**What a cost is.** Each `CostItem` says what sort of figure it is, so Money can
keep actual, expected and planned spending apart:

| `kind` | Meaning | Example |
| --- | --- | --- |
| `committed` | A bill the family is signed up to | Car insurance, mortgage |
| `estimated` | Expected but not fixed | Fuel, electricity at a rough usage |
| `planned` | Money set aside for something chosen | A trip budget, a project |
| `allowance` | A spending limit, not a bill | Christmas presents budget |

Logged spending (what actually went out) lives in Money. Two more fields stop
the same money being counted twice when two areas know about it:
`subject` names the kind of bill (`car-insurance`, `energy`, `pet-insurance`… —
the list is in `packages/shared/src/household.ts`), so Money can spot the same
bill entered in Vehicles and Renewals and count it once; and `partOf`
(`"<module>:<id>"`) marks a cost as a breakdown of another (a trip's flights
inside the trip budget), shown but left out of totals. Core fills defaults and
clears a `partOf` whose parent is no longer reported.

**Calendar links.** When a record is also on the family calendar (a trip, a vet
visit, a date night), its agenda item carries `eventId`. Core checks the event
still exists (`app.services.calendar.eventExists`) and sets `onCalendar`, so
Today and the wall display show it once, not twice. Modules create the event
themselves through a server route (`POST …/calendar`) and hear about deletions
through `app.services.calendar.onEventDeleted`.

**Switching an area off.** Settings → Areas of Homewick hides an area from everyone and
stops its background jobs: a scheduler job named `<area>-…` is skipped while the
area is off (`{ runWhenOff: true }` opts out, used by smart home to keep its
connection state honest). Its data is kept.

**Attachments** (`modules/attachments`, `<Attachments ownerType ownerId />` in
`web/src/features/attachments`). Any record can carry files: receipts, manuals,
booking confirmations, vaccination cards. The owner is `ownerType` ("house.item")
plus the record id. Owner types starting `house.`, `money.`, `vehicles.`,
`renewals.`, `trips.booking`, `pets.appointment` or `pets.insurance` are
adults-only. Anyone who can see a record can see its files (a module can narrow
that with `app.services.attachments.guard(prefix, check)`); adults may add and
remove files, children only where the module's guard allows it
(`{ childrenMayChange: true }` and a check that passes for `access: 'write'`).
When a record is deleted its module calls
`app.services.attachments?.removeFor(ownerType, id)`.

**Keys and tokens.** Service keys (Ticketmaster, Anthropic, Google, DVLA) come from the
server's environment. One saved in the app by 0.9.20 or earlier still works and is used
first. `GET /api/settings` never returns a key, not even masked: the fields are blank for
everyone. `PATCH /api/settings` refuses a new service key with `409 set_on_server`; an empty
value still removes a saved one, and a mask sent back by a page from an earlier version
is ignored. Home Assistant's token is kept by Smart home, and an AI provider's key with
that provider (Ember's admin page shows those as a mask).

**Moving house** (part of `house`, `server/src/modules/house/moving.ts`, types in
`packages/shared/src/moving.ts`). One unfinished move at a time
(`house_moves`, `house_move_steps`, `house_move_addresses`). Steps come from a
buying or renting plan, each anchored on the offer, exchange or moving day with
an offset, unless set by hand. While the move is `active`, steps not yet done are
agenda items (`move-step:<id>`) with reminders: adults-only, except steps marked
`family` once the move is shared, which children and wall displays see. A step
that matches a "Getting settled" line shares its tick (`checklist_id`), and
`POST …/moving/:id/finish` hands over to that checklist, so nothing is listed
twice. The change-of-address list is worked out on read from house utilities and
mortgages, `app.services.renewals.upcoming()` and `app.services.money.payees()`
(names only, never amounts; skipped while that area is off). Only ticks are
stored. `GET /api/house/moving/family` is the one route children and displays may
read: moving day and the family steps, never the address, a price or a supplier.
Quote comparisons are ordinary house projects with `job_kind` (and `move_id`).
Their quotes gain a regular charge, contract length and `valid_until`, and each
quote carries `termTotal` and `averageMonthly`. Only the one-off part of a chosen
quote counts as planned spending, and `quote-valid:<id>` agenda items remind
before a price runs out while nothing is chosen.

Privacy rules that are enforced on the server, never only in the UI: money,
house and vehicles are adults-only (`config: { adult: true }`); wall displays
get read-only, non-sensitive data; a gift list is never returned to the person
it is for. Home Assistant is reached only from the server, with the family's own
long-lived token; nothing about the home leaves the house except to that address.

## Sign-in, step-up and wall displays

(Owned by core auth: `server/src/core/auth.ts`, `server/src/core/devices.ts`,
`web/src/features/auth/`. Types in `@homewick/shared` under "Auth & members".)

**Who may sign in.** Admins and adults always have a PIN (6–12 digits, hashed
with scrypt; common, repeated, sequential and birthday PINs are refused for
grown-ups; children 4–12, optional; see `core/pins.ts` and docs/SECURITY.md). A grown-up with no PIN cannot be chosen on the sign-in
screen (`POST /api/auth/login` answers `403 pin_not_set`); they get a sign-in
link from an admin instead. A session that was signed in before PINs became
compulsory keeps working, but `Session.mustSetPin` is true and every non-GET
request except setting the PIN (`PATCH /api/members/<own id>` with `pin`) and
signing out answers `403 pin_required` until it is done. Children's PINs are
optional unless an admin switches on `HouseholdSettings.security.childPinsRequired`; while it is on, a child
without one has no session.
Wrong PINs are limited per member and per client address with an escalating
lockout (`429 locked`), and logged to the activity log as admin-only.

**Sessions** slide: 60 days idle, 365 days at most. Wall display sessions live
as long as their display link. `GET /api/auth/devices` lists sessions (admins:
everyone's; others: their own) and `DELETE /api/auth/devices/:id` signs one out.

**Step-up: identified actions on the wall display.** A wall display may tick
off ordinary chores, list items, pet feeds and walks, and mark the bins as put
out, anonymously. Anything sensitive needs to know
*who* is doing it: today, giving a pet a medicine and running a light scene.
(Money and people's medicines are refused to a display, PIN or not.) The person
picks themselves on the display and types their PIN for that one action:

1. The web app calls `POST /api/auth/step-up { memberId, pin }` → `StepUpGrant`
   `{ token, expiresAt, member }`. It works from any signed-in session (it is
   `displayWritable`), shares the sign-in rate limits, and needs a member who
   has a PIN.
2. It repeats the action with the header `X-Homewick-Step-Up: <token>`. A token is
   good for **one** request, within **2 minutes**, from the **same session** that
   asked for it.
3. The route asks core who is acting:

```ts
import { requireStepUp } from '../../core/auth.js';

app.post('/api/pets/:id/doses', { config: { displayWritable: true } }, async (req) => {
  const who = requireStepUp(req, { adult: true }); // throws 403 step_up_required / forbidden
  // who = { memberId, role, name, viaDisplay }
  …
  app.services.activity?.record({ …, actor: { memberId: who.memberId, viaDisplay: who.viaDisplay } });
});
```

   - On a phone or browser session `requireStepUp` simply returns the signed-in
     member (no PIN asked again); `{ adult: true }` still refuses children.
   - On a wall display it needs a valid header and **uses it up** (call it once,
     before you change anything). No header, an expired or used token, or a
     token from another session → `403 step_up_required` (the web shows the PIN
     dialog). A display whose admin turned step-up off → `403 step_up_off`.
   - Routes that never call it behave as before; the guard does not let a
     display write to a route without `displayWritable`. On a look-only display
     (`allowTicks` off) every change needs a token and uses it up, whether or
     not the route calls it.
   - `peekStepUp(req)` returns the same answer without using the token up (for
     a GET that wants to show "Signed in as Sam for this action").

   In the web app wrap the call:

```tsx
import { useStepUp } from '../auth/StepUpDialog';
const stepUp = useStepUp();
const done = await stepUp.run({ title: 'Give Biscuit his tablet', adultsOnly: true }, (client) =>
  client.post(`/api/pets/${id}/doses`, body));   // client: post/patch/put/delete, like `api`
if (done === undefined) return;                   // they closed the dialog
…
return <>{…}{stepUp.dialog}</>;                   // render the dialog somewhere in the component
```

   On a phone `run` calls straight through with the ordinary `api`. On a wall
   display it opens `StepUpDialog` (pick a person, enter PIN; `adultsOnly` and
   `memberIds` narrow who is offered), then calls with the header, and if the
   server still answers `step_up_required` asks once more. On a touch screen the
   dialog has its own number pad (`features/auth/PinPad.tsx`), which fills the same
   PIN box as a real keyboard. The request and the rate limits are the same. The dialog closes after 25
   seconds if left alone.

**Per-display configuration.** Every display link (`DisplayLink.config`,
`DisplayDeviceConfig`) can override the household defaults:
`layoutId` (a saved wall layout it shows all day; null = follow the household
default and its times of day), `panels` (its own list, kept from before saved
layouts and used only while `layoutId` is null; null = the household's Settings
→ Wall display list), `pinnedListIds`
(null = household), `areas` (only these areas' routes answer the display, the
rest `403 display_area_off`; null = worked out from `place`, or every area that
is on), `place` (`hallway | kitchen | private`: where the screen is. While
`areas` is null, `areasForPlace` adds the area of every panel the display shows
over the day to the place's own; `private` = every area; null = paired before
the question, also every area. `withAreas` in `core/devices.ts` works this out
on every request, so `req.homewickDisplay.config.areas` is always the answer in
force. Pairing a new display without a `place` stores `kitchen`),
`allowTicks` (anonymous ticking of chores, list items, pet feeds and walks, and
bins put out, default on), `allowStepUp` (default on) and `seasonal` (its own
seasonal appearance; null = `settings.display.seasonal`: `mode` is `off`,
`automatic` or one theme, `themes` are those the automatic mode may use, and
`movement` is off by default. The dates are in `packages/shared/src/seasons.ts`). A display's `GET /api/settings` already carries its
own panels and pinned lists, and lists the areas it may not use in
`disabledModules`, so the display screen needs nothing extra. A module that wants
to know which display is asking uses `displayAccess(req)` from
`core/devices.ts` (`null` for members). Displays are restricted devices: their
settings have the location, postcode and every integration blanked (the
weather gives them the town without the postcode), and a
module must never return adult-only or private fields to `role === 'display'`.

### Widgets and wall layouts

**One widget per area** (`packages/shared/src/widgets.ts`, `WIDGETS`): `id`,
`module` (the switchable area that owns it, or null), `adultOnly`, `sizes`
(`small | medium | large`), `dataRoute` (the summary route it reads), and how
each surface shows it: `today` (the card id stored in member prefs, label,
default size, opt-in) and `display` (the panel name, label, sizes). Card ids and
panel names predate widgets and are stored, so never rename one. Today's card
list (`web/src/features/home/cards.ts`), the wall display's panel names
(`DISPLAY_PANELS`, used by `core/settings.ts`) and the settings screens all come
from it. To add a widget for a new area: add an entry, render it on Today
(`features/home/index.tsx`) and/or the display (`features/display/index.tsx`
and the layout engine's tables in `layout.ts`), and the rules below apply.

**The rules** (`widgetsFor(surface, viewer)`, enforced again on the server):
a widget of a switched-off area disappears (its route answers 404 anyway); an
adults-only widget is never offered to children and never has a display
placement (its route refuses children and displays); a display only shows
widgets of areas it may use (`config.areas`; the routes answer 403
`display_area_off`). `core/dashboards.test.ts` checks every widget's route
against these rules, so a new widget with the wrong `module` or route fails.

**Today**: `MemberPrefs.todaySizes` (card id → size; missing in older prefs =
`{}`) sits beside `todayHidden`, `todayShown` and `todayOrder`. On a wide screen
small cards go in the narrow column, medium in the wide one, large across both;
each card's default size is the column it always had, so an untouched Today
looks as before. Resetting sends the four fields empty.

**Wall layouts** (`core/layouts.ts`): the household default is still
`settings.display.panels`, now with `panelSizes` (missing = all medium) and
`schedule` (`{ from, to, layoutId }[]`, household time, may cross midnight;
missing = none). Saved layouts are rows in `display_layouts`. `layoutPlan()`
works out what a viewer shows over the day: a display's pinned layout, else its
own legacy `panels`, else the household default plus the schedule and the layouts
for kinds of day; panels of areas the viewer may not use are dropped. `GET /api/settings` carries it as
`display.layout` (`DisplayLayoutPlan`, read-only) and, for a display,
`display.panels`/`panelSizes` as they are right now, so older screens keep
working; the display switches layouts by its own clock. `/display?layout=<id>`
previews one layout for members. The layout engine (`features/display/layout.ts`)
gives a large panel a row of its own in portrait and more height; a small one
less height and width; medium is exactly the old layout.

**Kinds of day**: `settings.display.dayLayouts` (`{ school?, weekend?, holiday? }`
→ a saved layout's id; missing = none, and sending `{}` clears it) replaces the
household default on those days. `dayKind()` in `packages/shared/src/widgets.ts`
is the one place that decides what a date is, from the weekday, the saved bank
holidays and `settings.schoolHolidays`; it answers null when it cannot know, and
the household default shows. The plan carries the dates (`days[].dates`,
yesterday to two weeks ahead), so a display changes at the household's midnight
by itself; a screen from before this ignores them. Only the layout is known ahead,
not what its panels show: a panel's data is fetched once the panel is on, so
without the server a panel that was not already showing may be missing until it is
back (times of day work the same way). Every chosen layout is in the plan whatever
the date, so the areas that follow from a display's place do not come and go. An
entry of the schedule wins over the kind of day.

## Ember

The assistant is **Ember** — a small, bright flame who lives in the family
fireplace. Personality: warm, quick, lightly playful, never sarcastic; plain
British English; brief by default; proactive about clashes, weather and
forgotten things; kind to children; honest about what it can't do. Visually: a
friendly animated flame with eyes, in the app's ember-orange/gold.

### How Ember works (0.6)

All of it is in `server/src/modules/assistant/`. Admin guidance is in [EMBER.md](EMBER.md).

- **Providers** (`providers/`):
  - one neutral request and reply shape;
  - adapters for OpenAI-compatible APIs (OpenAI, DeepSeek, Groq, OpenRouter, Ollama, LM Studio, custom), Anthropic and Gemini;
  - `ProviderService` handles per-provider rate limits, timeouts, retries (0–2, never after text has streamed), health, and the fallback chain (a local primary never falls back to cloud);
  - `endpoint.ts` checks every address, so local providers stay on the household's network and cloud providers stay off it (SSRF). For local and custom providers the name is looked up once per request and the connection goes to the addresses that were checked (`core/outbound.ts`), so a changing DNS answer cannot move it.
- **Cost** (`budget.ts`, `routing.ts`, `builtin.ts`):
  - built-in answers first;
  - then the everyday or advanced model;
  - each paid call reserves its worst-case cost in one transaction before it runs, then settles to the reported or estimated cost (`ember_usage`; no content).
- **Access and tools** (`access.ts`, `tool-policy.ts`, `confirm.ts`):
  - `requireEmber` guards every entry point;
  - `TOOL_POLICY` lists every tool's group, sensitivity, children flag, hourly limit and whether it needs confirming;
  - confirmed actions run only from `POST /api/assistant/pending/:id/confirm`, claimed atomically.
- **Safeguarding** (`safety/`): normalisation (confusables, leetspeak, spacing), core rules, admin rules, and checks on input, tool data and output.
  - Child replies are released only after the whole reply passes, every model call of the turn included (`SafeOutput`).
  - A child's action chips and confirmation cards wait for the reply too, because their words are partly the model's. Each is
    checked: a label that fails becomes a plain one, and a card that fails is not saved or shown.
- **Streaming** (`chat.ts`):
  - only a member whose role is `admin` or `adult` is streamed to; any other role gets a child's rules (`isGrownUp`);
  - every event passes one gate that looks up the session, role and Ember access again (`sameAudience`). When they have changed, the reply ends with an `error` event marked `discard`, the model call is stopped and the text is not stored. The same check runs when a reply ends early, even if the person has left;
  - a comment line goes out every 5 seconds, so a proxy does not close a quiet connection, and the same check runs then;
  - a provider that refuses to stream is asked again without it; one that answers a streamed request in one piece is read as one piece. Which it is comes from how the body starts, not its label.
- **Memory and personal settings** (`memory.ts`, `tools-memory.ts`, `ember-member.ts`); retention in `jobs.ts` (`pruneEmber`).
- **Admin API** (`ember-admin.ts`, `usage.ts`) and the web pages in `web/src/features/ember-admin/`.
- **Upgrade** (`upgrade.ts`): an existing 0.5 Anthropic key becomes a provider without being copied, and children start off.

## Names from before the rename

Homewick was called Hearth while it was built. From 0.8.7 everything uses Homewick names. Where
something stored on a device, in a calendar, in Google or on disk still has the old name, the old
one is read as well, and usually moved to the new one, so nothing breaks. Tests pin this
(`server/src/test/brand-identifiers.test.ts`, `server/src/core/datafile.test.ts` and the tests
named in the table).

Still named `hearth`, on purpose:

| Kept | Why |
| --- | --- |
| `name: "hearth"` in `/api/health` | Self-built copies of the retired Android app from before 0.8.7 only connect to a server that answers it. The web app and later copies accept `"homewick"` too, so it can change in a later release. |
| UIDs for imported events that had none (`hearth-<hash>`) | Stored: a file imported again later must match what it brought in before. |
| `'hearth'` values stored in the database (e.g. Google Calendar sync origins), the SQL of migrations already applied, Discover UIDs already stored (`…@hearth`) | Stored data and history. New ones use Homewick names. |

Read as well as the new name, so existing installs keep working:

| Older name | Current name | Where |
| --- | --- | --- |
| `HEARTH_SETUP_TOKEN`, `HEARTH_TRUST_PROXY`, `HEARTH_DISABLE_JOBS`, `HEARTH_ALLOW_DOWNGRADE`, `HEARTH_DEMO`, `HEARTH_DEMO_SETUP`, `HEARTH_DEMO_RESET_HOURS`, `HEARTH_SEED_PROFILE` | `HOMEWICK_…` | `core/env.ts`: the new name wins; both set to different values refuses to start. Homewick Cloud's host sets the older names. |
| `HEARTH_PORT`, `HEARTH_API` | `HOMEWICK_PORT`, `HOMEWICK_API` | `compose.yaml`, `web/vite.config.ts` |
| `hearth.db` | `homewick.db` | Copied once, checked, never deleted (`core/datafile.ts`). |
| `hearth-backup-…` folders, `hearth.db` inside, manifest format `hearth-backup` | `homewick-backup-…`, `homewick.db`, `homewick-backup` | `core/backup.ts`, `core/restore.ts` |
| Compose service `hearth`, volumes `hearth-data`/`hearth-backups` | `homewick`, `homewick-data`/`homewick-backups` | Old compose files keep working. Switching attaches the old volumes as `external` in `compose.override.yaml` (`deploy/use-existing-volumes.sh`, docs/INSTALL.md). |
| `deploy/hearth.service` (user `hearth`, `/opt/hearth`, `/var/lib/hearth`) | `deploy/homewick.service` | Units already installed need no change. |
| `hearth_session`, `hearth_device`, `hearth_device_request` cookies | `homewick_…` | `core/auth.ts`, `core/trust.ts`: an old cookie is still accepted and copied to the new name, so nobody is signed out and nothing is unpaired. The old one is left to expire, so going back to an earlier release keeps people signed in; signing out clears both. |
| `X-Hearth-Request-Id`, `X-Hearth-Step-Up` request headers | `X-Homewick-…` | `core/idempotency.ts`, `core/auth.ts`: accepted from web apps still open since the update. |
| `hearth-*` / `hearth.*` keys in browser storage | `homewick-*` / `homewick.*` | Renamed once by the script at the top of `web/index.html`, before anything reads them. |
| IndexedDB `hearth-outbox`, caches `hearth-api`, `hearth-media`, `hearth-share-target` | `homewick-…` | Waiting changes are moved to the new outbox (`web/src/lib/outbox/storage.ts`); the old caches are deleted (`web/src/sw.ts`). |
| ICS `PRODID` `-//Hearth//…`, `…@hearth` UIDs, `hearth.ics` | `-//Homewick//…`, `…@homewick`, `homewick.ics` | Re-importing an export from before 0.8.7 still updates instead of duplicating (`modules/calendar/feeds.ts`). Calendar apps subscribed to the feed see new event ids once. |
| `hearthId` on Google Calendar events | `homewickId` | `modules/gcal/sync.ts` reads both. New Google event ids have no prefix (Google allows only a–v and 0–9). |
| `hearth-energy-price-cap` file format, `.hearth-demo` marker | `homewick-…` | Both names accepted. |

