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
