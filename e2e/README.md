# Browser tests

End-to-end tests that drive the built web app in a real browser against a real Homewick server. They are separate
from `npm test` and from the checks CI runs, so they never slow those down.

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
- Service workers are blocked so every request passes the guard, unless a test asks for one with
  `newDevice({ serviceWorkers: true })` (only the notification tests do). The guard still holds: Playwright routes a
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
| `03-invitations` | An admin invites a grown-up and a child; each joins, is approved, and has the role chosen for them; a link works once |
| `04-event-with-typed-place` | An event with a place typed as text, seen on the calendar and on the event page |
| `05-wall-display` | A wall display is paired with a code, loads, and stays up across a reload |
| `06-keyboard-and-accessibility` | Keyboard-only use of the navigation and an event dialog; an automated accessibility scan (axe) of Today, Calendar and Lists, which must find nothing |
| `07-map-unavailable` | With the map service refused, an event with a place says "Map unavailable" and keeps its address and directions links |
| `08-invite-on-signed-in-device` | An invite opened on a device that is already signed in asks first; Cancel sends nothing; the server turns a join away unless the person agreed; Continue goes on to the join form |
| `09-notification-buttons` | Real push messages to the real service worker: a chore reminder arrives with a Done button and pressing it ticks the chore; a chore ticked in the app, or on another device, takes its notification down by itself; a clearing push with the app closed (it just goes, or as the only notification it becomes one quiet note that goes when the app is opened); a tap on a notification opens the app with the bar and its Done button. The bell keeps the keyboard's place after Done, and settled notifications pass the accessibility scan in both themes. |

## What is not covered

- Other browsers (Firefox, Safari) and phone-sized screens, other than the portrait wall display.
- The installed web app, offline use, and a real push service (a message really travelling from the server to a phone). The service worker is covered only for notifications (file 09). Notifications of other areas than chores are covered by the server tests, not here.
- Tapping a notification when the app is closed: the browser opens no window for a tap that a script dispatched (tried), so the tap is tested with the app open (the worker finds the window and tells it where to go).
- Photos, lists, chores, meals and the other areas, Ember, sign-in with an existing PIN on a trusted device, backups
  and restores, and upgrading from an older version.
- Anything that needs an outside service to answer: weather, place and postcode search, map tiles that load, council look-ups. One test covers what people see when the map service cannot be reached.
- Colours, layout and screenshots. The accessibility scan is automated and finds only part of what a person would.
- These tests have not been run on GitHub: there is no CI job for them yet. Run them by hand before a release.
