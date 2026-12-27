# Homewick on the family's phones

This guide covers getting everyone on to Homewick: adding each person, putting
Homewick on their phone, switching on notifications, sharing photos, and making
Homewick and your phone's calendar app show each other's events.

- [Before you start](#before-you-start)
- [Adding each family member](#adding-each-family-member)
- [Installing on Android](#installing-on-android)
- [Behind a reverse proxy that needs a header](#behind-a-reverse-proxy-that-needs-a-header-pangolin-cloudflare-access-service-tokens-etc)
- [Switching on notifications](#switching-on-notifications)
- [Sharing photos from the gallery](#sharing-photos-from-the-gallery)
- [Seeing Homewick events in Google Calendar](#seeing-homewick-events-in-google-calendar)
- [Showing Google and school calendars inside Homewick](#showing-google-and-school-calendars-inside-homewick)
- [iPhone and iPad](#iphone-and-ipad)
- [Location sharing](#location-sharing)
- [Changing phones, and keeping things private](#changing-phones-and-keeping-things-private)

## Before you start

Phones need Homewick on an **`https://` address** before they will install it as
an app, show notifications, share location or accept photos from the share
sheet. If you are still on `http://…:4000`, do the
[HTTPS section of INSTALL.md](INSTALL.md#https-needed-for-phones) first, and
set `PUBLIC_URL` so that the links and QR codes Homewick makes use the secure
address. Without `https://` you can still use Homewick in the phone's browser on
your home network, but not those features, and others on the network could read
your PIN and sign-in.

If you use Tailscale for HTTPS, install the Tailscale app on each phone and
sign it in before going any further.

## Adding each family member

Everything here is under **Settings → Family**, and needs a family admin.

### Someone who will use their own phone

For a grown-up, one screen does it all:

1. Under **People**, choose **Add a grown-up**, type their name and confirm with
   your PIN. Homewick shows a QR code and a link for them.
2. Point their phone's camera at the code, or send them the link. On an
   `https://` address there is also a **Share link…** button on most phones.
3. On their phone they choose a PIN (6 to 12 digits) and tap **Join the family**.
   It then says **Waiting for approval**.
4. Your screen shows that their phone is asking. Check it is theirs, choose
   **Approve** and confirm with your PIN. Their phone opens Homewick, signed in
   as them, and your screen says they are in.

You can close your screen before they are done. Approve their phone later in
**Settings → Trusted devices**, under **Waiting for you**.

If you turn a phone down because you don't know it, whoever has it may have
chosen the PIN, so the right person needs a new one:

- If the screen with the link is still open, choose **Make a new link** there.
- If you had closed it, open the person (the pencil) and choose **Send a PIN
  reset link**.

Either way they choose a new PIN on their phone, and you approve it as before.

The phone icon next to anyone in the list opens the same screen, for a new phone
or a child's first one.

To let someone type their own name, or to invite a child who has a phone, make
an invite instead:

1. Under **Invite a phone**, choose **Create an invite**.
2. Choose who it is for:
   - **Someone new** — say whether they join as a grown-up or a child (never as
     an admin — an existing admin can promote them afterwards by editing them in
     the People list). They type their own name and pick an avatar, a colour and
     a PIN on their own phone. Grown-ups must have a PIN; a child's is optional
     unless your household asks for one.
   - A person already in the list — to sign in someone you have already added,
     or to set up a new phone for them. This is the same as the phone icon.
3. Press **Create invite** and confirm with your PIN. Homewick shows a QR code
   and a link. Point the phone's camera at the code, or send the link by
   message.
4. On the phone, they fill in what it asks for and tap **Join the family**. If
   the phone is new to the household it then says **Waiting for approval**.
5. On your own phone or computer, open **Settings → Trusted devices**. The phone
   is under **Waiting for you**. Choose **Approve** and confirm with your PIN.
   Their phone then opens Homewick, signed in as them.

Each invite **works once** and **lasts three days**. If it expires, just make
another. An invite also stops working if someone's PIN is typed wrong five times
with it on a phone you haven't approved.

### Someone without a phone

Young children can be part of the family without a device of their own.
Under **People**, choose **Add person**, then **Child**, pick their avatar and colour
and, if you like, enter their birthday (it then appears on the calendar every
year). A family admin sets or changes a child's birthday in **Settings →
Family**; the child can see it but not change it. They will show up everywhere — on events, chores and the wall display
— and can be chosen on the "Who's this?" screen of a shared tablet.

### Roles

- **Admin** — can do everything, including adding people and changing
  settings. There must always be at least one.
- **Grown-up** — everything except managing the family and the settings
  marked "admins only".
- **Child** — can use the calendar, lists, chores and photos, but cannot
  change how chores, bins or categories are set up.

### PINs

A new phone only reaches the "Who's this?" screen once a family admin has approved
it (see [SECURITY.md](SECURITY.md#trusted-devices)). On an approved device, a
**PIN** (6 to 12 digits for grown-ups) stops other people — the children, or a
visitor — signing in as you. Change yours under **Settings → Me → PIN**. A
forgotten PIN is fixed with a PIN reset link from an admin (Settings →
Family).

## Installing on Android

Use **Chrome**.

1. Open Homewick in Chrome (or open your invite link) and make sure you are
   signed in.
2. Tap the **⋮** menu at the top right.
3. Tap **Add to Home screen**, then **Install**. (Some versions of Chrome say
   **Install app** in the menu instead.)
4. Open Homewick from its new icon. It now fills the screen like any other app
   and appears in the app drawer.

There is also an **Install Homewick on this phone** button under
**Settings → Notifications** whenever Chrome is able to offer it, and step-by-
step help under **Settings → About Homewick → How to install it on a phone**.

If Chrome only offers a plain shortcut with no "Install", the address is not
`https://` — see [Before you start](#before-you-start).

Homewick updates itself: when a new version is installed on the server, phones
pick it up within the hour or the next time the app is opened.

Homewick needs **Chrome 89 or newer** (March 2021). Chrome updates itself through
the Play Store, so the ones to check are old tablets and phones that have not
been updated for years: open `chrome://version` to see the version.

**If you built the old Android app yourself:** it has been retired, and is no
longer developed or tested. It was never published. A copy already on a phone
carries on for now, but please move to the Chrome route above: install Homewick
from Chrome, sign in, turn on notifications, then uninstall the old app. Your
family's information is kept on your server, so none of it is lost. To connect
Google Calendar, use a web browser, not the old app.

## Behind a reverse proxy that needs a header (Pangolin, Cloudflare Access service tokens, etc.)

Some families put Homewick behind a proxy that asks every visitor to prove who
they are before Homewick is even reached.

The installed web app and ordinary browsers (Chrome on Android, Safari on iPhone
and iPad, a computer, the wall display) cannot send a custom header. They get in
the way any website behind that proxy does: sign in on the proxy's own login page
first, then Homewick appears and you sign in to Homewick as usual. The browser
remembers the proxy sign-in for as long as the proxy allows. When it lapses
Homewick may look stuck or empty rather than showing the login page: open the
address in the browser, sign in at the proxy again, and it comes back. For a wall
display, a rule in the proxy that lets that one device through (for example by
your home's fixed IP address) is usually less trouble than signing it in again
and again.

Things to know:

- **Outside services cannot send a header either**, so two addresses must be
  let through the proxy without it if you use these features (everything else
  can stay protected):
  - `/ical/<long secret>.ics` — the family calendar link that Google Calendar
    and other calendar apps fetch (see [Seeing Homewick events in Google
    Calendar](#seeing-homewick-events-in-google-calendar)).
  - `/api/gcal/callback` — where your browser comes back from Google when you
    connect a Google Calendar to Homewick (only needed if that browser is not
    already signed in at the proxy). Connecting has to finish in the same
    browser where you pressed **Connect**.

  In Pangolin these are *Bypass Auth* rules of type *Path* on the resource's
  **Rules** tab, written `ical/*` and `api/gcal/callback` (per Pangolin's
  documentation at the time of writing).
- **Invite links and display links** open in a browser, so the person opening
  one meets the proxy's login page first.
- The proxy decides who can reach Homewick; Homewick's own sign-in and PINs still
  decide who is who. Keep both.

## Switching on notifications

Notifications are switched on **per device**, by the person using it.

1. Open Homewick from its home-screen icon.
2. Go to **Settings → Notifications**.
3. Tap **Turn on notifications** and choose **Allow** when the phone asks.
4. Tap **Send a test** to check one arrives.

Below that, **What to tell me about** lets each person choose:

| Switch | What you get |
| --- | --- |
| Events | A reminder at the times set on each event you are part of |
| Bin night | The evening before a collection, saying which bins go out — you choose the time |
| Chores | A nudge at 4pm if any of your chores for the day are not ticked off |
| Daily summary | One message with the day's events, chores and bins — you choose the time |
| List changes | When someone else adds to a shared list |
| Time to leave (Plus) | A nudge when it is time to set off, worked out from where you are (needs location sharing) |
| Places (Plus) | Reminders when you arrive at or leave a saved place |
| Briefings from Ember | Morning, evening and week-ahead updates |
| Renewal reminders | Insurance, MOT and other renewals coming up, and when a better energy deal appears (grown-ups only) |

There are more for the areas your family uses, such as Pets, Trips and
Medicines.

These choices follow the person, not the phone: they apply on every device
that person has switched notifications on for. Everything also collects under
the **bell** at the top of the app, whether or not push notifications are on.

A notification that reaches a phone where nobody, or someone else, is now signed
in does not say what it was about, as long as the phone can reach Homewick.

**If it says "Notifications are blocked":** the phone has been told not to
show notifications from Homewick, and Homewick is not allowed to ask again. Open
the phone's **Settings → Apps → Homewick → Notifications** and allow them (or,
in a browser tab, tap the padlock beside the address → **Permissions** →
**Notifications** → **Allow**), then come back and turn them on.

**If they stop arriving on Android:** some phones put apps to sleep to save
battery. In the phone's settings, exclude Homewick (or Chrome) from battery
optimisation.

## Buttons on notifications

Some notifications carry a button, such as **Done**, **Fed**, **Given** or
**Taken**: a chore (when you have just one that day), the bins, a job someone
gave you, a medicine dose (only when it is the one medicine due at that time),
a pet's meal or dose, and, for grown-ups, a renewal or a due vehicle or house
job. The full list and the rules are in [HELP.md](HELP.md#notifications-buttons-and-tidying-up-after-themselves).

- **Chrome on Android and computers** show the button under the notification.
  Some phones show only two. Pressing it does it without opening Homewick. If the
  phone gets no answer the notification comes back and asks you to press again,
  which is safe: Homewick only does a thing once.
- **A notification goes away by itself** when the thing is done any other way:
  ticked in the app, by someone else, or on the wall display.
- **Buttons can be switched off** under **Settings → Notifications → Buttons
  on notifications**. Anyone holding your phone can press a button, so you may
  want them off on a shared or unlocked device. Notifications still clear
  themselves.

## Sharing photos from the gallery

Once Homewick is **installed on an Android phone** (the Chrome route above), it
appears in the phone's share sheet.

1. In Google Photos or your gallery app, select one or more photos.
2. Tap **Share**, then choose **Homewick**.
3. Homewick opens and asks which album to add them to. Pick an album, or make a
   new one.

The photos upload to your own Homewick server and nowhere else. Everyone in the
family can see the album; tap the heart on a photo to put it in the wall
display's slideshow.

You can always add photos from inside Homewick as well: **Photos** → open an
album → add photos. That is the way to do it on iPhones and on computers,
where the share sheet does not offer Homewick. Photos can be up to 40 MB each,
50 at a time; JPEG, PNG, WebP, GIF and AVIF are accepted.

To move a photo from a family album into a private one, you need to be the
person who added it or who made the album it is in (an admin, if the album's
maker has left).

The activity log says when someone moves another person's photo from one
family album to another, and when an album holding photos other people added is
made private.

## Seeing Homewick events in Google Calendar

Free and Plus both support read-only calendar feeds. Homewick publishes the family calendar as a standard calendar feed (an "ICS"
link) that Google Calendar, Apple Calendar, Outlook and most other calendar
apps can subscribe to. Your Homewick events then sit alongside your work diary.

A family admin finds it under **Settings → Private calendar links** (also
shown in **Settings → Calendars** for admins). If there is no link yet, they
press **Make a new link** and enter their PIN. They then see **your family
calendar link**, a QR code, and instructions for each kind of calendar app.
The link works without signing in, so it is treated as a key: only admins can
see, copy, replace or switch it off. Anyone else asks an admin to add it to
their calendar app for them.

### Google Calendar

Google Calendar on Android cannot add a link from the phone itself — it takes
a minute on a computer, once.

1. Copy the link from Homewick.
2. On a computer, open Google Calendar.
3. Next to **Other calendars** press **+**, then choose **From URL**.
4. Paste the link and press **Add calendar**.
5. On your phone, open the Google Calendar app, go to **Settings**, tap the
   new calendar and switch on **Sync**.

Things to know:

- **Google fetches the calendar from the internet, not from your phone.** It
  can only do that if your Homewick address is reachable from the internet —
  that is, you chose the Caddy-and-domain route in INSTALL.md. A home-network
  address (`http://192.168…`) or a Tailscale-only address will not work with
  Google Calendar; Homewick warns you when the link is one of these.
- **Google is slow to refresh** subscribed calendars — every several hours,
  sometimes only once a day. Changes made in Homewick will not show up there
  straight away. Homewick itself is always up to date.
- **It is one-way and read-only.** Make changes in Homewick.

### If your Homewick is private (Tailscale or home network only)

Use an app that fetches the feed **from the phone** instead of from Google's
servers, so it works over your home Wi-Fi or Tailscale:

- On Android, a calendar-subscription app such as **ICSx⁵** adds the feed to
  the phone's own calendar storage, after which it appears in the Google
  Calendar app (and any other calendar app) on that phone.
- On iPhone and iPad, the built-in Calendar app does this already — see
  [below](#iphone-and-ipad).
- On a computer, Thunderbird, Outlook and Apple Calendar can all subscribe to
  the link directly.

In each case, look for **Subscribe to calendar**, **Add calendar from
internet** or **From URL**, and choose *subscribe* rather than *import* so the
calendar keeps itself up to date.

### Keep the link private

The link contains a long secret, and **anyone who has it can read the whole
family calendar without signing in**. Do not post it anywhere. If it is ever
shared by mistake, an admin can reset it on the same settings page; the old
link stops working at once and each calendar app needs the new one. The link
also changes by itself when an admin is removed or stops being one, and the
other admins are told.

## Showing Google and school calendars inside Homewick

Free and Plus both support ICS imports and subscriptions. On Homewick Cloud, calendar links are not available yet: import a calendar file instead. Two-way Google Calendar synchronisation requires Plus; see [the integration guide](INTEGRATIONS.md#google-calendar-two-way-sync).

The other direction: bring calendars from elsewhere *into* Homewick, so a school
term calendar, a club's fixtures or someone's own Google Calendar appear on
the family calendar and the wall display.

Go to **Settings → Calendars → Subscribe to a calendar link** and choose
**Add calendar** (grown-ups and admins only). Give it:

- a **name**;
- the **calendar link** — an address ending in `.ics`, or one starting with
  `webcal://`. One with a user name and password in it is only read over
  `https`;
- optionally a **category**, which sets the colour its events use;
- **who it is for** — leave everyone unselected if it is for the whole family.

Where to find the link:

- **Google Calendar** — on a computer, open Google Calendar and go to
  **Settings**. Pick the calendar under "Settings for my calendars", scroll to
  **Integrate calendar** and copy the **Secret address in iCal format**.
- **School or club** — look on their website's calendar page for
  "Subscribe", "Sync to calendar" or "iCal feed".

Homewick checks each subscribed calendar about every hour; the refresh button
beside a calendar checks it straight away. Events from these calendars are
**read-only** in Homewick — change them at the source and Homewick follows along.
If a calendar has more repeating events than Homewick can work through, it says
so and tries again the next day.

For a one-off file (an exported calendar, a fixture list, an invitation), use
**Import a calendar file (.ics)** on the same page instead. Imported events become ordinary
Homewick events you can edit, but they will not update if the original changes.

## iPhone and iPad

Homewick works on iPhones and iPads through Safari. There is no App Store app.

**Installing.** Use **Safari** — other browsers on iPhone cannot install web
apps.

1. Open Homewick in Safari and sign in.
2. Tap the **Share** button (the square with an arrow pointing up).
3. Scroll down and tap **Add to Home Screen**, then **Add**.
4. Open Homewick from its new icon.

**Notifications.** On iPhone and iPad, notifications only work when Homewick has
been added to the Home Screen and is **opened from that icon** — so install
first, then go to **Settings → Notifications** inside Homewick and turn them on.
This needs iOS or iPadOS 16.4 or newer.

**Notification buttons.** iPhones and iPads cannot show buttons on a
notification, and cannot have one taken down quietly from elsewhere without risking the
phone's permission for Homewick. So instead: tap the notification, and Homewick
opens with a small bar at the top holding the same one-tap button (or "Already
done by Sam" if it was dealt with). A notification that was dealt with another
way is cleared when you open Homewick, or when the next notification arrives.
The same buttons are also under the bell.

**Calendar.** The built-in Calendar app can subscribe to Homewick's feed
directly: a family admin opens **Settings → Private calendar links**, scans the QR code with the camera (or
tap **Open in calendar app** if you are reading it on the device itself),
then tap **Subscribe** and **Add**. Apple devices refresh subscribed calendars
on their own schedule, usually every few hours.

**What is different from Android.** Homewick does not appear in the iPhone share
sheet, so add photos from inside Homewick. Sign-in is kept separately by Safari
and by the Home Screen app, so sign in (or use your invite link) again after
installing if it asks.

## Location sharing

Location is **off for everyone until they switch it on themselves**, under
**Settings → Location → Share my location**. Sharing and saved places are included in Free; the automatic "time to leave" nudges and reminders when you arrive at or leave a saved place require Plus.

A phone only sends its location **while Homewick is open on it**; Homewick keeps
only the latest position, never a trail; and switching sharing off deletes it
straight away. Each person also chooses whether the rest of the family can see
where they are. The full picture is in
[INTEGRATIONS.md](INTEGRATIONS.md#location-and-privacy).

## Changing phones, and keeping things private

- **New phone:** make an invite for that person (**Settings → Family**, the
  phone icon beside their name), open it on the new phone, then approve the
  phone in **Settings → Trusted devices**.
- **Handing a phone on, or selling it:** sign out first (**Settings → Me →
  Sign out**) and tick **Forget this device too**, so it has to be approved
  again. Signing out only affects that device, and stops its notifications.
- **A lost phone:** see [HELP.md](HELP.md#signing-in-and-pins).
- **Someone leaves the household:** an admin can remove them from the People
  list, which signs all their devices out. Their phones are no longer trusted,
  unless a grown-up or a child with a PIN uses them too
  ([more](ADMIN.md#removing-someone)).
- **Phones stay signed in** while they are used at least every 60 days, and for
  a year at most. After that the phone asks who you are again.
- Set a screen lock on every phone that is signed in to Homewick, and give
  adults a PIN.
