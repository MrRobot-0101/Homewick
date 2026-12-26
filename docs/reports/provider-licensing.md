# Data provider licensing

This page is a stub. The licensing review of each outside data provider is not in this repository.

What this repository does hold:

- Each provider's licence, where it may run, and what may be cached or sent to an AI model, in
  `server/src/core/providers/registry.ts`.
- The same in plain words, in [INTEGRATIONS.md](../INTEGRATIONS.md#data-providers-and-their-licences).

Two adapters say in their own source files that they have not been checked against a real feed: the Skiddle
affiliate feeds (`server/src/modules/discover/sources/events/skiddle-feed.ts`) and Awin
(`server/src/modules/discover/sources/offers/awin.ts`).

## OpenStreetMap map tiles

`osm-tiles` (tile.openstreetmap.org) is approved and on by default, on Homewick Cloud and self-hosted servers alike (decided
by the owner on 2026-12-20, after reading the policy that day). Two documents apply:

- The copyright page (https://www.openstreetmap.org/copyright): the data is under the ODbL. Show "© OpenStreetMap
  contributors" and make clear the data is under the ODbL, which a link to the copyright page does. The map shows that
  credit, linked, at all times.
- The tile usage policy (https://operations.osmfoundation.org/policies/tiles/) allows apps to use the servers on conditions
  Homewick meets. The credit is visible on the map. Every request carries a distinct, stable User-Agent with a contact
  (`Homewick/<version> (+https://homewick.app/; contact)`). Requests go to exactly `https://tile.openstreetmap.org/{z}/{x}/{y}.png`.
  Caching headers are honoured, with each tile kept for at least 7 days. Only tiles someone is looking at are fetched: no
  prefetch, bulk or offline download. No no-cache headers are sent.

Risk to keep in mind: the servers are donated and best-effort, heavy or inappropriate use can be blocked without notice, and
the policy warns commercial services that access may be withdrawn. Homewick fetches through the server, caches, and allows
two fetches at a time. If access is ever limited, an operator moves to their own or a paid tile service with
`HOMEWICK_MAP_TILE_URL` (and `HOMEWICK_MAP_TILE_ATTRIBUTION`), and an admin can switch the map off in Settings → Integrations.
Tiles are always fetched by the server and cached, so a person's address and IP never reach the tile service. On Homewick Cloud
the maps relay (engine 0.7.8) carries them.

`osm-nominatim` (nominatim.openstreetmap.org) is approved on the strength of the Nominatim usage policy: one request a second for
the whole application, an identifying User-Agent, no autocomplete, caching, no bulk use. Place search on Homewick Cloud shares that
one-a-second limit across every household only if they share an outbound address, so the Cloud proxy (`HOMEWICK_MAPS_PROXY`) should
be reviewed if Cloud grows; a paid or self-run Nominatim would then be needed.

## Postcodes.io venue postcodes (What's On)

`postcodes-io` is also used to place the venues of Homewick Cloud catalogue listings (bulk lookup, Open Government Licence
v3.0, credited above the Events list and on the event's page). Only venue postcodes are sent. Positions are kept without a
time limit, at most 5,000. Northern Ireland postcodes come under `postcodes-io-ni`: looked up only where that is permitted,
and deleted after 24 hours.

## Postcodes.io place names (town search)

`postcodes-io-places` (api.postcodes.io/places, data from Ordnance Survey Open Names) is approved and on by default, on Homewick
Cloud and self-hosted servers alike, so a town search works on Cloud without the Open-Meteo subscription. It uses the host the
app already calls for postcodes, so it adds no new outside destination.

- Verified on 2026-12-20: postcodes.io documents the endpoint and says results come from OS Open Names; OS says Open Names is
  "free to use for everyone", covers Great Britain and is refreshed every three months.
- Verified on 2026-12-21: Ordnance Survey's [copyright acknowledgements page](https://www.ordnancesurvey.co.uk/business-government/licensing-agreements/copyright-acknowledgements) says "We use the Open
  Government Licence (OGL) for OS OpenData" and that the notice to show is "Contains OS data © Crown copyright [and database
  right] [year]". The Open Government Licence allows commercial and non-commercial use. The credit shown is "Place names:
  contains OS data © Crown copyright and database right 2026".
- Great Britain only. A Northern Ireland town finds nothing; BT postcodes remain governed by `postcodes-io-ni`.
- Only the typed words are sent, only when someone presses Search. Answers are kept for 24 hours; failures are never kept.
