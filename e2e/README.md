# Browser tests

End-to-end tests that drive the built web app in a real browser against a real Homewick server. They are separate
from `npm test`. CI runs them on every push and pull request, and a release runs them before it builds anything.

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
- Service workers are blocked so every request passes the guard.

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
| `12-meal-allergy-reminder` | At phone, tablet and computer widths, the "Check labels" reminder on the meal plan covers neither the meal nor the cook, and still opens |
| `13-first-run-errors` | The first-run form says what is wrong under each box (or above the button), with no message over the page |
| `14-plus-areas-on-free` | On Free, the Plus pages grey out buttons that start something new; saved records still open; at phone widths a greyed out button leaves the saved record beside it as much room as with Plus; the server still refuses by itself; with Plus nothing is greyed out |

## What is not covered

- Other browsers (Firefox, Safari) and most pages on phone-sized screens, other than the portrait wall display, the meal plan, first-run setup and the records with a button beside them on the Plus pages.
- The installed web app and its service worker, push notifications, and offline use.
- Photos, lists, chores, meals and the other areas, Ember, sign-in with an existing PIN on a trusted device, backups
  and restores, and upgrading from an older version.
- Anything that needs an outside service to answer: weather, place and postcode search, map tiles that load, council look-ups. One test covers what people see when the map service cannot be reached.
- Colours, layout and screenshots. The accessibility scan is automated and finds only part of what a person would.
- The Docker image: these tests run the server from the source code. `scripts/release-smoke.mjs` checks the image.
