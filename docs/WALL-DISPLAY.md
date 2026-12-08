# The wall display

The wall display is a calm, always-on board for the kitchen or hallway: the
time, the weather, today's plans, what is coming up, which bins go out, the
day's chores, your pinned lists, ideas for things to do and a slideshow of
favourite photos. It is designed for a screen hung in **portrait**, and also
works in landscape and on small screens.

It is simply a special view of Homewick (`/display`) shown in a web browser, so
almost any screen with a browser will do.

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

A display does not sign in as a person. Instead an admin creates a pairing
link, and the screen that opens it becomes a display.

1. On your own phone or computer, go to **Settings → Wall display**.
2. Under **Displays**, add a display and give it a name ("Kitchen tablet").
3. Homewick shows a link and a QR code. **It is shown only this once**, so keep
   the page open until the screen is set up.
4. On the screen itself, open the link in its web browser — scan the QR code
   with a tablet's camera, or type or paste the link.
5. The screen pairs itself and shows the display. It stays signed in from then
   on; its everyday address is simply your Homewick address followed by
   `/display`.

Anyone holding a pairing link can see your family's display, so do not pass it
around. To sign a screen out — or if a link goes astray — remove that display
in **Settings → Wall display**; it stops working immediately. A paired screen
stays signed in for a little over a year, after which you pair it again.

**Preview display** on the same settings page shows the display on the device
in your hand, which is handy while you arrange the panels.

### Which address should the display use?

The pairing link starts with whatever address Homewick knows itself by (your
`PUBLIC_URL`, see [INSTALL.md](INSTALL.md#setting-public_url)). A wall display
at home does not have to use that one. If your `https://` address only works
through Tailscale, say, you can swap the start of the link for Homewick's local
address and it will pair just the same:

```
https://pi.your-tailnet.ts.net/api/auth/display-login?key=AbC…
            becomes
http://raspberrypi.local:4000/api/auth/display-login?key=AbC…
```

If the display runs on the very computer that runs Homewick, use
`http://localhost:4000/…`.

One difference: over `https://` (or `localhost`) Homewick can ask the device to
keep its screen awake. Over a plain `http://` address it cannot, so make sure
the device's own settings stop the screen sleeping — the instructions below
do that.

## Raspberry Pi kiosk

These steps turn a Raspberry Pi with Raspberry Pi OS (with desktop) into a
display that starts by itself when it is switched on.

### 1. Pair it

Using the Pi's desktop, open Chromium, and open the pairing link once (see
above). Check the display appears, then close Chromium. Use the normal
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
  --check-for-update-interval=31536000 \
  "$URL/display"
```

```sh
chmod +x /home/pi/homewick-kiosk.sh
```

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

Homewick's display already refreshes itself in the small hours and whenever a
new version arrives, but a computer that is never switched off benefits from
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
backlight off. If you would like it completely dark, add these to your own
crontab (`crontab -e`, without `sudo`) — the screen's name is whatever
`wlr-randr` lists:

```
0 22 * * *  WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlr-randr --output HDMI-A-1 --off
30 6 * * *  WAYLAND_DISPLAY=wayland-0 XDG_RUNTIME_DIR=/run/user/1000 wlr-randr --output HDMI-A-1 --on
```

## Android and Fire tablets

### The simple way: Chrome

1. Open the pairing link in Chrome and check the display appears.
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

1. Install it and, when it asks for a **Start URL**, enter the pairing link.
   The display appears.
2. Open Fully's settings (swipe in from the left edge) and change
   **Web Content Settings → Start URL** to your Homewick address followed by
   `/display`, for example `http://raspberrypi.local:4000/display`. (Leaving
   the pairing link there would pair the tablet afresh on every restart.)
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

Everything is under **Settings → Wall display**, and applies to every paired
display. Changes appear on the wall within a moment.

**Panels.** Switch panels on or off and put them in order, top to bottom:

| Panel | Shows |
| --- | --- |
| Clock and date | The time, big enough to read across the room, with a line for birthdays, bank holidays and school holidays |
| Weather | Now, later today and the days ahead |
| Today's plans | Everyone's events for today |
| Coming up | The next few days at a glance |
| Bin day | Which bins go out next |
| Chores | Today's jobs, to tick off on a touch screen |
| Lists | The lists you pin, such as the shopping list |
| Photo slideshow | Family photos, one after another — favourites first |
| Ideas | Things to do, picked for the weather and your free days |
| What's on nearby | Shows and events near home (needs a Ticketmaster key — see [INTEGRATIONS.md](INTEGRATIONS.md)) |

A panel only takes up room when it has something to show: with no bins set
up, or no photos uploaded yet, that panel quietly stays away.

The slideshow shows your favourites first and, if there is room, mixes in
other photos, leaning towards recent ones. To make a photo a favourite, open
it in its album and tap the heart, **Show on the wall display**.

**Pinned lists.** Choose which lists stay up on the display. The shopping
list is the usual one.

**Look and timing.**

- **Theme** — Light, Dark, or Auto (light in the daytime, dark during the
  night hours below).
- **Night dimming** — the two times between which the display dims.
- **Photo slideshow** — how long each photo stays up, from 5 seconds to 10
  minutes.

## Night dimming

Between the **From** and **Until** times (21:30 and 06:30 unless you change
them) the display dims right down so it is not glaring in a dark house, and
the slideshow and animations slow to a gentle pace. Touch the screen and it
brightens for a few seconds so you can read it, then settles again.

The dimming is done by Homewick darkening the picture; it cannot change the
screen's own backlight. For a completely dark screen overnight use the
device's own schedule — see step 6 of the Raspberry Pi section, or a
tablet's bedtime / Do Not Disturb settings.

## Using it by touch

The display is for looking at, with two exceptions that are handy on a touch
screen:

- **Chores** — tap a chore to tick it off. If it is a job anyone can do, the
  display asks **Who did it?** with everyone's face to choose from. Tap a
  ticked chore again to undo it.
- **Lists** — tap an item on a pinned list to tick it off. It stays on
  screen, crossed out, for a few seconds in case you want to tap it again to
  undo, then slips away.

Touching the screen also brings up a small **full screen** button in the
corner, which is useful on a tablet's ordinary browser.

Nothing else can be changed from the wall: a paired display cannot add or
edit events, open albums or reach Settings, so it is safe to leave where
visitors can touch it.

## Good to know

- **It looks after itself.** The display keeps itself up to date as things
  change, reloads itself quietly in the small hours and when a new version of
  Homewick arrives, and hides the mouse pointer when nobody is using it.
- **Burn-in protection.** The whole picture shifts by a few pixels every few
  minutes, so nothing sits on exactly the same pixels all day.
- **If the network drops,** a small "offline" marker appears and the display
  carries on showing what it last knew. It reconnects by itself.
- **Wrong time on the clock?** The display uses the clock and time zone of the
  device it is running on. Set the device's time zone to match your
  household's.
- **Text too small or too large?** The display sizes everything from the
  screen's shape. Make sure the browser's zoom is at 100% and, on a Pi, that
  the screen resolution is set to the monitor's own.
