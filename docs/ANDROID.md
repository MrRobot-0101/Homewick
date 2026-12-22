# Homewick on an Android phone

**Installing from Chrome is the supported way to put Homewick on an Android phone.**
There is also an Android app, but it is a beta shell that is **not published**:
no download is offered, and no release carries an APK. If you want it anyway,
you can build it yourself with the steps in this guide. Either way, the phone is
just a window onto your own Homewick server — nothing is stored with anyone
else.

| | **A. Install from Chrome (PWA) — supported** | **B. The Homewick Android app — beta, build it yourself** |
|---|---|---|
| Best for | Almost everyone | Servers on plain `http://`, phones without Google services, people who want reminders that never depend on a push service |
| Needs | Homewick reachable over **HTTPS** | Nothing special — `http://192.168.x.x:4000` works |
| Install | Chrome menu → *Add to Home screen* → *Install* | Build the APK yourself and install it on the phone (no download is offered) |
| Reminders | Web Push (through Google's push service, end-to-end encrypted) — arrive even when Homewick is closed | Scheduled **on the phone itself** — arrive even when the app is closed, the phone was restarted, or there is no internet |
| Instant notices ("Sam added milk") | Yes, pushed | Only while the app is open — see [limitations](#what-the-app-cannot-do) |
| "Share to Homewick" from the gallery | Yes | No |
| Works offline | Yes (cached shell) | Partly: HTTPS servers get the same cached shell; on `http://` it needs the server |
| Location sharing | While Homewick is open, HTTPS only | While the app is open, HTTP or HTTPS |
| Updates | Automatic | Build a newer APK and install it over the old one |

**Recommendation: use A if your Homewick has an HTTPS address** (for example
through Tailscale: `https://homewick.your-tailnet.ts.net`). It is the full
experience and it updates itself. B is for people who are comfortable building
an app, when they can't have HTTPS or when web push doesn't reach the phone (no
Google Play services, aggressive battery savers). You can use both on different
phones in the same family.

---

## A. Install as an app from Chrome (recommended)

1. On the phone, open your Homewick address in **Chrome** and sign in (or open an
   invite link from *Settings → Family → Invite a phone*).
2. Chrome menu (⋮) → **Add to Home screen** → **Install**. Homewick now has its
   own icon, opens full-screen and appears in the app drawer.
3. Open it from the new icon, go to **Settings → Notifications** and switch
   notifications on. Android will ask for permission once.

Why HTTPS matters: browsers only allow service workers (offline use, push
notifications), the share target and location on secure addresses. Over
`http://192.168…` Chrome will still add a home-screen shortcut, but it is only
a bookmark — no push, no offline. If that is your situation, either put HTTPS
in front of Homewick (Tailscale Serve and Caddy are the easy ways) or use the
Android app below.

---

## B. The Homewick Android app (beta, build it yourself)

The Android app is a beta and is not published. To use it you build it yourself
(see [Building locally](#for-developers)).

The app is a thin shell: it shows the very same Homewick web app, loaded from
your server, and adds a few things a browser can't do.

### What it adds

- **Reminders without Google push.** While you are signed in, the app keeps a
  copy of your next 72 hours of reminders (events, bin nights, chores) in
  Android's own alarm scheduler. They fire at the right minute even if the app
  is closed, the phone is offline, or the server is switched off. The copy is
  refreshed each time you open the app, every 15 minutes while it is open, and
  straight after anything changes.
- **Buttons on reminders.** The bin night reminder, and the chore reminder when
  you have just one that day, carry a
  button such as **Done**. On Android a button always opens Homewick for a
  moment: pressing it starts the app, which then tells the server and does not
  take you to another page. If the server cannot be reached the press is kept
  on the phone and sent the next time the app syncs, but only if that is the
  same day; after that it is dropped. If the server says no (someone else got
  there first, or you may no longer do it) the reminder's page opens instead.
- **Location sharing over plain http.** If you have switched on location
  sharing in Homewick (*Settings → Location*), the app reports the phone's
  position while it is open — using the phone's location service directly, so
  it works even when the server isn't on HTTPS.
- **Feels native.** The Android back button works (closes dialogs, goes back,
  never quits by accident), the status bar follows Homewick's light/dark theme,
  links to other sites open in your browser, and "Share" buttons open
  Android's share sheet.

### What the app cannot do

Be clear-eyed about these before choosing it over the PWA:

- **No instant push.** Things that are not known in advance — "Mum added
  eggs to the shopping list", arrive/leave place reminders, Ember's briefings —
  only show up when you next open the app. Scheduled reminders are unaffected.
- **A reminder dealt with elsewhere stays until you open the app.** If you
  tick something on another phone, or someone else does, a reminder that is
  already scheduled or already showing here is removed the next time Homewick
  is open and syncs, not at the moment it happens. The phone has no push
  connection and nothing runs while the app is closed, so it can still fire
  in the meantime.
- **Reminders further than 72 hours away** are picked up the next time the
  app is opened. Open it at least every couple of days (most families do).
- **No location when the app is closed.** Android only gives the app your
  position while it is on screen (and for a short while after). There is no
  background tracking, by design — it also means "arrive at the supermarket"
  reminders only fire if Homewick is open at the time.
- **No "Share to Homewick"** from other apps, and no downloading of original
  photos to the phone's storage from inside the app.
- **It is a debug-signed build.** Fine for your own family; Android will warn
  about installing from an unknown source and Play Protect may ask to scan it.
  See [Updating](#updating) for what that means in practice.
- Self-signed HTTPS certificates are not accepted. Use `http://` on the home
  network, or a real certificate (Tailscale gives you one for free).

### Which phones and tablets it runs on

Both the app and the Chrome install draw the pages with the phone's own
browser engine, so what matters is the version of **Android System WebView**
(for the app) or **Chrome** (for the install), not the Android version.

- **The minimum is WebView / Chrome 89** (March 2021). The app itself needs
  **Android 8.0** or later (minSdk 26).
- WebView updates itself through the Play Store, so almost every phone is far
  past that. The ones to check are old wall tablets, phones without Google
  services and tablets that have not been updated for years. See the version
  in *Settings → Apps → Android System WebView*, or open
  `chrome://version` in Chrome. If it is older than 89, update it from the Play
  Store.
- Between 89 and today's versions everything works, but a few finishing touches
  are plainer:
  - Soft tints are drawn as see-through colour rather than mixed (before 111).
  - Some layouts switch at a window width rather than a card width (before 105).
  - Full-height screens use the classic viewport height, so they can sit under
    the address bar (before 108).
- Nothing below 89 is tested. Capacitor's own floor (WebView 60) would let the
  app open there, but pages may not work.

### Get the APK

There is no APK to download: the Android app is not published, and no release
carries one. Use [A](#a-install-as-an-app-from-chrome-recommended), or build the
APK yourself (see [Building locally](#for-developers)). A build you make
yourself is signed with your own key.

### Install your own build (sideloading)

1. Get the `.apk` you built onto the phone — send it to yourself, for example.
2. Tap the file. Android will say it can't install unknown apps from that
   source: tap **Settings**, switch on **Allow from this source**, go back and
   tap **Install**.
3. If Play Protect offers to scan the app, let it.

With a cable instead: `adb install -r app-debug.apk`.

### Connect it to your server

The first time it opens, the app asks where your Homewick lives.

- Type the address exactly as you would in a browser, for example
  `https://homewick.your-tailnet.ts.net` or `http://192.168.1.20:4000`. If you
  leave off `http://`/`https://` the app works it out.
- Or paste an **invite link** (`…/join?code=…`, from *Settings → Family →
  Invite a phone* on a device that is already signed in). The app connects to
  that server and signs you straight in.

The app checks that a Homewick server really answers at that address before
saving it. From then on it opens straight into Homewick.

When Homewick first has a reminder to schedule, Android asks whether the app may
send notifications — say **Allow**. If you have location sharing switched on it
will also ask for location access once.

**Moving to a different address** (new router, new server): if the server
can't be reached the app shows *Can't reach Homewick* with **Retry** and
**Change server**. Change server takes you back to the address screen; your
data is on the server, so nothing is lost. You can also get there at any time
from **Settings → About → Change server or access header** inside Homewick.

For the technically minded: a link of the form
`homewick://connect?url=<address or invite link, URL-encoded>` opens the app and
fills the address in, which is handy as a QR code. It never connects by
itself: you check the address and press **Connect**. If the app is already
connected to your Homewick, it first asks, and says that going on disconnects
the app, forgets any saved access header and stops reminders on this phone.

### Behind a reverse proxy that needs a header (Pangolin, Cloudflare Access service tokens, etc.)

If Homewick sits behind a proxy that turns away every request that doesn't carry
a certain header, give that header to the app and it sends it with **every**
request it makes to your Homewick address — pages, pictures, live updates,
uploads, reminders and location alike.

**Where to type it.** On the connect screen, under the address, open
**Advanced: my server needs an extra header**:

- **+ Add a header** — a name and a value, exactly as your proxy's settings
  show them. Add as many as you need. The value is hidden as you type; **Show**
  reveals it.
- **+ Pangolin access token** — fills in the two header names Pangolin uses, so
  you only paste the two values.
- **+ Username and password** — for a proxy that asks for a username and
  password in a header (HTTP Basic). The app builds the `Authorization` header
  for you.

If your proxy tells you to use an address of the form
`https://name:password@homewick.example.com`, you can type exactly that: the app
moves the name and password into this section (as **Username and password**)
and keeps them out of the saved address.

Then press **Connect**. The app makes one test request with the header. If the
proxy still refuses it, the app says so and stays on this screen — check
the name and value rather than pressing Connect repeatedly, because some
proxies lock you out for a while after several wrong tries.

With a header set, the app only tries `https://` unless you type `http://`
yourself: a header sent over plain http can be read by anyone on the same
network.

**Changing or removing it later.** In Homewick go to **Settings → About → Change
server or access header**, or — when the app can't get through — use **Change
server or header** on the *Can't reach Homewick* screen. Both return to the
address screen with the address and headers filled in (names shown, values
hidden), ready to edit or remove.

**Where it is kept.** Only on that phone, in the app's own private settings
storage. It is not encrypted beyond Android's usual protection — other apps
cannot read it, but someone with the unlocked phone and developer tools, or a
rooted phone, could. It is saved together with the address it was entered for
and is never sent anywhere else: if you connect to a different address, the
saved header is dropped and you are asked to add one again if that address
needs it. It is never written to the phone's system log, and the app's storage
(including the signed-in session) is left out of Android's cloud backup and
phone-to-phone transfer (so a new or restored phone asks for the address and
header again, and a parent approves the phone again). Each phone needs it typed in once; an invite link
does not carry it.

**Update the server first.** The header support is partly in the Homewick web
app that your server sends to the phone. Update the server (see
[Updating in INSTALL.md](INSTALL.md#updating)) before relying on this, or saving and uploading
from the app will be refused by the proxy while reading still works.

**Browsers cannot do this.** The installed web app (route A above, and on
iPhones), an ordinary browser tab and the wall display have no way to add a
header to their requests. For those, either sign in through the proxy's own
login page — the browser then remembers it for as long as the proxy allows —
or give that device a rule in the proxy that lets it through (for example by
its fixed home IP address).

**What outside services must reach without the header.** Only if you use these
features; everything else can stay behind the proxy:

| Path | Who calls it |
|---|---|
| `/ical/<long secret>.ics` | Google Calendar and other calendar apps that subscribe to the family calendar feed. The secret in the address is its protection. |
| `/api/gcal/callback` | Your own browser returning from Google after you connect a Google Calendar. It only needs a bypass if that browser isn't already signed in at the proxy. |

**Pangolin specifics** (from Pangolin's documentation at the time of writing;
not tested against a live Pangolin):

- An access token is created as a **Shareable Link** on the resource. It is
  sent as two headers, by default `P-Access-Token-Id` and `P-Access-Token`
  (your Pangolin's administrator can rename them, so use the names your
  dashboard shows). They must be on every request, which is what the app does.
- **Header Auth** on a resource is the username-and-password kind: an
  `Authorization: Basic …` header. Use **+ Username and password**. Wrong
  attempts are rate-limited (15 in 15 minutes from one IP address, per
  resource).
- Bypass rules live on the resource's **Rules** tab: action **Bypass Auth**,
  match type **Path**, written without the leading slash and with `*` standing
  for one path segment. For the two paths above: `ical/*` and
  `api/gcal/callback`.
- Pangolin also accepts the token in the address, as
  `?p_token=<token id>.<token>`, which is one way to get a browser or the wall
  display through. Whether the browser then stays signed in is not confirmed —
  try it. Remember such an address contains the secret.
- Not confirmed either: how Pangolin treats Homewick's long-lived connections
  (live updates on `/api/stream`, Ember's replies) and its limit on upload
  size (Homewick accepts photos up to 40 MB). If live updates stall or large
  photos fail only through the proxy, look there first.

**Cloudflare Access** service tokens work the same way: two headers,
`CF-Access-Client-Id` and `CF-Access-Client-Secret` in Cloudflare's
documentation at the time of writing, and the application needs a *Service
Auth* policy that accepts the token.

### Updating

Build the newer version and install its APK over the old one. Android only lets an update replace an
app **signed with the same key**, so keep signing your builds with the same
keystore. If Android says *App not installed* or *package conflicts with an
existing package*, the key is different: uninstall the old app first, then
install the new one. You will need to enter the server address again and sign
in; reminders are rescheduled on first open. Nothing on the server is
affected.

### A properly signed release build

The `assembleDebug` build in [Building locally](#for-developers) is a debug
build, signed with a debug key. If you want a release build (smaller, not
debuggable, signed with your own key — required for any app store):

```sh
# once: make a keystore and keep it private — never commit it
keytool -genkeypair -v -keystore homewick-release.jks -alias homewick \
  -keyalg RSA -keysize 2048 -validity 10000

cd android-app
npm ci
npx cap sync android
npx cap build android --androidreleasetype APK --signing-type apksigner \
  --keystorepath "$PWD/homewick-release.jks" --keystorepass '…' \
  --keystorealias homewick --keystorealiaspass '…'
# the command prints where it wrote the signed APK (under android/app/build/outputs/apk/release/)
```

This needs Node 24+, JDK 21 and the Android SDK on your machine (Android
Studio installs the SDK; set `ANDROID_HOME`). Release builds are minified with
R8, which the debug builds are not — test the result on a phone before
handing it round. `*.jks`/`*.keystore`/`*.apk` are git-ignored.

---

## Troubleshooting

**"Couldn't reach …" on the connect screen.** Open the same address in the
phone's browser. If that fails too, the phone can't see the server: wrong
Wi-Fi, mobile data instead of Wi-Fi, VPN/Tailscale switched off, or the server
isn't running. If the browser works but the app doesn't, check you typed the
port (`:4000`) and the right `http`/`https`.

**"Something answered … but it isn't a Homewick server."** The address points
at something else (often the router, or a different port). Homewick answers
`{"ok":true,"name":"hearth"}` at `<address>/api/health` — try that in a
browser.

**"This address is protected."** Something in front of Homewick (a reverse
proxy such as Pangolin or Cloudflare Access) refused the app or answered with
its own sign-in page. Add the header it expects under **Advanced** on the
connect screen — see [Behind a reverse proxy that needs a
header](#behind-a-reverse-proxy-that-needs-a-header-pangolin-cloudflare-access-service-tokens-etc).
If you already entered one, the name or the value is wrong, the token has
expired or been deleted at the proxy, or the proxy has locked you out for a
few minutes after several wrong tries.

**"Homewick wouldn't let this app in"** after it used to work. The proxy has
stopped accepting the saved header (expired or revoked token, renamed header).
Choose **Change server or header**, correct it and connect again. That
screen does not retry on its own in this state, so it does not add to the
proxy's count of failed tries.

**Reading works but saving or uploading fails behind the proxy.** The server
is older than the app: update the server so it sends the web app that knows
about access headers.

**Plain http on the home network.** The app allows unencrypted (`http://`)
connections precisely so LAN-only setups work. Remember that such an address
only works while the phone is on the home network; away from home the app will
show *Can't reach Homewick* (already-scheduled reminders still fire). Sign-in
over http is not encrypted — fine on your own Wi-Fi, not something to expose
to the internet.

**No reminders.** Check, in this order:
1. Android **Settings → Apps → Homewick → Notifications** is on (Android 13 and
   later ask the first time; if you tapped *Don't allow* it stays off until
   you change it here). The *Reminders* category should be on too.
2. In Homewick, **Settings → Notifications**: the kinds of reminder you expect
   are switched on for you, and the event actually has a reminder set.
3. You have opened the app since the reminder was created (it can only
   schedule what it has seen).

**Reminders arrive late.** Two usual causes:
- *Battery optimisation.* Some phones (Xiaomi, Huawei, OnePlus, Samsung with
  "deep sleep") delay or drop alarms for apps they consider idle. **Settings
  → Apps → Homewick → Battery → Unrestricted** (wording varies), and remove
  Homewick from any "sleeping apps" list. <https://dontkillmyapp.com> has
  per-brand steps.
- *Exact alarms.* Homewick asks Android for exact timing. On Android 12 it is
  allowed by default; on Android 13 and later the app declares itself a
  calendar/reminder app (`USE_EXACT_ALARM`), which grants it automatically. If
  **Settings → Apps → Special app access → Alarms & reminders** lists Homewick
  as *Not allowed*, switch it on; without it reminders still arrive but
  Android may batch them a few minutes late. In Doze (phone untouched for a
  long time) Android limits any one app to roughly one alarm every nine
  minutes.

**Location isn't updating.** Location sharing must be on in Homewick
(*Settings → Location*) **and** allowed in Android (**Settings → Apps →
Homewick → Permissions → Location → Allow only while using the app**). It only
updates while the app is open. If you denied the permission once, Homewick will
not nag — change it in Android's settings.

**The app shows an old version of Homewick.** The app shows whatever your server
serves; update the server. If it still looks stale, close the app fully (swipe
it away) and reopen it.

**Stuck on a server that no longer exists.** Wait a few seconds: a *Can't
reach Homewick* notice appears with **Change server**. Failing that, Android
**Settings → Apps → Homewick → Storage → Clear storage** resets the app to the
address screen.

---

## For developers

```
android-app/
  package.json            Capacitor 9 + plugins; NOT part of the root npm workspace
  capacitor.config.ts     appId app.homewick, webDir www
  www/                    bundled connect screen (index.html, connect.js/css) + offline.html
  android/app/src/main/java/app/homewick/
    MainActivity.java         builds the runtime configuration; installs the access-header proxy
    HomewickShellPlugin.java    restart on connect / change server; the /__homewick/* links
    AccessHeaders.java        the saved headers, tied to the one origin they may go to
    AccessHeaderProxy.java    re-issues header-less GET/HEAD requests to that origin with them
    HomewickWebViewClient.java  Capacitor's WebViewClient plus the proxy
  scripts/gen-assets.mjs  icons, notification icon and splash from web/public/icon.svg (npm run assets)
  android/                the generated Gradle project (committed)
web/src/native/           the web-side bridge, started by initNative() in main.tsx
```

**How the shell works.** Capacitor only injects its plugin bridge into the
page origin it was started with. So rather than navigating from a local page
to the server, `MainActivity` reads the saved address (Preferences key
`homewick.serverUrl`) at start-up and, when there is one, builds the Capacitor
configuration in code with that address as `server.url` — the documented way
to load a remote app with the bridge. With no saved address it loads the
bundled connect screen instead. `HomewickShellPlugin` (the only other
hand-written Java) restarts the activity when the address is saved or
cleared, and intercepts two links used by `offline.html`
(`/__homewick/retry`, `/__homewick/change-server`), which Capacitor shows through
`errorPath` when the server can't be loaded. `offline.html` must stay
self-contained: in this mode Capacitor serves nothing else from the bundle.

**Access headers** (Preferences key `homewick.headers`, JSON
`[{"name":"…","value":"…"}]`, written by the connect screen). A WebView has no
setting for "add this header to everything", so two halves cooperate:

- *Native, for requests without a body.* When headers are saved,
  `MainActivity` installs `HomewickWebViewClient` (a subclass of Capacitor's
  `BridgeWebViewClient`) and a `ServiceWorkerClient`. Both hand every request
  to `AccessHeaderProxy`, which answers GET/HEAD requests **to the saved
  server's origin** itself: it repeats the request with `HttpURLConnection`,
  adding the headers and the WebView's cookies, stores any `Set-Cookie`, and
  streams the answer back with its status, headers and content type. A
  `WebResourceResponse` cannot be a redirect, so sub-resource redirects are
  followed natively (five at most) and page redirects are handed back to the
  WebView as a one-line page that navigates. The headers and cookies are
  dropped on any hop that leaves the server's origin. Everything else is left
  to Capacitor: other origins, requests with a body, requests that already
  carry the headers, Capacitor's own routes, `offline.html`, `/__homewick/*`.
  Capacitor's plugin bridge still arrives the way it always did (a
  document-start script on current WebViews; on old ones the proxy passes the
  HTML through Capacitor's own injector).
- *In the page, for requests with a body.* A WebView never shows request
  bodies to the app, so POST/PUT/PATCH/DELETE cannot be repeated natively.
  Before any page script runs the app defines `window.__homewickAccessHeaders`
  (origin-restricted `WebViewCompat.addDocumentStartJavaScript`; on WebViews
  without it, a `<script>` put into the HTML the proxy fetched).
  `web/src/native/accessHeaders.ts` reads it once at start-up, deletes it, and
  wraps `fetch` and `XMLHttpRequest` so same-origin requests carry the
  headers. Requests to other origins are never touched, and a same-origin
  `fetch` that the server redirects elsewhere fails instead of following.
  `EventSource` cannot send headers, so `lib/realtime.ts` uses
  `web/src/native/eventStream.ts` (the same behaviour over `fetch`) when
  headers are active, and `EventSource` otherwise.

Rules to keep: never log a header value (Capacitor's own logging is switched
off on the connect screen for this reason — `loggingBehavior: 'none'` in
`capacitor.config.ts` — and in the connected app with `setLoggingEnabled(false)`
in `MainActivity.java`), never put one in a URL, never send one to another
origin, and do not expose them through `addJavascriptInterface`. Code that
makes requests with a body some other way than `fetch`/`XMLHttpRequest`
(`navigator.sendBeacon`, a `<form>` post, a WebSocket) would go out without
the headers; Homewick has none today. Because intercepted requests bypass the
WebView's HTTP cache, a phone with access headers re-downloads a little more
than one without (the service worker's cache still works).

**The web bridge** (`web/src/native`) does nothing unless
`window.Capacitor.isNativePlatform()` is true, imports no `@capacitor/*`
package (plugins are reached through `window.Capacitor.Plugins`), and guards
every entry point so it can never break the web app. Hooks for other features:

- `import { homewickNative } from '<…>/native'` → `HomewickNative | null` (also
  `window.homewickNative`):
  `changeServer()` (forget the address and return to the connect screen —
  confirm with the user first; suitable for *Settings → About*),
  `syncReminders()`, `notificationPermission()`,
  `requestNotificationPermission()`, `isNative`, `platform`,
  `accessHeaderNames` (the names of the access headers in use, never the
  values; empty when there are none).
- `window.__homewickNativeLocation === true` — the native reporter is present.
  The web `LocationReporter` may stand down when it sees this; it does not
  have to, because the native reporter goes quiet while it sees the web
  reporter posting and the server treats repeated fixes as idempotent.
- A cancelable `homewick:native-back` event on `window` for each Android back
  press; `preventDefault()` to handle it yourself.
- Reminders come from `GET /api/notifications/upcoming?hours=72`; each
  `UpcomingReminder.id` is hashed to a stable 31-bit Android notification id,
  and `url` is opened in-app when the notification is tapped.
- A reminder's optional `actions` are registered with the plugin as one
  action type per set of buttons (`homewick-actions:done`) and are part of the
  reminder's signature, so reminders scheduled before they had buttons are
  rescheduled with them. A pressed button sends
  `POST /api/notifications/act {key: <reminder id>, action}`; unsent presses
  are kept in Preferences (`homewick.pendingActions`). After each sync the app
  asks `POST /api/notifications/showing {keys}` about reminders that are on
  screen and removes the ones the server names. Only notifications marked
  `extra.homewick` are touched. Each step is skipped if the plugin lacks the
  method.

**Building locally** needs Node 24+ (the Capacitor 9 CLI refuses older), JDK
21 and the Android SDK:

```sh
cd android-app
npm ci
npx cap sync android          # copies www/ and wires up the plugins
cd android && ./gradlew assembleDebug
# → app/build/outputs/apk/debug/app-debug.apk
```

`npx cap open android` opens the project in Android Studio. To try the web
bridge against a dev server, connect the app to `http://<your-computer>:5173`
(Vite) — the connect screen accepts it like any other Homewick address.
Remote debugging of the WebView (`chrome://inspect`) and Capacitor's logging are
switched off in `MainActivity.java`; turn `setWebContentsDebuggingEnabled` on
locally if you need them, and do not commit that.

After changing `web/public/icon.svg`, run `npm run assets` in `android-app/`
and commit the regenerated images.

**Supporting older WebViews.** The web build targets Chrome / WebView 89,
Safari 15 and Firefox 89 (`browsers` in `web/vite.config.ts`, used for both
`build.target` and `build.cssTarget`). esbuild lowers newer syntax to suit,
CSS nesting included. Some newer features can't be lowered, so they need a
fallback by hand:

- **color-mix()** (WebView 111) and **container queries** (105).
  `web/scripts/legacy-css.ts`, a PostCSS plugin, adds a fallback after each
  rule that uses them, inside `@supports not (…)`. The fallback is an
  `rgba(var(--x-rgb), p)` approximation, using an `--x-rgb` twin generated for
  every palette colour, or an `@media` copy of an `@container` block. If you add
  a new `@container` rule for a container the plugin doesn't know, give it an
  entry in `containers`.
  - Don't put a plain fallback declaration before one of these. A
    declaration that uses `var()` is accepted when the sheet is read and only
    fails when it is computed, so the plain one is thrown away.
- **:has()** (105). Where it changes the layout, use a class set in script
  instead, for example:
  - `hw-shell`, `hw-demo` and `hw-demo-flow` on `<html>` for the demo badge;
  - `is-single` on Today's grid;
  - `has-cards` and `is-bare` on mounted settings;
  - `auth__members--four`.

  Keep any remaining `:has()` out of selector lists. One unknown selector
  throws away the whole list.
- **dvh** (108). Write `calc(var(--dvh) * 100)`. `--dvh` is `1vh`, or `1dvh`
  where it is supported (`tokens.css`).
- **JavaScript**:
  - `Array.prototype.at` (92), `structuredClone` (98), `Object.hasOwn` (93)
    and `crypto.randomUUID` (92) are not polyfilled. Don't use them.
  - Use `MediaQueryList.addListener` where `addEventListener` is missing.
- **Safe areas**: write `var(--safe-top)` (and the right, bottom and left
  versions), not `env(safe-area-inset-*)`. They fall back to `0px`.

To see the fallbacks in a current Chrome, unwrap the `@supports not` blocks
and delete the `@container` and `:has()` rules from `document.styleSheets` in
the console.
