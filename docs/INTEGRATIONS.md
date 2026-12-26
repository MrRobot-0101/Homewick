# Integrations, and what leaves the house

Homewick keeps your family's data on your own server. A handful of features
need to fetch something from the outside world, and several of them are optional
extras that you switch on yourself. This guide explains each one: what it
does, how to set it up, and exactly what is sent.

- [At a glance](#at-a-glance)
- [Data providers and their licences](#data-providers-and-their-licences)
- [Weather](#weather)
- [Bank holidays](#bank-holidays)
- [Events near you (Ticketmaster)](#events-near-you-ticketmaster)
- [Skiddle affiliate feeds and Awin offers (operator only)](#skiddle-affiliate-feeds-and-awin-offers-operator-only)
- [Deal feeds](#deal-feeds)
- [Event and deal pictures](#event-and-deal-pictures)
- [Energy price check](#energy-price-check)
- [Bin days from your council](#bin-days-from-your-council)
- [Ember and AI providers](#ember-and-ai-providers)
- [Google Calendar (two-way sync)](#google-calendar-two-way-sync)
- [Home Assistant](#home-assistant)
- [Looking up a car (DVLA)](#looking-up-a-car-dvla)
- [Half-hourly charging prices (Octopus Agile)](#half-hourly-charging-prices-octopus-agile)
- [Importing a recipe from a web page](#importing-a-recipe-from-a-web-page)
- [Looking for new versions](#looking-for-new-versions)
- [Passport and travel checks](#passport-and-travel-checks)
- [Location and privacy](#location-and-privacy)
- [Running with no outside connections at all](#running-with-no-outside-connections-at-all)

## At a glance

A third-party service having no separate charge does not mean that the Homewick feature is part of Free. The edition column below refers to self-hosted Homewick; Cloud uses only integrations supported and configured for the managed service. Cloud purchases are not open to new households.

| Feature | Homewick edition | Needs setting up? | Service | Third-party cost |
| --- | --- | --- | --- | --- |
| Weather | Free and Plus | No | MET Norway (or Open-Meteo's commercial API, if the operator has a subscription) | Default free; paid Open-Meteo subscription optional |
| Looking up a place by name | Free and Plus | No | Open-Meteo place search (self-hosted, non-commercial); postcodes.io postcodes and place names (Great Britain) | Free |
| Bank holidays | Free and Plus | No | gov.uk | Free |
| ICS calendar imports and subscriptions | Free and Plus | Calendar file or address | Your chosen calendar source | Depends on source |
| Events near you | Plus | Yes — a key (self-hosted, non-commercial use only) | Ticketmaster | Free key |
| Skiddle event feeds, Awin offers | Plus | Server operator only, with a signed agreement | Skiddle, Awin | Subject to agreement |
| Deal feeds | Plus | Yes — add feed addresses | The sites you choose | Depends on source |
| Energy price check | Plus | Enter your tariff | Octopus Energy's public price list | Free |
| Bin days from your council | Plus | Choose supported council and address; some require the extra council helper | Your council's website | Free; manual dates available in Free |
| Chatting with Ember, AI-written briefings | Plus | Yes — a provider (Settings → Ember AI) | The AI provider you choose, or a model on your own network | Cloud providers charge for usage; local models use your hardware |
| Two-way sync with Google Calendar (and so Samsung Calendar) | Plus | Yes — two values from Google, once | Google Calendar | Free |
| Smart home | Plus | Yes — your Home Assistant address and a token | Your own Home Assistant, inside your home | Your own installation |
| Filling in a car's details from its registration | Plus | Optional — a key from the DVLA | DVLA Vehicle Enquiry Service | Free |
| Cheapest time to charge an electric car | Plus | Choose a supported half-hourly tariff | Octopus Energy's public price list | Free |
| Importing a recipe | Plus | Paste a recipe address | The recipe website you paste | Depends on source |
| Looking for new versions of Homewick | Free and Plus | An admin says yes (self-hosted only) | Homewick's website, homewick.app | Free |

Basic Ember answers and briefings work in Free without an AI provider. See the [edition comparison](https://homewick.app/pricing/) for all features.

Events, deal feeds and Google Calendar are set up under
**Settings → Integrations** (Ember's AI providers under **Settings → Ember AI**), which only family admins can open. Bin days from
your council are set up where the bins are, under **Settings → Bin days**.
Home Assistant is connected from **Smart home**, and the DVLA key is added in
**Vehicles**; both are admin-only. Keys and tokens are stored in Homewick's
database on your server and are never shown again once saved — admins see only
dots and the last four characters, so they can tell which key is in use.

## Data providers and their licences

Publicly reachable data is not the same as data Homewick may use. From 0.8.2 every outside data
service Homewick reads from has an entry in one **provider registry** (`server/src/core/providers/registry.ts`)
recording what its licence allows, and the server checks that entry before **every** request. A
provider that is not allowed here makes no request at all: switching it off in the browser is not
what stops it, the server is.

Each entry records: the licence status and its documentation; whether commercial use is allowed;
whether it may run on Homewick Cloud and on a self-hosted server; whether its data may be cached
(and for how long) and passed on; whether it may be given to an AI model or read aloud in a spoken
briefing; the attribution it needs; its rate limits; and how Homewick identifies itself to it.

### Who decides

A provider runs only when all of these allow it, in this order:

1. **Its licence.** Withdrawn providers never run.
2. **Where Homewick runs.** Homewick Cloud is always a commercial service. A self-hosted server counts
   as personal, non-commercial use unless its operator sets `HOMEWICK_COMMERCIAL=1` (for example a
   business running Homewick for others).
3. **The operator's agreement.** A provider whose terms need a signed agreement stays off until the
   operator records it in `HOMEWICK_PROVIDER_APPROVALS`. A household cannot grant this itself.
4. **What the operator has configured.** Keys and feed addresses (below).
5. **The admin's switch.** Family admins can switch any provider off under **Settings → Integrations →
   Data providers**, and back on, but only where 1–4 already allow it.

The same is available to scripts as `GET /api/admin/providers` (the registry with each provider's state)
and `PATCH /api/admin/providers/:id` with `{"enabled": true|false}`; both are admin-only, and switching
on a provider its licence does not allow here is refused (HTTP 409).

### The providers

| Provider | Licence | Commercial / Cloud | Self-hosted (personal) | Cached | AI and spoken briefings | Attribution shown |
| --- | --- | --- | --- | --- | --- | --- |
| MET Norway Locationforecast (weather, default) | NLOD 2.0 / CC BY 4.0 | Yes | Yes | Yes, honouring its `Expires` | Yes | "Weather data from MET Norway" |
| Open-Meteo forecast, commercial API (optional) | Paid subscription; data CC BY 4.0 | With the operator's subscription | With the operator's subscription | Yes | Yes | "Weather data by Open-Meteo.com" |
| Open-Meteo place search | Free endpoint non-commercial only | Only with the subscription | Yes (free endpoint) | 24 hours | Yes | GeoNames / Open-Meteo |
| Postcodes.io, Great Britain | OGL v3.0 (ONS, OS, Royal Mail) | Yes | Yes | 24 hours (searches); venue positions are kept, up to 5,000 | Yes | OS / Royal Mail / ONS notice |
| Postcodes.io place names, Great Britain (OS Open Names) | Free open data from Ordnance Survey; licence wording to be confirmed ([report](reports/town-search-options.md)) | Yes | Yes | 24 hours | Yes | "Contains OS data © Crown copyright and database right" |
| Postcodes.io, Northern Ireland (BT) | LPS terms; licence needed | No, until licensed | No, until licensed | Where licensed, venue positions are deleted after 24 hours | No | — |
| GOV.UK bank holidays | OGL v3.0 | Yes | Yes | Yes | Yes | GOV.UK, OGL |
| Skiddle Events API | **Withdrawn** | No | No | — | — | — |
| Skiddle affiliate XML feeds | Affiliate agreement | With the agreement | With the agreement | 24 hours | No | "Event listings from Skiddle" |
| Ticketmaster Discovery API | Commercial use pending approval | **No** | Yes, with the household's own key | 6 hours | No | Ticketmaster |
| Wowcher website | **Withdrawn** (terms allow personal use only) | No | No | — | — | — |
| Awin product feeds | Publisher agreement | With the agreement | With the agreement | 24 hours | No | Awin, affiliate link |
| Community calendar feeds (ICS) | Supplied by the household | Yes | Yes | Yes | Yes | — |
| OpenStreetMap places (public Overpass API) | ODbL 1.0 | **No** on Homewick Cloud (it would send the home's location) | Yes, once an admin switches it on | 7 days | Yes | "© OpenStreetMap contributors" |

### Settings on the server (operator only)

These live in the server's environment (`.env`), never in the database a household can edit and
never in anything sent to a browser:

| Setting | What it does |
| --- | --- |
| `HOMEWICK_COMMERCIAL=1` | This self-hosted server is used commercially: providers without a commercial licence stay off. Always on for Homewick Cloud. |
| `HOMEWICK_PROVIDER_APPROVALS` | The agreements the operator holds, as `provider=reference` pairs separated by commas, e.g. `awin=AWIN-123,skiddle-affiliate=SK-9`. |
| `HOMEWICK_PROVIDER_CONTACT` | The contact (an `https://` page or `mailto:` address) put in the User-Agent so providers can reach whoever runs the server. Default `https://homewick.app/`. |
| `HOMEWICK_OPEN_METEO_API_KEY` | The Open-Meteo commercial subscription key. Needs `open-meteo-forecast` (and, for place search on a commercial server, `open-meteo-geocoding`) in the approvals. |
| `HOMEWICK_AWIN_API_KEY`, `HOMEWICK_AWIN_FEED_IDS` | The Awin publisher feed key and the approved advertisers' feed ids (comma-separated numbers). |
| `HOMEWICK_SKIDDLE_FEED_URLS` | The feed addresses issued under the Skiddle affiliate agreement (comma- or space-separated). |

### On Homewick Cloud: fetched centrally

Supported event and deal feeds are fetched centrally by Homewick Cloud where it has the necessary provider permissions and has enabled them. Ticketmaster is **not available on Cloud or commercial self-hosted servers** while commercial approval is pending. The Skiddle affiliate and Awin feeds require their own operator agreements. A managed household does not configure these feeds or its own Ticketmaster key; Ember on Cloud uses the managed AI gateway rather than a household API key. Discover never asks a Cloud household for a key. A self-hosted Plus household can use the integrations that its own setup and the provider terms permit.

### On Homewick Cloud: no OpenStreetMap places

Asking the public Overpass API for places near home sends the home's
coordinates (to four decimal places, about 11 metres) to a public server run by
volunteers, and nearby suggestions only need a broad area. So on a Cloud
household (`HOMEWICK_CLOUD=1`) Homewick never asks Overpass, whatever the
admin's switch says and whatever was switched on before an update: the provider
shows as **Not available here** with the reason, with no switch, and Discover →
sources shows the same instead of a switch. Places come only from the Homewick
Cloud **regional catalogue**, which is asked about a coarse area (about 40 by
20 km) and nothing about the household. Places fetched from OpenStreetMap
before the update are hidden, not deleted. A self-hosted server is unchanged:
OpenStreetMap places are off until an admin switches them on.

Once a day it asks for named places within the Discover distance (at most 40 km): parks, play areas, beaches, places to
eat (cafés, restaurants, pubs and takeaways), indoor play, bowling, museums, sport and other places to go. What is
within 5 km is asked for first, and parks, play areas and beaches and places to eat each have their own limit, so a busy
area gives the nearest and not everything.

Once on, they feed Plan my day, Ember and **Discover → Places near you** (Homewick Plus). **Where places come from**
in Discover names only the sources your home has information from, or has switched on.

### On Homewick Cloud: regional catalogue events in Discover

From 0.9.2, events in the Homewick Cloud **regional catalogue** (today from Data Thistle) appear in Discover's
Events list as well as in Plan my day, as the source **Data Thistle** (`catalogue-datathistle`). Apart from venue
postcodes (see **Where** below), nothing new leaves the household: the server asks
the catalogue about the same coarse areas as before (geohash-4 cells around the
approximate home, within the planner's travel reach), every 15 minutes for areas that are due (every 6 hours, or
when the catalogue said to retry), and when someone opens the Events list. It does this whenever the catalogue is
configured and the household has a home position, whether or not anyone uses Plan my day. Admins can force a
check with **Refresh now**.

- **Switched on only:** shown only with `HOMEWICK_REGIONAL=on`. In `shadow` mode the catalogue is fetched but its
  events are never shown. A self-hosted server has no catalogue and is unchanged.
- **Rights travel with each item**, as for the planner: a listing is removed from Discover as soon as its provider's
  cache time ends (Data Thistle: 24 hours), within one 15-minute check; it reaches Ember or a spoken briefing only if
  every item of that provider allows it (Data Thistle allows neither; from 0.9.3 Ember may *pick* Data Thistle
  listings without describing them, shown as Data Thistle's own cards: see the 0.9.3 section below); it goes in the Discover calendar links (ICS)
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

### On Homewick Cloud: free open data with the catalogue's places (0.9.3)

The regional catalogue adds three free sources to its places, centrally on Homewick Cloud (never from your server,
and never asked about your household): **food hygiene ratings** from the Food Standards Agency (Open Government
Licence v3.0; shown as text with the date the rating was given, never the FSA's rating images), **family
facilities, cuisine and opening hours** from OpenStreetMap tags (© OpenStreetMap contributors, ODbL), and **well-known
attractions** from Wikidata (CC0). Restaurants, pubs, takeaways and ice-cream shops are now catalogue places too, as
are theme parks, indoor play, bowling, piers and similar. Your server receives them with the places it already asks
for; nothing new leaves the household.

Ember's **find things to do** (0.9.3) ranks these places and Discover's events for a question. Data Thistle listings
reach Ember only **to choose from** ("Ember picks, app shows"): title, kind, day and time, price, town, age limit and
a short reference, never a description or link; each one Ember suggests is shown as Data Thistle's own card with its
credit. See docs/EMBER.md, "Things to do".

### On Homewick Cloud: OS Open Greenspace, and classes and sessions

These come through the regional catalogue too, and appear only once Homewick Cloud has switched them on. Your server
asks only about the same coarse areas as before.

- **OS Open Greenspace** adds parks and play areas. Credit: Contains OS data © Crown copyright and
  database right, Open Government Licence v3.0.
- **Classes and sessions** are dated sessions that leisure centres, councils and clubs publish as OpenActive data
  (CC BY 4.0). Each names its publisher and links to the licence. They are listed under **What's On → Classes and
  sessions** and, a few for this week, under Places near you. Plan my day does not use them.

### Requests, caching and back-off

Every request names Homewick, its version and the operator contact in its User-Agent, and carries no
household data in it. Each provider is asked no more often than its entry allows; a provider that
answers "slow down" (HTTP 429) or fails is left alone for a while, and the last good copy is shown
meanwhile. A Discover source may only reach its own provider's addresses.

From community calendar feeds Homewick takes at most 2,000 events from one calendar and 10,000 from all of them
together, the soonest first. When there are more, the source says there were too many to collect them all, and
while that is so, events are not marked as cancelled just because they are missing. A feed with more repeating
events than Homewick can work through is skipped: the source shows that a feed failed and keeps the last list
collected from it.

### Hidden, not deleted

When a provider stops being allowed (withdrawn, switched off, or an agreement lapses), what it
supplied earlier is **hidden, not deleted**: listings and offers it provided stop appearing in
Discover and stop reaching Ember, but stay in the database, and come back if the provider is allowed
again. Anything the family made themselves — calendar entries, saved or hidden marks, offers they
typed in or imported, notes — is never touched.

### AI models and spoken briefings

Content from a provider whose licence does not cover it (Skiddle, Awin, Ticketmaster, Northern Ireland
postcode data) is never given to an AI model and is never read out in a spoken briefing. Ember can still
mention that Discover has listings; it does not see or repeat their details.

## Weather

**Nothing to set up.** From 0.8.2 Homewick gets its forecast from
[MET Norway](https://api.met.no/) (the Norwegian Meteorological Institute's
Locationforecast), which is free for any use, commercial included, under
NLOD 2.0 / CC BY 4.0. "Weather data from MET Norway" is shown with the forecast,
as its licence asks. Open-Meteo's free API is for non-commercial use only, so
Homewick no longer calls it; a server operator with an Open-Meteo commercial
subscription can use that instead (see
[Settings on the server](#settings-on-the-server-operator-only)).

- **What is sent:** the coordinates of your home location, rounded to two
  decimal places (about 1 km), and nothing else. The same applies to Open-Meteo.
- **How often:** about every half an hour, and never before the forecast MET
  Norway last sent has expired (waiting six hours at most); repeat requests ask
  "only if changed". If the
  internet is down, or MET Norway asks Homewick to slow down, Homewick carries on
  showing the last forecast it has.
- **Sunrise and sunset** are worked out on your server from your location.
- **Where it shows:** the Today page, the wall display, Ember's briefings, and
  the Discover page (which uses it to decide whether to suggest outdoor or
  indoor ideas).

Home is set under **Settings → Household**. Type a town or a postcode and
pick the right result. That lookup uses Open-Meteo's place search where it is
allowed, [postcodes.io](https://postcodes.io) for a UK postcode, and
postcodes.io's place-name list (Ordnance Survey Open Names) for a town where
Open-Meteo is not allowed; only the text you typed is sent, and only when you
press Search. The same page chooses between °C and °F.

- **Homewick Cloud and other commercial servers:** Open-Meteo's free place
  search is non-commercial only, so town search there uses the postcodes.io
  place list, which is free and needs no subscription. It covers Great Britain;
  elsewhere, use the latitude and longitude boxes. (With the Open-Meteo
  commercial subscription, Open-Meteo is used first, as on any server.)
- **Self-hosted servers:** Open-Meteo first, which covers the world. If it finds
  nothing and the household's country is Great Britain, the place list is tried
  as well, which finds small villages and hamlets.
- **Northern Ireland (BT) postcodes** are not looked up: their location data is
  licensed by Land & Property Services on terms Homewick does not yet hold. The
  place list has no Northern Ireland places either, so enter the position by hand. A BT postcode is never
  sent to any service, including place search.

The same place lookup is used when you add a saved place, and when Homewick
works out a journey time to an event that has a location written on it — in
that case the event's location text (for example "Leisure centre, Horfield")
is what gets looked up. Results are remembered for a day so the same place is
not looked up over and over.

## Bank holidays

**Nothing to set up.** Homewick downloads the official list of UK bank holidays
from [gov.uk](https://www.gov.uk/bank-holidays) about once a week and keeps a
copy, so they appear on the calendar and the wall display, and so Discover
and Ember know when a long weekend is coming.

- **What is sent:** nothing about you. It is the same public file for
  everyone.
- **Which list:** choose **England and Wales**, **Scotland** or **Northern
  Ireland** under **Settings → Household**.

A bin day that falls on a bank holiday gets a short note beside it: councils often
collect on a different day around bank holidays, so check the council's page.
Homewick never moves a collection just because of a bank holiday.

Bank holidays are only shown for UK households. School holidays and inset days
are different everywhere, so you type those in yourself under
**Settings → School holidays**.

## Events near you (Ticketmaster)

**Optional, free, self-hosted only.** Ticketmaster's terms need its approval for
commercial use, which Homewick does not yet have, so this never runs on Homewick
Cloud or on a server marked `HOMEWICK_COMMERCIAL=1`. A self-hosted household can
still use its own free key for its own use. Ticketmaster listings are not given
to Ember's AI or read aloud. On Homewick Cloud, events come from Homewick Cloud itself and there is no key box
(see [On Homewick Cloud](#on-homewick-cloud-fetched-centrally)).

With a Ticketmaster key, the Discover page shows concerts,
theatre, sport and family events near home, and Homewick's ideas for free days
can include them. Without one, Discover still works — it simply has no event
listings.

### Getting a key

1. Go to [developer.ticketmaster.com](https://developer.ticketmaster.com) and
   create a free account.
2. Once signed in, **add an app**. The name does not matter — "Homewick" is
   fine — and you can leave the optional boxes empty.
3. Open the app you just made and copy its **Consumer Key** (a string of
   letters and numbers). You do not need the "Consumer Secret".
4. In Homewick, go to **Settings → Integrations**, paste the key into the
   **Ticketmaster** box and save.

Open **Discover** and the events section should fill in within a few seconds.
How far Homewick looks is set by **Settings → Things to do** (your interests and
how far you are happy to travel).

### What is sent

Your home coordinates rounded to about 1 km, the search radius and the range of dates, along with
your key. Nothing about who is in the family or what is on your calendar.
Homewick asks at most every six hours and reuses the answer in between.

Event pictures are different: each phone or computer loads them itself. See
[Event and deal pictures](#event-and-deal-pictures).

### If nothing appears

- Check the key was copied whole, with no spaces — it is the *Consumer Key*,
  not the secret.
- A brand-new key can take a few minutes to start working.
- Ticketmaster lists events in the countries it sells tickets in; in a rural
  spot, try a bigger distance under **Settings → Things to do**.

## Skiddle affiliate feeds and Awin offers (operator only)

**Nothing for a household to set up.** These come from agreements the server's
operator signs with Skiddle (affiliate event feeds) and Awin (product feeds from
advertisers who have approved Homewick). The feed addresses and key are set on the
server (`HOMEWICK_SKIDDLE_FEED_URLS`; `HOMEWICK_AWIN_API_KEY` and
`HOMEWICK_AWIN_FEED_IDS`) together with the agreement reference in
`HOMEWICK_PROVIDER_APPROVALS`. Without all of them, nothing is fetched.

- **What is sent:** nothing about the household. Homewick downloads the operator's
  feeds — every six hours for Skiddle, once a day for Awin — and keeps the
  listings that suit the household's area.
- **Links:** "Book" and "View offer" go through the affiliate link exactly as
  Skiddle or Awin issued it, so the tracking is kept. Pictures are not copied.
- **AI:** these listings are not given to Ember's AI or read aloud.

**Withdrawn in 0.8.2:** the Skiddle Events API (replaced by the affiliate feeds) and
reading Wowcher's website, both the daily collection and reading a Wowcher page when
someone shares its link (the link is now saved as typed). Items they supplied before
are hidden, not deleted.

## Deal feeds

**Optional, free.** Discover can show current offers — a night away, a day
out, a meal deal, theatre tickets — taken from websites *you* choose. Homewick
has no list of deal sites built in and never looks at any site you have not
added.

### What a feed is

Many websites publish a **feed**: a special address that lists their newest
articles or offers in a plain format meant for other programs to read. The
common kinds are called **RSS** and **Atom**; Homewick reads both. A feed is not
a web page — if you open one in a browser you see either a very plain list or
a page of code. That is fine; it is Homewick that reads it.

### Finding a feed

Think of the sites you already check for offers — a travel-deals blog, a
money-saving site's "days out" section, a voucher site, a local theatre, a
"what's on" guide for your area. Then:

1. **Look for the feed icon or the word "RSS".** It is usually in the footer
   of the page, or near the "follow us" links. The icon is an orange square
   with a dot and two curved lines.
2. **Search for it.** Type the site's name followed by "RSS feed" into a
   search engine. Larger deal sites often have a help page listing separate
   feeds for each category (travel, days out, restaurants), which is ideal —
   pick the narrow ones rather than "all deals".
3. **Try the usual addresses.** Add `/feed`, `/rss` or `/feed.xml` to the end
   of the site's address, or to the end of a category page's address. A great
   many blogs work this way; for example a category page at
   `https://example.com/category/short-breaks/` very often has a feed at
   `https://example.com/category/short-breaks/feed/`.
4. **Check a result.** Paste the address into your browser. A feed shows a
   bare list of headlines or a page beginning `<?xml` or `<rss`. If you see
   the ordinary website, it is not a feed.

Not every site has one. If you cannot find a feed, that site cannot be added.

### Adding it to Homewick

Go to **Settings → Integrations → Deal feeds**, paste the address into
**Add a feed** (it must start with `https://`) and save. Remove a feed with
the bin icon beside it.

Homewick sorts each offer into *night away*, *day out*, *dining*, *theatre* or
*other* by the words in its title and description, and shows them on the
Discover page. Narrow, well-chosen feeds give much better results than one
enormous "everything" feed.

### What is sent, and how often

Homewick asks each feed address for its latest list about every three hours. The
site sees an ordinary request from your server, exactly as if you had opened
the page — nothing about your family is included. Homewick will not fetch
addresses that point back into your own home network: it looks the name up,
refuses it if any answer is a private address, and connects to exactly the
address it checked (the same goes for every redirect). The same rule applies to
subscribed calendar links, recipe imports, forecourt price feeds and the
price-cap file below. Calendar links are limited to 2 MB.

The server does not fetch the pictures on deal cards. See the next section.

## Event and deal pictures

Some events and deals come with a picture. Only two sources supply them:
Ticketmaster, and deal feeds you have added. If you use neither, there are no
such pictures.

- **How they load.** The phone, tablet or computer showing the card fetches the
  picture straight from the website that hosts it, as it would for any web
  page. Homewick keeps no copy.
- **What that website can see.** Your internet address (your home's, when you
  are on your home Wi-Fi), when the picture was loaded, and the usual browser
  details. Homewick does not tell it which page you were on.
- **When they load.** Only as a card comes near the screen, not all at once.
- **Hiding them.** An admin can switch off **Settings → Integrations → Event and
  deal pictures → Show pictures from outside websites**. Cards then show an icon
  instead, for everyone in the household. It is on unless you change it.
- **Wall displays** never show these pictures, whatever you choose.

## Energy price check

**Optional, free, nothing to sign up for.** The **Renewals** page (grown-ups
only) keeps track of the things that come round every year, and has a place
to note your gas and electricity tariff from a bill. Once you have entered a
tariff, Homewick works out roughly what it costs you a year and compares that
with two yardsticks:

- **the Ofgem price cap** — the figures are built into Homewick, not fetched,
  so they are only as recent as your copy of Homewick. Homewick says so when they
  are out of date, and you can type the current figures in yourself;
- **Octopus Energy's published tariffs** — fetched from that supplier's
  public price list, which needs no account or key. It is one supplier's
  prices, useful as a yardstick rather than a survey of the whole market.

If something looks clearly cheaper after any exit fee, or your fixed deal is
about to end, Homewick tells the grown-ups and links to the comparison sites
where you can get a real quote. Homewick never fetches quotes, and never
switches anything for you.

- **What is sent:** a request for the public price list. To pick the prices
  for your part of the country, Homewick also sends the **first half of your
  postcode** (for example `BS6`) if you have entered one under
  **Settings → Household**; the full postcode is sent only when the first half
  straddles two electricity regions. Your tariff, your usage and what you pay
  are never sent — the sums are done on your own server.
- **How often:** at most once a day, and not at all until a tariff has been
  entered.
- **Where it applies:** England, Scotland and Wales. Elsewhere the comparison
  is switched off and nothing is fetched.
- **Price-cap file (optional, admin):** an admin can give the address of a
  price-cap file for Homewick to read instead of typing the figures in. It has
  to be a public web address (not one on your own network); Homewick checks it
  the same way as deal feeds, reads at most 512 KB and waits at most 10 seconds.

The comparison-site links on the Renewals page are ordinary links: nothing
goes to those sites unless you tap one.

## Bin days from your council

**Optional, free.** Instead of typing in when each bin goes out, Homewick can
look the dates up on your council's website and keep them right: it asks again
every night, so a collection moved for a bank holiday turns up by itself, and
the evening-before reminder follows the real date.

Everything is set up in the app, by any adult: **Settings → Bin days → Get bin
days from your council → Set up**. Type your postcode and press **Find my
council** (nothing is sent until you press it; one tap fills in the household
postcode). Homewick names the council that serves it, you confirm or choose
another, then pick your address from the list where the council has one, or give
the house number or the property reference it asks for. Look at what the council
lists, and say which of your bins each one is (or let Homewick make new ones).
Nothing is saved until the last step, and you can always add your bins by hand.

The postcode goes to the postcode service (postcodes.io) to find the council, and
to your council's own address list where one is switched on (today only Wyre's;
the others are built but stay off until each has been tried on the council's site:
see `docs/reports/council-address-lists.md`). It is never written to the
household's location or weather settings and never appears in a log.

### Festive and bank holiday changes

The council's page for your address is what Homewick shows. For councils whose
public festive notice has been checked by a person (Wyre today), Homewick also
reads that notice once a day (one fixed public page, nothing about you is sent).
When the notice clearly moves a collection, the new day is shown, with the date
your council's page still gives and a plain explanation. When the notice and your
council's page cannot be told apart, nothing moves: you are told, with a link to
the council. If the notice can't be read, nothing changes. See
[the investigation](reports/collection-changes.md).

### Is my council covered?

Open the list in the app and type your council's name — that list is always
the up-to-date answer. It holds about 350 councils across the UK. They work
through an extra helper on the server, which is switched off until you ask for
it (next section). The list marks them **Needs the extra helper** until you do.

The helper is [uk-bin-collection](https://github.com/robbrad/UKBinCollectionData),
a free program written and kept up to date by Robert Bradley and a community
of volunteers, published under the MIT licence. Homewick does not include it; it
is downloaded when you switch it on. The credit for knowing how each
council's website works belongs to them.

### Switching on the helper

**With Docker Compose** — use the ready-made image that includes the helper.
Put this in `.env`, then pull and restart:

```sh
HOMEWICK_VARIANT=-council
```

```sh
docker compose pull
docker compose up -d
```

That image is about 340 MB bigger than the standard one. Then go back to
**Settings → Bin days**; if the list still says the helper is needed, press
**Check again**.

**Building Homewick from its source yourself** — only then is `COUNCIL_BINS=1`
the switch: it is a build argument (`docker build --build-arg COUNCIL_BINS=1 -t homewick .`),
not something to put in `.env` for the ready-made image. The build downloads
the helper and the Python it needs and takes a few minutes (longer on a
Raspberry Pi).

**Homewick Cloud** does not run the helper, and its restricted network does not
let a household's server reach council websites, so the set-up screen says so
instead of asking you to install anything. Bins by hand always work.

**Without Docker (Route B in [INSTALL.md](INSTALL.md))** — the helper needs
Python 3.12 or newer (`python3 --version`; Debian 13, Ubuntu 24.04 and newer
have it, Debian 12 and Raspberry Pi OS based on it do not):

```sh
sudo apt-get install -y python3 python3-venv
sudo python3 -m venv /opt/council-bins
sudo /opt/council-bins/bin/pip install --require-hashes --no-deps --only-binary :all: \
  -r /opt/homewick/server/council-helper/requirements.txt
sudo systemctl restart homewick
```

The last file lists every package the helper needs, at one exact version and with
its checksum. The install stops if a download does not match. (Change
`/opt/homewick` if your copy of Homewick is somewhere else.)

Homewick looks for the helper at `/opt/council-bins/bin/python`, and then for
`python3`, by itself. If you put it somewhere else, say where in `.env`:
`COUNCIL_BINS_PYTHON=/full/path/to/python`.

### Councils that need a web browser

Around 80 councils' websites only work in a real web browser. The set-up
screen tells you when you choose one of them, before you fill anything in.
To use one, give the helper a browser to drive:

1. In `compose.yaml`, uncomment the `selenium` service (it is under
   "Optional: a web browser for council bin days").
2. In `.env`, set `HOMEWICK_VARIANT=-council` (if it is not already) and
   `COUNCIL_BINS_WEBDRIVER=http://selenium:4444`.
3. `docker compose pull` and `docker compose up -d`

The browser is a separate container of about 1 GB that uses several hundred MB
of memory while a look-up runs, so it is a lot to ask of a small Raspberry Pi.
It publishes no ports, and should stay that way: anything that can reach it
can use the browser. Without Docker, any Selenium server will do — put its
address in `COUNCIL_BINS_WEBDRIVER`.

`compose.yaml` names one exact version of the browser, so it never changes
without you. Browsers do need updating, so move to a newer one now and then: copy
the newer `image:` line from the `compose.yaml` that comes with the latest
Homewick release, then run `docker compose up -d`. If your `compose.yaml` says
`:latest`, it keeps working as before; you can swap in the exact line too.

One council (Midlothian) needs a browser
with a visible window on the server itself, which Homewick does not support.

### Setting it up: what each council asks for

Councils do not all identify a property the same way. Homewick keeps a reviewed
table of what each one needs (`packages/shared/src/council.ts`), and the set-up
screen asks for exactly that, with the council's own names for each number:

- a **UPRN** (the national number for a property, up to 12 digits);
- a **UPRN and a USRN** (the number for your street), both required (Crawley);
- a council's **own reference**: a nine-digit property reference (Tamworth), a
  PremiseID (Fenland) or a property ID (Newark and Sherwood). These are not
  UPRNs and a UPRN finder will not give them to you;
- a postcode and **house name or number**, where a council matches on those;
- the **web address of your own bin-day page**, only ever on the council's own site.

The steps are the same everywhere: choose your council; use your household's
postcode if you tap to say so, or type another; choose your property when the
screen can offer a list (it cannot yet: see below); press **Check** to see the
dates the council actually lists; then confirm and save. Nothing is saved
before the last step, and nothing in the set-up ever changes your weather
location, or the other way round. You can always add bins by hand instead.

Homewick never picks a property for you. If it cannot be sure which property is
yours it asks you to type or choose it, and it will not guess a UPRN, take the
first match from a list, or accept a partial match.

**Which councils have been checked.** Seven councils (Wyre, Blackpool,
Crawley, Gloucester, Tamworth, Fenland, Newark and Sherwood) were read, by hand, against
the helper's own code for version 0.173.9, and their rules are exact. The
other 344 are marked on screen as not checked one by one: Homewick asks for
the boxes the list shows and cannot say more. **No council has been checked
against its own website yet**, so the screen never says a council is
"supported", only what was checked and when. The full per-council picture is in
[docs/reports/council-coverage.md](reports/council-coverage.md).

**Address lists.** A button to choose your property from a list appears only
when something that is allowed on your server can supply the right kind of number
for your council. Nothing does today. Looking up a UPRN from a postcode needs a
licensed address service; none is built in, and nothing about it will be turned on
without its terms being checked first. Until then you type the number yourself
(each box says where to find it).

**Saved connections from earlier versions** keep working. If Homewick can no
longer be sure a saved property is the right one (for example a connection
saved with only a postcode where the council would pick the first property at
that postcode), it stops asking the council, keeps the dates it has, and asks
you to choose the property again.

**When the helper and Homewick disagree.** If the helper on your server is a
different version from the one Homewick's rules were checked against, or its own
list describes a council differently, an admin sees a note under **Settings →
Bin days**.

**Checking a council yourself.** `server/scripts/council-smoke-check.ts` asks one
council about one property, by hand, so that a person with permission can compare the dates
with the council's own site. It is not part of the tests and runs nowhere
automatically. See the comments at the top of the file.

### What is sent, and to whom

Only the address details you type into the set-up screen, and only to look up
your bin days. Which details depends on the council: a postcode, a house name
or number, a UPRN (the number that identifies your address), or the address of
your own bin-day page on the council's website.

- **Councils using the helper:** the helper runs on your server and contacts
  your council's website — or the company that runs the bin-day pages for
  your council — sending the details above, the way your own browser would if
  you looked them up by hand. For some councils it also checks the postcode
  with [postcodes.io](https://postcodes.io).
- **With the browser option:** the browser container loads the council's
  website like any browser, so the council's site sees a normal visit from
  your home's internet address.

Nothing is sent to the helper's authors or to anyone connected with Homewick.
The helper is given nothing else: Homewick starts it with none of your keys or
settings, in a throwaway folder, with only those address details, and reads back
a list of bin names and dates. It is also kept away from your data: see
[The council helper](SECURITY.md#the-council-helper) for how, and how to check. The address is
stored in Homewick's database on your server and shown only to adults — not to
children's phones or wall displays.

**How often:** once a night, in the small hours; again about six hours after a
failed attempt; and whenever an adult presses **Check** or **Update now**.
Never more than one look-up at a time.

### How the dates are used

- Dates from the council are used exactly as they are, for as far ahead as the
  council publishes them. Bins that get them are marked **From the council**.
- Your own **Changes this time** still apply on top.
- If a bin also has a repeat of its own ("every 2 weeks on Thursday"), that is
  only a back-up: it carries on, in step with the last date the council gave,
  if the council's dates run out. Those dates are marked **Estimated**.
- A bin Homewick made from the council's list has no repeat of its own unless
  you add one, so it simply shows the dates the council has published.

### When a council changes its website

It happens, and when it does look-ups for that council start failing. Homewick
then:

- keeps showing the last dates it got, and reminders keep going out for them;
- tries again every six hours or so;
- shows a warning under **Settings → Bin days** saying, in plain words, what
  went wrong;
- sends the family's admins **one** notification after three days without a
  successful update, and no more until it has worked again.

The helper's volunteers usually catch up with a changed website within days.
To get their fix, update the helper:

```sh
# Docker, ready-made image: the helper's version is fixed for each Homewick release,
# so pull the newest Homewick
docker compose pull
docker compose up -d

# Docker, built from source: get the newest Homewick source, then build it again
git pull
docker build --pull --build-arg COUNCIL_BINS=1 -t homewick .

# Without Docker: update Homewick first (see INSTALL.md), then
sudo /opt/council-bins/bin/pip install --require-hashes --no-deps --only-binary :all: \
  -r /opt/homewick/server/council-helper/requirements.txt
sudo systemctl restart homewick
```

The helper's version is fixed for each Homewick release, however you install it.

If it is still failing after that, the place to look (and to report it) is the
[helper's issue list](https://github.com/robbrad/UKBinCollectionData/issues).
For a built-in council the fix comes with an update to Homewick itself. In the
meantime you can record a moved collection by hand under **Changes this
time**, or stop using council dates altogether.

### Switching it off

**Settings → Bin days → Stop using council dates.** Homewick forgets the
address and stops asking the council. You choose whether to keep the dates it
already has (they stay until they run out) or go straight back to each bin's
own repeat. Your bins and their reminders stay.

To remove the helper from the server as well, set `COUNCIL_BINS=0` in `.env`
and run `docker compose up -d --build` (without Docker:
`sudo rm -rf /opt/council-bins`). The built-in councils keep working.

### Settings on the server

All optional, in `.env`:

| Setting | What it does |
| --- | --- |
| `COUNCIL_BINS` | Docker only. `1` includes the helper when the image is built; `0` (the default) leaves it out. Rebuild after changing it. |
| `COUNCIL_BINS_WEBDRIVER` | Address of a Selenium browser for the councils that need one, e.g. `http://selenium:4444`. |
| `COUNCIL_BINS_PYTHON` | Without Docker: the Python that has the helper installed, if it is not at `/opt/council-bins/bin/python` or `python3`. |
| `COUNCIL_BINS_TIMEOUT_MS` | How long one look-up through the helper may take, in milliseconds. Default `120000` (two minutes). |
| `COUNCIL_BINS_REQUIRE_ISOLATION` | `1` stops Homewick using the helper on a system that cannot fully keep it away from your data (full protection needs Linux 6.2 or newer). Unset (the default), the helper still runs there and the log carries a warning. See [The council helper](SECURITY.md#the-council-helper). |

### Updating the helper's packages

This part is for people who work on Homewick. `server/council-helper/requirements.txt`
lists everything the helper is installed from: each package, its exact version and the
checksum of every file allowed for it, for amd64 and arm64. Nothing else can get into
the image, and nothing changes until this file does.

1. Change the version in `server/council-helper/requirements.in` and run the `uv`
   command written at the top of that file. It ignores anything published in the last
   week or so, because a bad release is usually noticed within days.
2. Read the difference in `requirements.txt`. Look twice at any package that is new.
3. For a new helper version, rebuild the list of councils
   (`server/scripts/build-councils.ts`) and check Homewick's reviewed rules against it.
4. Run `npm test -w server`, then build the image for both platforms:
   `docker buildx build --platform linux/amd64,linux/arm64 --build-arg COUNCIL_BINS=1 .`
   The release check stops if any council's file cannot be loaded. To see it sooner, run
   `server/council-helper/check.py` with the helper's own Python. It asks no council anything.
   If a package is missing, add its name to `requirements.in`.
5. Update the browser image in `compose.yaml` at the same time. Find a dated tag of
   `selenium/standalone-chromium`, and get its checksum with
   `docker buildx imagetools inspect selenium/standalone-chromium:<tag>`.

## Ember and AI providers

Ember is Homewick's household helper. Out of the box, with nothing sent anywhere, it writes short
briefings from built-in rules and answers simple questions: what's on, what's on your lists, bin days
and the weather. Each person chooses their briefings under **Settings → Ember**.

An admin can connect an **AI provider** under **Settings → Ember AI** so that Ember can chat and,
optionally, write briefings in its own words. Providers include OpenAI, Anthropic, Google Gemini,
DeepSeek, Groq, OpenRouter, and models on your own network (Ollama, LM Studio, or any
OpenAI-compatible server). The same page sets spending limits, who can use Ember (children only
once approved), safeguarding and tool permissions. Setup, costs and what each setting does are in
**[EMBER.md](EMBER.md)**.

An Anthropic key saved here, or set as `ANTHROPIC_API_KEY` in `.env`, still works: on upgrading to 0.6
it becomes an Anthropic provider in Settings → Ember AI, using the model in `ANTHROPIC_MODEL` (or the
0.5 default). Add that model's prices there before setting a spending limit.

### What is sent to an AI provider

Nothing, until an admin has switched Ember on and agreed to its privacy note
([EMBER.md](EMBER.md#switching-ember-on-the-privacy-note)). After that: only to the provider you choose
(on Homewick Cloud, Anthropic in the United States, through the Homewick Cloud AI gateway), only when
someone uses Ember, and only what it needs to answer:

- Ember's standing instructions;
- a short description of the household: your home town or area, the date and time, the interests you
  have listed, and each family member's name as it is in Homewick, whether each is a grown-up or a
  child, a child's age in whole years, and "birthday on 3 May" (no year) when a birthday is within the
  next two weeks;
- the message and the recent conversation (messages Ember held back or blocked, and its standard replies to
  them, are left out);
- the results of anything Ember looked up for this question. If you ask about the weekend, the
  weekend's events are sent; if you ask about the shopping list, that list is sent;
- the person's own notes, if they asked Ember to remember something.

The chat page says which company messages go to. A model on your own network sends nothing outside
your home, and a person can choose **Only use AI on our own network** for themselves. Dictating a message
uses your browser's speech service, so the microphone is hidden when messages must stay at home.

Ember acts **as the person who is chatting**, with that person's permissions. Significant changes wait
for that person to tap Confirm.

**What is never sent:** dates of birth; the household name; people's medicines; the addresses saved
for your home and your places; vehicle registrations; photos and files; PINs; API keys; anyone's
coordinates; flight booking references; the grown-ups-only lines on the In an emergency page; the contents of
lists or events that nobody asked about. **Allergies and diets** are sent
only for grown-ups who have agreed to share their own, never for children, and then only with meal
questions. The Money area and the smart home are not sent unless an
admin opens them to Ember. Anything typed into a chat, an event, a list or a note is sent as it is when
Ember needs it, so an address typed into an event's place goes with that event. If someone asks "where is Tom?" and Tom shares his location with the family,
Ember is given a **place label** ("At School", "Near home") and how long ago, never coordinates.

Each cloud provider handles this data under its own privacy policy and terms. If anyone in the family
would rather their plans didn't pass through an AI service, use a model on your network, or don't
add a provider: every other part of Homewick works without one.

## Google Calendar (two-way sync)

Homewick can keep itself and Google Calendar in step, in both directions: add,
change or delete an event in either place and the other follows. Each adult
connects their **own** Google account and chooses which of their calendars
take part.

This is different from the three simpler options on **Settings → Calendars**,
which need no setting up and are still there:

| Option | What it does |
| --- | --- |
| **Google Calendar** (this section) | Two-way sync with a Google account. Events can be edited in either place. |
| Import a calendar file (.ics) | A one-off copy. Later changes to the original do not follow. |
| Subscribe to a calendar link | Shows another calendar in Homewick, read-only. |
| Show Homewick in another calendar app | Shows Homewick's events in another app, read-only. Admins only: the link is a key (also under **Settings → Private calendar links**). |

> **Please read this first.** This feature was built against Google's
> published documentation for the Calendar API and is tested against a
> simulated Google (scripted responses). **It has not been run against a real
> Google account.** Treat the first week as a trial: connect one account, tick
> one calendar, and check that events arrive and change as you expect before
> relying on it. Nothing Homewick does is beyond what you could undo by hand in
> Google Calendar, and Google keeps deleted events in its Bin for 30 days.

### What you need

- A Google account to do the one-off set-up with (any adult's will do). It is
  free; no payment details are asked for.
- **Homewick must be opened through an address that starts with `https://` on a
  real domain name**, for example `https://homewick.example.com`. This is a rule
  of Google's, not Homewick's: after someone signs in, Google will only send
  them back to an `https://` address on a public domain name (or to
  `http://localhost`, which only helps on the server itself). A bare
  home-network address such as `http://192.168.1.20:4000`, or a name ending in
  `.local`, **will not work** — Google refuses to save it.
  - Google never connects to your Homewick itself; it only tells the person's
    own browser where to go next. So Homewick does **not** have to be reachable
    from the internet — the address just has to be a proper `https://` domain
    name that the phone or computer doing the connecting can open. The
    `https://…ts.net` address Tailscale gives a machine is enough, for
    example. See [INSTALL.md](INSTALL.md#https-needed-for-phones) for ways of
    getting an `https://` address.
  - Set `PUBLIC_URL` on the server to that address, so Homewick always gives
    Google the same one however people happen to have opened it.

### Setting it up (about ten minutes, once per household)

Google moves and renames things in its console from time to time. The names
below are the ones in use at the time of writing; where there are two, the
older one is in brackets.

1. **Create a project.** Go to
   [console.cloud.google.com](https://console.cloud.google.com), sign in, open
   the project list at the top of the page and choose **New project**. Call it
   "Homewick" and press **Create**. Make sure it is the selected project for the
   rest of these steps.
2. **Switch on the Calendar API.** Open the menu → **APIs & Services** →
   **Library**, search for **Google Calendar API**, open it and press
   **Enable**.
3. **Fill in the consent screen.** This is the page people see when they
   connect. Open **APIs & Services** → **OAuth consent screen** (Google now
   calls this area **Google Auth Platform**) and press **Get started**.
   - App name: "Homewick". Support email: yours.
   - Audience: **External**. ("Internal" is only offered to organisations
     with Google Workspace.)
   - Contact email: yours. Agree to the policy and press **Create**.
4. **Publish it.** Still in that area, open **Audience**. The app starts in
   **Testing**, and you have two choices:
   - *Recommended:* press **Publish app** so the status reads **In
     production**. You do **not** need to send the app to Google for
     verification for family use. The only effect of skipping verification is
     a one-off warning — "Google hasn't verified this app" — the first time
     each person connects; they press **Advanced**, then **Go to Homewick
     (unsafe)**. The warning is about apps from strangers; this one is yours.
     Unverified apps may be used by up to 100 Google accounts, which is plenty
     for a household.
   - *Or* leave it in **Testing** and add each adult's Google address under
     **Test users**. This works, but **Google ends every connection made by an
     app in Testing after 7 days**, so everyone would have to connect again
     each week. Homewick will tell you when that happens, but it soon becomes
     tiresome — which is why publishing is the practical choice.
5. **Create the client.** Open **Clients** (or **APIs & Services** →
   **Credentials**) → **Create client** (**Create credentials** → **OAuth
   client ID**).
   - Application type: **Web application**. Name: "Homewick".
   - Under **Authorised redirect URIs** press **Add URI** and paste the
     address shown in Homewick under **Settings → Integrations → Google
     Calendar** (there is a Copy button). It looks like
     `https://homewick.example.com/api/gcal/callback` and must match
     **exactly** — `https`, no trailing slash, the same name people use to open
     Homewick.
   - Leave "Authorised JavaScript origins" empty. Press **Create**.
6. **Copy the two values.** Google shows a **Client ID** (ending in
   `.apps.googleusercontent.com`) and a **Client secret**. Copy the secret
   straight away — Google may not show it again later, though you can always
   make a new one.
7. **Paste them into Homewick.** As an admin, go to **Settings → Integrations →
   Google Calendar**, paste the client ID and client secret, and save. They
   are stored in Homewick's database on your server and shown only to admins.

### Connecting a Google account (each adult)

1. Go to **Settings → Calendars** and press **Connect Google Calendar**.
2. Choose your Google account. If you see "Google hasn't verified this app",
   press **Advanced** → **Go to Homewick (unsafe)** (see step 4 above).
3. Google lists what Homewick is asking for. **Leave the calendar box ticked** —
   "See, edit, share and permanently delete all the calendars you can access
   using Google Calendar" — and press **Continue**. Google only offers
   all-or-nothing access to calendars; what Homewick actually does with it is
   listed [below](#what-is-sent-to-google-and-what-is-read).
4. Back in Homewick, **tick the calendars** you want. For each one you can
   choose, under its options button:
   - **Which way changes go** — *Both ways*, or *Into Homewick only* (Homewick
     shows the calendar and never changes it; its events cannot be edited in
     Homewick). Calendars you can only view in Google — public holidays, a
     school's calendar — are always "Into Homewick only".
   - **Category** — the colour its events use in Homewick.
   - **Whose events these are** — leave everyone unpicked for a whole-family
     calendar.
   - **New Homewick events go here** — the one calendar that receives events
     made in Homewick (see below). The first calendar you tick is chosen for
     you; move it whenever you like. **Whole-family events too** adds the
     events that are for everyone.

Finish connecting in the same browser where you pressed **Connect Google
Calendar**.

Children cannot connect an account. Events brought in by an adult appear on
the family calendar for everyone, like any other event. If a grown-up is changed
to a child, their Google Calendar is disconnected: events already copied stay,
and they and the admins are told.

If the same event is on two linked calendars, a child added because of the
second one is shown on it but cannot change or delete it. A grown-up can allow
that by taking the child off the event and adding them again.

### What gets synced

- **Google → Homewick.** Every event on a ticked calendar from three months
  back to twelve months ahead (change this under **More options: how much to
  import**; **Import again** never doubles anything), including repeating
  events. After that, every change made in Google comes across, whenever the
  event is. Homewick asks Google for changes
  every five minutes; **Sync now** asks straight away.
- **Homewick → Google: only once you switch on "Also send Homewick changes to
  Google"** (Settings → Calendars). It is off to begin with, and was switched
  off for everyone already connected when this setting arrived. While it is
  off, events from Google are read-only in Homewick and nothing is written to
  Google. With it on: events **made in Homewick after connecting** that
  include you go to your "New Homewick events go here" calendar, immediately.
- **Before it goes on, you see what would leave.** Switching it on shows the
  rule in words and a list of the upcoming Homewick events that match it right
  now (title and date, and how many in all), and only takes effect when you
  press **Turn on**. The rule: events that include you go to your "New Homewick
  events go here" calendar, **even when they also include other family
  members**, so their plans (a child's appointment you are going to, say) can
  end up in your Google account; with "Whole-family events too", events with
  nobody picked go as well. The list is worked out with the sync's own rule, so
  it cannot say one thing while the sync does another. An event already in
  Homewick is not sent the moment you switch on: it goes the next time it is
  added or changed in Homewick, as every new matching event does. The same
  check appears when, with sending on, you choose a calendar for new Homewick
  events or add whole-family events to it. The server refuses either change
  without that confirmation (`confirmSendToGoogle` on `PUT /api/gcal/options`,
  `confirmSend` on `PUT /api/gcal/links`; the list is `GET
  /api/gcal/send-preview`), and the activity history records who switched it
  on, when, which calendar takes new events and how many events matched.
  If two parents are both connected and an event includes both (or is for the
  whole family and both have switched that on), it is added to both Google
  calendars and still appears only once in Homewick.
- **Changes and deletions** travel both ways (Homewick → Google only with the
  switch on), for events that came from Google and for events Homewick sent
  there.
- **Not sent to Google:** events that were already in Homewick before you
  connected, or imported from a `.ics` file, until one of them is changed in
  Homewick (then it goes, if it matches the rule above);
  events from subscribed calendar links; birthdays; and events that do not
  include a connected adult. An event that came from one person's Google
  calendar is never copied into another person's.
- **Kept separate:** reminders, categories, who an event is for and attached
  photo albums belong to Homewick and are not sent. Google's own reminders,
  guests, colours and video-call links stay in Google and are left alone when
  Homewick changes an event. Events that arrive from Google have no Homewick
  reminders until you add some.
- **If you already subscribed to the same Google calendar by link** (under
  "Subscribe to a calendar link"), remove that subscription, otherwise its
  events will show twice.

If Google cannot be reached, changes made in Homewick wait and are sent when it
can — the card shows how many are waiting. If Homewick Plus ends, changes wait
too, and are sent when it is back. A calendar with more than 10,000 events in
the months you import is too large to read, and Homewick says so.

### If the same event is changed in both places

Usually one side changes and the other follows. If an event is changed in
Homewick **and** in Google before they have caught up with each other, **the
most recent change wins**, as a whole: Homewick compares the time Google says
the event was last changed with the time it was last changed in Homewick, keeps
the newer version and overwrites the older one. The two are not merged field
by field. The same rule covers deletion: an event deleted in Homewick but
changed more recently in Google comes back; an event deleted in Google is
removed from Homewick even if Homewick had a change waiting.

### Repeating events

- Daily, weekly, monthly and yearly repeats — with an end date, a number of
  times, chosen weekdays and skipped dates — carry across in both directions.
- Changing or deleting **one date** of a series in Google shows up in Homewick
  as that one date changed or removed. Changing "just this one" in Homewick
  reaches Google as the series skipping that date plus a separate one-off
  event on the same calendar.
- A repeat Homewick cannot represent (for example "every six hours", or a
  series with several rules or hand-picked extra dates) is shown as a single
  event on its first date. Homewick never writes its simplified version back,
  so the series is untouched in Google.

### What is sent to Google, and what is read

Homewick's server talks to Google directly; nothing goes through any other
company.

- **Sent:** for each Homewick event that syncs — its title, notes, location,
  start and end, and how it repeats — to the Google calendar you chose, plus
  a private marker so Homewick can recognise its own events. Homewick asks Google
  not to email anyone about these changes.
- **Read:** the list of calendars on the account; the events on the
  calendars you ticked (title, notes, location, times, repeats); and the
  account's email address, to show which account is connected.
- **Stored on your server only:** the keys Google issues so Homewick can keep
  syncing without asking you again. They are kept in Homewick's database, are
  never sent to anyone's phone or browser, and are never written to logs.

### Samsung Calendar

Samsung Calendar does not have its own online calendar; it shows the calendars
of the accounts on the phone, including your Google account. So once Homewick
and Google Calendar are in step, Samsung Calendar follows along and there is
nothing Samsung-specific to set up. If Homewick's events are missing there:
check the Google account is added to the phone (**Settings → Accounts and
backup → Manage accounts**), then in Samsung Calendar open the menu →
**Manage calendars** and make sure the Google account and the calendar are
switched on. Samsung Calendar refreshes from Google on the phone's own
schedule; the sync button in its menu hurries it along.

### Disconnecting

**Settings → Calendars → Disconnect** stops the syncing, asks Google to cancel
Homewick's access and deletes the stored keys. Nothing is deleted from Google
Calendar. By default the events stay in Homewick as ordinary events; tick the
box to remove the ones that came from Google instead. You can also remove
Homewick's access from the Google side at
[myaccount.google.com/connections](https://myaccount.google.com/connections).
Connecting the same account again later picks the same events back up rather
than duplicating them, when it is clear they are the same. An event changed
while disconnected may appear twice.

Unticking a single calendar removes the events that came from it from Homewick
(events you made in Homewick stay) and leaves Google as it is.

### If something goes wrong

- **"Error 400: redirect_uri_mismatch"** on Google's page — the address in
  step 5 does not match the one Homewick is using. Copy it again from
  **Settings → Integrations** and compare character by character; check
  `PUBLIC_URL`.
- **"Access blocked"** / **"Error 403: access_denied"** — the app is still in
  Testing and this Google account is not on the test-user list. Publish the
  app, or add the address (step 4).
- **"Google Calendar needs connecting again"** every week — the app is still
  in Testing; publish it (step 4). The same message appears if access was
  removed in the Google account, or the client secret was changed.
- **Homewick says Google turned down its details** — the client ID or secret
  was mistyped, or the client was deleted in the Google console.
- **A calendar shows an error line** — Homewick will try again by itself every
  five minutes; **Sync now** tries straight away.
- **A calendar has more repeating events than Homewick can work through** — it
  says so, changes nothing and tries again the next day; **Sync now** tries
  straight away.

## Home Assistant

Homewick can be a friendly front door to your Home Assistant: rooms, lights,
heating, who is home, energy use, and a few chosen scenes, without anyone
needing to learn Home Assistant itself.

### What you need

- Home Assistant running somewhere Homewick's server can reach (usually the same
  home network), for example `http://homeassistant.local:8123`.
- A **long-lived access token**: in Home Assistant open your profile, then
  **Security → Long-lived access tokens → Create token**. Give it a name like
  "Homewick". It is shown once; copy it.

Create the token on a Home Assistant user that can see only what Homewick should
control, if you want a tighter limit than Homewick's own choices.

### Setting it up

1. In Homewick, an admin opens **Smart home → Connect to Home Assistant**, enters
   the address and the token and presses **Test**. Homewick says what it found.
   Use `http://` only for an address on your home network; from outside, use
   `https://` (for example your Nabu Casa address).
2. Choose which rooms, lights, heating, sensors and scenes the family sees.
   Nothing is shown until it is chosen.
3. Optionally choose which family member each Home Assistant person is (for
   "who is home") and choose the energy sensors and alerts. Homewick never
   matches people by name on its own, and a match shows nothing until that
   person switches on **Show whether I'm home** on the Smart home page — the
   same promise as Location: only they can switch it on.

**Who is who.** Every change of match is noted in the activity log, and the
other grown-ups, and anyone it affects, are told. An admin can put a grown-up's
match right until that person has chosen whether to show they are home. After
that, only they can undo it, with **This isn't me**. The same goes for a child
who used to be a grown-up. If a person was matched to someone else before and is
now matched to an admin, that admin cannot switch on **Show whether I'm home** for it until the
earlier person, or another grown-up who has been in the family for a week or
more, says it is not theirs (**It isn't mine** or **It isn't theirs** on the
Smart home page). Setting Smart home up afresh keeps who each person is, and
everyone chooses again whether to show they are home.

### What children can do

Children and wall displays can only control what a grown-up has ticked for
them in **Smart home → Who can use what**, one list per child and one per
display. **Every list starts empty**, so nothing can be controlled until a
grown-up chooses. The same page sets what children may have at all (lights,
lamps on smart plugs an admin has marked as lamps, and scenes that only change
lights, to begin with; or those and the heating; or nothing), what wall
displays may do (only show things, to begin with; or lights and light-only
scenes), and a safe temperature range for each heating zone. Smart plugs,
routines, locks and scenes that do more than lights are always for adults.
A grown-up can still boost past a safe heating range; where a highest
temperature is set, children cannot start a boost.
Children and wall displays never see locks, alarms or who is home.

### What is sent, and to whom

Homewick's server talks only to the Home Assistant address you entered, using
your token, over its normal API (a live connection for instant updates, with
regular checks as a fallback). Open screens are told at once when a light,
door, lock, person or appliance changes. Readings such as watts and
temperatures are passed on at most once a minute, unless something else changes
sooner. Nothing about your home goes anywhere else. If the address is changed,
the token is not sent to the new address until an admin enters it again. The
last 48 hours of energy readings are kept in Homewick for the graphs.

On a self-hosted server that address is usually on your home network, where
`http://` is fine. A name that leads to a home address counts as one, even if it
leads to a public address too. A new address that is only out on the internet
has to start with `https://`, so that your access token is protected (if you
type it without either, Homewick uses `https://`). An internet `http://` address
you connected before keeps working, and **Smart home → Set-up** tells admins how
to change it. If your Home Assistant at home stops using `https://`, type its
address and paste the access token again. On **Homewick Cloud** the server is
not on your network, so Home
Assistant has to be reachable from the internet at a public `https://` address
(a private, `.local` or `http://` address is refused), and Homewick checks the
address it connects to every time. If a saved Cloud address starts with `http`,
Smart home stops connecting: an admin makes a new access token in Home
Assistant, deletes the old one and connects again with the `https` address.
Cloud checks Home Assistant by regular polling rather than a live connection.

### If it stops working

Homewick shows "Not connected" and keeps the last known state, marked as such.
Common causes: Home Assistant restarting (Homewick reconnects on its own), a
changed address, or a deleted token (create a new one and enter it again).

## Looking up a car (DVLA)

With a key from the DVLA, Homewick fills in a car's make, colour, fuel, year, tax
due date and MOT expiry from its registration, and can refresh the tax and MOT
dates later. Without a key, everything is typed in by hand and works the same.

- **Getting a key:** apply for the *Vehicle Enquiry Service API* on the DVLA's
  developer portal (free; approval can take a few days).
- **Adding it:** **Vehicles → DVLA look-up → Set up** (admins).
- **What is sent:** only the registration number, to the DVLA, with your key.

## Half-hourly charging prices (Octopus Agile)

If your electricity tariff is Octopus Agile, Homewick fetches the published
half-hourly prices for your region (no account details, no key) and suggests the
cheapest hours to charge the car. Prices are fetched at most a few times a day;
if Octopus cannot be reached, Homewick uses the last prices it had and says so.
Nothing about your household is sent.

## Importing a recipe from a web page

Paste a recipe's web address in **Meals** and Homewick's server fetches that one
page and reads the recipe from it (most recipe sites publish it in a standard
format). Only public websites are fetched — never addresses on your own
network — and nothing about your family is sent. Some sites block automatic
fetching; then type the recipe in or paste it as text.
**Not yet tried against real recipe websites.**

## Looking for new versions

Homewick can tell admins when a new version, or a security fix, is out. **It is off until an admin says yes.** Admins
are asked once, on Today. The first answer counts for the household, and nobody is asked again. Change it any time with
**Settings → About Homewick → Tell admins about new versions**.

While it is on:

- **What is read:** one small public file, `https://homewick.app/version.json`. At most once a day, at a time that
  moves by up to four hours each day. After a failed try, Homewick waits for the next day.
- **What is sent:** an ordinary request for that file, which says it comes from Homewick and is the same from every
  home. Nothing about your household, no ID, no cookie, and not the version you run. Your server compares the versions itself. The website sees your internet address and the
  time of the request, as any website does.
- **What comes back** is treated as plain text. Homewick only accepts a released version number, never offers a
  pre-release, and does not follow a redirect. The links and the command on the card are Homewick's own.
- **Who sees it:** family admins only, on Today and in Settings. Never children, other grown-ups or wall displays.
- **It never updates anything.** You run the command when it suits you.

The card says whether the update is a security fix. If the website does not say, the card says to look at what's new.
The website can be a little behind a release, so finding nothing newer does not prove there is nothing newer.

On Homewick Cloud, updates are done for you, so this does not exist there. The demo never looks either.

## Passport and travel checks

Trips can check passport expiry against the destination's entry rule. The rules
are built into Homewick (nothing is fetched); they are a reminder, not advice.
For places Homewick does not know, it says so and links to the gov.uk foreign
travel advice page rather than guessing. **The built-in rules have not been
checked against gov.uk for this release** — check the official advice before
booking.

## Location and privacy

Location is the most personal thing Homewick can hold, so it follows stricter
rules than everything else.

### What it is for

- **"Time to leave" nudges** — a notification when it is time to set off for
  an event, based on roughly how far away you are.
- **Place reminders** — "when I get to the supermarket, open the shopping
  list"; "when I get to school, hand in the trip form".
- **Seeing where the family is** — if, and only if, each person chooses to
  show it.

### The rules

- **Off until you switch it on.** Nobody's location is collected until that
  person turns on **Share my location** under **Settings → Location** on their
  own device. Nobody else — not even an admin — can switch it on for another
  grown-up.
- **Children: the parents and guardians decide.** A child's sharing is off and
  a child cannot switch it on. An admin switches it on for them under
  **Settings → Location → Children**. The child is told, sees the sharing sign,
  and can switch it off again whenever they like.
- **A change between grown-up and child** switches sharing off and deletes the
  stored position. A child who [used to be a grown-up](ADMIN.md#changing-someones-role)
  is the only one who can switch theirs on again.
- **Each person decides who sees it.** **Who can see where I am** offers
  everyone, the grown-ups, chosen people, or only you. It starts as the
  grown-ups only. With only you, Homewick still uses your location for your
  own nudges and reminders, but nobody else sees it.
- **Only the latest position is kept.** Each new position replaces the last.
  There is no history, no trail and no map of where anyone has been.
- **Switching off deletes it.** Turn sharing off and your stored position is
  removed immediately. The server also refuses any position sent by a device
  whose owner is not sharing.
- **It goes stale.** A position more than twelve hours old is no longer shown
  to the family.
- **Vague positions are thrown away.** If the phone can only say where it is
  to within about a mile (1,500 metres), Homewick ignores that reading rather
  than guess.
- **Children see place names, not maps.** Grown-ups can see where on the map
  a sharing family member is. Children see only a label such as "At School"
  or "Near home". Everyone can always see their own.
- **Wall displays see nothing.** A paired display has no access to locations
  or saved places.

### What actually leaves the phone

A phone sends its position to **your Homewick server only**, and only **while
Homewick is open** on that phone. The web app cannot track a phone in the
background, so a position reflects the last time that person had Homewick open.

Journey times are worked out by Homewick itself from the straight-line distance
and a typical speed for walking, cycling, public transport or driving. **No
mapping or routing company is involved**, so nobody outside your home learns
where anyone is or where they are going. The estimates are rougher than a
sat-nav's as a result; treat them as a sensible nudge rather than a timetable.

Two related lookups do go out, neither of which contains a person's position:

- when you search for an address to save as a place, the text you type goes to
  the place lookup described under [Weather](#weather);
- when an event has a location written on it, that text is looked up so
  Homewick knows how far away it is. The answer is kept; a look-up that failed
  is tried again, and one that only found the town is checked again after a day.

And, as described [above](#what-is-sent-to-an-ai-provider), if your household uses
Ember with an Anthropic key and someone asks Ember where a sharing family
member is, the place label is part of that conversation.

### Saved places

Grown-ups manage **Saved places** under **Settings → Location**: home, school,
work, the supermarket, grandparents. Each has a circle drawn around it, with
a radius you choose between 50 metres and 2 kilometres; crossing that circle
is what "arriving" and "leaving" mean. A repeating place reminder fires at
most once every six hours, so popping in and out stays quiet.

### On the phone

The phone asks for permission the first time sharing is switched on. Choose
**Allow** (on Android, "While using the app" is all Homewick needs). Location
needs an `https://` address — see
[INSTALL.md](INSTALL.md#https-needed-for-phones). If the phone's permission
was refused, **Settings → Location** says so and explains how to allow it in
the phone's own settings.

## Running with no outside connections at all

Homewick is perfectly usable on a network with no internet access.
It then cannot look for new versions of itself, if you had switched that on.
An admin can also switch off any outside data provider individually under
**Settings → Integrations → Data providers**. The calendar,
lists, chores, photos, bins, renewals, the wall display and Ember's rule-based
briefings all work. You will be without the weather forecast, new bank
holidays, subscribed calendars, Google Calendar sync, event listings, deals, supplier prices in the
energy check, updates to bin days from your council (the dates Homewick already has stay),
Ember chat and push notifications to phones, since each of those
depends on a service outside your home. Reminders still collect under the bell
in the app.

Push notifications to phones go through your browser maker's own push service
(Google, Mozilla, Apple or Microsoft). Homewick only accepts a phone or browser
whose push address is on one of those services, and only sends to a service
whose name resolves to a public address.
