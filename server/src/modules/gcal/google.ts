/**
 * The only place Homewick talks to Google: the OAuth token endpoints and the
 * Calendar API (v3), with plain `fetch`.
 *
 * Every function takes the `fetch` to use, so tests script Google's replies.
 * Nothing here logs, and errors carry Google's status and message only —
 * never a token, a client secret or a request body.
 */

export const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
export const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
export const API_BASE = 'https://www.googleapis.com/calendar/v3';

export const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar';
export const SCOPES = [CALENDAR_SCOPE, 'openid', 'email'];

const TIMEOUT_MS = 20_000;
const MAX_PAGES = 200;
/** The most read from one reply: a full page of events is a small part of this. */
const MAX_REPLY_BYTES = 16 * 1024 * 1024;
/** The most one listing of a calendar's events may come to, over all its pages. */
const MAX_LISTING_BYTES = 64 * 1024 * 1024;
const MAX_LISTING_EVENTS = 10_000;

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/** Google answered, but not with success. */
export class GoogleApiError extends Error {
  constructor(
    public readonly status: number,
    /** Google's machine reason: "rateLimitExceeded", "invalid_grant", "forbidden"… */
    public readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

/** Google could not be reached at all (offline, DNS, timeout). */
export class GoogleUnreachableError extends Error {
  constructor() {
    super('Google could not be reached');
    this.name = 'GoogleUnreachableError';
  }
}

/** A reply, or a calendar's listing, is larger than Homewick takes in. */
export class TooMuchAtGoogle extends Error {
  constructor() {
    super('This calendar holds more than Homewick can read at once, so nothing was changed.');
    this.name = 'TooMuchAtGoogle';
  }
}

/** Google is limiting how much Homewick may ask (per-minute rate or daily quota). */
export function isQuota(err: unknown): boolean {
  if (!(err instanceof GoogleApiError)) return false;
  return err.status === 429 || (err.status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded/i.test(err.reason));
}

/** Worth trying again later: Google is busy, rate-limiting, or unreachable. */
export function isTransient(err: unknown): boolean {
  if (err instanceof GoogleUnreachableError) return true;
  if (!(err instanceof GoogleApiError)) return false;
  if (err.status === 429 || err.status >= 500) return true;
  return err.status === 403 && /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded/i.test(err.reason);
}

async function call(fetchFn: FetchFn, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch {
    throw new GoogleUnreachableError();
  }
}

/** How much of a listing may still be read. */
interface Allowance {
  bytes: number;
}

/** The reply's text, read no further than the limit. A reply that breaks off is not taken for an empty one. */
async function readText(res: Response, allowance?: Allowance): Promise<string> {
  if (!res.body) return '';
  const limit = Math.min(MAX_REPLY_BYTES, allowance?.bytes ?? MAX_REPLY_BYTES);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let part: Awaited<ReturnType<typeof reader.read>>;
    try {
      part = await reader.read();
    } catch {
      throw new GoogleUnreachableError();
    }
    if (part.done) break;
    size += part.value.byteLength;
    if (size > limit) {
      void reader.cancel().catch(() => undefined);
      throw new TooMuchAtGoogle();
    }
    chunks.push(part.value);
  }
  if (allowance) allowance.bytes -= size;
  return new TextDecoder().decode(Buffer.concat(chunks));
}

async function readJson(res: Response, allowance?: Allowance): Promise<unknown> {
  const text = await readText(res, allowance);
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Turn a failed reply into a GoogleApiError (both the OAuth and the Calendar API error shapes). */
async function failure(res: Response): Promise<GoogleApiError> {
  // The status says enough when the words with it cannot be read.
  const body = (await readJson(res).catch(() => undefined)) as
    | { error?: string | { message?: unknown; errors?: { reason?: unknown }[]; status?: unknown }; error_description?: unknown }
    | undefined;
  const err = body?.error;
  if (typeof err === 'string') return new GoogleApiError(res.status, err, str(body?.error_description) || err);
  if (err && typeof err === 'object') {
    const reason = str(err.errors?.[0]?.reason) || str(err.status) || `http_${res.status}`;
    return new GoogleApiError(res.status, reason, str(err.message) || `Google answered ${res.status}`);
  }
  return new GoogleApiError(res.status, `http_${res.status}`, `Google answered ${res.status}`);
}

/* ─────────────────────────────── OAuth ─────────────────────────────── */

export interface ClientCredentials {
  clientId: string;
  clientSecret: string;
}

export interface TokenResponse {
  accessToken: string;
  /** Seconds the access token lasts. */
  expiresIn: number;
  /** Only present on the first exchange (and when Google rotates it). */
  refreshToken: string | null;
  scope: string;
  idToken: string | null;
}

/** The address of Google's consent screen for this connect attempt. */
export function consentUrl(input: { clientId: string; redirectUri: string; state: string; loginHint?: string }): string {
  const params = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    response_type: 'code',
    scope: SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state: input.state,
  });
  if (input.loginHint) params.set('login_hint', input.loginHint);
  return `${AUTH_URL}?${params.toString()}`;
}

async function tokenRequest(fetchFn: FetchFn, form: Record<string, string>): Promise<TokenResponse> {
  const res = await call(fetchFn, TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(form).toString(),
  });
  if (!res.ok) throw await failure(res);
  const body = (await readJson(res)) as Record<string, unknown> | undefined;
  const accessToken = str(body?.access_token);
  if (!accessToken) throw new GoogleApiError(502, 'bad_token_response', 'Google did not return an access token');
  const expiresIn = Number(body?.expires_in);
  return {
    accessToken,
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600,
    refreshToken: str(body?.refresh_token) || null,
    scope: str(body?.scope),
    idToken: str(body?.id_token) || null,
  };
}

/** Swap the one-time code from the consent screen for tokens. */
export function exchangeCode(fetchFn: FetchFn, creds: ClientCredentials, code: string, redirectUri: string): Promise<TokenResponse> {
  return tokenRequest(fetchFn, {
    grant_type: 'authorization_code',
    code,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    redirect_uri: redirectUri,
  });
}

/** A fresh access token. Throws GoogleApiError with reason "invalid_grant" when access has been withdrawn. */
export function refreshAccessToken(fetchFn: FetchFn, creds: ClientCredentials, refreshToken: string): Promise<TokenResponse> {
  return tokenRequest(fetchFn, {
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
  });
}

/** Tell Google to forget a token. Best effort: resolves false instead of throwing. */
export async function revokeToken(fetchFn: FetchFn, token: string): Promise<boolean> {
  try {
    const res = await call(fetchFn, REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString(),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * The email address inside an ID token. The token came straight from Google's
 * token endpoint over TLS, so its payload is read without checking the signature.
 */
export function emailFromIdToken(idToken: string | null): string {
  if (!idToken) return '';
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { email?: unknown };
    return str(payload.email);
  } catch {
    return '';
  }
}

/** The account's email address, asked of Google directly. Empty when it will not say. */
export async function fetchEmail(fetchFn: FetchFn, accessToken: string): Promise<string> {
  try {
    const res = await call(fetchFn, USERINFO_URL, { headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' } });
    if (!res.ok) return '';
    return str(((await readJson(res)) as { email?: unknown } | undefined)?.email);
  } catch {
    return '';
  }
}

/* ──────────────────────────── Calendar API ─────────────────────────── */

export interface GoogleDate {
  /** All-day: "2026-12-10". */
  date?: string | null;
  /** Timed: RFC 3339 with an offset. */
  dateTime?: string | null;
  timeZone?: string | null;
}

/** The parts of a Google event resource Homewick reads or writes. */
export interface GoogleEvent {
  id: string;
  status?: string;
  etag?: string;
  created?: string;
  updated?: string;
  iCalUID?: string;
  eventType?: string;
  summary?: string;
  description?: string;
  location?: string;
  start?: GoogleDate;
  end?: GoogleDate;
  recurrence?: string[];
  recurringEventId?: string;
  originalStartTime?: GoogleDate;
  extendedProperties?: { private?: Record<string, string> };
}

/** What Homewick sends: the fields it owns on the Google side. `null` clears a field in a PATCH. */
export interface GoogleEventBody {
  summary: string;
  description: string;
  location: string;
  start: GoogleDate;
  end: GoogleDate;
  recurrence: string[] | null;
}

export interface GoogleCalendarEntry {
  id: string;
  summary?: string;
  summaryOverride?: string;
  primary?: boolean;
  accessRole?: string;
  backgroundColor?: string;
  deleted?: boolean;
}

async function api<T>(fetchFn: FetchFn, accessToken: string, method: string, path: string, opts: { query?: Record<string, string>; body?: unknown; ifMatch?: string | null; allowance?: Allowance } = {}): Promise<T> {
  const url = `${API_BASE}${path}${opts.query ? `?${new URLSearchParams(opts.query).toString()}` : ''}`;
  const headers: Record<string, string> = { authorization: `Bearer ${accessToken}`, accept: 'application/json' };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (opts.ifMatch) headers['if-match'] = opts.ifMatch;
  const res = await call(fetchFn, url, { method, headers, ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}) });
  if (!res.ok) throw await failure(res);
  if (res.status === 204) return undefined as T;
  return (await readJson(res, opts.allowance)) as T;
}

const enc = encodeURIComponent;

/** Every calendar on the account's list (their own and ones shared with them). */
export async function listCalendars(fetchFn: FetchFn, accessToken: string): Promise<GoogleCalendarEntry[]> {
  const out: GoogleCalendarEntry[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query: Record<string, string> = { maxResults: '250', minAccessRole: 'reader' };
    if (pageToken) query.pageToken = pageToken;
    const body = await api<{ items?: GoogleCalendarEntry[]; nextPageToken?: string }>(fetchFn, accessToken, 'GET', '/users/me/calendarList', { query });
    for (const item of body?.items ?? []) if (item && typeof item.id === 'string' && !item.deleted) out.push(item);
    pageToken = body?.nextPageToken;
    if (!pageToken) break;
  }
  return out;
}

export interface EventPage {
  items: GoogleEvent[];
  /** Hand back next time to get only what changed. Null when Google gave none. */
  nextSyncToken: string | null;
}

/**
 * All events of a calendar (first sync: between `timeMin` and `timeMax`) or,
 * with `syncToken`, only what changed since that token was issued. Follows
 * `nextPageToken` to the end. A stale token makes Google answer 410.
 */
export async function listEvents(
  fetchFn: FetchFn,
  accessToken: string,
  calendarId: string,
  from: { syncToken: string } | { timeMin: string; timeMax?: string },
): Promise<EventPage> {
  const base: Record<string, string> = { maxResults: '250', singleEvents: 'false' };
  if ('syncToken' in from) base.syncToken = from.syncToken;
  else {
    base.timeMin = from.timeMin;
    // Google allows a window on the first (full) listing; later listings with the sync token carry no window.
    if (from.timeMax) base.timeMax = from.timeMax;
    base.showDeleted = 'false';
  }
  const items: GoogleEvent[] = [];
  let pageToken: string | undefined;
  let nextSyncToken: string | null = null;
  const allowance: Allowance = { bytes: MAX_LISTING_BYTES };
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = pageToken ? { ...base, pageToken } : base;
    const body = await api<{ items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string }>(fetchFn, accessToken, 'GET', `/calendars/${enc(calendarId)}/events`, { query, allowance });
    for (const item of body?.items ?? []) if (item && typeof item.id === 'string') items.push(item);
    if (items.length > MAX_LISTING_EVENTS) throw new TooMuchAtGoogle();
    pageToken = body?.nextPageToken;
    if (!pageToken) {
      nextSyncToken = body?.nextSyncToken ?? null;
      break;
    }
  }
  // A listing counts only when it has been read whole.
  if (pageToken) throw new TooMuchAtGoogle();
  return { items, nextSyncToken };
}

export function getEvent(fetchFn: FetchFn, accessToken: string, calendarId: string, eventId: string): Promise<GoogleEvent> {
  return api<GoogleEvent>(fetchFn, accessToken, 'GET', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`);
}

/** Create an event with an id Homewick chose, so a retry after a lost reply cannot make a second copy (Google answers 409). */
export function insertEvent(fetchFn: FetchFn, accessToken: string, calendarId: string, body: Record<string, unknown>): Promise<GoogleEvent> {
  return api<GoogleEvent>(fetchFn, accessToken, 'POST', `/calendars/${enc(calendarId)}/events`, { body, query: { sendUpdates: 'none' } });
}

/** Change some fields. With `ifMatch`, Google answers 412 when the event has changed since that etag. */
export function patchEvent(fetchFn: FetchFn, accessToken: string, calendarId: string, eventId: string, body: Record<string, unknown>, ifMatch?: string | null): Promise<GoogleEvent> {
  return api<GoogleEvent>(fetchFn, accessToken, 'PATCH', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { body, ifMatch, query: { sendUpdates: 'none' } });
}

export function deleteEvent(fetchFn: FetchFn, accessToken: string, calendarId: string, eventId: string, ifMatch?: string | null): Promise<void> {
  return api<void>(fetchFn, accessToken, 'DELETE', `/calendars/${enc(calendarId)}/events/${enc(eventId)}`, { ifMatch, query: { sendUpdates: 'none' } });
}
