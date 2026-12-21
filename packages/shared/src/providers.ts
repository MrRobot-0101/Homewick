/**
 * Third-party data providers: what each one's licence allows, and whether it may run on this server.
 * The registry lives on the server (server/src/core/providers); these are the shapes the admin page reads.
 */

export type ProviderId =
  | 'met-norway'
  | 'open-meteo-forecast'
  | 'open-meteo-geocoding'
  | 'postcodes-io'
  | 'postcodes-io-ni'
  | 'postcodes-io-places'
  | 'gov-uk-bank-holidays'
  | 'skiddle-api'
  | 'skiddle-affiliate'
  | 'ticketmaster'
  | 'wowcher'
  | 'awin'
  | 'ics-feeds'
  | 'osm-overpass'
  | 'osm-nominatim'
  | 'osm-tiles';

export type ProviderCategory = 'weather' | 'geocoding' | 'postcodes' | 'holidays' | 'events' | 'offers' | 'places' | 'maps';

/**
 * - approved: the published terms allow this use (commercial included), with the conditions recorded here.
 * - agreement-required: needs a signed agreement or approval, recorded by the operator, before it may run commercially.
 * - non-commercial: the free terms allow non-commercial use only.
 * - household-supplied: addresses the household adds itself (its own calendar feeds); the household answers for them.
 * - withdrawn: switched off everywhere; it never runs.
 */
export type ProviderLicenceStatus = 'approved' | 'agreement-required' | 'non-commercial' | 'household-supplied' | 'withdrawn';

/** Why a provider is or is not running on this server. */
export type ProviderState =
  | 'active'
  | 'off-by-admin'
  | 'off-by-default'
  | 'needs-setup'
  | 'awaiting-approval'
  | 'not-for-commercial-use'
  | 'not-for-this-deployment'
  /** Homewick Cloud fetches it once for every household (keys, feeds and agreements held centrally): nothing runs or is set up here. */
  | 'provided-by-cloud'
  | 'withdrawn';

export interface ProviderAttribution {
  /** Shown wherever the data is shown ("Weather data from MET Norway"). */
  text: string;
  url: string;
  /** The licence named in the attribution ("CC BY 4.0"), when there is one. */
  licence?: string;
}

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  category: ProviderCategory;
  homepage: string;
  licence: {
    status: ProviderLicenceStatus;
    summary: string;
    /** Terms, licence and approval documents (links or repository paths). */
    documentation: string[];
    reviewedOn: string;
    /** The operator's approval reference, when one is recorded (HOMEWICK_PROVIDER_APPROVALS). */
    approvalReference: string | null;
  };
  permissions: {
    commercial: boolean;
    cloud: boolean;
    selfHosted: boolean;
    cache: boolean;
    /** Longest a fetched answer may be kept and shown, in minutes. Null when caching is not allowed. */
    cacheMaxMinutes: number | null;
    redistribution: boolean;
    aiSummaries: boolean;
    spokenBriefings: boolean;
  };
  attribution: ProviderAttribution | null;
  rateLimit: string;
  requestIdentification: string;
  /** Plain words for the admin page. */
  notes: string | null;
  /** Can an admin switch it on here (licence and deployment allow it)? */
  switchable: boolean;
  enabled: boolean;
  state: ProviderState;
  stateMessage: string;
}

export interface ProvidersOverview {
  deployment: 'cloud' | 'self-hosted';
  commercial: boolean;
  providers: ProviderInfo[];
}

export interface ProviderPatch {
  enabled: boolean;
}
