/**
 * Settings → Integrations, as the server answers it for the admin who is asking (GET /api/integrations).
 *
 * The server decides everything here: what this household can connect or choose, given where Homewick runs, its plan,
 * the areas it has switched on and what has been set up. A service that is not on offer is left out, never sent as
 * "off". No key, address of a server, licence note or raw error is ever part of it.
 */

/** How a connection is doing, in the words the page uses. */
export type ConnectionState = 'connected' | 'not-connected' | 'attention' | 'unavailable';

export interface HouseholdConnection {
  id: 'google-calendar' | 'home-assistant';
  name: string;
  /** One plain line, or null. */
  detail: string | null;
  state: ConnectionState;
  /** The page of the app where it is connected and managed. */
  to: string;
}

export type OptionalSourceId = 'community-calendars' | 'deal-feeds' | 'nearby-places' | 'ticketmaster' | 'skiddle' | 'awin';

export interface OptionalSource {
  id: OptionalSourceId;
  name: string;
  description: string;
  /** `addresses`: the household adds and removes its own. `switch`: set up on the server; on or off here. */
  kind: 'addresses' | 'switch';
  on: boolean;
  addresses: string[];
  /** New addresses can be added here, by this household. What it has already can always be removed. */
  canAdd: boolean;
  state: ConnectionState;
}

export type LookupId = 'weather' | 'maps' | 'place-search' | 'bank-holidays';

/** Something Homewick looks up online for the household, and what that shares. */
export interface LookupChoice {
  id: LookupId;
  on: boolean;
}

/** Something wrong now, with something this household uses, that is worth telling an admin. */
export interface HouseholdIssue {
  id: string;
  message: string;
  /** Where to put it right, when there is something to do. */
  action: { label: string; to: string } | null;
}

export type SavedKeyId = 'ticketmaster' | 'anthropic' | 'google-calendar' | 'dvla';

export interface IntegrationsView {
  issues: HouseholdIssue[];
  connections: HouseholdConnection[];
  sources: OptionalSource[];
  /** The household uses Discover, so the pictures choice means something. */
  pictures: boolean;
  lookups: LookupChoice[];
  /**
   * Self-hosted: service keys an earlier version saved in the app. They work until removed. `onServer`: the server has its
   * own. `reconnect`: that one is a different Google client, so without this one everybody connects Google Calendar again.
   */
  savedKeys: { id: SavedKeyId; name: string; onServer: boolean; reconnect: boolean }[];
  /** Self-hosted, and switched on where Homewick is installed (HOMEWICK_DIAGNOSTICS=1). */
  diagnostics: boolean;
}

/** Whose information Homewick shows here, and the credit each asks for (GET /api/integrations/credits). */
export interface SourceCredit {
  /** What it is used for: "Weather". */
  use: string;
  text: string;
  url: string;
  licence: string | null;
}

export interface OptionalSourcePatch {
  on?: boolean;
  addresses?: string[];
}
