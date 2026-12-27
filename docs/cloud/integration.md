# Homewick Cloud

The guide for the people who run Homewick Cloud is not in this repository.

What this repository does hold is the settings a Cloud host gives the server, in `server/src/core/config.ts` and `server/src/modules/attachments/quota.ts`:

- `HOMEWICK_CLOUD=1` with `HOMEWICK_INSTALLATION_ID` marks a Cloud household.
- `HOMEWICK_CLOUD_LICENCE_FILE` is where the host keeps the household's signed licence.
- `HOMEWICK_CLOUD_STATUS_FILE` is a file on the host where Homewick writes its licence state.
- `HOMEWICK_CLOUD_RESTORE=1` lets an admin restore a local backup (`server/src/core/restore.ts`).
- `HOMEWICK_STORAGE_QUOTA_BYTES` sets a storage limit an admin cannot raise.

On Homewick Cloud the household's data is stored on Homewick Cloud's servers, not on a computer in your home.
What Homewick Cloud includes is in [INTEGRATIONS.md](../INTEGRATIONS.md#on-homewick-cloud).

## The regional catalogue

Homewick Cloud fetches local events and places centrally, where it has the providers' permission, and each
household's server reads them from the **regional catalogue** (`server/src/modules/discover/planner/regional.ts`).

### Its events in Discover

The catalogue's events (today from Data Thistle) appear in Discover's
Events list as well as in Plan my day, as the source **Data Thistle** (`catalogue-datathistle`). Apart from venue
postcodes (see **Where** below), nothing else leaves the household: the server asks
the catalogue about coarse areas (geohash-4 cells around the
approximate home, within the planner's travel reach), every 15 minutes for areas that are due (every 6 hours, or
when the catalogue said to retry), and when someone opens the Events list. It does this whenever the catalogue is
configured and the household has a home position, whether or not anyone uses Plan my day.

- **Switched on only:** shown only with `HOMEWICK_REGIONAL=on`. In `shadow` mode the catalogue is fetched but its
  events are never shown. A self-hosted server has no catalogue and is unchanged.
- **Rights travel with each item**, as for the planner: a listing is removed from Discover as soon as its provider's
  cache time ends (Data Thistle: 24 hours), within one 15-minute check; it reaches Ember or a spoken briefing only if
  every item of that provider allows it (Data Thistle allows neither; Ember may *pick* Data Thistle
  listings without describing them, shown as Data Thistle's own cards: see below); it goes in the Discover calendar links (ICS)
  only if the provider allows redistribution. Saved marks on a listing that goes are removed with it; an event
  already added to the family calendar stays there.
- **Credit:** Data Thistle's logo and its **Add or update an event** link appear above the list and on each Data
  Thistle event's page.
- **Where:** the catalogue places Data Thistle events by area, not at the venue, so Homewick works out an
  approximate distance (≈) from the venue's postcode through postcodes.io. Only venue postcodes are sent, after a
  catalogue check, up to 100 at a time, and each postcode and its position is remembered. Northern Ireland
  postcodes follow the same rule as postcode search. A film card leads with the nearest cinema, in both the
  by-category and by-date views. Such a listing is left out for being too far only once a distance or journey limit
  has been chosen. A listing whose distance is not known is still shown.
- **Categories** come from the catalogue (cinema is its own category, films never anything else). Listings with
  none are sorted by the same name rules as the catalogue's (Story time → Family & kids, Knit and Natter →
  Workshops & classes, quizzes → Community).
- **How many:** the catalogue asks Data Thistle for about the next 14 days and at most two pages of 20 events per
  area (one page of cinema, one of everything else), within a daily and monthly quota, so a busy area shows the
  nearest events, not all of them.
- **No home position:** if the household has a location name but no coordinates, Discover says so and points to
  Settings → Household.

### Free open data with its places

The regional catalogue adds three free sources to its places, centrally on Homewick Cloud (never from the household's
server, and never asked about the household): **food hygiene ratings** from the Food Standards Agency (Open Government
Licence v3.0; shown as text with the date the rating was given, never the FSA's rating images), **family
facilities, cuisine and opening hours** from OpenStreetMap tags (© OpenStreetMap contributors, ODbL), and **well-known
attractions** from Wikidata (CC0). Its places include restaurants, pubs, takeaways and ice-cream shops, theme parks,
indoor play, bowling, piers and similar.

Ember's **find things to do** ranks these places and Discover's events for a question. Data Thistle listings
reach Ember only **to choose from** ("Ember picks, app shows"): title, kind, day and time, price, town, age limit and
a short reference, never a description or link; each one Ember suggests is shown as Data Thistle's own card with its
credit. See [EMBER.md](../EMBER.md).

### OS Open Greenspace, and classes and sessions

These come through the regional catalogue too, and appear only once Homewick Cloud has switched them on.

- **OS Open Greenspace** adds parks and play areas. Credit: Contains OS data © Crown copyright and
  database right, Open Government Licence v3.0.
- **Classes and sessions** are dated sessions that leisure centres, councils and clubs publish as OpenActive data
  (CC BY 4.0). Each names its publisher and links to the licence. They are listed under **What's On → Classes and
  sessions** and, a few for this week, under Places near you. Plan my day does not use them.
