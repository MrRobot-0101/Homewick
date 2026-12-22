# Enforcement coverage

Every Plus capability is checked on the server. The web app's locks are explanations only.

On Free, a button that starts something new in a Plus area is greyed out and marked Plus (Money leaves the button out),
so nobody fills in a form that cannot be saved. A saved record still opens to be read, with its Save button marked the
same way. A small button beside a saved record is greyed out without the mark, which the heading or the button above the
list carries instead, so that the record keeps its room on a phone. `e2e/tests/14-plus-areas-on-free.spec.ts` opens the
Plus pages on Free and fails if such a button is active.

## Layers

| Entry point | Where | How |
|---|---|---|
| API routes (and Ember tools, which call routes as the person asking) | `core/licensing/index.ts` onRequest gate + `rules.ts` | Longest matching rule wins. Modes: `write` (reading stays allowed: records can be viewed and exported), `all` (integrations: refused entirely), `remove` (refused except `DELETE`, so integrations can always be disconnected), `free` (explicit exemption). 403 `plus_required` with the feature and whether records stay readable |
| Settings | preHandler on `PATCH /api/settings` | A non-empty time-of-day display schedule, or a layout for school days, weekends or holidays, needs `displays.scheduledLayouts` |
| Wall display pairing | onRequest gate | Creating a display link beyond the edition's limit needs `displays.multiple` |
| Paired wall displays | onRequest gate | On Free, every display except the primary one gets 403 `display_paused` (it may still read its licence state, its own status, the live stream and sign out). Pairings are kept |
| Display schedule | `core/devices.ts` `scheduleIfEntitled` | A saved schedule, and saved layouts for kinds of day, are kept and ignored without Plus |
| Background jobs | `app.ts` scheduler → `jobAllowed` | `gcal-sync`, `council-bins`, `discover-refresh`, `discover-sources`, `discover-attraction-prices`, `renewals-price-cap`, `vehicles-prices`, `vehicles-evening`, `vehicles-fuel`, `vehicles-dvla`, `location-leave-now` do not run without their feature. Every other job is listed in `FREE_JOBS` with why it stays on (essential reminders, backups, housekeeping, or a check inside) |
| Reads that compute or call out | `rules.ts` `COMPUTED` and `all` rules | `GET /api/money/forecast`, `/api/vehicles/:id/plan`, `/api/house/mortgage/parts/:id/estimate`, `/api/admin/ember/providers/:id/models`, EV prices, offer price checks, local events, energy, Google Calendar, Home Assistant, council lookups and travel times need Plus for every method. Vehicle records on Free leave out tonight's charging plan |
| Route and job audit | `route-audit.json` + test | All 652 API routes (297 need Plus) and 34 jobs, classified; any new or changed route or job fails the test until it is regenerated and reviewed |
| Jobs inside Free modules | module code (`entitled`) | Meals defrost nudge (`meals.useItUp`); pantry use-by agenda items (`meals.pantry`); renewals energy tariff check (`renewals.advanced`); place reminders firing (`location.reminders`); Discover local events and deals loading and refresh (`discover.localIntegrations`) |
| Essentials after a downgrade | Free jobs and routes | Reminders for existing records (trips, vehicles, renewals, agenda), pet medicines and doses, emergency information, the full export and backups keep working on Free (tested) |
| Home Assistant | `smarthome/runtime.ts` `enabled()` | Without Plus the connection is closed and nothing is read; settings are kept |
| Ember AI | `ProviderService.call` | Every model call (chat, briefings, tools, diagnostics) is refused without `ember.aiChat` |
| Ember chat | `assistant/chat.ts` | Safeguarding first, then built-in answers (always tried on Free), then a short Plus explanation instead of a model |
| Ember briefing | `assistant/briefing.ts` | Free uses the rules-based briefing |
| Ember status | `GET /api/assistant/status` | `chat: false` on Free |
| Offline sync | `web/src/lib/outbox` | A queued change refused with `plus_required` is kept as "needs a look" with the server's explanation, never dropped; it can be sent again once Plus is back |
| Imports | route rules | Recipe import, offer imports from email/link, council lookups, calendar import from Google |
| Licence management | `/api/licence/*` | Import, download, remove and primary display are admin-only; children and adults get no admin details |

## Route rules

| Prefix | Feature | Mode |
|---|---|---|
| `/api/gcal` (status `GET` free; `connection` removable) | calendar.googleSync | all |
| `/api/meals/recipes/import` | meals.recipeImport | all |
| `/api/meals/inventory` (`suggest-date`: all) | meals.pantry | write |
| `/api/meals/use-it-up` | meals.useItUp | all |
| `/api/pets/:id/(appointments|costs|insurance|weights)`, `/api/pets/(appointments|costs|insurance|weights)` | pets.advanced | write |
| `/api/bins/council` (removable) | bins.councilIntegration | all |
| `/api/energy` | renewals.advanced | all |
| `/api/discover/(local|events|deals|layer|feeds|admin|offers/import|offers/prices)` (sources removable) | discover.localIntegrations | all |
| `/api/occasions` | occasions.manage | write |
| `/api/occasions/(date-ideas|date-nights)` | occasions.dateNights | write |
| `/api/trips` | trips.manage | write |
| `/api/house` (except `/api/house/emergency`: free) | house.property | write |
| `/api/house/(items|rooms|projects)` | house.projects | write |
| `/api/house/projects/:id/quotes` | house.quotes | write |
| `/api/house/moving` | house.moving | write |
| `/api/vehicles` (DVLA key removable) | vehicles.manage | write |
| `/api/vehicles/charging` | vehicles.evCharging | all |
| `/api/money` | money.budget | write |
| `/api/money/forecast` | money.forecast | write |
| `/api/smarthome` (connection removable) | integrations.homeAssistant | all |
| `/api/place-reminders` | location.reminders | write |
| `/api/location/travel` | location.reminders | all |
| `/api/admin/ember/providers` (removable), `/api/admin/ember/diagnostics` | ember.aiProviders | write / all |
| `/api/assistant/pending` | ember.advancedTools | write |

## Deliberately Free (not restricted)

Calendar, lists, chores, meal planning and recipes, shopping, basic pets, photos, renewal reminders, Discover
suggestions, member offers and memberships entered by hand, saved places and location sharing, house emergency
information, medication and safety reminders, people's medicines (`/api/medicines`, and the `medicines-reminders` job),
notifications, backups, export, themes, dashboard layouts, unlimited
members, one wall display, Ember built-in answers and the rules-based briefing.

Safety-critical information is never behind Plus: emergency details, medication reminders, critical reminders and
safeguarding all keep working on Free.

## Bypass attempts covered by tests

Fabricated edition headers, cookies and request fields; a licence pasted into another request; direct API calls from a
non-admin; unknown feature IDs; alternative routes under a Plus prefix; a model call from a non-chat path; background
jobs; a second wall display; a paused display's API calls; an invalid licence over Plus; a trial over Plus; a clock
set back after a trial ended.
