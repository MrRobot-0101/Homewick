# The wall display

The wall display is a calm, always-on board for the kitchen or hallway: the
time, the weather, today's plans, what is coming up, which bins go out, the
day's chores, your pinned lists, ideas for things to do and a slideshow of
favourite photos. It is designed for a screen hung in **portrait**, and also
works in landscape and on small screens.

It is simply a special view of Homewick (`/display`) shown in a web browser, so
almost any screen with a browser will do.

**Editions:** Free includes one paired display, with its layout, themes, seasonal appearance and touch controls. Plus adds unlimited paired displays and automatic layout schedules (times of day, school days, weekends and holidays). Some panels and integrations also require Plus. The managed Cloud option is not open to new households yet.

- [Choosing hardware](#choosing-hardware)
- [Pairing a display](#pairing-a-display)
- [Raspberry Pi kiosk](#raspberry-pi-kiosk)
- [Android and Fire tablets](#android-and-fire-tablets)
- [Choosing what it shows](#choosing-what-it-shows)
- [Night dimming](#night-dimming)
- [Using it by touch](#using-it-by-touch)
- [Good to know](#good-to-know)

## Choosing hardware

| Option | Good for | Notes |
| --- | --- | --- |
| **An old Android tablet** | The cheapest start — you may already own one | 10 inches or more reads well across a kitchen. Touch works out of the box. |
| **An Amazon Fire tablet** (HD 8 or HD 10) | A cheap new touch screen | Use the Fully Kiosk Browser app (see below) rather than the built-in browser. |
| **A Raspberry Pi with a monitor turned on its side** | A big, proper wall panel | Any Pi 4 or 5 and any HDMI monitor; 22 to 27 inches at 1080p looks right. A touch monitor is a nice extra, not a necessity. The same Pi can run Homewick itself. |
| **An old iPad** | Re-using what you have | Open the display in Safari, add it to the Home Screen, and use Guided Access (Settings → Accessibility) to keep it on that screen. |

Whatever you choose, it needs to stay on charge or mains power, and it needs
to reach Homewick over your home network.

Tablets left on charge for years can suffer swollen batteries. A plug-in timer
or smart plug that cuts the charger for part of each day is a cheap
precaution.

## Pairing a display

A display does not sign in as a person. A family admin pairs it with a short
code, and from then on it shows the family dashboard and nothing else: nobody can
sign in on it, and it cannot change settings or approve anything.

1. On the screen itself, open your Homewick address in its web browser. It
   shows **This device needs approval**.
2. Choose **Set up as a wall display**. The screen shows a code such as
   `DDSZ-HXQN`. It works once, for ten minutes.
3. On your own phone or computer, go to **Settings → Trusted devices** and
   choose **Pair a wall display** (or **Settings → Wall display → Pair a
   wall display**). Type the code, give the display a name ("Kitchen tablet"),
   say [where the screen is](#where-is-this-screen) and confirm with your PIN.
4. The screen moves on by itself and shows the display. Its everyday address is
   your Homewick address followed by `/display`.

### On Homewick Cloud: start.homewick.app

A Homewick Cloud household's address is long, so a display can skip typing it:

1. On the screen, open **start.homewick.app**. It shows a code such as
   `KX7P-3MRD`, and a new one every ten minutes until it is used.
2. On your own phone or computer, go to **Settings → Trusted devices → Pair a
   wall display**, type the code, give the display a name, say where the
   screen is and confirm with your PIN.
3. Within a couple of seconds the screen says **Connecting to** your
   household and opens your display.

The screen remembers your household: whenever it opens start.homewick.app
again (after a reboot, say), it goes straight to your display, with no code.
If you remove it in **Settings → Trusted devices**, it goes back to
start.homewick.app and shows a new code. To make a screen forget your
household by hand, open **start.homewick.app/reset** on it.

If the set-up opens on a phone or computer that is in use, Homewick asks first:
carrying on turns it into a wall display and signs out whoever is on it.

Your household never contacts start.homewick.app. Your phone hands the screen
a one-time ticket through it, which works once, for ten minutes, and
start.homewick.app keeps nothing about your household. Only someone with
your PIN can pair a screen, and a paired screen only shows the family
dashboard. Self-hosted Homewick pairs with its own code, as above.

To give a second screen the same set-up, choose **Pair new screen** next to
that display in **Settings → Wall display** and type the code the new screen
shows.

### Where is this screen?

Visitors and tradespeople may walk past a screen in the hall. So Homewick asks
where a new display is, and lets it see only what suits that place:

| Choice | What the screen can see |
| --- | --- |
| **Hallway** | The calendar, weather, bins and lists |
| **Kitchen or living room** (already chosen for you) | The same, and chores, meals, occasions, pets and photos |
| **Private room** | Everything a display may show, such as trips and the emergency page too |

A screen can always see what its own panels show, wherever it is, so your
answer never makes a panel disappear. If you add a panel later, the screen can
see that area from then on. If you take it off, it no longer can, unless the
place allows it. Letting one screen see more than before asks for your PIN.
Changing a layout that several screens share does not, but the activity log
says which screens can see more. To keep a screen to a fixed list whatever the
layouts show, choose **Choose the areas myself**.

"Coming up" leaves out dates from areas the screen can't see. To have trips
there, choose **Private room**, or choose the areas yourself.

Ember's briefing takes nothing from Trips, on any screen. It can mention chores
and list items. If a screen can't see chores, or can't see lists, its briefing
leaves them out and is the plain version, never one written by AI. That is so
in a hallway with no chores panel. Every other screen gets the household's
briefing.

**Settings → Wall display** says in words what each display can see. To change
it, tap the settings button next to the display. Displays paired before
Homewick asked this question still see every area until you change them.

### Replacing a screen

A broken or old tablet can be replaced on Free: you don't need Plus. In
**Settings → Wall display**, choose **Pair new screen** next to the display
and type the code the new screen shows. It takes on the same name and set-up.
If you still have the old screen, remove it in **Settings → Trusted
devices**.

Free includes one wall display, and a display keeps its place after its
screen is removed in Trusted devices. So if you choose **Pair a wall
display**, Homewick names the display you already have and offers **Pair a
replacement**. To start afresh instead, remove the display in **Settings →
Wall display** first.

### Removing a screen

To stop a screen showing Homewick, remove it in **Settings → Trusted
devices** (this keeps its name and set-up, ready for a new screen), or remove
the display in **Settings → Wall display** (this removes them too). It goes
blank straight away and has to be paired again. A paired screen stays paired as
long as it is used at least once every 400 days.

A display stays on if the admin who set it up leaves the family. The other
admins are told to check it, and **Settings → Trusted devices** still shows who
set it up.

Screens paired with an old pairing link before this version keep working.
An old pairing link opened again no longer signs anything in: it only asks a
family admin to approve that screen.

**Preview display** on the same settings page shows the display on the device
in your hand, which is handy while you arrange the panels.

### Which address should the display use?

Any address that reaches your Homewick works, as long as the screen keeps
using the same one: the pairing is remembered per address by the screen's
browser. If your `https://` address only works through Tailscale, say, a
display at home can use Homewick's local address instead
(`http://raspberrypi.local:4000`). If the display runs on the very computer
that runs Homewick, use `http://localhost:4000`.

Use the `https://` address if the display can reach it. Over plain `http://`
between two devices, others on your network could read what the display shows
and any PIN typed on it.

One difference: over `https://` (or `localhost`) Homewick can ask the device to
keep its screen awake. Over a plain `http://` address it cannot, so make sure
the device's own settings stop the screen sleeping — the instructions below
do that.

## Raspberry Pi kiosk

These steps turn a Raspberry Pi with Raspberry Pi OS (with desktop) into a
display that starts by itself when it is switched on.

### 1. Pair it

Using the Pi's desktop, open Chromium at your Homewick address (on Homewick
Cloud, at start.homewick.app) and pair it with a code (see above). Check the display appears, then close Chromium. Use the normal
Chromium window for this, not an incognito one — the pairing is remembered in
Chromium's ordinary profile.

### 2. Stop the screen going blank

```sh
sudo raspi-config
```

Choose **Display Options → Screen Blanking** and answer **No**.

### 3. Turn the picture for a portrait screen

On the desktop, open **Preferences → Screen Configuration**, right-click the
screen, choose **Orientation**, pick **Left** or **Right** to suit how the
monitor is hung, and apply. Touch input turns with it.

If you prefer the command line, add one of these to the start-up script in
the next step, before the line that starts Chromium (`wlr-randr` or `xrandr`
on its own lists the name of your screen):

```sh
wlr-randr --output HDMI-A-1 --transform 90      # Wayland (current Raspberry Pi OS)
xrandr --output HDMI-1 --rotate left            # X11 (older releases)
```

### 4. Start the display automatically

Create a small script, `/home/pi/homewick-kiosk.sh` (change `pi` to your user
name, and the address to the one your display uses):

```sh
#!/bin/sh
# Homewick wall display: wait until Homewick answers, then open it full screen.
URL="http://localhost:4000"

until curl -fsS "$URL/api/health" >/dev/null 2>&1; do
  sleep 3
done

exec chromium --kiosk --noerrdialogs --disable-infobars --no-first-run \
  --disable-session-crashed-bubble --disable-features=Translate \
  --check-for-update-interval=31536000 --force-prefers-reduced-motion \
  "$URL/display"
```

On **Homewick Cloud**, use this script instead. It opens start.homewick.app,
which sends a paired screen straight to its household:

```sh
#!/bin/sh
# Homewick Cloud wall display: wait for the internet, then open start.homewick.app full screen.
URL="https://start.homewick.app"

until curl -fsS "$URL/healthz" >/dev/null 2>&1; do
  sleep 3
done

exec chromium --kiosk --noerrdialogs --disable-infobars --no-first-run \
  --disable-session-crashed-bubble --disable-features=Translate \
  --check-for-update-interval=31536000 --force-prefers-reduced-motion \
  "$URL"
```

```sh
chmod +x /home/pi/homewick-kiosk.sh
```

`--force-prefers-reduced-motion` tells Homewick to keep photos and icons still,
which leaves the Pi idle most of the time. Photos still fade from one to the
next. If your display already runs with an older copy of this script, add it to
the line that starts Chromium. Leave it out if you want **Gentle photo movement**
(see [Choosing what it shows](#choosing-what-it-shows)) or the **Gentle movement**
of [seasonal artwork](#seasonal-appearance): with it, those settings do nothing.

On older Raspberry Pi OS releases the browser's command is `chromium-browser`
rather than `chromium`.

Now have the desktop run it at start-up. Which file to edit depends on your
Raspberry Pi OS release — use whichever of these folders already exists:

- **Current releases (Wayland, "labwc")** — add this line to
  `~/.config/labwc/autostart` (create the file if it is missing):

  ```sh
  /home/pi/homewick-kiosk.sh &
  ```

- **Earlier Bookworm releases ("wayfire")** — add to the end of
  `~/.config/wayfire.ini`:

  ```ini
  [autostart]
  homewick = /home/pi/homewick-kiosk.sh
  ```

- **Older, X11 releases** — add this line to
  `~/.config/lxsession/LXDE-pi/autostart` (copy it from
  `/etc/xdg/lxsession/LXDE-pi/autostart` first if it is missing):

  ```
  @/home/pi/homewick-kiosk.sh
  ```

Make sure the Pi signs in to the desktop by itself: `sudo raspi-config` →
**System Options → Boot / Auto Login → Desktop Autologin**. Then restart:

```sh
sudo reboot
```

The display should appear, full screen, a little while after the desktop
does. To get out of kiosk mode, plug in a keyboard and press **Alt+F4**.

### 5. Restart it every night (optional but sensible)

Homewick's display already refreshes itself in the small hours and picks up new
versions by itself, but a computer that is never switched off benefits from
a regular restart:

```sh
sudo crontab -e
```

and add:

```
30 4 * * * /sbin/shutdown -r now
```

That restarts the Pi at half past four every morning. If the same Pi runs
Homewick, it comes back by itself (Docker's restart policy or the systemd
service sees to that), and the kiosk script waits for it.

### 6. Switch the screen off overnight (optional)

Homewick dims the picture at night (see below) but does not turn the monitor's
backlight off, even with a black screen. If you would like it completely dark, add these to your own
crontab (`crontab -e`, without `sudo`) — the screen's name is whatever
`wlr-randr` lists:

```
0 22 * * *  WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlr-randr --output HDMI-A-1 --off
30 6 * * *  WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlr-randr --output HDMI-A-1 --on
```

## Android and Fire tablets

### The simple way: Chrome

1. Open your Homewick address in Chrome, pair it with a code (see above) and
   check the display appears.
2. Tap the **⋮** menu → **Add to Home screen** → **Install**. Opened from its
   new icon, Homewick fills the screen with no address bar. (This needs an
   `https://` address; on plain `http://` you get a bookmark that opens in a
   Chrome tab instead.)
3. Stop the tablet sleeping. Over `https://` Homewick keeps the screen awake by
   itself while the display is showing. Otherwise, switch on **Developer
   options** (Settings → About tablet → tap **Build number** seven times),
   then turn on **Stay awake** (the screen never sleeps while charging).

### The sturdier way: Fully Kiosk Browser

[Fully Kiosk Browser](https://www.fully-kiosk.com) is an Android app made for
exactly this job: it starts with the tablet, keeps the screen on, and brings
the page back if anything goes wrong. The basic version is free. It is on
Google Play; for Fire tablets, download it from the maker's website.

1. Install it and, when it asks for a **Start URL**, enter your Homewick
   address. Pair it with a code (see above); the display appears.
2. Open Fully's settings (swipe in from the left edge) and change
   **Web Content Settings → Start URL** to your Homewick address followed by
   `/display`, for example `http://raspberrypi.local:4000/display`.
3. Useful settings:
   - **Device Management → Keep Screen On**: on.
   - **Device Management → Launch on Boot**: on.
   - **Web Auto Reload → Auto Reload on Network Reconnect**: on.
   - **Screensaver**: leave off — Homewick has its own slideshow and night
     dimming.
   - **Web Zoom and Scaling**: leave zoom off; Homewick sizes itself to the
     screen.
4. Optional, in the paid version: **Kiosk Mode** stops little fingers leaving
   the display, and **Motion Detection** can wake the screen when someone
   walks up to it.

On a Fire tablet, also turn off the lock screen adverts if yours has them
(Amazon charges a small fee to remove them), or the tablet will show those
when it wakes.

## Choosing what it shows

Everything is under **Settings → Wall display**. Changes appear on the wall
within a moment.

**Layouts.** A layout is a set of panels. Every display shows the **Household
default** unless you give it a layout of its own. Tap the pencil next to a layout
to switch panels on or off, put them in order, top to bottom, and choose their
size. **New layout** saves another, such as Morning or Guests.

**Times of day** (part of Homewick Plus) switches to a saved layout at the times
you choose. **One screen only:** tap the settings button next to a display and
choose its **Layout**.

**School days, weekends and holidays** (part of Homewick Plus) shows a saved
layout in place of the household default on some kinds of day. Nothing changes
until you choose one. The display changes over at midnight, in your household's
time zone. If it has lost the server it still changes over, for up to two weeks,
but panels that were not already showing may be missing until the server is back.

| Kind of day | Which days |
| --- | --- |
| **School days** | Weekdays that are not a holiday |
| **Weekends** | Every Saturday and Sunday, in the school holidays too |
| **Holidays** | Weekdays that are a bank holiday, or in a holiday on your **Settings → School holidays** page. Inset days go on that page as well |

- **When Homewick can't tell, it shows the household default.** A weekday only
  counts as a school day while a school holiday on that date or later is on the
  list. So keep the list going at least one holiday ahead. The same happens
  while the bank holiday dates have not been fetched.
- **Outside the UK** Homewick has no public holiday dates. Add them to the
  school holidays page.
- **Times of day come first.** During a time of day you set, its layout shows on
  every kind of day.
- A display with a layout or panels of its own does not change.

The panels are:

| Panel | Shows |
| --- | --- |
| Clock and date | The time, big enough to read across the room, with a line for birthdays, bank holidays and school holidays |
| Weather | Now, later today and the days ahead |
| Dinner tonight | Tonight's meal, who is cooking, what to take out of the freezer and food to use up soon |
| Today's plans | Everyone's events for today |
| Coming up | The next few days at a glance |
| Bin day | Which bins go out next, with **Put out** for today's or tomorrow's collection |
| At home | Who is in, the heating, anything left open and when the washing has finished |
| Chores | Today's jobs, to tick off on a touch screen |
| Pets | Who has been fed and walked today, to tick off on a touch screen |
| Lists | The lists you pin, such as the shopping list |
| Photo slideshow | Family photos, one after another — favourites first |
| Ideas | Things to do, picked for the weather and your free days |
| What's on nearby | Shows and events near home (only where the server has a Ticketmaster key — see [INTEGRATIONS.md](INTEGRATIONS.md#events-near-you-ticketmaster)) |

A panel only takes up room when it has something to show: with no bins set
up, or no photos uploaded yet, that panel quietly stays away.

The slideshow shows your favourites first and, if there is room, mixes in
other photos, leaning towards recent ones. To make a photo a favourite, open
it in its album and tap the heart, **Show on the wall display**.

Each display gets up to 200 photos at a time and shows them all before any
comes round again. It gets a new choice about every six hours. With 200
favourites or more, only favourites are shown. A photo you add, delete or make
private is taken into account straight away.

**Pinned lists.** Choose which lists stay up on the display. The shopping
list is the usual one.

**Look and timing.**

- **Light or dark** — Light, Dark, or Auto (light in the daytime, dark during the
  night hours below).
- **Night dimming** — the two times between which the display dims.
- **Show only the clock at night** — a dim clock on black during those hours,
  instead of the dimmed board. Off unless you switch it on.
- **Slideshow speed** — how long each photo stays up, from 5 seconds to 10
  minutes.
- **Gentle photo movement** — photos slowly drift and zoom while they are up.
  Off unless you switch it on, because it keeps the screen working all day. A
  device set to reduce motion keeps its photos still whatever you choose here.

### Seasonal appearance

The display can look a little festive at the right times of year: a garland along
the top edge, a tint, and low hills (the sea in summer) along the bottom. It all
sits behind the panels, so the clock, calendar, photos and warnings look and work
as they always do. It is off until you choose it in **Settings → Wall display →
Seasonal appearance**.

- **Off** — the ordinary look.
- **Automatic, by date** — each theme appears and goes by itself, at midnight in
  your household's time zone. Untick any your family does not keep.
- **One theme**, kept up until you change it.

| Theme | Dates |
| --- | --- |
| Winter | 1 December to 31 January |
| Christmas | 1 December to 5 January |
| New Year | 31 December and 1 January (and 2 January in Scotland) |
| Spring | 20 March to 30 April |
| Easter | Palm Sunday to Easter Monday |
| Summer | 21 June to 31 August |
| Autumn | 22 September to 14 November |
| Halloween | 25 to 31 October |
| Bonfire Night | 3 to 5 November (England, Wales and Scotland) |

Christmas, New Year, Easter, Halloween and Bonfire Night show in place of the
season they fall in. Untick Christmas and you have winter instead. Valentine's
Day and the days of St David, St Patrick, St George and St Andrew are there to
add; each is a garland and a light tint, for the day. Scotland and Northern Ireland go by the
bank holiday region in **Settings → Household**. To see a theme before its time,
use the links under the setting to open it in the preview.

**Gentle movement** lets a little snow, or a few petals or leaves, drift down
behind the panels for less than a minute, every five minutes. Summer, New Year,
Bonfire Night and the single days stay still. It is off unless you switch it on.
Nothing moves at night, while the display is offline or its calendar is out of
date, or on a device set to reduce motion, which includes a Raspberry Pi set up as
above. Leave it off on a Raspberry Pi or an older tablet; the artwork is there
either way.

To give one screen its own choice, press the settings button beside it under
**Displays** and switch off **Same seasonal appearance as the other displays**.

This does not change which panels a display shows. For that, see the layouts
above.

## Night dimming

Between the **From** and **Until** times (21:30 and 06:30 unless you change
them, in your household's time zone) the display dims right down so it is not
glaring in a dark house. The photo slideshow and the ideas come down until
morning, nothing moves, and the rest of the board has the room. Seasonal artwork
stays, dimmed, and is not shown behind the night clock. Touch the screen
and it brightens for a few seconds so you can read it, then settles again.

For a darker screen, switch on **Show only the clock at night** in **Settings →
Wall display**. The display then shows a dim clock on black. The bins appear
under it while they need putting out, and go once someone has pressed **Put out**. Touch the screen, or press a key, to see
the whole board for a minute.

When the night hours end, the display gets everything afresh and the photos
come back. **Preview display** always shows the whole board, photos included.

The dimming is done by Homewick darkening the picture; it cannot change the
screen's own backlight. On most screens a black picture saves work for the
device but little electricity. For a completely dark screen overnight use the
device's own schedule — see step 6 of the Raspberry Pi section, or a
tablet's bedtime / Do Not Disturb settings.

## Using it by touch

The display is mostly for looking at. These things can be done on a touch
screen:

- **Events** — tap an event in **Today's plans** to open it where it is: when it
  is, where, who it is for and how long until it starts. In **Coming up**, this
  also lists everything else on that day, to tap in turn. Tap the event again to
  close it, or leave it: it closes by itself a minute after the last touch. On a
  small screen the events around it may make room until it closes. The board
  never shows an event's notes, guests or costs. On a full board the rows stay
  as small as without touch, so that nothing is left out. If you open the one
  next to it by mistake, close it and tap again.
- **Chores** — tap a chore to tick it off. If it is a job anyone can do, the
  display asks **Who did it?** with everyone's face to choose from. Tap a
  ticked chore again to undo it.
- **Bins** — tap **Put out** once they are out, for today's or tomorrow's
  collection. The evening reminder is then not sent, or goes away if it was.
  **Undo** takes it back.
- **Lists** — tap an item on a pinned list to tick it off. It stays on
  screen, crossed out, for a few seconds in case you want to tap it again to
  undo, then slips away.
- **Pets** — tap a feed or a walk to tick it off. Tap again to undo a tick made
  on a wall display; one made on a phone has to be undone on a phone. To stop
  ticks at the wall for one pet, open that pet, press **Edit** and switch off
  **Children can mark meals as fed** or **Children can mark walks as done**. That
  stops children ticking them on their phones too. Tapping a medicine asks who is
  giving it and for their PIN.
- **At home** — tap a light to switch it on or off. A scene asks for a family
  member's PIN, and so does a light when **Anyone can tick things off** is
  switched off. Only the lights and scenes a grown-up has chosen for that display
  are there, and none are to begin with.

When something asks for a PIN, a touch screen shows a large number pad. The PIN
appears only as dots, and a real keyboard still works. The box closes by itself
after 25 seconds if left alone. The rules are the same as
everywhere else: 6 to 12 digits for grown-ups, 4 to 12 for children, and a pause
after several wrong tries.

Touching the screen also brings up a small **full screen** button in the
top-right corner, which is useful on a tablet's ordinary browser.

Nothing else can be changed from the wall: a paired display cannot add or
edit events, open albums or reach Settings. Visitors can tick things off and
switch those lights too. For a screen they pass, switch off **Anyone can tick
things off** in that display's settings: it is then for looking at, apart from
things done with a PIN. Events can still be opened. The bins
have no **Put out** button there: use a phone.

## Good to know

- **Today's count.** The heading and Ember's briefing count the same way:
  "3 timed · 1 all day". When the timed events are over it says "No more timed
  events", and never "all done" while an all-day item is still showing.
- **In the evening** the panel leads with tomorrow's first appointment. A "Get
  ready" line lists anything on your lists that is due tomorrow. Long shopping
  names wrap instead of being cut off.
- **When did it last update?** Tap the **top-left** corner of the screen, or press
  **i** on a keyboard, to see "Last updated 14:32" (with the day, if it was not
  today). If Homewick cannot read the calendar it says so there ("Calendar
  delayed" or "Calendar unavailable", with the time) and the display keeps showing
  what it last knew. The time is when Homewick itself last answered, even if the display is
  showing a saved copy. Screen readers can read it from the same corner.
- **Ember is still on the display.** Its briefing sits just under the clock.
  When the calendar or the bins change, the briefing changes with them. Ember's flame stays
  still there, because its animation kept the screen redrawing all day.
- **Polling.** While its live connection is up, the display hears about changes at
  once and only checks for them every 5 minutes as a safety net, or every 30
  minutes at night. As soon as the live connection drops, it goes back to checking
  what is on screen as often as each panel needs (as often as every minute). If
  the live connection is refused, for example because a proxy or tunnel answers
  while Homewick restarts, the display asks for it again by itself. Day and night,
  it also makes a very small check every 30 seconds that Homewick still answers.
  On the **At home** panel, lights, doors, windows and appliances change at
  once. Readings such as watts and temperatures refresh at most once a minute
  while nothing else is changing, so a busy electricity meter does not keep the
  display working all day.
- **Photo sizes.** The display loads a smaller copy of each photo when that is
  sharp enough for the panel, and the full-screen copy when it is not.

- **It looks after itself.** The display keeps itself up to date as things
  change, reloads itself quietly in the small hours, and hides the mouse pointer
  when nobody is using it. Over `https://` (or `localhost`) it also switches to a
  new version of Homewick soon after it arrives, but waits while someone is
  touching the screen. Over a plain `http://` address it takes the new version at
  its next refresh, which is at most about six hours away.
- **Burn-in protection.** The whole picture shifts by a few pixels every few
  minutes, so nothing sits on exactly the same pixels all day.
- **If the network drops,** or Homewick stops answering, a small red dot appears
  in the top-left corner within about a minute and the display carries on showing
  what it last knew. Tap the dot to see when it last updated. The dot also appears
  if the calendar could not be read for ten minutes, or for 40 minutes at night,
  when it is read less often. It goes, and the display catches up, by itself.
- **If the network drops while Homewick is opening,** the display keeps trying by
  itself until it has loaded, at first every few seconds and then less often. The
  page may reload a few times. This can take up to five minutes after the network
  is back. You can press **Try again** if you do not want to wait. If the device has
  never opened Homewick before, or its browser data was cleared, it may not have
  received the part that keeps trying. If nothing happens, press **Try again** once.
- **Wrong time on the clock?** The display shows your household's time zone,
  whatever zone the device is set to. Check it under **Settings → Household**.
  If the time is wrong by some minutes, it is the device's own clock that is
  out: turn on automatic date and time on the device.
- **Text too small or too large?** The display sizes everything from the
  screen's shape. Make sure the browser's zoom is at 100% and, on a Pi, that
  the screen resolution is set to the monitor's own.
