# Town search for the weather location: options that allow commercial use without a subscription

Written 2026-12-20/21. Homewick Cloud always counts as commercial use. Town search used Open-Meteo's geocoding, whose
free endpoint is non-commercial only, so on Cloud a town search answered "disabled" and families had to use a postcode
or type a latitude and longitude. This compares the alternatives and records what was built.

"Verified" means read on the provider's own public page on 2026-12-20 (fetched, summarised). "Not verified" means the
page could not be read or did not say.

## Comparison

| Option | Commercial use | Cost | Limits and conditions | New outside host | Coverage | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| **postcodes.io Places** (`/places?q=`), data from OS Open Names | OS says Open Names is "free to use for everyone" (verified, [OS page](https://www.ordnancesurvey.co.uk/products/os-open-names)). OS licenses OS OpenData under the Open Government Licence, which allows commercial use, and asks for the notice "Contains OS data © Crown copyright [and database right] [year]" (verified 2026-12-21, [OS copyright acknowledgements](https://www.ordnancesurvey.co.uk/business-government/licensing-agreements/copyright-acknowledgements)) | Free | Default 10, max 100 results per query (verified, [docs](https://postcodes.io/docs/place/query)). No published request limit | **None**: the host Homewick already uses for postcodes, and that the Cloud relay already allows | Great Britain only (verified: OS says Great Britain); no Northern Ireland | **Built** |
| OpenStreetMap Nominatim | Not banned; policy warns commercial apps it may change without notice (verified, [policy](https://operations.osmfoundation.org/policies/nominatim/)) | Free | 1 request a second for the whole application, no autocomplete, cache results, attribution, ODbL share-alike | None (already an approved provider for event places) | World | Viable as a second option; would put a household's town searches and event searches on one shared 1 req/s budget, and the policy is the least stable |
| GeoNames web service | Allowed with credit (verified, [export page](https://www.geonames.org/export/)): CC BY | Free tier; premium plans exist, prices not listed on the pages read | A registered account (`username` on every request, verified); 10,000 credits a day and 1,000 an hour per application (verified) | New: `api.geonames.org` | World | Workable but needs an account and a secret key to hold; the free daily cap is shared by every Cloud household |
| Bundled offline OS Open Names or GeoNames extract | Same licences as above | Free | Download size and format were **not verified** (OS pages read did not list sizes); OS refreshes every three months (verified) | None, no network at all | GB (OS) or world (GeoNames) | Best for privacy and offline use, but adds a data file to ship and a quarterly update job. Not built now |
| Photon (komoot public instance) | **Not addressed** by its terms (verified, [photon.komoot.io](https://photon.komoot.io/)) | Free | "Extensive usage will be throttled"; no availability guarantee; terms may change; no attribution wording given | New: `photon.komoot.io` | World (OSM data) | Rejected: commercial use not stated, no numbers to design against |
| Open-Meteo commercial plan | Yes, it is the paid route | Fixed monthly price per plan (Standard 1M calls, Professional 5M, Enterprise 50M+ a month); **prices not shown on the pricing page**, so not verified | Subscription key | None (already supported: `HOMEWICK_OPEN_METEO_API_KEY` plus approval) | World | Optional upgrade the operator can add; not needed for town search to work |

## Recommendation

Use **postcodes.io Places** as the no-cost town search wherever Open-Meteo's search is not permitted:

- money: nothing;
- new outside destinations: none (same host the app already calls and the relay already allows);
- privacy: only the words the person typed, and only when they press Search, go to postcodes.io (the same as the
  postcode lookup). The household's own position, and who is searching, are not sent.

## Open items for the owner

1. **Licence and notice wording: confirmed on 2026-12-21.** Ordnance Survey's copyright acknowledgements page says OS
   OpenData is under the Open Government Licence and gives the notice to show. Homewick shows "Place names: contains OS
   data © Crown copyright and database right 2026"; the year in it should be kept current. It is one string in
   `server/src/core/providers/registry.ts` (`postcodes-io-places`).
2. postcodes.io is a free community-run service with no published service level. If Cloud outgrows it, the next steps are
   the offline OS Open Names extract (no network) or Open-Meteo's paid plan.

## What was built

- `postcodes-io-places`: a provider entry (approved, on by default, Cloud and self-hosted, commercial) so an admin can
  switch it off, it has a credit under Settings → About Homewick → Sources and acknowledgements, and every request asks the registry first.
- Routing, in `server/src/modules/home/geocode.ts`:
  1. Postcodes and outcodes are unchanged (postcodes.io lookup; BT needs the separate licence and is never sent).
  2. A place name on a server where Open-Meteo search is permitted (self-hosted, non-commercial, or Cloud with the
     Open-Meteo subscription) goes to Open-Meteo first, exactly as before.
  3. If Open-Meteo found nothing **and** the household's saved country is Great Britain (blank, GB or UK) **and** the place
     list is on, the place list is asked. This is deliberately narrow: it costs one extra request only on a miss, covers
     villages and hamlets GeoNames lacks, and never overrides an Open-Meteo answer. If that second request fails, the
     person still sees Open-Meteo's "no match", which is not remembered.
  4. Where Open-Meteo search is not permitted (Homewick Cloud today), the place list is the town search.
  5. If neither is allowed, the answer is "disabled".
- Results: settlements only (City, Town, Village, Suburban Area, Hamlet, Other Settlement; roads, hills, stations are
  dropped), an exact name match first, then cities before towns before villages before hamlets, at most six, shown as
  "Poulton-le-Fylde, Lancashire". When two read the same the country or next area is added ("Newport, Wales" and
  "Newport, Isle of Wight"); rows that still read the same are offered once. Coordinates are rounded to four decimals
  (MET Norway's own maximum); the existing code did not round further.
- Unchanged rules: search only when Search is pressed; street details are refused before anything is sent; the typed
  statuses; only "found" and "no match" are cached; the first-run page's small separate cache and limits; demo mode answers
  `/places` from its made-up places so it never goes online; the legacy array route still returns an array; nothing typed is
  logged. A Northern Ireland town finds nothing and the message says the search covers Great Britain and manual entry works.

## Rollback

Switch the provider off (Settings → Integrations → Server diagnostics, "Postcodes.io place names", with `HOMEWICK_DIAGNOSTICS=1` on a self-hosted server), or revert the commit. Cloud returns to
"disabled" for town names, and postcode search and manual entry keep working.
