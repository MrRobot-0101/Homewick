# Backing up, restoring and moving Homewick

Homewick keeps everything in your home, which means looking after a copy is up
to you. If the computer that runs Homewick is lost or its disk fails and there
is no backup, the family calendar, every photo and every saved document go
with it.

The good news: everything is in **one folder**, and a backup is just a copy of
that folder taken at a moment when Homewick is not half-way through writing to
it.

- [Homewick's built-in backups](#homewicks-built-in-backups)
- [Protecting backups with a passphrase](#protecting-backups-with-a-passphrase)
- [Restoring a built-in backup](#restoring-a-built-in-backup)
- [If a restore stops part-way](#if-a-restore-stops-part-way)
- [What is in the data folder](#what-is-in-the-data-folder)
- [Where the data folder is](#where-the-data-folder-is)
- [The simple way: stop, copy, start](#the-simple-way-stop-copy-start)
- [Backing up without stopping Homewick](#backing-up-without-stopping-homewick)
- [Doing it automatically](#doing-it-automatically)
- [Looking after the copies](#looking-after-the-copies)
- [If a backup is lost or stolen](#if-a-backup-is-lost-or-stolen)
- [Restoring](#restoring)
- [Moving to a new machine](#moving-to-a-new-machine)
- [What is not in the data folder](#what-is-not-in-the-data-folder)

**On Homewick Cloud** none of this is needed: Homewick Cloud backs your
household up every night and keeps each backup for up to 7 days. Where there is
a backup allowance, older backups are removed sooner to stay within it. Admins
are told when that starts, not each time, and again only after more than a week
with none removed early. The newest backup from each of the last three days is never
removed to make room: if a new one would not fit beside them, it is not made,
and admins are told. Deleting photos you do not need, and then deleting them for
good in **Recently deleted**, frees room as older backups go. The backup made
before an update is made whatever the allowance. Where Homewick
Cloud has switched it on, an admin can restore one from **Settings → Backups**
(choose a backup, press **Restore**, confirm with your PIN); otherwise ask
Homewick Cloud support. The household goes back to how it was then, Homewick
restarts and everyone signs in again; PINs, roles, trusted devices, wall displays,
calendar links and the subscription stay as they are now, and sharing and
consents switched off since the backup stay off. Wall display layouts and panels
come back from the backup. Up to three restores a day. What a
restore replaces is kept for 7 days, so support can put it back. Everything
below is for households that run Homewick themselves.

## Homewick's built-in backups

**Public place listings are not in a backup.** The places Homewick holds for Plan my day and Places near you are copies
of public listings, so they are left out, which makes backups smaller. After a restore Homewick fetches them again;
places can take a little while to come back. What your family has hidden or saved is kept.

Homewick backs itself up every night, checks each copy, and shows how it is
going under **Settings → Backups** (admins only).

- **When:** every night after 02:30 household time (change it under *More
  options*). An admin can also press **Back up now**.
- **Where:** the folder named by `BACKUP_DIR`. With Docker Compose that is
  `/backups` inside the container, a separate volume called `homewick-backups`
  (`<folder>_homewick-backups` in `docker volume ls`). Without Docker it defaults
  to a `backups` folder inside the data folder. **A different disk is much
  better:** a backup on the same disk does not survive that disk failing, and
  the Backups page says so when it is on the same disk. For example, in
  `compose.yaml` replace `homewick-backups:/backups` with
  `/mnt/usb/homewick-backups:/backups` (the folder must be writable by uid
  1000: `sudo chown -R 1000:1000 /mnt/usb/homewick-backups`).
- **What:** each backup is a folder, `homewick-backup-2026-12-07-023112`, holding
  - `homewick.db`: the whole database, copied with SQLite's own backup command
    while Homewick carries on (settings, sign-ins and keys are inside it);
  - `photos/` and `attachments/`: every photo and attached document;
  - `manifest.json`: the Homewick version, the list of database updates
    (migrations) the copy has had, the number of rows in every table, and the
    size and SHA-256 checksum of every file;
  - `verified.json`: written only once the copy has been checked;
  - `README.txt`: a short note on restoring it.

  No one's current position is kept in a backup. After a restore it fills in
  again when their phone next reports it.

  A photo that has not changed since the previous backup is hard-linked to the
  previous backup's copy instead of being copied again, so a week of nightly
  backups takes little more room than one. (Copying a backup folder elsewhere
  with `cp -a` or `rsync -aH` keeps it that way.)

  Anyone who has the folder can read all of this, unless you
  [protect backups with a passphrase](#protecting-backups-with-a-passphrase).
- **Checked every time:** straight after writing a backup Homewick opens the
  copy, runs SQLite's full check on it (`PRAGMA integrity_check`), and compares
  every table's row count and every file's checksum with the manifest. The
  full check can take a while with a large household, but Homewick carries on
  as normal meanwhile. Only a
  backup that passes is counted as a backup. One that fails is deleted (so it
  can never be mistaken for a good one), tried once more, and the admins get a
  notification. **The Backups page never shows a backup as good unless it
  passed these checks.** If it keeps failing, see
  [If the database fails its check](#if-the-database-fails-its-check).
- **Before an update:** when a newer version of Homewick starts on data an
  older version last used, it first makes one of these backups, checks it the
  same way, and lists it as **Before updating to 0.5**. Only then does it
  update the database; if the backup fails, it does not start and changes
  nothing. Restoring that backup with the previous release is how to go back
  (see [Going back to the previous version](INSTALL.md#going-back-to-the-previous-version)).
- **Restoration test:** once a week (and whenever an admin presses **Test a
  restore**) Homewick copies the newest backup's database into a temporary
  folder, starts a complete second Homewick on it (which runs any database
  updates, as a real restore would), checks its integrity and contents, then
  throws it away. The result is shown on the Backups page.
- **How many are kept:** the newest backup of each of the last 7 days, plus
  the newest of each of the last 4 weeks (change both under *More options*;
  `BACKUP_KEEP_NIGHTLY` and `BACKUP_KEEP_WEEKLY` set the starting values), and
  the two newest backups made before an update. The newest good backup is never
  removed. Homewick only ever removes folders it
  made itself (`homewick-backup-…`, and `hearth-backup-…` from before 0.8.7); anything else in the folder is left alone.
  A backup folder you rename is no longer listed, counted or removed. Keeping
  fewer backups asks for your PIN and tells the other admins.
- **Switching it off:** Settings → Backups → *Back up every night* (it asks
  for your PIN and tells the other admins), or
  `BACKUP_ENABLED=0` for a new install. If you back up another way (the
  methods below, or a NAS), Homewick can't see those copies; the Backups page
  shows them as "not visible to Homewick" rather than pretending they are fine.
- **Not included:** your `.env` (with any keys you set there), `compose.yaml` and `deploy/Caddyfile`.
  Keep your own copy of those (see [the end of this page](#what-is-not-in-the-data-folder)).

**Copy the backups somewhere else now and then** (see [Looking after the
copies](#looking-after-the-copies)). For Docker:

```sh
mkdir -p offsite
docker run --rm -v <folder>_homewick-backups:/backups:ro -v "$PWD/offsite:/out" alpine \
  sh -c 'cp -a /backups/. /out/'
```

### If the database fails its check

"The database copy failed its integrity check" usually means the household's
own database is damaged, for example by a failing disk or SD card, because
every backup is a copy of it. No good backup can be made until it is mended,
and Homewick does not update either. The good backups you already have are kept.

If the message says that something is **missing from index** or that there is a
**wrong number of entries in index**, only the database's own look-up lists are
wrong. They can be rebuilt from your data. With Docker, from the folder that
holds `compose.yaml`, stop Homewick, copy the data folder first (see
[The simple way](#the-simple-way-stop-copy-start)), then:

```sh
docker compose stop homewick
docker compose run --rm --no-deps homewick node -e 'const D = require("better-sqlite3"); const db = new D("/data/homewick.db", { fileMustExist: true }); db.exec("REINDEX"); console.log(db.pragma("integrity_check", { simple: true }))'
```

With Node.js:

```sh
sudo systemctl stop homewick
cd /opt/homewick/server
sudo -u homewick node -e 'const D = require("better-sqlite3"); const db = new D("/var/lib/homewick/data/homewick.db", { fileMustExist: true }); db.exec("REINDEX"); console.log(db.pragma("integrity_check", { simple: true }))'
```

If the message names `hearth.db`, write `hearth.db` in place of `homewick.db` in
the command. If the command says it is `unable to open database file`, nothing
was changed: check the folder and file name in it.

If it prints `ok`, start Homewick again and press **Back up now**. If it prints
anything else, or the message was a different one, restore your newest good
backup (below). Either way, think about replacing the disk or SD card.

## Protecting backups with a passphrase

A built-in backup is normally an ordinary folder. Anyone who finds the disk can
open it, and with enough guesses on their own computer they can work out
everyone's PIN. If your backups go to a USB drive or another disk that could be
lost, stolen or passed on, you can have Homewick encrypt them.

It is **off** until an admin switches it on: **Settings → Backups → Protect
backups with a passphrase**. Choose a passphrase of at least 12 characters (four
or five words nobody would guess work well) and confirm with your PIN. Homewick
then shows a **recovery key**, once. Print it or write it down, and keep it away
from both the server and the backup disk.

> **If you lose both the passphrase and the recovery key, you lose the backup.**
> Nobody can open it: not you, and not Homewick. Either one alone is enough.

**What it protects.** A backup disk, or a copy of a backup, that ends up in
someone else's hands. Without the passphrase or the recovery key they can see
only when each backup was made, by which version, how big it is, and the number,
sizes and coded names of the files in it. They can't open the calendar, photos,
documents, names, PINs or keys.

**What it does not protect.**

- **Anyone who can get into the running server.** Homewick reads its own data
  there, so they can too. Backups run at night with nobody to type a passphrase,
  so the server also keeps the key to them.
- **A stolen server, or its own disk.** The data on it is not encrypted. If your
  backups are on that same disk, the passphrase adds nothing.
- **Copies you make yourself** with the methods further down this page. They are
  readable, and hold the server's key to your backups as well.
- **Backups you already have.** They stay as they are, and readable, until
  Homewick replaces them: about four weeks for the weekly ones, and longer for
  the two made before an update, which stay until later updates replace them. A
  deleted file can sometimes be read back from a disk, so if that worries you,
  start with a new or fully erased one.

**What stays the same.** The nightly backup, its checks, the weekly restoration
test and the backup before an update all carry on by themselves. Unchanged
photos still take no extra room. The weekly test uses the server's own key, so
it can't tell whether *you* still have the passphrase: check now and then that
you can find the recovery key.

**What is different.** Each file in the backup folder has `.enc` on the end of
its name, and `protected.json` takes the place of a readable `manifest.json`. The
Backups page marks these backups **Protected**. While a backup is being made or
checked, a readable copy of the database is kept inside the data folder and then
removed, so that folder needs room for one.

**Changing the passphrase** also gives you a new recovery key. Backups already
made still need the old passphrase or recovery key; the page marks them
**Earlier passphrase**. Keep the old one for as long as you keep those backups.
Homewick can no longer test them.

**Switching it off** makes new backups readable again. The protected ones still
need their passphrase or recovery key.

If Homewick made a backup protected and the copy in the backup folder no longer
is, it asks before restoring it. The command asks you to type `yes`. Restore it
only if you know why it changed.

**Restoring from Settings asks for the backup's passphrase or recovery key** and
leaves this setting as it is now: new backups go on using the passphrase you use
today.

**The restore command brings back the setting the backup was made with.** New backups then
use the passphrase and recovery key from that time, even if you have changed them
or switched protection off since. Or they are not protected, if they were not
then. The command says when this has changed. Put it right in **Settings →
Backups** straight away, above all if the old passphrase was lost or someone else
knows it.

If you go back to an older Homewick that doesn't have this setting, its new
backups are not protected, and it doesn't list the protected ones. Restore a
protected backup before you change to the older version.

For the technically minded: the key to the files is made at random. It is locked
once with the passphrase and once with the recovery key, using scrypt. Every file
is encrypted with AES-256-GCM in 64 KB pieces, each checked before it is used, so
a file that has been changed or cut short is refused. The format is described at
the top of `server/src/core/backup-protection.ts`.

## Restoring a built-in backup

There are two ways: from **Settings → Backups**, if that is switched on, or with
commands on the server. Pick the backup you want: usually the newest one, or the
last one made before things went wrong. The commands work even when Homewick itself
won't start.

### Restoring from Settings

In **Settings → Backups** an admin presses **Restore** beside a backup and
confirms with their PIN. Homewick checks the backup, stops, starts again and
restores it. That takes a minute or two, longer with many photos. Then everyone
signs in again.

- The household goes back to how it was then, photos and documents included.
  Everyone's PIN and role, the trusted devices, the wall displays and their
  settings, invites, the calendar feed addresses and the licence stay as they are
  now.
- Wall display layouts and panels come back from the backup. A panel is left out
  only if none of your wall displays may show that part of Homewick now.
- Sharing and consents switched off since the backup stay off: location sharing,
  showing whether someone is home, Homewick learning about a child, Ember's
  privacy note and allergy sharing, a child's approval to use Ember, and carers taken off
  someone's medicines. Location sharing is also off for anyone whose role
  (grown-up or child) differs from the backup.
- Limits set since the backup stay too: what a child or wall display can use in
  the smart home; who Ember is off for and what it may help with; the
  household's Ember and privacy switches, AI services, extra safety rules and
  blocked words; files taken back from the children; medicine names kept out of
  reminders; and whether a child may log their own doses.
- A Google Calendar disconnected, or moved to another account, since the backup
  needs connecting again. If sending to Google is off now it stays off, and
  calendars unticked since stay unticked.
- Someone removed since the backup comes back, is not an admin, and can't sign
  in until you send them a PIN reset link. Or remove them again.
- **The data it replaces is kept for 7 days**, in a folder called
  `restore/rollback-…` inside the data folder. The Backups page gives its exact
  name. To go back to it, use the commands below with that folder as the backup.
  Homewick deletes it after the 7 days. Every restore keeps its own, so several in a
  week take up more room.
- If the backup is [protected](#protecting-backups-with-a-passphrase), the page asks
  for its passphrase or its recovery key first. A wrong one changes nothing. Homewick
  then puts a readable copy inside the data folder, never on the backup disk, and
  removes it once the restore is done. It never writes down what you typed.
- If the backup is damaged or incomplete, comes from a newer Homewick, or there is
  no room for it beside the data you have, nothing is changed and the page says why.
- It can't be used if the photos or documents are on another disk than the rest of the
  data. See [If photos are on a disk of their own](#if-photos-are-on-a-disk-of-their-own).
- If the power goes, or the restored household won't start, Homewick puts back the
  data you had the next time it starts.
- At most three restores a day.

**Switching it on.** Restoring stops Homewick, so something must start it again:
`restart: unless-stopped` in `compose.yaml`, or `Restart=on-failure` in the systemd
service. The `compose.yaml` and `homewick.service` that come with 0.9.14 and newer
have that and switch the button on. If yours is older, nothing changes until
you add this line to `.env`:

```
HOMEWICK_RESTORE_IN_APP=1
```

Then run `docker compose up -d`, or `sudo systemctl restart homewick`. Leave it out
if you start Homewick by hand, or changed the restart line. If nothing starts
Homewick again it stays off, but your data is safe: start it yourself and it
finishes the restore. `HOMEWICK_RESTORE_IN_APP=0` switches it off.

Without it, the page has a **How to restore** button that shows the commands below
with the right names filled in.

### Docker

From the folder that holds `compose.yaml`, with the backup's name in
place of `homewick-backup-2026-12-07-023112`:

```sh
docker compose stop homewick
docker compose run --rm --no-deps --user root homewick \
  sh -c 'node --import tsx src/cli.ts restore /backups/homewick-backup-2026-12-07-023112 && chown -R node:node /data'
docker compose start homewick
```

(If your `compose.yaml` is from before 0.8.7, the service is called `hearth`: use
that in place of `homewick` in all three.)

The long command checks the backup, puts it in place of the data that was
there, and gives the files to the user Homewick runs as. See
[What the restore command does](#what-the-restore-command-does). Homewick
applies any newer database updates as it starts.

If the backup is protected, the command asks for its passphrase or its recovery
key. What you type is not shown. You can type the recovery key in capitals or
small letters, with or without the dashes. After three wrong tries it stops, and
nothing has been changed. An older backup may need an earlier passphrase.

### Node.js and systemd

```sh
sudo systemctl stop homewick
cd /opt/homewick/server
sudo env DATA_DIR=/var/lib/homewick/data node --import tsx src/cli.ts restore /var/lib/homewick/data/backups/homewick-backup-2026-12-07-023112
sudo chown -R homewick:homewick /var/lib/homewick/data
sudo systemctl start homewick
```

If `BACKUP_DIR` is set in `.env`, the backup is in that folder instead.

Then follow [Afterwards](#afterwards). To check a backup by hand on any
computer with `sqlite3`: `sqlite3 homewick.db 'PRAGMA integrity_check'` should
print `ok`, and `sha256sum` of each file should match `manifest.json`. (Not for a
protected backup: only Homewick can open that.)

## What is in the data folder

| Item | What it is |
| --- | --- |
| `homewick.db` | The database: the household, family members, events, lists, chores, bins, renewals, pets, trips, meals, gifts and wishlists, the home inventory and mortgage, money, vehicles, the smart-home set-up, saved places, notifications, settings, Ember's conversations — everything except the photo and document files themselves |
| `homewick.db-wal`, `homewick.db-shm` | Working files that sit beside the database once Homewick has run. They belong with `homewick.db` as it is at that moment (see below), so copy them along with it when Homewick is stopped — and never mix them with a `homewick.db` from another time |
| `photos/` | One folder per album. Each photo is stored three times: the original as it was uploaded (`….original.jpg` and so on), a screen-sized copy (`….display.webp`) and a thumbnail (`….thumb.webp`) |
| `backups/` | Homewick's own nightly backups, unless `BACKUP_DIR` puts them elsewhere (Docker Compose does). Leave it out of the copies below: `tar … --exclude=./backups` |
| `restore/` | Only after a restore from **Settings → Backups**: its record, and for 7 days the data it replaced. See [Restoring from Settings](#restoring-from-settings) |
| `before-restore-…/` | Only after a restore by hand: the data the restore replaced, kept until you delete it. See [Afterwards](#afterwards) |
| `attachments/` | Files attached to things in Homewick: receipts, warranties, manuals, booking confirmations, vet letters, policy documents, recipe photos. Each file is stored as it was uploaded, with a small preview image for pictures |
| `hearth.db`, `database-migration.json` | Only on installs from before 0.8.7: the original database, kept unchanged, and the record of it being copied to `homewick.db`. See [The database file](#the-database-file) |

That is all of it. There is nothing stored anywhere else, and nothing in the
cloud.

The `attachments/` folder only appears once someone has attached a file to
something. If it is there, it must be in every backup: the database remembers
that a receipt exists, but the receipt itself is in that folder.

The database also holds things that should stay private: the keys of any AI
providers you added in Settings, any Ticketmaster, Anthropic, DVLA or Google keys
saved in the app by an earlier version, the
access to each connected Google account, the token Homewick uses to talk to
Home Assistant, the secret part of your calendar link, the addresses of calendars
you subscribe to,
everyone's sign-ins, and the keys Homewick uses to send notifications to your
phones. **Treat a backup as carefully as you treat Homewick itself.**

### The database file

Before 0.8.7 the database was called `hearth.db`. The first time 0.8.7 or later starts on a data folder that only
has `hearth.db`, it:

1. checks `hearth.db` with SQLite's integrity check, and that there is room for a copy;
2. copies it with SQLite's own backup command (so changes still in `hearth.db-wal` are included), and checks the
   copy: integrity, every table's row count and the list of database updates must all match;
3. writes `database-migration.json` (when, and `hearth.db`'s size and SHA-256), then puts the copy in place as
   `homewick.db` in one step.

`hearth.db` is never changed or deleted: it stays as the copy's original, which is also what an earlier release
opens if you go back to it. If anything fails, nothing is changed and Homewick does not start; the log says why.
Before it updates the database, the new version also makes its usual verified **Before updating to 0.8.7** backup.

On later starts Homewick uses `homewick.db`, but only while `hearth.db` is still exactly the file it copied. It
does not start, and changes nothing, if:

- **both files are there with no record of a copy** (for example, an old `hearth.db` restored by hand beside a
  `homewick.db`), or
- **`hearth.db` has changed since the copy**, because an earlier release was run on it after updating.

It never picks one for you, so a new or empty `homewick.db` can never stand in for your household. The log
says which file is which. Move the one you don't want out of the data folder (keep it somewhere safe, don't
delete it) and start again: with `homewick.db` moved aside, `hearth.db` is copied afresh.
Everyone is then signed out, and trusted devices, family members, roles and PINs are as `hearth.db` has them, so check
**Settings → Trusted devices** and **Settings → Family** afterwards.

Once you are happy with 0.8.7 or later you can keep `hearth.db` as an extra copy or move it out of the data
folder yourself; Homewick never removes it. It is not included in Homewick's own backups.

### Why you cannot just copy the folder while Homewick is running

Homewick's database is SQLite running in what is called "write-ahead" mode. New
changes are written first to the `homewick.db-wal` file and folded into
`homewick.db` a little later. If you copy the files while Homewick is running you
can catch them mid-change — a `homewick.db` from one moment and a `-wal` from
another — and the copy may be missing recent changes or, occasionally, be
unreadable.

Photos and attachments are different: each file is written once and never
changed, so they are always safe to copy.

So there are two safe ways to back up:

1. **stop Homewick, copy the folder, start Homewick** — simplest, and the one to
   use if in doubt; or
2. **ask SQLite for a consistent copy of the database** while Homewick carries
   on, then copy the photos and attachments.

## Where the data folder is

| How you installed | Data folder |
| --- | --- |
| Docker Compose (the default) | A Docker volume called `homewick-data`, shown as `<folder>_homewick-data` by `docker volume ls`. Inside the container it is `/data`. With a `compose.yaml` from before 0.8.7: `hearth-data`, shown as `<folder>_hearth-data` |
| Docker Compose with a folder instead of a volume (the `./data:/data` option in `compose.yaml`) | The `data` folder next to `compose.yaml` |
| Node.js with the systemd unit from `deploy/homewick.service` | `/var/lib/homewick/data` (`/var/lib/hearth/data` if you installed before 0.8.7) |
| Node.js started by hand with `npm start` | The `data` folder inside the Homewick folder, unless `DATA_DIR` says otherwise |

If you are not sure, it is the folder that contains `homewick.db` (or `hearth.db`, before 0.8.7).

## The simple way: stop, copy, start

Homewick is only off for as long as the copy takes — usually well under a
minute unless you have a very large photo collection. Phones show their last
view in the meantime and catch up when it is back.

### Docker

Run these from the folder that holds `compose.yaml`:

```sh
mkdir -p backups
docker compose stop homewick
docker compose run --rm --no-deps --user root \
  -v "$PWD/backups:/backup" \
  homewick tar czf "/backup/homewick-$(date +%F).tar.gz" -C /data .
docker compose start homewick
```

The third command starts a throwaway container that can see Homewick's data and
packs all of it into one file, `backups/homewick-2026-12-06.tar.gz` (with
today's date). The file belongs to `root`, so use `sudo` if you need to move
or delete it.

If you chose the `./data:/data` option, it is simpler still:

```sh
docker compose stop homewick
sudo tar czf "homewick-$(date +%F).tar.gz" -C data .
docker compose start homewick
```

### Node.js and systemd

```sh
sudo systemctl stop homewick
sudo tar czf "homewick-$(date +%F).tar.gz" -C /var/lib/homewick/data .
sudo systemctl start homewick
```

If you run Homewick by hand, stop it (Ctrl+C), copy the `data` folder, and start
it again.

## Backing up without stopping Homewick

If you would rather not stop Homewick — or want a backup every night without
thinking about it — let SQLite make the database copy. SQLite's own "backup"
command produces a complete, consistent `homewick.db` even while Homewick is
writing to the original.

### Node.js and systemd

Install the SQLite command-line tool once:

```sh
sudo apt install sqlite3
```

Then, for each backup:

```sh
sudo mkdir -p /var/backups/homewick
sudo sqlite3 /var/lib/homewick/data/homewick.db ".backup '/var/backups/homewick/homewick.db'"
sudo cp -a /var/lib/homewick/data/photos /var/backups/homewick/
[ -d /var/lib/homewick/data/attachments ] && sudo cp -a /var/lib/homewick/data/attachments /var/backups/homewick/
```

The first command is the safe database copy; the second copies the photos and
the third copies the attachments (it does nothing if nobody has attached a
file yet). `/var/backups/homewick` now holds a complete backup — a `homewick.db`,
a `photos` folder and, if you have any, an `attachments` folder. There are no `-wal` or `-shm` files beside this copy, which
is exactly right: SQLite has already folded everything into the one file.

(`cp -a` copies every photo every time. If you have `rsync` installed,
`sudo rsync -a --delete /var/lib/homewick/data/photos/ /var/backups/homewick/photos/`
copies only what has changed; do the same for `attachments/`.)

### Docker

The container does not include the `sqlite3` tool, but Homewick's own database
library can do the same job. Run these from the folder that holds
`compose.yaml`:

```sh
mkdir -p backups/latest
docker compose exec homewick node -e "require('better-sqlite3')('/data/homewick.db', { readonly: true }).backup('/tmp/homewick.db').then(() => console.log('Database copied'))"
docker compose cp homewick:/tmp/homewick.db backups/latest/homewick.db
docker compose cp homewick:/data/photos backups/latest/
docker compose exec homewick test -d /data/attachments && docker compose cp homewick:/data/attachments backups/latest/
docker compose exec homewick rm /tmp/homewick.db
```

The second command makes the safe copy inside the container, the third and
fourth bring the database copy and the photos out to `backups/latest`, the
fifth brings the attachments out if there are any, and the last one tidies
up.

## Doing it automatically

A backup you have to remember is a backup that stops happening. Put the
commands in a small script and let the computer run it every night.

For the Docker route, save this as `backup.sh` in the Homewick folder (next to
`compose.yaml`):

```sh
#!/bin/sh
# Nightly Homewick backup: stop, archive the data, start again, keep 14 days.
set -e
cd "$(dirname "$0")"
mkdir -p backups
docker compose stop homewick
docker compose run --rm --no-deps --user root \
  -v "$PWD/backups:/backup" \
  homewick tar czf "/backup/homewick-$(date +%F).tar.gz" -C /data . || status=$?
docker compose start homewick
find backups -name 'homewick-*.tar.gz' -mtime +14 -delete
exit "${status:-0}"
```

Make it runnable with `chmod +x backup.sh`, try it once by hand with
`sudo ./backup.sh`, then schedule it. Run `sudo crontab -e` and add a line
such as:

```
15 3 * * * /home/pi/homewick/backup.sh
```

(Use the real path to your Homewick folder.) That runs at a quarter past three
every morning. The script starts Homewick again even if the archive step fails.

For the Node.js route the script is the commands from
[above](#nodejs-and-systemd-1), scheduled the same way.

## Looking after the copies

- **Keep a copy somewhere else.** A backup on the same disk as Homewick does not
  survive that disk failing. Copy it to a USB drive, a NAS, another computer,
  or a cloud drive you trust. Many NAS boxes and tools such as `rsync` or
  `rclone` can do this on a schedule.
- **Remember what is inside.** The backup holds your family's calendar,
  photos and paperwork, plus the secrets listed [above](#what-is-in-the-data-folder). If it
  is going to someone else's computer — a cloud drive, say — encrypt it first.
  Homewick can do that for [its own backups](#protecting-backups-with-a-passphrase).
  For a copy you made yourself, `gpg -c homewick-2026-12-06.tar.gz` asks for a passphrase and
  writes an encrypted `homewick-2026-12-06.tar.gz.gpg`; upload that one.
- **Once a week is plenty for most families.** Nightly is better if you add a
  lot of photos.
- **Test it once.** A backup is only proven when it has been restored. The
  restore steps below work just as well on a spare computer, and take ten
  minutes.

## If a backup is lost or stolen

**If every backup on the disk was protected with a passphrase**, and neither the
passphrase nor the recovery key was with it, nobody can read them. Make a new
copy on another disk, and you are done.

**A disk you used before you set the passphrase probably also holds older,
readable backups.** The weekly ones stay for about four weeks, and the ones made
before an update can stay for months. Copies you made yourself are readable too.
If you are not sure, work through the list.

**If any of them was not protected**, or the passphrase or recovery key was lost
with the disk, act as if someone has read everything in it. They can't sign in to your Homewick
with it: a new phone or computer still has to be approved by an admin, and the
backup holds nothing that passes for one of your devices. The rest of it needs
some work, soonest first:

- [ ] **Google.** Everyone who connected their own Google account does this:
      Settings → Calendars → **Disconnect**. Then look at
      [myaccount.google.com/connections](https://myaccount.google.com/connections)
      and check that Homewick has gone. If it is still there, remove it: when
      Homewick can't reach Google, or isn't running, the old access still works.
      Then connect again.
- [ ] **Home Assistant.** In your Home Assistant profile, under **Security →
      Long-lived access tokens**, delete the one Homewick uses. Create another
      and put it in Homewick.
- [ ] **Your AI provider's key**, if you added one under Settings → Ember AI.
      Cancel the old key on the provider's website, then enter a new one there.
- [ ] **Other keys saved in the app** by an earlier version. **Settings → Integrations →
      Saved keys** lists them: Ticketmaster, Anthropic, DVLA and Google Calendar. Cancel
      the old key on the provider's website, put a new one in `.env`
      ([how](INTEGRATIONS.md#setting-up-on-your-own-server)), then remove the saved one.
      For Google, make a new secret in Google Cloud under **Clients**, use it with the
      same client ID, and delete the old secret there.
- [ ] **Keys in `.env`** are not in Homewick's own backups. Change them too if you kept
      a copy of `.env` with the lost backup.
- [ ] **PINs.** Settings → Family: open each person and choose **Send a PIN reset
      link**, or set a child's PIN there. Change your own under Settings → Me. A
      PIN can be worked out from a backup, so if anyone uses the same number for
      a phone, a bank card or an alarm, change it there too.
- [ ] **Private calendar links.** Settings → Private calendar links: make a new
      link for each one, and put it into the calendar apps that use it. The old
      links stop working at once.
- [ ] **Calendars you subscribe to by a private address**, such as a Google
      calendar's secret address or one from a school or club. Anyone who has the
      address can read that calendar. Reset it where it came from, then put the
      new address in Homewick under Settings → Calendars.
- [ ] **Notifications.** On each phone, switch them off and on again under
      Settings → Notifications, so the details in the backup are no use.
- [ ] **What was in the documents and photos.** Policy numbers, booking
      references, copies of passports, addresses, where the spare key is kept.
      Tell your bank or insurer if something there could be misused.
- [ ] **The other backups.** Set a passphrase, or change it (see
      [Protecting backups with a passphrase](#protecting-backups-with-a-passphrase)),
      press **Back up now**, and start again on a new disk.

## Restoring

This is for a `.tar.gz` or a folder you copied yourself. (For one of Homewick's
own backups, see [Restoring a built-in backup](#restoring-a-built-in-backup).)

Restoring replaces what is in the data folder with the contents of the backup
(who can get in is treated as described under [Afterwards](#afterwards)). **Homewick must be stopped while you do it** — it keeps settings in
memory while it runs, and would carry on writing to files you are trying to
replace.

### What the restore command does

1. It unpacks the backup into a temporary folder beside your data.
2. It checks that copy. The file must open and be complete. It must hold a
   Homewick database that passes SQLite's integrity check and is not from a
   newer Homewick than yours. One of Homewick's own backups must also match its
   manifest. If the backup is protected, it asks for the passphrase or recovery
   key first, and decrypts it in that temporary folder.
3. Only then does it move your current data into a folder called
   `before-restore-<date>-<time>`, inside the data folder, and put the backup in
   its place. Homewick's own `backups` folder stays where it is.

**If the file name or the passphrase is wrong, or the backup is damaged or
incomplete, it says so and your data stays exactly as it was.** Start Homewick again and it carries on
as before.

There must be room for the backup beside the data you have now. The command works
that out before it unpacks anything.

If the backup's database lists photos or documents that are not in the backup, the
command says how many. The rest is still restored.

If it says "Operation not permitted" or "Permission denied" with Docker, your
`compose.yaml` may have `cap_drop: [ALL]` without the `cap_add` line that belongs
with it. See [Troubleshooting](INSTALL.md#troubleshooting).

The command also signs everyone out, and keeps who can get in as described under
[Afterwards](#afterwards). After restoring a backup from an older release, start
Homewick before you run any other command on the server, such as `reset-pin`.

The command came after 0.9.9. If yours prints a list of other commands, or says
there is no Homewick database, it is older. With Docker, put
`HOMEWICK_TAG=latest` in front of two commands: `docker compose pull homewick`,
then the `docker compose run` line. With Node.js,
[update](INSTALL.md#nodejs-route) first.

### Docker

From the folder that holds `compose.yaml`, with the backup file in
`backups/`:

```sh
docker compose stop homewick
docker compose run --rm --no-deps --user root \
  -v "$PWD/backups:/backup" \
  homewick sh -c 'node --import tsx src/cli.ts restore /backup/homewick-2026-12-06.tar.gz && chown -R node:node /data'
docker compose start homewick
```

Change the file name to the backup you want. The `chown` at the end makes sure
Homewick is allowed to read and write the files.

If your backup is a `homewick.db` with `photos` and `attachments` folders rather than a
`.tar.gz` (the "without stopping" method), put them in `backups/latest` and
use this as the middle command instead:

```sh
docker compose run --rm --no-deps --user root \
  -v "$PWD/backups:/backup" \
  homewick sh -c 'node --import tsx src/cli.ts restore /backup/latest && chown -R node:node /data'
```

### Node.js and systemd

Give the full path of the backup file:

```sh
sudo systemctl stop homewick
cd /opt/homewick/server
sudo env DATA_DIR=/var/lib/homewick/data node --import tsx src/cli.ts restore /home/pi/homewick-2026-12-06.tar.gz
sudo chown -R homewick:homewick /var/lib/homewick/data
sudo systemctl start homewick
```

For a backup made of `homewick.db` and the `photos` and `attachments` folders, give the folder instead:

```sh
sudo env DATA_DIR=/var/lib/homewick/data node --import tsx src/cli.ts restore /var/backups/homewick
```

### Afterwards

- Open Homewick and check the calendar and a photo album look right.
- Your household's records are as they were when the backup was taken. Anything
  added since then is gone.
- **Everyone is signed out** and signs in again with their PIN. Wall displays
  sign themselves back in.
- **Over the household you were running** (one of your current admins is in the
  backup), trusted devices, PINs, roles, invites, wall displays and calendar feed
  addresses stay as they were just before the restore. Sharing, consents and
  limits switched off since the backup stay off, as listed under
  [Restoring from Settings](#restoring-from-settings). Wall display layouts and
  panels come back from the backup; a panel is left out only if none of your wall
  displays may show that part of Homewick now. Someone removed since comes back,
  is not an admin, and can't sign in until you send them a PIN reset link. Or
  remove them again.
- **Otherwise** (a new install, a damaged database, or none of your current admins
  in the backup), they are as the backup has them. Unused invite and PIN reset
  links stop working and the family calendar gets a new address: add it to
  calendar apps again. Check **Settings → Trusted devices**, **Settings →
  Family** and **Settings → Private calendar links**, remove anything that should
  no longer get in, and change any PIN that others may know.
- If you [protect backups with a passphrase](#protecting-backups-with-a-passphrase),
  and you used the restore command, new ones use the passphrase that was in use when
  this backup was made, not one you set later. Change it in **Settings → Backups** if
  you need to.
- Anyone added after the backup needs adding and inviting again.
- The data you replaced is still in the `before-restore-…` folder inside the
  data folder (the restore command printed its name). To go back to it, run the
  restore again with that folder as the backup. That folder keeps its own people,
  PINs, roles and trusted devices. Devices removed and links ended or replaced
  since stay that way.
- Once you are happy, delete that folder. It takes up room, and it holds your
  family's information. With Docker:
  `docker compose exec homewick sh -c 'rm -r /data/before-restore-*'`. With
  Node.js: `sudo sh -c 'rm -r /var/lib/homewick/data/before-restore-*'`.

### If a restore stops part-way

A power cut in the middle of a restore does not lose anything. Your data is only
ever moved to another folder, never deleted. The next time Homewick starts, before
it does anything else, it puts back what was there before. Then restore again.

If it can't do that by itself, Homewick does not start. (It would look like a new,
empty household.) Its log says so, and says where your data is. **Don't delete
anything.** Run the restore command again, with the backup you wanted. It puts the
earlier data back first if it can, and otherwise keeps every file it finds in the
new `before-restore-…` folder.

### If photos are on a disk of their own

This is for you only if you put `photos` (or `attachments`) inside the data folder on
another disk: with an extra line under `volumes:` such as
`- /mnt/usb/photos:/data/photos`, or by mounting a disk there. A restore can't move a
disk aside, so it says that part of the data folder is a disk of its own, and changes
nothing. Take the disk away first, restore, then copy the photos onto it.

The disk that holds `homewick.db` needs room for the whole backup while you do this. If
it is too small, restore into a new, empty data folder on the bigger disk instead, and
use that as the data folder from then on, photos and all.

With Docker:

1. Run `docker compose stop homewick`.
2. In `compose.yaml`, put a `#` in front of the extra volume line.
3. Restore with the long `docker compose run` command from the steps above, but don't
   start Homewick yet.
4. Copy the restored photos onto the disk, with your own folder in place of
   `/mnt/usb/photos`:

   ```sh
   docker compose run --rm --no-deps --user root -v /mnt/usb/photos:/disk \
     homewick sh -c 'cp -a /data/photos/. /disk/ && rm -r /data/photos'
   ```

5. Take the `#` out again and run `docker compose up -d homewick`.

With Node.js and systemd, for a disk that `/etc/fstab` mounts at
`/var/lib/homewick/data/photos`:

1. Run `sudo systemctl stop homewick`, then `sudo umount /var/lib/homewick/data/photos`.
2. Restore with the `restore` and `chown` commands from the steps above, but don't start
   Homewick yet.
3. Copy the restored photos onto the disk, and start Homewick:

   ```sh
   cd /var/lib/homewick
   sudo mv data/photos photos-restored
   sudo mkdir data/photos
   sudo mount /var/lib/homewick/data/photos
   sudo cp -a photos-restored/. data/photos/ && sudo rm -r photos-restored
   sudo systemctl start homewick
   ```

The photos that were on the disk stay there, including any added since the backup,
which Homewick no longer shows. For attachments, do the same with `attachments` in place of
`photos`. If `photos` is a link to another disk, there is nothing to unmount: restore
with the commands, copy the photos to the disk, and make the link again.

## Moving to a new machine

Moving Homewick is a backup on the old machine and a restore on the new one.

1. **Install Homewick on the new machine**, following [INSTALL.md](INSTALL.md),
   but stop before setting up a household — do not go through the "Welcome to
   Homewick" screen. With Docker, `docker compose up -d --build` followed by
   `docker compose stop homewick` leaves you with an empty, stopped install.
2. **Copy your settings file.** Bring `.env` across from the old machine (and
   `deploy/Caddyfile` if you use Caddy). The backup does not hold it: without it, the
   integrations whose keys are set there stop working.
3. **Back up the old machine** using
   [the simple way](#the-simple-way-stop-copy-start), and **leave Homewick
   stopped there** so nobody adds anything to the old copy while you move.
4. **Copy the backup file** to the new machine — on a USB stick, or with
   `scp homewick-2026-12-06.tar.gz pi@new-machine:homewick/backups/`.
5. **Restore it** on the new machine using the steps
   [above](#restoring), and start Homewick.
6. **Point everyone at the new machine.**
   - If Homewick keeps **the same address** — the same domain name, or the same
     Tailscale machine name — phones and displays stay trusted. People sign in
     again with their PIN, wall displays come back by themselves, and
     notifications carry on once signed in. Add the family calendar link to
     calendar apps again from **Settings → Calendars**.
   - If **the address changes**, update `PUBLIC_URL` in `.env` and restart
     Homewick. Phones treat a new address as a new app: open the new address on
     each phone, install it again, and switch notifications back on under
     **Settings → Notifications**. The quickest way to sign everyone in is a
     fresh invite for each person (**Settings → Family**). Pair the wall
     display again under **Settings → Wall display**, and replace the calendar
     link in any calendar app that subscribes to Homewick
     ([PHONES.md](PHONES.md#seeing-homewick-events-in-google-calendar)).
7. **Check, then retire the old machine.** Once you are happy, delete the old
   data — remember it contains your family's information — and set up the
   backup routine on the new machine.

The backup works across different kinds of computer: a backup taken on a
Raspberry Pi restores on an ordinary PC and the other way round, and between
the Docker and Node.js routes.

## What is not in the data folder

A few things live outside it and are worth keeping a copy of, though none of
them hold family data:

- **`.env`** — your `PUBLIC_URL` and the keys for your optional integrations
  (Google Calendar, Ticketmaster, DVLA, Anthropic). Keep the copy private.
- **`deploy/Caddyfile`**, if you use Caddy. (Caddy's certificates live in its
  own Docker volumes and do not need backing up — Caddy fetches new ones.)
- **Any changes you made to `compose.yaml`.**

The Homewick program itself does not need backing up: it can always be
downloaded again.
