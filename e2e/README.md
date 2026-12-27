# Browser tests

End-to-end tests that drive the built web app in a real browser against a real Homewick server. They are separate
from `npm test`. CI runs them on every pull request and on `main`, split over two machines, and a release runs them
before it builds anything.

## Running them

```sh
npm ci
npm run build          # the tests serve web/dist
npm run test:e2e
```

Needs Chromium. If Playwright has not installed one for you, run `npx playwright install chromium` once, or point
`PLAYWRIGHT_CHROMIUM_PATH` at a Chromium or Chrome you already have. `E2E_WORKERS` sets how many tests run at once
(default 2). Run one file with `npm run test:e2e -- tests/04-event-with-typed-place.spec.ts`.

## How it is set up

- Every test starts its own server (`support/server.ts`) on a free port, with an empty temporary data folder and a
  setup code. The folder is deleted afterwards. The tests never use an existing data folder.
- Names, places and codes are made up. Each test has its own household, so tests do not depend on each other or on
  the order they run in.
- Nothing may leave the machine. The browser may only reach the test server: any other address is refused and
  the test fails. The server runs with `support/no-outbound.mjs`, which refuses connections to other machines (and
  fails the test if one is attempted) and answers the bank holiday list with an empty one. A test of what people
  see when an outside service is down names that service with `expectedRefusals`; the attempt is still refused. Weather and place search
  are not used because the tests skip the weather location in setup.
- Service workers are blocked so every request passes the guard. Two wall display tests, one of an interrupted download and one of the search
  in Settings allow the app's own, because they are about it; there the page's requests are still checked, but not the worker's.
- `support/gateway.ts` is a small reverse proxy some tests put in front of the server, to answer 502, go silent, cut
  connections or offer a newer version of the app.

- Notification tests allow the app worker with
  `newDevice({ serviceWorkers: true })`. For these tests the guard still holds: Playwright routes a
  service worker's requests through the same rule as the page's (checked: a route answers a request the worker makes), so
  an address that is not the test server is refused and fails the test, and the page's own security policy refuses it too.
  What the browser itself does outside any page (for example a push service) is not seen; the tests never subscribe to push.
- `test.use({ reminders: true })` starts the server through `support/serve.ts`, which starts the app exactly as
  `server/src/index.ts` does (jobs still off) and lets the test say "send today's 16:00 chore reminders". The server then
  runs its own reminder code, as if it were 16:00:30, so the notification is the real one it would have sent, with a real id.
- Push without a push service (`support/push.ts`): the page registers the real service worker, a message is handed to it with
  the DevTools protocol (`ServiceWorker.deliverPushMessage`), and what it put on screen is read back inside the worker with
  `registration.getNotifications()`. `pushManager.subscribe` is never called (it needs the browser maker's server), so the
  server never pushes anything itself; the tests build each message from the notification the server stored.
  A button press is a real `NotificationEvent('notificationclick')` dispatched to the worker's own listener. The browser
  refuses `waitUntil` on an event it did not start, which shows only as an error inside the worker; the handler has already
  begun its work, which the tests check by what happens (the chore is ticked, the notification goes).
- The notification tests use Playwright's full Chromium in its new headless mode (`channel: 'chromium'`). The headless shell it
  uses otherwise answers "denied" to notifications whatever is granted. If `PLAYWRIGHT_CHROMIUM_PATH` is set it is used instead,
  and must be a Chromium or Chrome that honours granted notification permission.

## What is covered

| File | Journey |
| --- | --- |
| `01-first-run-setup` | First-run setup of a household, ending on a working Today page; a wrong setup code creates nothing |
| `02-new-device-approval` | A second browser asks to be let in with a name and PIN; an admin approves it (or turns it down) |
| `03-invitations` | An admin invites a grown-up and a child; each joins, is approved, and has the role chosen for them; a link works once, and opens however slowly its details arrive |
| `04-event-with-typed-place` | An event with a place typed as text, seen on the calendar and on the event page |
| `05-wall-display` | A wall display is paired with a code, loads, and stays up across a reload; a tap in the corner shows when it last updated; it gets its live link back after a gateway error, says when it is offline with the true time of its last update, and takes a new version by itself |
| `06-keyboard-and-accessibility` | Keyboard-only use of the navigation and an event dialog; an automated accessibility scan (axe) of Today, Calendar and Lists, which must find nothing |
| `07-map-unavailable` | With the map service refused, an event with a place says "Map unavailable" and keeps its address and directions links |
| `08-invite-on-signed-in-device` | An invite opened on a device that is already signed in asks first; Cancel sends nothing; the server turns a join away unless the person agreed; Continue goes on to the join form |
| `09-notification-buttons` | Real push messages to the real service worker: a chore reminder arrives with a Done button and pressing it ticks the chore; a chore ticked in the app, or on another device, takes its notification down by itself; a clearing push with the app closed (it just goes, or as the only notification it becomes one quiet note that goes when the app is opened); a tap on a notification opens the app with the bar and its Done button. The bell keeps the keyboard's place after Done, and settled notifications pass the accessibility scan in both themes. |
| `10-web-files` | The built app's scripts and styles are sent compressed; files with a hash in their name may be kept for a year; the page, service worker and manifest are always checked |
| `11-pins-and-approvals` | A 12-digit PIN works at the wall display; a join request is readable and answerable on a phone; on Free a new screen takes over a removed one's place; pairing and set-up ask where a display is and say what it can see and do |
| `12-meal-allergy-reminder` | At phone, tablet and computer widths, the "Check labels" reminder on the meal plan covers neither the meal nor the cook, and still opens |
| `13-first-run-errors` | The first-run form says what is wrong under each box (or above the button), with no message over the page |
| `14-plus-areas-on-free` | On Free, the Plus pages grey out buttons that start something new; saved records still open; at phone widths a greyed out button leaves the saved record beside it as much room as with Plus; the server still refuses by itself; with Plus nothing is greyed out |
| `15-wall-display-night` | At night a paired display takes its photos down and asks for no more, and brings them back when the night ends; photos keep still unless movement is switched on; the night clock keeps urgent bins up and a touch shows the board; a photo change finishes its fade; a display resting at night still shows when it has lost the server, and finds it again |
| `16-wall-display-time-and-layout` | A wall display on a device set to another time zone shows the household's time, date, event times and night hours, and rests and wakes by them; dates in "Coming up" keep clear of the coloured dots; list rows on a small touch screen are big enough for a finger; Ember's briefing on the wall follows a calendar change at once |
| `17-interrupted-loading` | The app's script, its stylesheet, or a page's own files fail to download: the app opens by itself, reloads only after pauses and once the server answers, moves to the new version when a file went with the old one, and offers **Try again** when it gives up; nothing reloads while somebody is typing, and a map leaves the form around it alone; a wall display keeps trying, less and less often, and shows no error |
| `18-pin-for-important-changes` | Turning nightly backups off, and letting a wall display show more areas, ask for the admin's PIN; Cancel changes nothing; turning backups on and showing fewer areas ask for nothing |
| `19-backup-passphrase` | An admin protects backups with a passphrase and must say they have kept the recovery key, which is the only thing on the printed page and stays up while the server can't be reached; the next backup is encrypted; changing the passphrase marks older backups; switching it off makes readable backups again; the page fits a phone. Restoring a protected backup from Settings asks for its passphrase or recovery key, a wrong one changes nothing, and Homewick comes back by itself with the restored data and the same passphrase setting |
| `20-settings-search` | The search box in Settings: with the keyboard alone and on a phone, an everyday word finds a setting, opens its page there, moves focus to it and marks it; an accessibility scan of the results finds nothing; a grown-up is not offered admin settings; it works with the server out of reach; every setting in the list is on the page it names |
| `21-first-run-checklist` | A new household's checklist on Today: skipping is remembered, an invitation and a paired display tick themselves off, it goes when nothing is left, hiding it is for good but leaves the warning about a plain http address, and the installed app on a phone ticks its own line |
| `22-wall-display-day-layouts` | A wall display that has lost the server still changes to its weekend layout at the household's midnight, on a device set to another time zone; on Free the settings for school days, weekends and holidays are greyed out, and with Plus a choice is sent and says when school days are not known |
| `23-touch-wall-display` | On a touch wall display, tapping an event opens it in place with its time, place, people and countdown, never its notes; it fits at each screen size, also a long one on a full day; a full board shows the same events as without touch; works from the keyboard, passes the accessibility scan and closes by itself; a layout that changes at midnight closes an open event and an open PIN box; the number pad takes a child's 4-digit and a grown-up's 12-digit PIN beside a real keyboard, and the pause after wrong PINs is unchanged; without touch the PIN box is as before |
| `24-add-a-grown-up` | From one screen an admin adds a grown-up, sees their phone ask, approves it with the PIN and sees them signed in; a wrong PIN lets nothing in; typing the same name again offers their link; after a phone is turned down, the new link has the person choose a new PIN, also when the admin's page gets no live updates or the screen was closed |
| `25-quick-add` | A line typed into Quick Add fills in the event form; Enter shows what was understood and saves nothing; a part it can't use goes to the notes; only **Add event** saves. On a phone set to another time zone, the time typed is the time at home |
| `26-ember-replies` | A reply from Ember appears as it arrives, and **Stop** keeps what is there; a reply the server takes back leaves the screen (the test plays the server's part of the chat, so no AI is asked) |
| `28-pairing-requests` | A device waiting to be approved asks for nothing until it is answered, then moves on within two seconds; a page nobody is looking at sends nothing and catches up when opened; a wall display whose browser always says it is hidden still moves on within two seconds; with a server that has no live connection for it, a wall display still pairs; a phone approved or turned down on the screen it was invited from hears at once, and goes on saying it was turned down |
| `31-integrations` | Settings → Integrations on a server of your own and on Homewick Cloud: a new household sees no faults, no keys and nothing about providers, by page, by search or by asking the server; a privacy choice made on a phone is kept; server diagnostics only where they are switched on; not for children |

## What is not covered

- Other browsers (Firefox, Safari) and most pages on phone-sized screens, other than the portrait wall display, the pages in `11-pins-and-approvals`, the meal plan, first-run setup and the records with a button beside them on the Plus pages.
- The installed web app, offline use, and real push service delivery to a physical phone. The service worker notification tests inject simulated push messages.
- Photos (apart from the slideshow on a wall display), lists, chores, meals and the other areas, what Ember answers, sign-in with an existing PIN on a trusted device,
  restoring a backup that is not protected, and upgrading from an older version.
- Tapping a notification with the app fully closed is not simulated: tests use the open app.
- Anything that needs an outside service to answer: weather, place and postcode search, map tiles that load, council look-ups. One test covers what people see when the map service cannot be reached.
- Colours, layout and screenshots. The accessibility scan is automated and finds only part of what a person would.
- The Docker image: these tests run the server from the source code. `scripts/release-smoke.mjs` checks the image.
