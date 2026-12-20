# Data provider licensing

This page is a stub. The licensing review of each outside data provider is not in this repository.

What this repository does hold:

- Each provider's licence, where it may run, and what may be cached or sent to an AI model, in
  `server/src/core/providers/registry.ts`.
- The same in plain words, in [INTEGRATIONS.md](../INTEGRATIONS.md#data-providers-and-their-licences).

Two adapters say in their own source files that they have not been checked against a real feed: the Skiddle
affiliate feeds (`server/src/modules/discover/sources/events/skiddle-feed.ts`) and Awin
(`server/src/modules/discover/sources/offers/awin.ts`).

## OpenStreetMap map tiles (open question)

`osm-tiles` (tile.openstreetmap.org) is registered as agreement-required with personal use allowed, so it can run only on a
self-hosted server that is not commercial, and only once an admin switches it on. The tile usage policy
(https://operations.osmfoundation.org/policies/tiles/) allows light use with attribution, a valid User-Agent and caching of at
least 7 days, and forbids bulk download and prefetching. It says heavy use, including distributing an app that uses the tiles, needs
OpenStreetMap Foundation permission. Homewick has no such permission.

Open: either ask the OSMF for permission, or buy a paid tile service (or run our own) for Homewick Cloud and for any
commercial server. Until then the map is off on Homewick Cloud. An operator can set `HOMEWICK_MAP_TILE_URL` (with
`HOMEWICK_MAP_TILE_ATTRIBUTION`) to use their own tile service anywhere; that is the operator's responsibility and their service's
terms apply. Tiles are always fetched by the server and cached, so a person's address and IP never reach the tile service.

`osm-nominatim` (nominatim.openstreetmap.org) is approved on the strength of the Nominatim usage policy: one request a second for
the whole application, an identifying User-Agent, no autocomplete, caching, no bulk use. Place search on Homewick Cloud shares that
one-a-second limit across every household only if they share an outbound address, so the Cloud proxy (`HOMEWICK_MAPS_PROXY`) should
be reviewed if Cloud grows; a paid or self-run Nominatim would then be needed.
