# Household security

How Homewick keeps one household's information to that household: parent
PINs, trusted devices, wall displays and recovery. Everything here is enforced
by the server on every request; the app only explains it.

- [Who can do what](#who-can-do-what)
- [PINs](#pins)
- [Trusted devices](#trusted-devices)
- [Plain http addresses](#plain-http-addresses)
- [Wall displays](#wall-displays)
- [Recovery](#recovery)
- [Updating an existing household](#updating-an-existing-household)
- [Reverse proxies](#reverse-proxies)
- [Calendar feeds](#calendar-feeds)
- [The demo household](#the-demo-household)
- [Other protections](#other-protections)
- [Known limits](#known-limits)

## Who can do what

| | Admin (parent) | Grown-up | Child | Wall display |
|---|---|---|---|---|
| Use the household's areas | yes | yes | not grown-ups-only areas | dashboard only, read-mostly |
| Approve, pair or remove devices | yes, with PIN | no | no | no |
| Rename a device | yes | no | no | no |
| Add or remove someone, invite, PIN reset links | yes, with PIN | no | no | no |
| Set or remove a child's PIN, change roles | yes, with PIN | no | no | no |
| Security settings (children's PINs required) | yes, with PIN | no | no | no |
| See, copy, reset or switch off calendar feed addresses | yes (changes with PIN), every plan | no | no | no |
| Download the household export | yes, with PIN | no | no | no |
| Switch nightly backups off, restore a backup, set or remove the backup passphrase, or let a wall display show more areas | yes, with PIN | no | no | no |
| Keep fewer backups, or keep Ember chats, deleted things or the activity log for less time | yes, with PIN | no | no | no |
| Disconnect Home Assistant | yes; with PIN if its set-up is deleted too | no | no | no |
| Add, change or remove the AI service Ember uses | yes; with PIN if it weakens the content check for children | no | no | no |
| Make Ember less protective of children: remove a blocked word, lift a restricted category, weaken the content check, raise message allowances where there are children, or give children a tool, area or cloud AI back | yes, with PIN | no | no | no |
| Change or remove their own PIN | with current PIN | with current PIN | with current PIN | — |
| See offers and deals | yes | yes | no | yes, never codes |
| Turn on a child's location sharing, or learning about a child | yes | no | no (the child can turn either off) | no |

"With PIN" means the admin types their own PIN for that action, in the same
request (`parentPin`). Being signed in is not enough, so a phone left unlocked
cannot be used to let a new device in or add a person. Approving a device never
creates a person, and adding a person never approves a device: they are
separate decisions.

Changes to nightly backups being on or off or protected with a passphrase, restoring a
backup from Settings, the areas a wall display may show,
the Home Assistant connection being removed and the AI service are recorded in
the activity log (admins only), with who made them. Keys and tokens are never
recorded. When nightly backups are switched off, the other admins also get a
notification. Keeping fewer backups, or keeping Ember chats, deleted things or
the activity log for less time, is recorded too, and the other admins are told.

Only admins approve devices. A grown-up who is not an admin cannot, even with an
admin's PIN; an admin can make them an admin (Settings → Family, with the
admin's PIN), which takes effect on their next request, and so does taking it
away.

## PINs

- Parents and other grown-ups: **6 to 12 digits**, and not easy to guess.
  Refused: common PINs (123456, 654321, 696969, …), one digit repeated, runs in
  either direction (123456, 135791, 975319), repeated blocks (121212, 123123),
  PINs made of two digits, mirrored runs, the birthday of anyone in the
  household (DDMMYY, MMDDYY, YYMMDD, the 8-digit forms, and month with year),
  and obvious dates: any whole date with a four-digit year (15032014,
  20140315) and any month with a four-digit year (032014, 201403), for years
  1900 to 2099. Other six-digit day-month-year dates are allowed unless they
  are a household birthday: refusing them all would rule out about one
  six-digit PIN in twelve, most of them nobody's date. The obvious-date rule
  rules out under 0.5% of six-digit PINs.
- Children: optional unless the household requires them; 4 to 12 digits; a
  parent chooses. Where they are required, a child without one is signed out and
  needs a PIN or a sign-in link from an admin.
- A grown-up who is made a child, after a week or more as a grown-up or after
  signing in or setting a PIN as one, still chooses their own PIN: an admin sends
  a reset link rather than setting or removing it.
- Stored as scrypt (N = 2^14, r = 8, p = 1) with a random 16-byte salt per PIN.
  The PIN itself is never stored, logged or shown, including in the activity
  log. Nobody, including an admin, can see anyone's PIN.

### Wrong PINs

Every wrong PIN is counted three ways, and the counts are kept in the
database, so restarting the server forgets nothing.

| What is counted | Limit | Then |
|---|---|---|
| One person, on one device | 5 wrong in 15 minutes | that person is paused on that device for 1 minute, doubling each time, up to 1 hour |
| One person, on one device, in a day | 20 wrong | that person's PIN is **blocked on that device for a day**, and the admins are told |
| One person, on every device | 15 wrong in 15 minutes; each device counts only until its own first pause | that person is paused everywhere for 5 minutes, doubling, up to 1 hour |
| One device, whoever it tries | 15 wrong in 15 minutes | all PIN entry on that device is paused for 5 minutes, doubling, up to a day |
| Asking from a device nobody has approved (name and PIN) | 5 wrong per connection in an hour, 5 per person | paused 15 minutes, doubling, up to a day |
| … across every connection | 120 wrong in an hour | that way in is paused for 5 minutes (it does not grow) |
| Typing pairing codes | 5 wrong per parent session | paused 5 minutes |
| One invite link, from a device nobody has approved | 5 wrong in all | the link stops working |
| Wrong setup codes on a new household | 10 per connection in an hour, 100 overall | refused for the rest of the hour. At 100 overall, a code Homewick made, or your own of 16 characters or more, is still accepted |

This applies to signing in, step-up on a wall display, and confirming a
security action. A right PIN ends the run of wrong ones, but it does not
shorten the next pause or reset the day's count: signing in between guesses
buys nothing. Both are forgotten after a day with no wrong PINs. Trying again
during a person's pause does not make it longer.

Because the first count is per device, a child at the wall display or on a
tablet cannot pause a parent on the parent's own phone. A PIN that is blocked
on one device still works on the person's other devices. An admin can end a
block early by sending that person a **PIN reset link** (Settings → Family); a
new PIN chosen with a link clears their counts.

The limits for unapproved devices are kept separately, so someone who only
knows the address cannot lock a parent out of their own phone. An unknown name
and a wrong PIN get the same answer after the same amount of work, whether or
not that person is paused. A right name and PIN can ask ten times an hour per
connection and per person. A connection is one IPv4 address or one IPv6 /64.
Pairing codes that nobody types in have their own ceiling (200 waiting at once,
plus 20 kept for devices on the home network) and never use up the 30 requests
that can wait for a parent's answer.

## Trusted devices

A household's address (for example `ralph.homewick.app`) never grants access
by itself. A browser, phone app or wall display must be approved by an admin
before it can sign anyone in or see anything about the household. Until then
`/api/auth/status` answers with no household name, no people, no colours and no
data, and every other route answers `401`. An invite or PIN reset link is
different: opening one shows the household's name and, if the link was made for
a particular person, their name.

### How a new device asks

1. **Pairing code.** The device shows an 8-character code (`XXXX-XXXX`, letters
   and digits that cannot be confused; about 8.5 × 10^11 possibilities). An
   admin types it in **Settings → Trusted devices → Add a device** on a device
   that is already trusted, and confirms with their PIN. The code works once,
   for 10 minutes. Code requests are not listed anywhere: only the person
   holding the device knows the code.
2. **Name and PIN.** Someone in the household types their name and PIN on the
   new device. That does not sign them in: it creates a request (valid 60
   minutes), and every admin gets a notification. An admin approves or turns
   it down in **Settings → Trusted devices**, with their PIN.
3. **Invite or PIN reset link.** Opening one on a device that is not trusted
   creates a request in the same way. A "someone new" invite carries the role
   the admin chose when making it (grown-up or child); the person joining
   cannot change it, and an older invite without one makes a child. The
   request shows that role, and turning it down also removes the person the
   join made (signing them out anywhere they signed in meanwhile). The same goes
   if they ask again by name and PIN before any device of theirs has been
   approved or they have signed in anywhere. The screen
   that shows one person's link (**Settings → Family**) also lists that person's
   requests, and answers them in the same way: the admin's PIN is asked for
   again. If the link gave them their first PIN and the request was turned down
   or ran out, **Make a new link** there makes a PIN reset link, so a PIN chosen
   by whoever opened the first one stops working once the new one is chosen. Once
   that screen is closed, **Send a PIN reset link** (the pencil) does the same
   for a grown-up.

Once a request made with a name and PIN, or with an invite link, is approved,
the person who asked is signed in on that device when it collects its
credential: they proved who they are when asking.
4. **An old wall display link** (from before this version) creates a display
   request in the same way.

Only two things trust a device without an admin on another device: the
first-run setup (the household's first device) and a
[recovery link](#recovery) printed by the server's command line.

### While it waits

A waiting device holds one live connection open (`/api/stream/device`) and is
told the moment its request is approved, turned down, cancelled or runs out. It
is told only that: no name, no household details and no credential. The connection
only opens for a browser that has made a request, and only for its own request. A
browser can hold three, and a household's server 300 in all.

If the connection cannot be made, the device asks for its status instead: about
every 4 seconds for the first minute, every 10 seconds up to ten minutes, every
30 seconds up to an hour, then once a minute. A page nobody is looking at stops
asking, closes its connection and checks once when it is opened again. (A wall
display goes on waiting, because some kiosk browsers always say the page is
hidden.) How many devices may ask, and how long a code or request lasts, are the
same either way.

### What the device holds

On approval the device collects, once, a random 256-bit credential in an
`HttpOnly`, `SameSite=Strict` cookie (`homewick_device`, `Secure` over HTTPS
and always on the `PUBLIC_URL` address when that is `https://`, 400 days,
renewed each time the app starts on that device). The server keeps only its SHA-256 hash. It
must collect it within 24 hours of approval; the request token it used is
spent in the same database statement, so it cannot be replayed.

Sessions are tied to the device they started on. A session cookie or bearer
token copied to another browser does not work there on its own: it needs that
device's credential too. Someone who copies **both** can use Homewick as that
person. Signing out ends that sign-in; removing the device stops the copy
being trusted at all. A browser sends both with every request, so what keeps
them private is `https://` (see
[Plain http addresses](#plain-http-addresses)). A device is never recognised
by its name, user agent, fingerprint, local storage or address, so Homewick
cannot tell such a copy from the real device.

### Settings → Trusted devices (admins)

Shows each device's name and type, when and how it was approved and by whom,
when it was last used, who is signed in on it, requests waiting, devices turned
down or removed in the last 30 days, and recent device activity. Actions:
approve, turn down, add with a code, pair a wall display, rename, remove one,
remove all others (wall displays stay unless asked). Tokens and hashes are
never sent to the browser.

Removing a device takes effect on its next request: its credential and every
session on it are deleted, its live updates are cut off, and its push
notifications stop. Removing a device keeps everyone's information.

Removing a person signs them out everywhere. A phone or computer they asked to
add, or signed in on, is no longer trusted, unless a grown-up or a child with a
PIN uses it too. A child without a PIN does not count. A phone they added with a
code that only such children use stays trusted. Homewick names the devices that
are still trusted. Wall displays stay on, and the other admins are told to check
any that the person set up.

Anyone signing out can tick **Forget this device too**, and **Forget them too**
when signing out their other devices. A forgotten device has to be approved
again. Forgetting someone else's device, or one that someone else uses as well,
takes an admin and their PIN, unless it is the one in your hand. The only device an admin can approve others
from cannot be forgotten. A device that is signed out but not forgotten stays
trusted, so a child with no PIN can still sign in on it.

Two admins answering the same request at the same moment: exactly one answer
counts (the database update only applies to a request still pending), and the
other is told it has already been answered.

## Plain http addresses

Homewick works on a plain `http://` address, such as
`http://raspberrypi.local:4000`, but nothing sent to that address is
encrypted. Someone on the same network who can read its traffic (a guest with
the right tools, or a hacked camera or smart plug) could read:

- PINs as they are typed, on a phone, a computer or a wall display;
- the session and device cookies, which together let them use Homewick as that
  person from their own computer;
- whatever Homewick shows.

They have to be on your network already, or somewhere between you and
Homewick. Trusted devices do not stop this, because the copy carries the
device's own credential. An `https://` address does. `http://localhost` is
fine too: it never leaves the computer.

So set up `https://` first, before you choose PINs and add phones: see
[INSTALL.md](INSTALL.md#https-needed-for-phones). Admins who open Homewick over
http see a reminder on Today, which they can put away for a week at a time.
Homewick itself keeps working over http, but phones cannot install it there, and
notifications and location sharing do not work.

If you have been using http and move to `https://`:

1. Open Homewick at the new address and approve your devices there.
2. In **Settings → Trusted devices**, remove the devices approved before the
   move, wall displays included (the list shows when each was approved). Until
   then, a sign-in copied earlier could still work. If only `http` changed to
   `https` and the name stayed the same, browsers keep their old approval:
   remove those devices too and approve them again. A device cannot remove
   itself, so do your own from another admin's device, or from a second device
   of yours.
3. Ask everyone to choose a new PIN (Settings → Me → PIN).
4. Close the plain address if nothing needs it: see the `ports:` notes in
   `compose.yaml`.

## Wall displays

A display pairs with a code like any device ("Set up as a wall display" on the
screen, **Pair a wall display** in settings) and gets a display-only
credential. It shows the dashboard for the display settings it was paired to.
Nobody can sign in on it; it cannot see the family list (it gets names and
avatars for what it shows, never birthdays), approve anything,
change settings, or reach grown-ups-only areas, private settings or API keys.
When pairing it, the admin says where the screen is (hallway, kitchen or living
room, or private room). The server refuses it every area that does not suit that
place and is not on its own panels. The kitchen choice is made unless the admin
picks another, and leaves out trips and the emergency page. Displays paired
before this question was asked can read every area that is not for grown-ups
only, until an admin changes that in **Settings → Wall display**, which says
what each display can see. Letting a display see more needs the admin's PIN,
whether by its place, its areas or its own panels. Changing the layouts that
displays share does not. A display that was given a place can then see the
areas of the new panels, and that is recorded in the activity log. A display
whose areas were chosen by hand never sees more that way.
It is not sent the notes the family writes on events, trips, pets, the bucket
list, lists, bins, meals, food in the kitchen or photo albums. The emergency
page is the exception: a display that may see it can read the note beside a
number unless the number is marked for grown-ups only.
People can still confirm a single action on it with their own PIN (step-up),
which an admin can switch off per display. A grown-up whose PIN needs replacing
chooses a new one on their own phone first. Removing it in Trusted devices, or
removing its settings in **Settings → Wall display** (which needs the admin's
PIN), blanks it at once.

## Recovery

If a parent forgets their PIN, another admin sends them a **PIN reset link**
(Settings → Family, with the admin's PIN). It works once, for 24 hours. Opened
on a device that is not trusted, it still needs an admin's approval.

Invite and PIN reset links stop working if the admin who made them is removed or
stops being an admin. A change of PIN ends unused reset links for that person,
and a request to trust a device made with the old PIN or link has to be made
again. Giving more rights to someone with no PIN signs them out and ends their
links and waiting requests.

If no admin can use any trusted device (lost phones, forgotten PIN), whoever
runs the server makes a **recovery link** from its command line:

```sh
docker compose exec homewick node --import tsx src/cli.ts reset-pin "Kate"
```

For an admin this link also trusts the device it is opened on. It can only be
made by someone with access to the server itself: no web route makes one, and
an admin's reset link from Settings → Family is an ordinary reset link whose
device still needs approving. Knowing the address is never enough to take over
a household. A recovery link holds 128 random bits, works once (spent in the
same database transaction that uses it, so two tabs cannot both use it), lasts
**30 minutes**, and signs out the admin's other sessions.

For whoever hosts the household there are two more commands, with JSON output
(Homewick Cloud runs them inside the household's container from its admin
console; nothing on the web can reach them):

```sh
# A recovery link for a family admin, by exact name or member id. Refuses anyone
# who is not an admin, and a name that matches nobody or more than one person.
node --import tsx src/cli.ts recovery-link "Kate" --json
# Stop trusting every device and sign everyone out (wall displays stay with --keep-displays).
node --import tsx src/cli.ts reset-devices --keep-displays --json
# Everyone's id, name and role, to pick the admin (no PINs).
node --import tsx src/cli.ts members --json
```

`reset-devices` marks every approved phone, computer and (unless kept) wall
display as removed, ends every waiting request and every unused invite, PIN
reset and recovery link, and deletes every session, in one transaction.
Everyone, admins included, has to be let in again: after running it, make a
recovery link for an admin, who then approves everyone else's devices. Both
commands leave a line in the household's activity log (admins only) saying what
was done and by whom ("Homewick Cloud support" when the Cloud runs them); the
link itself is never written anywhere but the command's output.

A recovery link is tied to the browser it is opened in: the device cookie is
set there. Open it in the browser (or the Homewick app) you will use
afterwards. Copy and paste it into that browser, rather than tapping it in a
chat or email app that opens its own browser.

Restoring a backup signs everyone out. Over the household you are running,
trusted devices, PINs, roles and invites stay as they are now. On a new install,
or where there is nothing to compare with, they come from the backup; unused invite links stop working and the family
calendar gets a new address. At the same address trusted devices carry on. At a
new address browsers have no cookie for it, so make a recovery link for an admin
there; they then approve everyone else's devices. See
[BACKUP.md](BACKUP.md#afterwards).

Restoring is done on the server (docs/BACKUP.md). It can also be done from
**Settings → Backups** if whoever runs the server switches that on
(`HOMEWICK_RESTORE_IN_APP=1`): a family admin, on a trusted device and never on a
wall display, confirms with their PIN. It takes only the backups Homewick made
itself, by name. Nothing can be uploaded. A protected backup also needs its passphrase
or recovery key, which is never stored. It allows three a day, and keeps
everyone's PIN and role, the trusted devices and the wall displays as they are now
(their layouts and panels come back from the backup). Sharing and consents switched
off since the backup stay off. Someone removed from the household since the backup
comes back, is not an admin, and can't sign in until sent a PIN reset link.

Losing a backup: a backup holds everything, including keys and scrambled PINs
that can be guessed offline, unless an admin has set a passphrase for backups
([BACKUP.md](BACKUP.md#protecting-backups-with-a-passphrase)). What to change
afterwards is in
[If a backup is lost or stolen](BACKUP.md#if-a-backup-is-lost-or-stolen).

When no admin has a trusted device (for example after the update below, if no
admin was signed in anywhere), the server says so in its log every time it
starts, with the command to run.

A new, empty installation asks for a **setup code** on its first-run page, so
whoever finds the address first cannot set the household up as theirs. If you
set `HOMEWICK_SETUP_TOKEN` in `.env`, that is the code. If you do not, Homewick
makes one each time it starts and prints it in its log (`docker compose logs
homewick`, a line beginning "This household has not been set up yet"); only
someone who can read the server's log can see it.

## Updating an existing household

The update (database migration `core-auth-003-trusted-devices`) only adds a
table and columns; no data is changed or removed, and an older Homewick ignores
them. Browsers that were signed in are not trusted indefinitely: each gets a
**30-day transition**.

- **An admin's own phone or computer** stays signed in, but for that admin only
  and with the least access needed to finish: confirming their PIN on that
  device ("Confirm it's you"), signing out, or opening a recovery link from the
  server. Every other request is refused (`pin_update_required`): no
  household data, no live updates, no settings, no place search, no feed
  links, no device or member changes. The sign-in screen shows only the
  household's name and its admins. Once the PIN is confirmed it is a trusted
  device like any other; signing in on it again with their PIN counts too.
  Nobody else can sign in on it until then. An admin with no PIN at all is
  signed out there instead (they cannot confirm one), and gets back in with
  a [recovery link](#recovery). This keeps a verified parent in
  charge of the household from the first visit.
- **Every other browser** (other grown-ups', children's, wall displays) is
  signed out on its next visit and shows "This device needs approving". It
  appears under **Waiting for you** in Settings → Trusted devices, and admins
  get a notification. Approved, it collects its credential and carries on;
  approved before it is next opened, it simply stays signed in.
- Whatever is not confirmed or approved within the 30 days stops being
  trusted and must ask again (code, or name and PIN). Sessions that had
  already run out are not carried over at all.
- From then on every session works only with the device credential of the
  browser it belongs to: a copied session cookie does not work elsewhere on
  its own (see [What the device holds](#what-the-device-holds)).
- Every saved PIN is marked to be checked. A parent or grown-up is asked once
  to type their PIN; if it is shorter than 6 digits or easy to guess, they
  choose a new one first. Until then they see only what a child would
  (apart from settings), and cannot change anything or use parent features. The PIN is checked against its
  stored hash; it is never recovered.
- Grown-ups with no PIN at all are asked to choose one, as before. Children's
  PINs are unchanged.
- Old wall display links stop signing screens in; they ask for approval.
- No lockout: an admin who was signed in keeps access through the steps
  above. If no admin with a PIN was signed in anywhere, the server's log says
  so on every start, with the [recovery](#recovery) command.

## Reverse proxies

`HOMEWICK_TRUST_PROXY` lists the reverse proxies whose `X-Forwarded-For`,
`X-Forwarded-Proto` and `X-Forwarded-Host` Homewick believes. From any other
address those headers are ignored: the client is the connection itself and the
scheme is plain http. Homewick never believes forwarded headers just because
they are present. It is a comma-separated list of:

| Value | Means |
|---|---|
| `loopback` | 127.0.0.0/8 and ::1: a proxy or tunnel on the same machine, outside Docker |
| `none` | believe no proxy |
| an address or range | for example `172.30.57.10`, `192.168.1.20` or `192.168.1.0/24` |

Unset means `loopback` only. A proxy in Docker or anywhere else on the network
must be listed by its own address (or a range you control); there is no
shortcut for "every Docker network" or "every private address", because on
many home networks those ranges also hold ordinary devices, which could then
pretend to be anyone. A value Homewick cannot use, `docker`, `private`, or one
that would believe everyone (`all`, `*`, `0.0.0.0/0`), stops the server at
start with a message.

| Set-up | `HOMEWICK_TRUST_PROXY` |
|---|---|
| Node.js route, proxy or `tailscale serve` on the same machine | leave unset (`loopback`) |
| Docker, Caddy from `compose.yaml` | `172.30.57.10` |
| Docker, Pangolin's connector (`newt`) from `compose.yaml` | `172.30.57.11` |
| Docker, a proxy on the host (e.g. `tailscale serve`) | `172.30.57.1` (the network's gateway) |
| A proxy elsewhere on the network (a NAS) | its address, e.g. `192.168.1.20` |

The `172.30.57.x` addresses come from the optional `networks:` block at the
bottom of `compose.yaml` (uncomment it together with the proxy's own
`networks:` lines in its service), which gives the Compose network the fixed
range `172.30.57.0/24` and the optional Caddy and Pangolin services the
addresses `172.30.57.10` and `172.30.57.11` (turning it on needs
`docker compose down` once; the data volumes are kept). The gateway is
`172.30.57.1`. When Caddy is used, also remove the `ports:` section from the
`homewick` service, so Homewick is not reachable directly on port 4000. For a proxy on the
host with Homewick in Docker, the gateway address is also where any other
program on that machine connects from, so trust it only on a machine you
control, and first publish Homewick's port on `127.0.0.1` only
(`"127.0.0.1:4000:4000"`). A wall display on the home network then needs the
proxy's address. With rootless Docker or some NAS set-ups every
connection, even from the home network, can come from one address: check the
address Homewick names (see below) before listing it.

When proxy headers arrive from an address that is not listed, Homewick ignores
them. If one of your trusted devices came through it, the server's log names the
address. With [server diagnostics](INTEGRATIONS.md#server-diagnostics) switched on
(`HOMEWICK_DIAGNOSTICS=1`), **Settings → Integrations → Server diagnostics** shows
it too, under **Remote access**, once `PUBLIC_URL` is set. Until the proxy is listed, everything still works, but everyone
behind it shares one set of wrong-PIN limits (one person's mistakes can make
others wait), and the "home network / outside" hint is wrong. Cookies are
still marked Secure on the `PUBLIC_URL` address when it is `https://`; on any
other address they are Secure only when a listed proxy says the request came
over HTTPS. When a listed proxy sends `X-Forwarded-Host` with several values,
only the last one (the one that proxy added) is used.

What the client address is used for: the per-address limits on wrong PINs and
on asking to be trusted, and the rough "home network / outside" hint shown
with a request. That hint is informational only, labelled "probably", and
never approves, refuses or signs in anything. There is no IP location lookup.

## Calendar feeds

The family calendar feed (`/ical/<secret>.ics`) and Discover's feeds
(`/ical/discover/<secret>/…`: household, per category, offers, and each
person's personal feed) stay reachable by their secret address, by design, so
calendar apps that cannot sign in can subscribe. Each secret is 24 random
bytes (192 bits) from the system's secure random source, compared in constant
time, and never written to the server's log (the address is logged as
`/ical/[secret]`).

- The family calendar address and Discover's household links are **replaced**
  when an admin is removed or stops being one, and the admins are told. Someone
  who stops being an admin also has their personal Discover link switched off.
- **No address is made until an admin asks for one**, the first one included. The
  family calendar feed gives birthdays without the year of birth.
- While Discover is switched off, its links stop updating; admins can still see
  and switch them off.
- **Only admins** see, copy, make, replace or switch off feed addresses, on a
  trusted device. The API refuses everyone else (children, grown-ups who are
  not admins, wall displays) with 403 and never includes an address in what it
  sends them; the web app does not ask.
- Making, replacing or switching off an address takes the admin's PIN.
  Replacing gives a new address and the old one stops at once; switching off
  means no address works, and none is handed out until an admin makes a new
  one. Each change is recorded in the activity log (admins only).
- **Settings → Private calendar links** lists every address the household has:
  the family calendar, Discover's household links and every person's personal
  Discover link (an admin sees that someone has one, and can switch it off,
  but only sees the address of their own). A personal link made by a grown-up
  before links became admin-only keeps working until an admin switches it off
  there.
- These controls work on **every plan**. A feed keeps working when Homewick
  Plus ends, so switching it off or replacing a live one is never locked
  behind a subscription. Making a new Discover link where none is live is part
  of Discover's listings (Plus); the family calendar feed is Free.

## Limits on the container

With Docker, Homewick runs as an ordinary user inside its container, not as root.
`compose.yaml` adds these limits, in case the app or something it uses is ever taken over:

| Line | What it does |
| --- | --- |
| `cap_drop: [ALL]` | Takes away the administrator powers that Docker normally leaves a container. Homewick uses none of them. |
| `cap_add: [CHOWN, DAC_OVERRIDE, FOWNER, FSETID]` | Gives back four of them, only for commands you run as root. The backup and restore commands need them to read, replace and hand over Homewick's files. Homewick itself still has none, unless you made it run as root with a `user:` line. |

To switch them off, put a `#` in front of `cap_drop` and run `docker compose up -d`. Do not switch
off `cap_add` alone, or you will not be able to restore a backup.

**Two more are there but switched off,** because each would stop Homewick in some homes. To switch
one on, remove the `#` in front of its line and the one space after it, then run
`docker compose up -d`.

- `pids_limit: 512` is the most processes and threads at once, so a fault cannot use up the whole
  machine. Docker Compose refuses it together with limits under `deploy: resources: limits:`, such as
  a memory limit in `compose.override.yaml`, and then no `docker compose` command works. If you have
  limits there, leave this line off and add `pids: 512` beside them instead.
- `no-new-privileges` stops a program gaining powers after it has started. Ubuntu can install Docker
  as a "snap", and
  [that version cannot start a container with it on](https://bugs.launchpad.net/snapd/+bug/1908448).
  If your Docker came from `get.docker.com`, you can switch it on.

There is no memory limit. A figure that suits one home would stop Homewick in another with more
photos. You can set your own with `mem_limit`, unless you already have one under
`deploy: resources: limits:`.

A `compose.yaml` from before these limits keeps working, and updating never needs a new one. To
have them, copy the `cap_drop` and `cap_add` lines into the `homewick` service in your own file
(the service is called `hearth` in a file from before 0.8.7).

## The council helper

The optional helper for council bin days is a large outside program that visits council
websites. Homewick treats it as something that could go wrong one day:

- **Only reviewed parts are installed.** Every package it uses is listed with its exact
  version and checksum. An install stops if a download does not match.
- **It gets no keys.** It starts with none of Homewick's settings, and only the address
  details that your council needs.
- **It cannot open your data.** On Linux, Homewick uses a feature called Landlock before
  the helper starts. The helper can then read only Python, its own packages, the system's
  programs and a few system files, and can save files only in its own temporary folder, which
  is deleted afterwards. It cannot open the database, photos, attachments or backups, or read
  the server's own settings and keys. Anything it starts, including something it has
  downloaded, is held to the same limits.

Some things are not blocked:

- It can still use the network, because visiting council websites is its job. That includes
  other devices on your home network.
- It could still change the permissions on Homewick's files, which could stop Homewick
  opening them. It could not read or edit what is in them.
- Before Linux 6.12, it could stop the Homewick server while it is running.

There is nothing to switch on, and `compose.yaml` does not need to change. Full protection
needs Linux 6.2 or newer with Landlock turned on, and a Docker that allows it. On Linux 5.13
to 6.1 the helper still cannot read your data, but a tampered helper could empty your files,
the database included, so keep backups somewhere else too. To check, open
**Settings → Bin days** once and look at the log (`docker compose logs homewick`):

- `council helper is shut away from the household's data`: it is working in full.
- `council helper runs, but this system can only partly shut it away from the household's data`:
  the system is Linux 5.13 to 6.1. Updating it to Linux 6.2 or newer gives full protection.
- `council helper runs, but this system cannot shut it away from the household's data`: the
  system has no Landlock, or Docker blocks it. Bin days keep working, but only the first two
  protections above apply. Updating the system or Docker may help.

To not run the helper at all without full protection, set `COUNCIL_BINS_REQUIRE_ISOLATION=1` in `.env`.
Bin days then behave as if the helper were not installed.

## The demo household

With `HOMEWICK_DEMO=1` the server runs the fictional demo household and trusts
every visitor's browser so anyone can look around. It does so only when all of
these hold, checked on every visitor: the data folder is marked as a demo
folder, the outbound network guard is on, and the sample household's admin is
there. Turning demo mode on for a real household fails safely: the server
refuses to start on a data folder that holds data and is not marked as a demo
(it never opens a real household), and if anything above stops holding while it
runs, devices need approval as in any household and the log says why.

Every visitor signs in as the sample household, its admin included, on one
shared server. So the demo server itself refuses what would spoil it for the
next visitor or keep anything on its disk: no file or photo can be uploaded,
no backup, restore test or export can be made, the people, their PINs and the
sign-in rules stay as they are (no invites, no joining, nobody new), devices
and wall displays cannot be removed or paired, and the storage limit, data
providers, outside services and their keys, which areas are on, Ember's set-up
and the licence cannot be changed. The nightly
backup does not run. Everyday things (events, lists, chores, plans, colours)
can be tried and are put back when the demo resets.

Nothing in the demo can ring a real number. Phone numbers are shown as plain
text rather than call links, and the emergency page says its address is a
sample. A real household keeps its call links.

## Other protections

- **Cross-site requests.** Every change must come from the household's own
  address: requests the browser marks as cross-site are refused, and so is an
  `Origin` that is not this server's address. This matters because
  `ralph.homewick.app` and `evil.homewick.app` count as the same site to a
  browser.
- **One spelling per address.** A request whose path escapes a character
  that never needs it (`/%61pi/...` for `/api/...`, an escaped letter, digit,
  `-`, `.`, `_` or `~`) or contains a `#` is refused with 400 before any other
  check, so every check sees the same path the router uses. The sign-in guard
  also checks the matched route as well as the path. Escapes that are needed
  (spaces, `/` inside a value, query strings) work as before.
- **Offline data.** Medicines, Ember conversations and memory, locations and
  saved places, search, Recently deleted, address searches, the smart home, the
  activity log and answers only an admin may read are never kept for offline
  use. Nor is the notification list while it mentions a medicine, a place or the
  smart home. Signing out clears what was kept, and so does the next opening of
  the app after a sign-in has ended. A change of role clears the saved copies.
  Changes waiting to be sent are only sent for the person who made them: they
  wait if the sign-in runs out, and are dropped on signing out. A browser that
  stops being trusted keeps nothing, waiting changes included. Albums and photos someone can
  no longer see leave their device once it hears from the server again.
- **Notifications** that reach a phone after its owner has signed out, or after
  someone else has signed in there, do not say what they were about. The phone
  asks Homewick who is signed in first; if it can't reach Homewick, it shows the
  notification as sent.
- **Links that are spent once** (invites, reset and recovery links) are spent
  in the same database transaction that uses them. Their codes are stored as a
  hash, like sessions and device credentials, and are left out of the request
  log, as calendar feed keys are. A link is not spent if the request to trust
  the device it was opened on cannot be made.
- **A request names a path.** A request line that carries a whole address or
  `*` is refused, like the unusual spellings above.
- **What browsers are told.** Every answer says not to guess file types, not
  to show Homewick inside another site's frame, and not to pass its addresses
  to other sites. The app's pages carry a content security policy that runs
  Homewick's own scripts only. Where `PUBLIC_URL` is `https://`, browsers are
  told to use https only.
- **Private answers are not compressed.** Homewick compresses only the app's own files, which are the same for
  every household. The size of a compressed private answer can give away some of what is in it, so answers with
  household data, live streams and uploaded files are sent as they are. A proxy in front may still compress
  them; the example Caddy file does, apart from the two live streams.
- **Settings are checked before they are stored.** The household's settings
  keep only what Homewick knows, each with the right type and size.
- **Private outings in family challenges.** A private or surprise outing counts
  towards a household challenge as "An outing", with its date and never its name
  or town, unless everyone who can see the challenge can also see the plan.
  Homewick checks this again when a plan's sharing or the household's members
  change. "12 dates this year" is for grown-ups only.
- **Changing a PIN** signs that person out on every other device.
- **Changes are checked on arrival.** A change or upload is refused if, while it
  was being sent, the sender was signed out or lost the right to make it.
- **Live updates** (how an open page hears that something has changed) are cut
  off at once when someone signs out, is signed out, changes their PIN or is
  removed. When someone's role or a wall display's areas change, the page
  reconnects by itself with what it may see now. After a command run on the
  server itself (`reset-devices`), it can take up to half a minute.
- **Names are unique** in a household, so a request to trust a device says
  plainly who it is for.
- **The household export** needs the admin's PIN, and leaves out what belongs
  to one person: Ember chats and what Ember knows about them, medicines,
  private albums and private spending, unshared plans, notifications, saved and
  hidden offers, Discover choices and who they share their location with.

## Known limits

- **Not yet tested on real phones.** Android Chrome, iPhone Safari and the
  iPhone Home Screen app are still to be tested. Chromium emulating a phone
  is not counted as verification.

- The "home network / outside" hint is a guess from the connection; behind a
  listed proxy it is only as good as that proxy. It never decides anything.
- A grown-up who is not an admin cannot approve devices: the household needs
  an admin at hand for each new device.
- Six-digit day-month-year dates that are nobody's birthday in the household
  are allowed (see [PINs](#pins)).
- Restoring a backup on a new address needs a recovery link (see
  [Recovery](#recovery)).
- On iPhone and iPad, a Homewick added to the Home Screen may keep its own
  cookies, separate from Safari's, so it may need approving once more.
