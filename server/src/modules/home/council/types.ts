/**
 * Council bin days: what a provider is, and the pieces every provider shares
 * (failures in plain words, postcode and date tidying).
 *
 * Two kinds of provider sit behind the same routes and screens:
 *
 *  - `builtin` — written in TypeScript in ./builtin, plain `fetch`, nothing
 *    extra to install. Adding a council is ONE file in ./builtin plus ONE line
 *    in ./builtin/index.ts.
 *  - `helper`  — the optional community-maintained uk-bin-collection program
 *    (./helper.ts runs it as a child process). Covers every other council.
 *
 * A council that has a built-in provider always uses it.
 */
import type { CouncilAddress, CouncilCollection, CouncilFailureReason, CouncilFields, IsoDate } from '@homewick/shared';
import { isRealDate } from '../common.js';

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** The address details of a lookup, already checked and tidied. Boxes a council does not use are ''. */
export interface LookupDetails {
  postcode: string;
  houseNumber: string;
  uprn: string;
  url: string;
  addressLabel: string;
}

/** A collection as a provider reports it; dates may be "YYYY-MM-DD" or "DD/MM/YYYY". Tidied by `normaliseCollections`. */
export interface RawCollection {
  type: unknown;
  date: unknown;
}

export interface ProviderContext {
  /** How built-in providers reach the council (tests swap in a scripted fake). */
  fetch: FetchFn;
  /** The household's timezone (IANA name). */
  timezone: string;
}

/**
 * A council Homewick can look up by itself. To add one: write a file in
 * ./builtin that exports one of these, and add it to the list in
 * ./builtin/index.ts. Nothing else needs to change — the picker, the set-up
 * screens, the nightly refresh and the tests' harness all work from this.
 */
export interface BuiltinCouncil {
  /** The same id the helper uses for this council when it has one (e.g. "ExampleCouncil"), so the built-in one replaces it in the list. */
  id: string;
  name: string;
  aliases?: string[];
  /** Which boxes the household fills in. With `searchAddresses`, use { postcode, uprn }: the UPRN is picked from the list, never typed. */
  fields: CouncilFields;
  /** Optional guidance shown under the boxes. Plain text, [links](https://…) allowed. */
  note?: string;
  /** Addresses at a postcode, for "Find my address". Throw `LookupFailure` when it cannot be done. */
  searchAddresses?(postcode: string, ctx: ProviderContext): Promise<CouncilAddress[]>;
  /** The collections the council lists for this address. Throw `LookupFailure` when it cannot be done; return [] when there are none. */
  fetchCollections(details: LookupDetails, ctx: ProviderContext): Promise<RawCollection[]>;
}

/** A lookup that did not work, with the reason a person can be told. `detail` is for the server log only. */
export class LookupFailure extends Error {
  constructor(
    public reason: CouncilFailureReason,
    public detail = '',
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
  }
}

/**
 * What may be written to a log about a failure that came from outside (the helper's stderr, a thrown error): the
 * kind of error and, when there is one, the HTTP status. Never the message itself: council errors quote the
 * postcode, the property number, the street or the whole web address that was asked about.
 */
export function safeErrorSummary(text: string | undefined | null): string {
  const lines = (text ?? '').trim().split(/\r?\n/).filter((l) => l.trim() !== '');
  const last = lines[lines.length - 1] ?? '';
  const kind = /^\s*([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*(?:Error|Exception|Warning|Timeout|Exit))\b/.exec(last)?.[1];
  const status = /\b([1-5]\d\d) (?:Client|Server) Error\b/.exec((text ?? '').slice(-4000))?.[1];
  return [kind, status ? `HTTP ${status}` : ''].filter(Boolean).join(' ') || 'no readable error';
}

/** The kind of a thrown value, for logs ("TypeError"), without its message. */
export const errorKind = (err: unknown): string => (err instanceof Error ? err.name : typeof err);

/** Every failure in plain words. No jargon: these go straight onto the settings screen and into a notification. */
export function failureMessage(reason: CouncilFailureReason, councilName: string): string {
  const council = councilName || 'Your council';
  switch (reason) {
    case 'not_installed':
      return `${council} isn't one of the councils Homewick can look up by itself. It needs the extra council helper, and that isn't switched on on this server.`;
    case 'unknown_council':
      return `The council helper on this server doesn't know about ${council} yet. Updating the helper should fix that.`;
    case 'needs_browser':
      return `${council}'s website only works in a full web browser, and this server doesn't have the browser helper set up.`;
    case 'browser':
      return `${council}'s website needs the browser helper, and it couldn't be reached or didn't finish.`;
    case 'timeout':
      return `${council}'s website took too long to answer.`;
    case 'site':
      return `${council}'s website didn't answer. It may be down for a little while.`;
    case 'changed':
      return `${council}'s website answered, but not in a way Homewick could read. The details may not be quite right for this council, or its website may have changed.`;
    case 'address':
      return `${council} couldn't find that address. Check the details and try again.`;
    case 'no_dates':
      return `${council} isn't listing any upcoming collections for this address at the moment.`;
    case 'rate_limit':
      return `${council}'s website asked Homewick to slow down. It will try again later.`;
    case 'restricted':
      return `Homewick Cloud limits which websites your household's server can reach, so ${council} can't be asked from here. You can still add your bin days by hand.`;
    case 'reconfirm':
      return `Homewick needs you to choose your property again for ${council}. The dates you already have are unchanged.`;
  }
}

/* ───────────────────────────────── Postcodes ───────────────────────────────── */

export { normalisePostcode } from '@homewick/shared';

/* ────────────────────────────────── Dates ─────────────────────────────────── */

const pad = (n: number | string) => String(n).padStart(2, '0');

/**
 * A provider's date → "YYYY-MM-DD", or null. The helper prints DD/MM/YYYY
 * (its `date_format = "%d/%m/%Y"`); built-in providers hand over ISO dates,
 * with or without a time. Day-first is assumed for anything with slashes: every
 * provider here is a UK council.
 */
export function normaliseDate(input: unknown): IsoDate | null {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  let iso: string | null = null;
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (m) iso = `${m[3]}-${pad(m[2])}-${pad(m[1])}`;
  else if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T ])/.exec(s))) iso = `${m[1]}-${m[2]}-${m[3]}`;
  return iso && isRealDate(iso) ? iso : null;
}

export const MAX_TYPE_LENGTH = 80;
/** More rows than any real council lists; a guard against a runaway response. */
const MAX_COLLECTIONS = 600;

/** The council's name for a bin, tidied: one line, single spaces, not absurdly long. */
export function normaliseType(input: unknown): string {
  if (typeof input !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const s = input.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length > MAX_TYPE_LENGTH ? `${s.slice(0, MAX_TYPE_LENGTH - 1).trimEnd()}…` : s;
}

/** The key two spellings of the same council bin share ("Recycling " and "recycling"). */
export const typeKey = (type: string): string => type.trim().toLowerCase();

/**
 * Provider rows → clean collections: unreadable rows and dates before `today`
 * dropped, duplicates removed, soonest first (then by name).
 */
export function normaliseCollections(rows: readonly RawCollection[], today: IsoDate): CouncilCollection[] {
  const seen = new Set<string>();
  const out: CouncilCollection[] = [];
  for (const row of rows.slice(0, MAX_COLLECTIONS * 4)) {
    const date = normaliseDate(row?.date);
    if (!date || date < today) continue;
    const type = normaliseType(row?.type) || 'Bin collection';
    const key = `${typeKey(type)}|${date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type, date });
  }
  out.sort((a, b) => a.date.localeCompare(b.date) || a.type.localeCompare(b.type, 'en-GB'));
  return out.slice(0, MAX_COLLECTIONS);
}
