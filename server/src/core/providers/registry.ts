import type { ProviderAttribution, ProviderCategory, ProviderId, ProviderLicenceStatus } from '@homewick/shared';

/**
 * The provider registry: every third-party data service Homewick reads from, with what its licence allows.
 * ====================================================================================================
 *
 * One entry per provider. `service.ts` turns an entry, the deployment (Homewick Cloud or self-hosted,
 * commercial or not), the operator's approvals and the admin's switch into "may this run now?". Nothing
 * outbound for a provider happens unless that answer is yes: the Discover runner, the weather service and the
 * geocoder all ask first. Publicly reachable data is not assumed to be licensed: a provider with no recorded
 * permission stays off.
 *
 * Changing an entry is a licensing decision. Record the source of every permission in `documentation`, with the
 * date it was read in `reviewedOn`, and describe anything still open in docs/reports/provider-licensing.md.
 */
export interface ProviderDefinition {
  id: ProviderId;
  label: string;
  category: ProviderCategory;
  homepage: string;
  /** Hosts this provider's requests go to (used by the no-outbound tests and the demo guard). */
  hosts: string[];
  /** Discover source adapter ids that belong to this provider (`modules/discover/sources`). */
  sourceIds?: string[];
  licence: {
    status: ProviderLicenceStatus;
    summary: string;
    documentation: string[];
    reviewedOn: string;
  };
  /**
   * What the licence allows, as Homewick uses it. `commercial` is what the terms allow once any required
   * agreement is in place; `cloud`/`selfHosted` say where Homewick may run it at all.
   */
  permissions: {
    commercial: boolean;
    cloud: boolean;
    selfHosted: boolean;
    cache: boolean;
    cacheMaxMinutes: number | null;
    redistribution: boolean;
    aiSummaries: boolean;
    spokenBriefings: boolean;
  };
  attribution: ProviderAttribution | null;
  rateLimit: { summary: string; minIntervalMinutes?: number; requestsPerSecond?: number; dailyCalls?: number };
  requestIdentification: string;
  /** On by default where it is allowed. Providers that need a deliberate choice start off. */
  enabledByDefault: boolean;
  /**
   * agreement-required providers only: may a self-hosted household that is not running Homewick commercially
   * use it with its own account (its own key), without the operator's approval?
   */
  personalUseWithoutAgreement?: boolean;
  /** Something the operator must configure before it can run (an API key, feed addresses). */
  needs?: ProviderNeed;
  /**
   * non-commercial providers only: the operator can buy a commercial licence (recorded as an approval) that
   * lets it run commercially too, provided `needsWhenCommercial` is configured.
   */
  commercialWithAgreement?: boolean;
  needsWhenCommercial?: ProviderNeed;
  /**
   * Homewick Cloud fetches this provider once for every household, under Homewick's own keys, feeds and
   * agreements. On a Cloud household it never runs locally and has nothing to set up; self-hosted is unchanged.
   */
  cloudProvided?: boolean;
  /**
   * Why it never runs on Homewick Cloud (`permissions.cloud: false` for a reason other than its licence): shown
   * to the admin in place of "Not licensed for this server".
   */
  notOnCloud?: string;
  notes?: string;
}

export type ProviderNeed = 'open-meteo-key' | 'awin-key' | 'skiddle-feeds' | 'ticketmaster-key';

const MINUTE = 1;
const HOUR = 60 * MINUTE;

export const PROVIDERS: ProviderDefinition[] = [
  /* ───────────────────────────────────── Places ───────────────────────────────────── */
  {
    id: 'osm-overpass',
    label: 'OpenStreetMap places (Overpass API)',
    category: 'places',
    homepage: 'https://wiki.openstreetmap.org/wiki/Overpass_API',
    hosts: ['overpass-api.de'],
    sourceIds: ['osm-places'],
    licence: {
      status: 'approved',
      summary:
        'Permanent places (parks, beaches, woods, museums, viewpoints, cafés, restaurants, pubs) from OpenStreetMap, under the Open Database Licence 1.0: commercial use, caching and sharing allowed with attribution, and any database made from it stays under ODbL. ' +
        'The public Overpass instance asks for light use (well under 10,000 requests and 1 GB a day) and an identifying User-Agent. Plans and AI answers may use the data; "© OpenStreetMap contributors" is shown wherever it appears. ' +
        'Live coverage not yet verified from a Homewick server: the adapter is marked unverified.',
      documentation: ['https://www.openstreetmap.org/copyright', 'https://opendatacommons.org/licenses/odbl/1-0/', 'https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances', 'https://dev.overpass-api.de/overpass-doc/en/preface/commons.html'],
      reviewedOn: '2026-12-14',
    },
    // Never on Homewick Cloud, whatever the admin's switch or a stored "on" says (fail closed): every query sends the
    // home's coordinates (4 decimal places, about 11 m) to a public server, and nearby places only need a broad area.
    // A Cloud household's places come from the regional catalogue, which is asked about a coarse area only.
    permissions: { commercial: true, cloud: false, selfHosted: true, cache: true, cacheMaxMinutes: 7 * 24 * HOUR, redistribution: true, aiSummaries: true, spokenBriefings: true },
    notOnCloud: 'Not available on Homewick Cloud: it would send your home’s exact location to a public server. Places come from the Homewick Cloud regional catalogue instead, which is only asked about a broad area.',
    attribution: { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' },
    rateLimit: { summary: 'At most one area query a day per household, under the public instance\'s fair-use limits.', minIntervalMinutes: 24 * HOUR },
    requestIdentification: 'The Homewick User-Agent.',
    // A new outbound host: an admin switches it on deliberately.
    enabledByDefault: false,
  },
  {
    id: 'osm-nominatim',
    label: 'OpenStreetMap place search (Nominatim)',
    category: 'geocoding',
    homepage: 'https://nominatim.org/',
    hosts: ['nominatim.openstreetmap.org'],
    licence: {
      status: 'approved',
      summary:
        'Place and address search for events ("Center Parcs Longleat"), from OpenStreetMap data under the Open Database Licence 1.0 with "© OpenStreetMap contributors". ' +
        'The public Nominatim usage policy allows light use: at most one request a second for the whole application, a valid identifying User-Agent, no search-as-you-type and no bulk geocoding, and results should be cached. ' +
        'Homewick searches only when someone presses search, queues requests one a second server-wide, and caches answers for 24 hours. ' +
        'What leaves the server is the words typed into the search, the household\'s two-letter country (to prefer nearby places) and, when someone drops a pin to find its address, that pin\'s coordinates. Never the home\'s own coordinates, and never who is searching.',
      documentation: ['https://operations.osmfoundation.org/policies/nominatim/', 'https://www.openstreetmap.org/copyright', 'https://opendatacommons.org/licenses/odbl/1-0/'],
      reviewedOn: '2026-12-19',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: true, aiSummaries: true, spokenBriefings: true },
    attribution: { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', licence: 'ODbL 1.0' },
    rateLimit: { summary: 'At most one request a second for the whole server, a short queue, 20 uncached searches a minute per person, answers cached for 24 hours. No search-as-you-type.', requestsPerSecond: 1 },
    requestIdentification: 'The Homewick User-Agent.',
    enabledByDefault: true,
  },
  /* ───────────────────────────────────── Maps ───────────────────────────────────── */
  {
    id: 'osm-tiles',
    label: 'OpenStreetMap map tiles',
    category: 'maps',
    homepage: 'https://operations.osmfoundation.org/policies/tiles/',
    hosts: ['tile.openstreetmap.org'],
    licence: {
      status: 'approved',
      summary:
        'Map pictures for choosing a place on a map, from OpenStreetMap\'s own tile servers. The map data is under the Open Database Licence: show "© OpenStreetMap contributors" and link to the copyright page, which the map does. ' +
        'The tile usage policy (read 2026-12-20) lets apps use the servers on conditions Homewick meets: the credit is visible on the map, requests carry a distinct User-Agent with a contact, tiles come from exactly https://tile.openstreetmap.org and are kept for at least 7 days (caching headers honoured), only tiles someone is looking at are fetched (no prefetch, bulk or offline download), and no no-cache headers are sent. ' +
        'The servers are donated and best-effort: heavy or inappropriate use can be blocked without notice, and the policy warns commercial services that access may be withdrawn. Homewick fetches through this server, caches, and limits itself to two fetches at a time. An operator can move to their own or a paid tile service at any time with HOMEWICK_MAP_TILE_URL.',
      documentation: ['https://operations.osmfoundation.org/policies/tiles/', 'https://www.openstreetmap.org/copyright', 'docs/reports/provider-licensing.md'],
      reviewedOn: '2026-12-20',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 30 * 24 * HOUR, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright', licence: 'ODbL 1.0' },
    rateLimit: { summary: 'Tiles are fetched only for what is on screen, at most two at a time, and kept for at least 7 days. Nothing is prefetched or downloaded in bulk.' },
    requestIdentification: 'The Homewick User-Agent, which names the app and gives a contact.',
    enabledByDefault: true,
  },
  /* ───────────────────────────────────── Weather ───────────────────────────────────── */
  {
    id: 'met-norway',
    label: 'MET Norway Locationforecast',
    category: 'weather',
    homepage: 'https://api.met.no/weatherapi/locationforecast/2.0/documentation',
    hosts: ['api.met.no'],
    licence: {
      status: 'approved',
      summary:
        'Free for any use, commercial included, under the Norwegian Licence for Open Government Data (NLOD) 2.0 and CC BY 4.0, with attribution. The terms of service ask for an identifying User-Agent, caching that honours Expires, If-Modified-Since on repeat requests, and coordinates of at most four decimals.',
      documentation: [
        'https://api.met.no/doc/TermsOfService',
        'https://api.met.no/doc/License',
        'https://api.met.no/weatherapi/locationforecast/2.0/documentation',
      ],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 14 * 24 * HOUR, redistribution: true, aiSummaries: true, spokenBriefings: true },
    attribution: { text: 'Weather data from MET Norway', url: 'https://www.met.no/en', licence: 'CC BY 4.0' },
    rateLimit: { summary: 'At most 20 requests a second per application; never before the Expires time of the last answer. Homewick asks at most every 30 minutes per location.', minIntervalMinutes: 30, requestsPerSecond: 20 },
    requestIdentification: 'User-Agent naming Homewick, its version and a contact address (HOMEWICK_PROVIDER_CONTACT).',
    enabledByDefault: true,
  },
  {
    id: 'open-meteo-forecast',
    label: 'Open-Meteo forecast (commercial API)',
    category: 'weather',
    homepage: 'https://open-meteo.com/en/pricing',
    hosts: ['customer-api.open-meteo.com'],
    licence: {
      status: 'agreement-required',
      summary:
        'The free API is for non-commercial use only, so Homewick no longer uses it. Optional replacement for MET Norway through the paid commercial API (customer-api.open-meteo.com) with a subscription key. Data CC BY 4.0, attribution required.',
      documentation: ['https://open-meteo.com/en/terms', 'https://open-meteo.com/en/licence', 'https://open-meteo.com/en/pricing'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 14 * 24 * HOUR, redistribution: true, aiSummaries: true, spokenBriefings: true },
    attribution: { text: 'Weather data by Open-Meteo.com', url: 'https://open-meteo.com/', licence: 'CC BY 4.0' },
    rateLimit: { summary: 'Per the subscription; Homewick asks at most every 30 minutes per location.', minIntervalMinutes: 30 },
    requestIdentification: 'Subscription API key (HOMEWICK_OPEN_METEO_API_KEY, server only) and the Homewick User-Agent.',
    enabledByDefault: true,
    needs: 'open-meteo-key',
  },

  /* ───────────────────────────────── Places and postcodes ───────────────────────────── */
  {
    id: 'open-meteo-geocoding',
    label: 'Open-Meteo place search',
    category: 'geocoding',
    homepage: 'https://open-meteo.com/en/docs/geocoding-api',
    hosts: ['geocoding-api.open-meteo.com', 'customer-geocoding-api.open-meteo.com'],
    licence: {
      status: 'non-commercial',
      summary:
        'Place-name search. The free endpoint is for non-commercial use only: it runs on self-hosted servers that are not used commercially. With the operator\'s Open-Meteo commercial subscription (HOMEWICK_OPEN_METEO_API_KEY plus an approval) it uses the commercial endpoint instead and may run anywhere. Place data from GeoNames, CC BY 4.0.',
      documentation: ['https://open-meteo.com/en/terms', 'https://open-meteo.com/en/licence', 'https://www.geonames.org/about.html'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: false, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: false, aiSummaries: true, spokenBriefings: true },
    attribution: { text: 'Place search by Open-Meteo.com, data from GeoNames', url: 'https://open-meteo.com/', licence: 'CC BY 4.0' },
    rateLimit: { summary: 'Under 10,000 requests a day on the free API. Homewick caches answers for 24 hours and allows 30 uncached searches a minute per client.' },
    requestIdentification: 'The Homewick User-Agent; the commercial endpoint also sends the subscription key.',
    enabledByDefault: true,
    commercialWithAgreement: true,
    needsWhenCommercial: 'open-meteo-key',
    notes: 'On Homewick Cloud, place-name search needs the Open-Meteo commercial subscription. Without it, search by postcode.',
  },
  {
    id: 'postcodes-io',
    label: 'Postcodes.io (Great Britain)',
    category: 'postcodes',
    homepage: 'https://postcodes.io/',
    hosts: ['api.postcodes.io'],
    licence: {
      status: 'approved',
      summary:
        'Free, open-source service. Great Britain postcode data comes from the ONS Postcode Directory and OS Open data under the Open Government Licence v3.0, commercial use included, with attribution. Northern Ireland (BT) postcodes are licensed differently and are handled by a separate entry. Also used to place the venues of Homewick Cloud catalogue listings: only venue postcodes are sent, and each postcode and its position is kept.',
      documentation: ['https://postcodes.io/about', 'https://www.ons.gov.uk/methodology/geography/licences', 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: null, redistribution: true, aiSummaries: true, spokenBriefings: true },
    attribution: {
      text: 'Contains OS data © Crown copyright and database right; contains Royal Mail data © Royal Mail copyright and database right; source: Office for National Statistics, Open Government Licence v3.0',
      url: 'https://www.ons.gov.uk/methodology/geography/licences',
      licence: 'OGL v3.0',
    },
    rateLimit: { summary: 'No published hard limit; Homewick caches searches for 24 hours and allows 30 uncached searches a minute per client; venue postcodes go up to 100 in one request and are asked once.' },
    requestIdentification: 'The Homewick User-Agent.',
    enabledByDefault: true,
  },
  {
    id: 'postcodes-io-places',
    label: 'Postcodes.io place names (Great Britain)',
    category: 'geocoding',
    homepage: 'https://postcodes.io/docs/place/query',
    hosts: ['api.postcodes.io'],
    licence: {
      status: 'approved',
      summary:
        'Town and village search for the weather location, from postcodes.io\'s place-name endpoint (/places), which serves Ordnance Survey Open Names. Open Names is OS OpenData, which Ordnance Survey licenses under the Open Government Licence (commercial and non-commercial use allowed) and asks to be credited as \"Contains OS data © Crown copyright and database right [year]\" (OS copyright acknowledgements page, read 2026-12-21). ' +
        'Great Britain only: Open Names has no Northern Ireland places, so a Northern Ireland town simply finds nothing. ' +
        'Same host as the postcode lookup, so it adds no new outside destination. What leaves the server is the words typed into the search, only when someone presses Search; never the home\'s own position or who is searching.',
      documentation: ['https://postcodes.io/docs/place/query', 'https://www.ordnancesurvey.co.uk/products/os-open-names', 'https://www.ordnancesurvey.co.uk/business-government/licensing-agreements/copyright-acknowledgements', 'docs/reports/town-search-options.md'],
      reviewedOn: '2026-12-21',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: true, aiSummaries: true, spokenBriefings: true },
    attribution: {
      text: 'Place names: contains OS data © Crown copyright and database right 2026',
      url: 'https://www.ordnancesurvey.co.uk/products/os-open-names',
    },
    rateLimit: { summary: 'No published hard limit; Homewick searches only when someone presses Search, caches answers for 24 hours and allows 30 uncached searches a minute per client.' },
    requestIdentification: 'The Homewick User-Agent.',
    enabledByDefault: true,
    notes: 'Where Open-Meteo place search is not allowed (Homewick Cloud without an Open-Meteo subscription) this is the town search. On a self-hosted server it is the fallback when Open-Meteo finds nothing for a household in Great Britain.',
  },
  {
    id: 'postcodes-io-ni',
    label: 'Postcodes.io (Northern Ireland, BT)',
    category: 'postcodes',
    homepage: 'https://postcodes.io/about',
    hosts: ['api.postcodes.io'],
    licence: {
      status: 'agreement-required',
      summary:
        'Northern Ireland postcode data in the ONS Postcode Directory is not under the Open Government Licence: its use is subject to Land & Property Services (LPS) terms, and commercial use needs a licence. BT postcodes are not looked up until that licence is recorded.',
      documentation: ['https://www.ons.gov.uk/methodology/geography/licences', 'https://www.finance-ni.gov.uk/land-property-services-lps'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: false, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: { text: 'Contains LPS Intellectual Property © Crown copyright and database right', url: 'https://www.finance-ni.gov.uk/land-property-services-lps' },
    rateLimit: { summary: 'As Postcodes.io (Great Britain).' },
    requestIdentification: 'The Homewick User-Agent.',
    enabledByDefault: false,
    personalUseWithoutAgreement: false,
    notes: 'Northern Ireland households can search for their town where Open-Meteo place search is allowed (self-hosted, non-commercial); the Great Britain place list has no Northern Ireland places. Otherwise enter the position by hand.',
  },

  /* ────────────────────────────────────── Holidays ──────────────────────────────────── */
  {
    id: 'gov-uk-bank-holidays',
    label: 'GOV.UK bank holidays',
    category: 'holidays',
    homepage: 'https://www.gov.uk/bank-holidays',
    hosts: ['www.gov.uk'],
    licence: {
      status: 'approved',
      summary: 'Crown copyright, Open Government Licence v3.0: any use, commercial included, with attribution.',
      documentation: ['https://www.gov.uk/help/terms-conditions', 'https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 7 * 24 * HOUR, redistribution: true, aiSummaries: true, spokenBriefings: true },
    attribution: { text: 'Bank holidays from GOV.UK, Open Government Licence v3.0', url: 'https://www.gov.uk/bank-holidays', licence: 'OGL v3.0' },
    rateLimit: { summary: 'Read once a day.' },
    requestIdentification: 'The Homewick User-Agent.',
    enabledByDefault: true,
  },

  /* ─────────────────────────────────────── Events ───────────────────────────────────── */
  {
    id: 'skiddle-api',
    label: 'Skiddle Events API',
    category: 'events',
    homepage: 'https://www.skiddle.com/api/',
    hosts: ['www.skiddle.com'],
    sourceIds: ['skiddle'],
    licence: {
      status: 'withdrawn',
      summary: 'Withdrawn on 2026-12-12: replaced by approved Skiddle affiliate XML feeds. Events read through the API earlier are no longer shown.',
      documentation: ['https://github.com/Skiddle/web-api/wiki'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: false, cloud: false, selfHosted: false, cache: false, cacheMaxMinutes: null, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: null,
    rateLimit: { summary: 'Not used.' },
    requestIdentification: 'Not used.',
    enabledByDefault: false,
  },
  {
    id: 'skiddle-affiliate',
    label: 'Skiddle affiliate event feeds',
    category: 'events',
    homepage: 'https://www.skiddle.com/affiliates/',
    hosts: ['www.skiddle.com', 'skiddle.com', 'feeds.skiddle.com'],
    sourceIds: ['skiddle-feed'],
    licence: {
      status: 'agreement-required',
      summary:
        'Event listings from XML feeds issued to Homewick under a Skiddle affiliate agreement. Runs only with feed addresses from that agreement and the operator\'s approval reference. Listings link back to Skiddle with the affiliate tracking kept intact. Not sent to AI models or read aloud until the agreement is confirmed to allow it.',
      documentation: ['https://www.skiddle.com/affiliates/', 'docs/reports/provider-licensing.md'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: { text: 'Event listings from Skiddle', url: 'https://www.skiddle.com/' },
    rateLimit: { summary: 'Each feed is read at most every 6 hours.', minIntervalMinutes: 6 * HOUR },
    requestIdentification: 'The Homewick User-Agent; the affiliate identifier is part of the feed address issued by Skiddle.',
    enabledByDefault: true,
    personalUseWithoutAgreement: false,
    needs: 'skiddle-feeds',
    cloudProvided: true,
  },
  {
    id: 'ticketmaster',
    label: 'Ticketmaster Discovery API',
    category: 'events',
    homepage: 'https://developer.ticketmaster.com/',
    hosts: ['app.ticketmaster.com'],
    sourceIds: ['ticketmaster'],
    licence: {
      status: 'agreement-required',
      summary:
        'Commercial use is pending Ticketmaster\'s approval, so it never runs on Homewick Cloud or a commercially run server. A self-hosted household may switch it on with its own free Consumer Key for its own, non-commercial use.',
      documentation: ['https://developer.ticketmaster.com/support/terms-of-use/', 'https://developer.ticketmaster.com/products-and-docs/apis/discovery-api/v2/'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 6 * HOUR, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: { text: 'Event listings from Ticketmaster', url: 'https://www.ticketmaster.co.uk/' },
    rateLimit: { summary: '5000 calls a day, 5 a second (Discovery API). Homewick stops at 90% of the daily quota.', dailyCalls: 5000, requestsPerSecond: 5 },
    requestIdentification: 'The household\'s own Consumer Key (server only) and the Homewick User-Agent.',
    enabledByDefault: true,
    personalUseWithoutAgreement: true,
    needs: 'ticketmaster-key',
    cloudProvided: true,
  },
  {
    id: 'ics-feeds',
    label: 'Community calendar feeds (ICS)',
    category: 'events',
    homepage: 'https://datatracker.ietf.org/doc/html/rfc5545',
    hosts: [],
    sourceIds: ['icsfeeds'],
    licence: {
      status: 'household-supplied',
      summary: 'Calendar feed addresses an admin adds for their own household (a school, a club, the council). Homewick reads only those addresses; the household answers for its use of them.',
      documentation: ['docs/INTEGRATIONS.md'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: false, aiSummaries: true, spokenBriefings: true },
    attribution: null,
    rateLimit: { summary: 'Each feed at most every 6 hours, with conditional requests.', minIntervalMinutes: 6 * HOUR },
    requestIdentification: 'The Homewick User-Agent.',
    enabledByDefault: true,
  },

  /* ─────────────────────────────────────── Offers ───────────────────────────────────── */
  {
    id: 'wowcher',
    label: 'Wowcher website extraction',
    category: 'offers',
    homepage: 'https://www.wowcher.co.uk/',
    hosts: ['www.wowcher.co.uk', 'wowcher.co.uk'],
    sourceIds: ['wowcher'],
    licence: {
      status: 'withdrawn',
      summary:
        'Withdrawn on 2026-12-12. Wowcher\'s website terms allow extracts for personal, non-commercial use only, so Homewick no longer reads Wowcher pages: no scheduled collection, and no page reading when a Wowcher link is shared. Deals read earlier are no longer shown. A shared Wowcher link is saved with what the person types.',
      documentation: ['https://www.wowcher.co.uk/page/termsofuse'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: false, cloud: false, selfHosted: false, cache: false, cacheMaxMinutes: null, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: null,
    rateLimit: { summary: 'Not used.' },
    requestIdentification: 'Not used.',
    enabledByDefault: false,
  },
  {
    id: 'awin',
    label: 'Awin product feeds',
    category: 'offers',
    homepage: 'https://www.awin.com/gb/publishers',
    hosts: ['productdata.awin.com'],
    sourceIds: ['awin'],
    licence: {
      status: 'agreement-required',
      summary:
        'Product feeds from advertisers who have approved Homewick on the Awin publisher programme. Runs only with the operator\'s Awin key, the approved advertisers\' feed ids and an approval reference. Products link through Awin\'s tracked deep link, unchanged. No images are copied. Not sent to AI models or read aloud until the publisher terms are confirmed to allow it.',
      documentation: ['https://www.awin.com/gb/legal', 'https://help.awin.com/s/article/Product-Feeds', 'docs/reports/provider-licensing.md'],
      reviewedOn: '2026-12-12',
    },
    permissions: { commercial: true, cloud: true, selfHosted: true, cache: true, cacheMaxMinutes: 24 * HOUR, redistribution: false, aiSummaries: false, spokenBriefings: false },
    attribution: { text: 'Offer from an Awin advertiser (affiliate link)', url: 'https://www.awin.com/' },
    rateLimit: { summary: 'Each feed read at most once a day.', minIntervalMinutes: 24 * HOUR },
    requestIdentification: 'The operator\'s Awin API key, in the feed address (server only), and the Homewick User-Agent.',
    enabledByDefault: true,
    personalUseWithoutAgreement: false,
    needs: 'awin-key',
    cloudProvided: true,
  },
];

export function providerDefinition(id: ProviderId): ProviderDefinition {
  const p = PROVIDERS.find((d) => d.id === id);
  if (!p) throw new Error(`Unknown provider ${id}`);
  return p;
}

/** The provider a Discover source adapter belongs to, or null for a source with none (demo sources). */
export function providerForSource(sourceId: string): ProviderDefinition | null {
  return PROVIDERS.find((p) => p.sourceIds?.includes(sourceId)) ?? null;
}
