# Looking after Homewick: a guide for admins

This guide is for the family's admins: the people who set Homewick up and look
after it. Everything here is done in the app, mostly under **Settings**.
Installing and updating the server is in [INSTALL.md](INSTALL.md); backups in
detail are in [BACKUP.md](BACKUP.md). Settings has a search box for finding a setting by ordinary words. Free and Plus have the same household safety controls; extra features such as Google Calendar sync, Home Assistant, multiple displays and scheduled layouts need Plus. See the [edition comparison](https://homewick.app/pricing/).

Who can do what, in short:

| | Admin | Adult | Child | Wall display |
| --- | --- | --- | --- | --- |
| Add and remove family members, switch areas on and off | Yes | No | No | No |
| Wall displays, devices, integrations, backups, export | Yes | No | No | No |
| Activity log | Yes, including sign-ins | Yes, what they may see | No | No |
| Recently deleted | Yes | Yes | Only things they're allowed to put back | No |
| Smart home: who can use what | Yes | Yes | No | No |

- [Devices and wall displays](#devices-and-wall-displays)
- [Family members](#family-members)
- [Switching areas on and off](#switching-areas-on-and-off)
- [Integrations](#integrations)
- [Backups and restoring](#backups-and-restoring)
- [Exporting the household's data](#exporting-the-households-data)
- [Recently deleted and the activity log](#recently-deleted-and-the-activity-log)
- [Home Assistant: who can use what](#home-assistant-who-can-use-what)
- [Google Calendar: importing, and sending changes back](#google-calendar-importing-and-sending-changes-back)
- [Location sharing](#location-sharing)

## Devices and wall displays

### Trusted devices

A family admin approves every new phone, tablet, computer and wall display
once, whoever it belongs to. You do it in **Settings → Trusted devices**, and
each of these needs your PIN:

- **Waiting for you** lists the devices asking to join. Choose **Approve** or
  **Turn down**.
- **Add a device** takes the code a new phone or computer is showing.
- **Pair a wall display** takes the code a screen is showing (see below).
- The bin button next to a device removes it. It is signed out, and must be
  approved again before it can be used.

### Signed-in devices

Further down the same page, **Signed-in devices** lists every phone, browser
and wall display signed in to Homewick, grouped by person, with wall displays
last. Each shows what it is, when it was signed in and when it was last used.
Tap the sign-out button next to one to send it back to the sign-in screen.
**Forget this device too** also stops it being trusted, so it must be approved
again. The box starts ticked for another device that only that person has used.
Forgetting someone else's device, or a shared one, needs your PIN. The only
device an admin can approve others from can't be forgotten.

A device that is not forgotten stays trusted: a grown-up needs their PIN to get
back in, but a child with no PIN can still sign in on it. (A wall display just
restarts: to stop one, remove it from the trusted devices.)

Phones and browsers stay signed in while they're used at least every 60 days,
and for a year at most. Everyone can see their own devices under
**Settings → Me → Your devices** and sign out the others there.

### Adding a wall display

1. On the screen, open your Homewick address in a browser and choose **Set up as
   a wall display**. It shows a code, which works once, for ten minutes.
2. On your own phone or computer, open **Settings → Wall display** and choose
   **Pair a wall display**. Type the code, give the screen a name that says where
   it lives, choose where the screen is, and confirm with your PIN. The screen
   then opens the display.

[WALL-DISPLAY.md](WALL-DISPLAY.md#pairing-a-display) has the details, including
the short address to use on Homewick Cloud.

To stop using a display, remove it from the **Displays** list on the same page.
Any screen showing it goes blank straight away and must be paired again.

### Settings for each display

Tap the settings button next to a display (its label is **Set up** and the
display's name). Each display can differ from the others:

- **Layout.** **Household default** shows the panels everyone shares, and
  changes with the times of day and the kind of day. Or choose a layout you have
  saved, or **Its own panels** to pick and order panels just for this screen.
- **Where is this screen?** Decides what it can see: **Hallway** (the calendar,
  weather, bins and lists), **Kitchen or living room** (also chores, meals,
  occasions, pets and photos) or **Private room** (everything a display may
  show). It can always see what its own panels show. To pick for yourself,
  choose **Choose the areas myself**: anything not chosen is hidden on that
  screen, and the screen can't ask for it. The list of displays says what each
  one can see. Displays paired before this question see every area until you
  change them. Letting a screen see more than before needs your PIN, whether you
  change the place, the areas or its own panels; letting it see less does not.
- **Same look as the other displays.** Switch it off to give this screen its
  own colours, or keep it light or dark.
- **Same seasonal appearance as the other displays.** Switch it off to give this
  screen its own [seasonal artwork](WALL-DISPLAY.md#seasonal-appearance), or none.
- **Anyone can tick things off.** Chores, list items, pet feeds and walks can be
  ticked off, and the bins marked as put out, with no PIN. Switch it off for a screen in a hallway that visitors
  use: it is then for looking at, apart from things done with a PIN.
- Under **More options**, **Allow things that need a PIN.** A pet's medicine
  and light scenes. See step-up, below.

The rest of the page is shared by every display that has no choice of its own:
**Look and timing** (light or dark, colours, night dimming, the night clock,
slideshow speed, photo movement, and **Dinner panel shows tomorrow from**, which
is 20:00 to begin with), **Seasonal appearance**, **Layouts**, **Times of day** (Plus), **School days, weekends
and holidays** (Plus) and **Pinned lists**.

A wall display never gets anything private: no money, no surprise presents,
no adults-only areas, no vet notes, no exact locations. The home address is
hidden from it unless you choose otherwise: in **Our home → Emergency**, tap
**Change the address**, then **More options → On the wall display, show** (nothing,
just the street name, just the postcode, or the full address). With **just the
street name**, nothing is shown if Homewick can't tell which part is the street.

### Step-up: a PIN for one action

Two things need to know who is doing them at a display: giving a pet a
medicine, and turning on a light scene. For those the display asks the person
to pick themselves and enter their PIN. That PIN is good for that one action only, for two minutes. Only
people who have a PIN can do it, and grown-up-only actions only offer
grown-ups. A PIN never opens money, people's medicines, heating, plugs or
locks on a display.

If **Allow things that need a PIN** is off for a display, those actions can't
be done there at all.

## Family members

### Adding someone

**Settings → Family → Add a grown-up**, or **Add person** for a child or another admin.

- **Grown-ups** choose their own PIN. Type their name, and you get a QR code and
  link to open on their phone. It works once, and asks them to choose a PIN. The
  same screen shows when their phone is asking, lets you approve it with your
  PIN, and says when they are in.
- **Children's** PINs are optional. You can set one for them when you add
  them. To make every child have one, switch on **Children need a PIN too**
  under **Signing in** on the same page. Children without one are signed out:
  give each of them a PIN (the pencil by their name) or a sign-in link (the
  phone icon).
- **Invite a phone → Create an invite** makes a link and QR code to open on
  someone's phone or tablet. Each one works once and lasts three days. A phone
  that is new to the household then waits for you to approve it in **Settings →
  Trusted devices** (or on the screen with the link, for someone already in the
  list), and signs in once you have. If someone's PIN is typed wrong five times
  with a link, on a phone you haven't approved, the link stops working.

Anyone shown with **No PIN yet** can't sign in on a new device. Open them
(the pencil) and choose **Send a sign-in link**.

### A forgotten PIN

Open the person (the pencil) and choose **Send a PIN reset link**. It works
once, for 24 hours, lets them choose a new PIN and signs out their other
devices. For a child, you can simply set a new PIN there instead, unless they
[used to be a grown-up](#changing-someones-role). A reset link stops working if
their PIN changes first. A change of PIN also means a phone still waiting for
approval has to ask again.

If you're the only admin and you've forgotten your own PIN, see
[INSTALL.md](INSTALL.md#troubleshooting): there's a command for it on the
server.

### Lost every trusted device (or moved the household)

When no admin can use a trusted device, nobody can approve a new one: the app
just says it is waiting for approval. Whoever runs the server makes a
**recovery link** for an admin (`recovery-link "<name>"`, or `reset-pin` for
the old wording; see [SECURITY.md](SECURITY.md#recovery)). On Homewick Cloud,
ask support: they make one from the Cloud console. It works once, for 30
minutes, and makes the device it is opened on trusted. **Copy the link and
paste it into the browser you will use Homewick in** (or open it in the
Homewick app): a device is trusted in the browser that opened the link, not in
the app that showed it to you.

If a lost or stolen device may still be trusted, the server can also **reset
every trusted device** (`reset-devices`, optionally keeping wall displays).
Everyone, admins included, has to sign in again. It also ends invite, PIN reset
and recovery links that haven't been used, so make a recovery link for an admin
after running it. That admin then approves everyone else in Settings → Trusted
devices.

After five wrong PINs for one person, signing in as them pauses for a minute,
then longer each time (up to an hour). Failed attempts appear in the activity
log, for admins only.

### Removing someone

Open the person (the pencil) and choose to remove them. They're signed out
everywhere and taken off anything assigned to them. There must always be at
least one admin.

- **Phones and computers** they asked to add, or signed in on, are no longer
  trusted, unless a grown-up or a child with a PIN uses them too. A phone they
  added with a code, never signed in on and used only by children with no PIN,
  also stays trusted.
  Homewick names the ones still trusted: remove any they still have in
  **Trusted devices**.
- **Wall displays** stay on. If they set any up, the admins are told to check
  them.
- **If they were an admin,** invite and PIN reset links they made that haven't
  been used stop working, and the calendar links change (see
  [below](#changing-someones-role)). Otherwise, a family calendar link they were
  given keeps working until you replace it in **Settings → Private calendar
  links**.

Their history is kept, not deleted:

- **Activity log:** their lines stay, shown as by a former member.
- **Money:** what was spent, saved and shared still adds up, and a balance
  against them stays until it's settled. Their income becomes the
  household's.
- **Occasions:** presents planned for them are kept under **Occasions →
  People who have left**, out of every list and total. A grown-up can delete
  one for good; an admin can delete everything kept for someone in one go
  (for example, for a privacy request). Presents they were buying stay, with
  nobody down as the buyer.
- **Pets:** doses they gave still show, as given by a former member. Walks
  they were down for stay planned with nobody yet.
- **Meals:** meals from today on that were only for them stay in the plan
  with nobody assigned, and grown-ups see a note saying so.
- **Trips:** they come off trips, bookings and ideas. A trip that was only
  for them shows **No travellers yet**.
- **Photos:** a private album of theirs passes to the admins, still private.
- **Google Calendar:** their connection is ended. Events that came only from
  their calendars stay in Homewick as ordinary events.
- **Location:** their saved position and settings are deleted.

### Changing someone's role

Open the person (the pencil) and choose their role. Their screens reload, and a
child keeps nothing that was loaded while they were a grown-up. An unused invite
or PIN reset link made for them stops working: make a new one.

**Someone who stops being an admin** (or an admin who is removed): invite and
PIN reset links they made that haven't been used stop working. The family
calendar address and the household's Discover calendar links change, and the
admins are told. Add the new ones to your calendar apps.

**Between grown-up and child:**

- Location sharing is switched off and the saved position deleted. If it was on,
  they and the admins are told.
- A grown-up made a child has their Google Calendar disconnected. Events already
  copied stay.
- Medicines added, and Ember chats written, while someone was a grown-up stay
  private to them (chosen carers can still see those medicines). What they
  made as a child can still be seen as before.

**Someone who used to be a grown-up** keeps their own say when made a child.
This means someone who was a grown-up for a week or more, or who signed in or
set a PIN as one. Only they can turn their location sharing on again, say
**This isn't me** on the Smart home page, or change their wishlist. You can't
set or remove their PIN: send a PIN reset link. A child made a grown-up by
mistake and changed back within a week, without signing in or typing their PIN
as one, is an ordinary child again.

**Giving more rights to someone with no PIN** signs them out and ends their
unused links. You get a new sign-in link for them, and they choose their own
PIN: you can't set it for them in that step.

## Switching areas on and off

**Settings → Areas of Homewick** (admins). Switching an area off hides it from
everyone: the menu, Today, the wall display, search and reminders. Its
background jobs stop, so it makes no calls to outside services. **Everything
in it is kept**, and switching it back on brings it back as it was. Today,
Calendar, Ember and Settings are always on.

Money, Vehicles and Renewals are for grown-ups only whether or not they're
switched on: children don't see them in the menu, and a direct link shows a
friendly "This isn't available to you" page.

## Integrations

**Settings → Integrations** (admins) is where the household connects services
and chooses what Homewick looks up online. It shows only what your Homewick can
offer:

- **Connected services**: Google Calendar and Home Assistant, with Plus on your own server.
- **Optional sources**: more things to do and offers for Discover.
- **Privacy and preferences**: pictures from outside websites, the weather
  forecast, maps, address and postcode search, and bank holidays.

When something you use stops working, a message at the top of the page says so
and what to do. No message means nothing needs you.

An integration that needs a key, such as Ticketmaster or the DVLA look-up, is
switched on by whoever runs the server, not in the app
([how](INTEGRATIONS.md#setting-up-on-your-own-server)). Until then it isn't
shown. Homewick never shows a key or token in the app. If an earlier version saved
some, **Settings → Integrations → Saved keys** lists which, and you can remove them.

[INTEGRATIONS.md](INTEGRATIONS.md) says what each one sends, and to whom.

### Server diagnostics

If you run the server yourself, you can switch on more detail: put
`HOMEWICK_DIAGNOSTICS=1` in `.env` and restart Homewick. Admins then have
**Settings → Integrations → Server diagnostics**. **Status** there lists the outside
services in use, and refreshes every minute:

| It says | Meaning |
| --- | --- |
| **Working** | The last time Homewick used it, it worked. |
| **Needs a look** | It worked only partly, or something looks wrong. The message says what. |
| **Not working** | The last attempt failed. The message says what to check. |
| **Not heard from yet** | It's set up, but Homewick hasn't needed it yet. |

**Remote access** only shows what Homewick can see: whether requests
are arriving through your `PUBLIC_URL` over `https`. Homewick can't test a
tunnel or proxy itself.

The page also lists the data providers with their licences, and each collection of
events and offers. Take the line out of `.env` and restart to hide it all again.

## Backups and restoring

**Settings → Backups** (admins).

- Homewick makes a backup every night after **02:30** household time and checks
  it: the database must pass SQLite's own check, and every table and file
  must match the list made at the time. A backup only counts once it passes.
  One that fails is deleted, tried again, and the admins get a notification.
- Once a week, and when you press **Test a restore**, Homewick starts a complete
  second copy of itself on the newest backup, checks it and throws it away.
  The page shows when that last passed.
- **Back up now** makes one straight away. Do this before updating.
- Under **Nightly backups** you can switch **Back up every night** off and
  change **Start after**, **Nightly copies to keep** (7 to begin with) and
  **Weekly copies to keep** (4). Switching backups off, or keeping fewer of
  them, needs your PIN, and the other admins get a notification.
- **Where they go** is set on the server (`BACKUP_DIR`), not in the app. The
  page warns you if the backups are on the same disk as Homewick. Moving them
  to another disk is in [INSTALL.md](INSTALL.md#backups).
- **Protect backups with a passphrase** (off to begin with) encrypts new
  backups, so a lost backup disk can't be read. You get a recovery key to print.
  Lose both and the backup can't be opened. It does not protect the server
  itself. See [BACKUP.md](BACKUP.md#protecting-backups-with-a-passphrase).
- **Lost a backup?** Work through
  [the checklist](BACKUP.md#if-a-backup-is-lost-or-stolen).
- Backups made some other way (a NAS, a script) are shown as "not visible to
  Homewick" rather than as fine, because Homewick can't check them.

**Restoring** puts the household back to how it was when a backup was made. Each
backup in the list has one of two buttons:

- **Restore**, if the server is set up for it: confirm with your PIN. Homewick
  checks the backup, restarts and restores it, and everyone signs in again. For a
  protected backup, type its passphrase or recovery key first. PINs, roles,
  trusted devices and calendar links stay as they are now, and sharing and
  consents switched off since the backup stay off.
- **How to restore** shows the exact commands to run on the server instead.

Either way the backup is checked first, and the data it replaces is kept. How to
switch the **Restore** button on, and everything else, is in
[BACKUP.md → Restoring a built-in backup](BACKUP.md#restoring-a-built-in-backup).

## Exporting the household's data

**Settings → Export** (admins) downloads everything the household has entered
as one `.tar.gz` file that opens on any computer:

- `README.txt`: what each file is;
- `household.json`: every record of every area, with ids kept so things that
  belong together can be matched up;
- `csv/`: one spreadsheet per kind of record (events, lists, chores, money,
  renewals, vehicles, pets, our home, meals, occasions, trips, family
  members);
- if you choose: photos (**No photos**, **Screen size** or **Originals**) and
  **Attached documents**.

**It contains the household's records, including surprise presents and private
notes**, so keep it as safe as Homewick itself. It never contains PINs, sign-ins,
invite links, display keys, API keys, Google tokens, the private calendar link or
the full addresses of calendar and deal feeds. It also leaves out medicines and
Ember chats; other people's private albums, private spending, saved and hidden
offers, Discover choices and location sharing choices; and anything waiting in
Recently deleted, with its files.
Photos lose where they were taken unless you tick **Keep where photos were
taken**. Each download is noted in the activity log (admins only).

## Recently deleted and the activity log

### Recently deleted

**Settings → Recently deleted.** Most things people delete (events, lists,
and records in every area) wait here so they can be put back with **Put
back**. Each person only sees what they're allowed to see; children can only
put back things they're allowed to (their own list, say). Grown-ups can
**Delete for good**. Files attached to something stay until it's gone for
good.

If the same thing already exists again (it was re-created, say), Homewick says
so and leaves it here rather than making a second copy. Putting back money
records brings them back exactly as they were, so totals aren't counted
twice.

Things are kept for **30 days**. Admins can change that under **How long to
keep deleted things** on the same page (1 week to 90 days). A shorter time needs
your PIN, and the other admins are told.

### Activity

**Settings → Activity** (grown-ups) is a plain-words history: "Kate marked the
boiler service done · 2 hours ago", with what changed. Filter by area or
person. Each person only sees lines about things they're allowed to see.
Sign-ins, failed PINs, device sign-outs and exports are for admins only. So
are the lines for important admin changes: switching nightly backups off or on,
restoring a backup, setting, changing or removing the backup passphrase,
changing which areas a wall display may show, disconnecting Home Assistant, and
adding, changing or removing the AI service Ember uses.

It never records PINs, keys, prices of surprise presents, medical or vet
notes, or anyone's location.

Lines are kept for **a year**. Admins can change that under **How long to keep
the activity log** (1 month to 5 years). A shorter time needs your PIN, and the
other admins are told. The activity log needs a connection.

## Home Assistant: who can use what

Setting up Home Assistant is in [INTEGRATIONS.md](INTEGRATIONS.md#home-assistant):
an admin uses **Smart home → Set-up**. Grown-ups can then use everything that
is included.

Children and wall displays can only use what a grown-up chooses for them, in
**Smart home → Who can use what**:

1. **What they may do at all.**
   - **Children may control:** nothing; lights, lamps and light-only scenes
     (to begin with); or those and the heating.
   - **Wall displays may:** only show things (to begin with), or control
     lights, lamps and light-only scenes. Anyone standing at a display can use
     it, visitors included, and scenes need a family member's PIN there.
2. **Children:** tick what each child may use.
3. **Wall displays:** tick what each display may use.
4. **Safe heating ranges:** the lowest and highest temperature anyone may set
   for each heating zone. Leave both empty
   to allow whatever the heating itself allows. A grown-up can still boost past
   the range. Where a highest temperature is set, children can't start a boost.
   If a thermostat can no longer reach the range, children can only turn it off
   until a grown-up sets the range again.

**Every child's and every display's list starts empty**, so nothing can be
controlled until you tick it. Plain plugs, routines, locks and scenes that do
more than lights are never on offer to children or displays.

How long readings are kept is under **Smart home → Set-up → Keep readings
for** (48 hours to begin with). Some temperature, humidity, power, energy and
heating sensors can be kept for longer; doors, locks and people never can.

## Google Calendar: importing, and sending changes back

On your own server, whoever runs it does a one-off Google set-up first: see
[INTEGRATIONS.md](INTEGRATIONS.md#google-calendar-two-way-sync). After that, each
grown-up connects their own account under **Settings → Calendars**. Until it is
set up, Google Calendar isn't shown there. Children can't connect one.

- **A grown-up made a child** has their Google Calendar disconnected. Events
  already copied stay.
- **The first import** brings in events from 3 months back to 12 months ahead
  when a calendar is ticked. Change that under **More options: how much to
  import** (**Go back** and **Look ahead**). **Import again** is safe: events
  Homewick already has are matched up, never doubled.
- **Also send Homewick changes to Google** is each person's own switch, **off**
  to begin with (and after upgrading). While it's off, Homewick only reads from
  Google: events from Google are read-only in Homewick and nothing is ever
  written to Google. Switched on, events made in Homewick that include that
  person go to the calendar marked **New Homewick events go here**, and changes
  to events from a **Both ways** calendar go back to Google.
- **If the same event is changed in both places** before they catch up, the
  most recent change wins, as a whole. Homewick lists these clashes on the same
  page and says which version it kept.
- If Google stops accepting Homewick (a changed password, access removed), the
  page says **Google Calendar needs connecting again**, and Settings →
  Integrations shows it too.

## Location sharing

Location sharing is each grown-up's own choice, in **Settings → Location**.
Nobody can switch it on for another grown-up, admins included.

**Children.** A child's sharing is off, and a child cannot switch it on
themselves. An admin switches it on for them under **Settings → Location →
Children**. The child is told with a notification, sees the sharing sign in
the app, and can switch it off again at any time. Their phone still asks its
own permission before it sends anything. To begin with only the grown-ups
receive it. A child who was already sharing before 0.9.1 carries on until they
or an admin switch it off.

**Changes of role.** Moving between grown-up and child switches sharing off.
A child who [used to be a grown-up](#changing-someones-role) is the only one who
can switch theirs on again.

- **Who can see where I am:** **Everyone**, **Grown-ups**, **Chosen** (pick
  people) or **Only me**. The page lists exactly who receives it. Grown-ups
  see where the person is; children only ever see the place, such as "At
  School".
- **Pause for 1 hour / 8 hours.** While paused, nothing is sent or stored.
- **Show "At home" or "Out" on the wall display.** Only those words, and only
  when the person shares with everyone. Off unless they switch it on.
- Location never appears in the activity log or in search, and nobody's
  current position is included in an export or in Homewick's backups.

**How long positions are kept** is an admin setting at the bottom of the same
page: **More options: how long positions are kept** (1 hour to 7 days, 24
hours to begin with). Older positions are deleted automatically, for
everyone. Pausing deletes the person's last position straight away.
