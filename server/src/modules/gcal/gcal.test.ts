/**
 * Google Calendar sync, against a scripted stand-in for Google (the build
 * sandbox cannot reach the real thing). Every token below is an obvious fake.
 */
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent, EventOccurrence, GoogleCalendarInfo, GoogleSendPreview, GoogleSyncStatus, HouseholdSettings } from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { plusLicence } from '../../test/licence-fixtures.js';
import { calendarHooks } from '../calendar/hooks.js';
import { getRuntime } from '../notifications/service.js';
import type { EventRecord } from '../calendar/store.js';
import { AUTH_URL, type GoogleEvent } from './google.js';
import { fromGoogle, plainText, toGoogle } from './mapping.js';
import { gcalState } from './state.js';
import { migrations } from './store.js';

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
type Api = <T = any>(method: Method, url: string, body?: unknown) => Promise<{ status: number; body: T }>;

/* ───────────────────────────── A pretend Google ───────────────────────────── */

interface Call {
  method: string;
  url: URL;
  path: string;
  headers: Record<string, string>;
  form: URLSearchParams | null;
  json: any;
}

interface FakeCalendar {
  id: string;
  summary: string;
  events: Map<string, GoogleEvent>;
  /** Every change in order; a sync token is a position in this log. */
  log: string[];
  /** Tokens issued before this position are answered with 410. */
  staleBefore: number;
}

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const apiError = (status: number, reason: string, message = reason): Response => json(status, { error: { code: status, message, errors: [{ reason }] } });
const idToken = (email: string): string => `fake.${Buffer.from(JSON.stringify({ email })).toString('base64url')}.sig`;

class FakeGoogle {
  calls: Call[] = [];
  calendars = new Map<string, FakeCalendar>();
  /** email → the calendars on that account's list, with the access it has. */
  lists = new Map<string, { id: string; accessRole: string; primary?: boolean }[]>();
  /** access token → email */
  access = new Map<string, string>();
  /** refresh token → email */
  refresh = new Map<string, string>();
  /** The Google account that signs in on the next consent screen. */
  nextEmail = 'alex@example.test';
  /** Scopes granted on the next exchange. */
  nextScope = 'https://www.googleapis.com/auth/calendar openid email';
  pageSize = 250;
  time = Date.now();
  private seq = 0;
  /** One-shot scripted replies: the first whose `match` accepts a call answers it. */
  private scripted: { match: (c: Call) => boolean; reply: (c: Call) => Response | Promise<Response> | 'network' }[] = [];

  calendar(id: string, summary = id): FakeCalendar {
    let c = this.calendars.get(id);
    if (!c) {
      c = { id, summary, events: new Map(), log: [], staleBefore: 0 };
      this.calendars.set(id, c);
    }
    return c;
  }

  share(email: string, calendarId: string, accessRole = 'owner', primary = false): void {
    this.calendar(calendarId);
    this.lists.set(email, [...(this.lists.get(email) ?? []), { id: calendarId, accessRole, primary }]);
  }

  /** Something happens at Google's end: an event is created or changed there. */
  put(calendarId: string, event: Partial<GoogleEvent> & { id: string }, updated = this.time): GoogleEvent {
    const c = this.calendar(calendarId);
    const before = c.events.get(event.id);
    const next: GoogleEvent = { status: 'confirmed', iCalUID: `${event.id}@google.example`, ...before, ...event, etag: `"e${++this.seq}"`, updated: new Date(updated).toISOString() };
    c.events.set(event.id, next);
    c.log.push(event.id);
    return next;
  }

  /** …or deleted there. */
  remove(calendarId: string, id: string): void {
    const c = this.calendar(calendarId);
    const before = c.events.get(id);
    if (!before) return;
    c.events.set(id, { id, status: 'cancelled', etag: `"e${++this.seq}"`, recurringEventId: before.recurringEventId, originalStartTime: before.originalStartTime });
    c.log.push(id);
  }

  /** Make every sync token issued so far too old to use. */
  expireTokens(calendarId: string): void {
    const c = this.calendar(calendarId);
    c.staleBefore = c.log.length + 1;
    c.log.push('');
  }

  event(calendarId: string, id: string): GoogleEvent | undefined {
    const e = this.calendar(calendarId).events.get(id);
    return e && e.status !== 'cancelled' ? e : undefined;
  }

  live(calendarId: string): GoogleEvent[] {
    return [...this.calendar(calendarId).events.values()].filter((e) => e.status !== 'cancelled');
  }

  once(match: (c: Call) => boolean, reply: (c: Call) => Response | Promise<Response> | 'network'): void {
    this.scripted.push({ match, reply });
  }

  callsTo(method: string, pattern: RegExp): Call[] {
    return this.calls.filter((c) => c.method === method && pattern.test(c.path));
  }

  fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const url = new URL(input);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries((init?.headers ?? {}) as Record<string, string>)) headers[k.toLowerCase()] = v;
    const raw = typeof init?.body === 'string' ? init.body : '';
    const isForm = headers['content-type'] === 'application/x-www-form-urlencoded';
    const call: Call = {
      method: (init?.method ?? 'GET').toUpperCase(),
      url,
      path: `${url.hostname}${url.pathname}`,
      headers,
      form: isForm ? new URLSearchParams(raw) : null,
      json: !isForm && raw ? JSON.parse(raw) : undefined,
    };
    this.calls.push(call);
    const i = this.scripted.findIndex((s) => s.match(call));
    if (i >= 0) {
      const [{ reply }] = this.scripted.splice(i, 1);
      const out = await reply(call);
      if (out === 'network') throw new TypeError('fetch failed');
      return out;
    }
    return this.answer(call);
  };

  private answer(call: Call): Response {
    if (call.path === 'oauth2.googleapis.com/token') return this.token(call.form!);
    if (call.path === 'oauth2.googleapis.com/revoke') {
      const token = call.form!.get('token') ?? '';
      this.refresh.delete(token);
      return json(200, {});
    }
    const email = this.access.get((call.headers.authorization ?? '').replace(/^Bearer /, ''));
    if (!email) return apiError(401, 'authError', 'Invalid Credentials');
    const parts = call.url.pathname.replace('/calendar/v3', '').split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] === 'users') {
      const items = (this.lists.get(email) ?? []).map((l) => ({ id: l.id, summary: this.calendar(l.id).summary, accessRole: l.accessRole, primary: l.primary || undefined, backgroundColor: '#16a765' }));
      return json(200, { items });
    }
    const role = (this.lists.get(email) ?? []).find((l) => l.id === parts[1])?.accessRole;
    if (!role) return apiError(404, 'notFound', 'Not Found');
    const c = this.calendar(parts[1]);
    const eventId = parts[3];
    if (call.method === 'GET' && !eventId) return this.list(c, call.url);
    if (call.method === 'GET') {
      const e = c.events.get(eventId);
      return e ? json(200, e) : apiError(404, 'notFound', 'Not Found');
    }
    if (role !== 'owner' && role !== 'writer') return apiError(403, 'forbidden', 'You need to have writer access to this calendar.');
    if (call.method === 'POST') {
      const id = call.json.id as string;
      if (c.events.has(id)) return apiError(409, 'duplicate', 'The requested identifier already exists.');
      return json(200, this.put(c.id, { ...call.json, id, iCalUID: `${id}@google.com` }));
    }
    const existing = c.events.get(eventId);
    if (!existing) return apiError(404, 'notFound', 'Not Found');
    if (existing.status === 'cancelled') return apiError(410, 'deleted', 'Resource has been deleted');
    const ifMatch = call.headers['if-match'];
    if (ifMatch && ifMatch !== existing.etag) return apiError(412, 'conditionNotMet', 'Precondition Failed');
    if (call.method === 'DELETE') {
      this.remove(c.id, eventId);
      return new Response(null, { status: 204 });
    }
    // PATCH: fields merge, nested dates merge, null clears.
    const next: Record<string, any> = { ...existing };
    for (const [key, value] of Object.entries(call.json as Record<string, any>)) {
      if (value === null) delete next[key];
      else if (key === 'start' || key === 'end') {
        next[key] = { ...(next[key] ?? {}), ...value };
        for (const [k, v] of Object.entries(next[key])) if (v === null) delete next[key][k];
      } else next[key] = value;
    }
    return json(200, this.put(c.id, next as GoogleEvent));
  }

  private token(form: URLSearchParams): Response {
    if (form.get('client_secret') !== 'fake-client-secret') return json(401, { error: 'invalid_client', error_description: 'The OAuth client was not found.' });
    const issue = (email: string): string => {
      const token = `fake-access-${++this.seq}`;
      this.access.set(token, email);
      return token;
    };
    if (form.get('grant_type') === 'authorization_code') {
      if (form.get('code') !== 'fake-code') return json(400, { error: 'invalid_grant', error_description: 'Bad Request' });
      const email = this.nextEmail;
      const refreshToken = `fake-refresh-${++this.seq}`;
      this.refresh.set(refreshToken, email);
      return json(200, { access_token: issue(email), expires_in: 3600, refresh_token: refreshToken, scope: this.nextScope, token_type: 'Bearer', id_token: idToken(email) });
    }
    const email = this.refresh.get(form.get('refresh_token') ?? '');
    if (!email) return json(400, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
    return json(200, { access_token: issue(email), expires_in: 3600, scope: this.nextScope, token_type: 'Bearer' });
  }

  private list(c: FakeCalendar, url: URL): Response {
    const q = url.searchParams;
    let items: GoogleEvent[];
    if (q.has('syncToken')) {
      const at = Number(q.get('syncToken')!.replace('sync-', ''));
      if (at < c.staleBefore) return apiError(410, 'fullSyncRequired', 'Sync token is no longer valid, a full sync is required.');
      items = [...new Set(c.log.slice(at).filter(Boolean))].map((id) => c.events.get(id)!);
    } else {
      const timeMin = Date.parse(q.get('timeMin') ?? '1970-01-01T00:00:00Z');
      const timeMax = q.has('timeMax') ? Date.parse(q.get('timeMax')!) : Infinity;
      const endOf = (e: GoogleEvent): number => (e.recurrence ? Infinity : Date.parse(e.end?.dateTime ?? `${e.end?.date}T00:00:00Z`));
      const startOf = (e: GoogleEvent): number => Date.parse(e.start?.dateTime ?? `${e.start?.date}T00:00:00Z`);
      // Like Google: deleted events are left out, but cancelled single occurrences of a live series are listed.
      items = [...c.events.values()].filter(
        (e) => (e.status !== 'cancelled' || e.recurringEventId) && (e.status === 'cancelled' || (endOf(e) > timeMin && startOf(e) < timeMax)),
      );
    }
    const from = Number(q.get('pageToken')?.replace('page-', '') ?? 0);
    const page = items.slice(from, from + this.pageSize);
    const more = from + this.pageSize < items.length;
    return json(200, { items: page, ...(more ? { nextPageToken: `page-${from + this.pageSize}` } : { nextSyncToken: `sync-${c.log.length}` }) });
  }
}

/* ──────────────────────────────── Scaffolding ─────────────────────────────── */

let t: TestApp;
let g: FakeGoogle;
let published: string[];

const CAL = 'alex@example.test';
const HOUR = 3_600_000;

/**
 * The tests' "today". Only `Date` is pinned (timers stay real, the push queue
 * runs on them), so the three-months-back window does not depend on the day the
 * suite happens to run.
 */
const TODAY = Date.parse('2026-05-20T12:00:00.000Z');

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: TODAY });
  t = await createTestApp();
  g = new FakeGoogle();
  gcalState(t.app).fetch = g.fetch;
  published = [];
  const publish = t.app.bus.publish.bind(t.app.bus);
  t.app.bus.publish = (topic) => {
    published.push(topic);
    publish(topic);
  };
  g.share('alex@example.test', CAL, 'owner', true);
});

afterEach(async () => {
  await gcalState(t.app).engine.idle();
  await t.close();
  vi.useRealTimers();
});

const engine = () => gcalState(t.app).engine;
const store = () => gcalState(t.app).store;
const settle = () => engine().idle();

function as(cookie: string): Api {
  return async (method, url, body) => {
    const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
    let parsed: unknown;
    try {
      parsed = res.json();
    } catch {
      parsed = res.body;
    }
    return { status: res.statusCode, body: parsed as any };
  };
}

async function configure(): Promise<void> {
  // As a server that has GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or one that saved them in an earlier version.
  t.app.settings.patch({ integrations: { googleClientId: 'fake-client-id.apps.example', googleClientSecret: 'fake-client-secret' } });
}

async function startConnect(api: Api = t.api, body: unknown = {}): Promise<{ url: URL; state: string }> {
  const res = await api<{ url: string }>('POST', '/api/gcal/connect', body);
  expect(res.status).toBe(200);
  const url = new URL(res.body.url);
  return { url, state: url.searchParams.get('state')! };
}

/** What the browser that pressed Connect holds (Homewick sets it when it hands out the Google address). */
const connectCookie = (state: string) => `homewick_gcal_connect=${createHash('sha256').update(state).digest('hex')}`;
/** Google sending the browser back. By default it is the browser that pressed Connect; `cookie: null` is any other browser. */
const callback = (query: string, opts: { cookie?: string | null } = {}) => {
  const state = new URLSearchParams(query).get('state') ?? '';
  const cookie = opts.cookie === undefined ? connectCookie(state) : opts.cookie;
  return t.app.inject({ method: 'GET', url: `/api/gcal/callback?${query}`, headers: cookie ? { cookie } : {} });
};

async function connect(api: Api = t.api, email = 'alex@example.test'): Promise<void> {
  const { state } = await startConnect(api);
  g.nextEmail = email;
  const res = await callback(`state=${state}&code=fake-code`);
  expect(res.statusCode).toBe(302);
  expect(res.headers.location).toBe('/settings/calendars?google=connected');
}

async function setLinks(links: unknown[], api: Api = t.api): Promise<GoogleSyncStatus> {
  // Confirmed, as the page does after showing what would go to Google (see "before sending to Google is switched on").
  const res = await api<GoogleSyncStatus>('PUT', '/api/gcal/links', { links, confirmSend: true });
  expect(res.status).toBe(200);
  await settle();
  return res.body;
}

/** Switch on "Also send Homewick changes to Google" for whoever `api` is signed in as. */
async function sendOn(api: Api = t.api, on = true): Promise<GoogleSyncStatus> {
  const res = await api<GoogleSyncStatus>('PUT', '/api/gcal/options', on ? { sendToGoogle: true, confirmSendToGoogle: true } : { sendToGoogle: false });
  expect(res.status).toBe(200);
  await settle();
  return res.body;
}

/** Admin connected, sending to Google switched on, with their main Google calendar linked both ways and taking new Homewick events. */
async function ready(link: Record<string, unknown> = {}): Promise<void> {
  await configure();
  await connect();
  await sendOn();
  await setLinks([{ googleCalendarId: CAL, pushTarget: true, ...link }]);
  g.calls.length = 0;
}

async function sync(api: Api = t.api): Promise<GoogleSyncStatus> {
  const res = await api<GoogleSyncStatus>('POST', '/api/gcal/sync');
  expect(res.status).toBe(200);
  await settle();
  return res.body;
}

async function occurrences(from: string, to: string): Promise<EventOccurrence[]> {
  const res = await t.api<EventOccurrence[]>('GET', `/api/events?from=${from}&to=${to}`);
  expect(res.status).toBe(200);
  return res.body;
}
const all = () => occurrences('2026-01-01', '2028-12-31');

async function create(input: Record<string, unknown>, api: Api = t.api): Promise<CalendarEvent> {
  const res = await api<CalendarEvent>('POST', '/api/events', input);
  expect(res.status).toBe(200);
  await settle();
  return res.body;
}

const timed = (id: string, summary: string, start: string, end: string, extra: Partial<GoogleEvent> = {}): Partial<GoogleEvent> & { id: string } => ({
  id,
  summary,
  start: { dateTime: start, timeZone: 'Europe/London' },
  end: { dateTime: end, timeZone: 'Europe/London' },
  ...extra,
});

const eventCalls = () => g.calls.filter((c) => /\/events/.test(c.path));
const writes = () => eventCalls().filter((c) => c.method !== 'GET');

/* ─────────────────────────────── Settings ─────────────────────────────── */

describe('settings', () => {
  it('keeps the Google client details from everyone but admins', async () => {
    await configure();
    const admin = await t.api<HouseholdSettings>('GET', '/api/settings');
    // Neither comes back, even to an admin.
    expect(JSON.stringify(admin.body)).not.toContain('fake-client');

    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const seen = await as(adult.cookie)<HouseholdSettings>('GET', '/api/settings');
    expect(seen.body.integrations.googleClientId).toBe('');
    expect(seen.body.integrations.googleClientSecret).toBe('');
    const change = await as(adult.cookie)('PATCH', '/api/settings', { integrations: { googleClientSecret: 'other' } });
    expect(change.status).toBe(403);
  });

  it('defaults both fields to empty', async () => {
    const res = await t.api<HouseholdSettings>('GET', '/api/settings');
    expect(res.body.integrations.googleClientId).toBe('');
    expect(res.body.integrations.googleClientSecret).toBe('');
  });
});

/* ──────────────────────────────── Connecting ──────────────────────────────── */

describe('connecting a Google account', () => {
  it('reports status before and after set-up', async () => {
    const before = await t.api<GoogleSyncStatus>('GET', '/api/gcal/status');
    expect(before.body).toMatchObject({ configured: false, canConnect: true, connected: false, email: null, needsReconnect: false, links: [], pendingChanges: 0 });
    expect(before.body.redirectUri).toBe('');

    const refused = await t.api('POST', '/api/gcal/connect', {});
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('not_configured');

    await configure();
    const after = await t.api<GoogleSyncStatus>('GET', '/api/gcal/status');
    expect(after.body.configured).toBe(true);
    expect(after.body.redirectUri).toMatch(/^https?:\/\/[^/]+\/api\/gcal\/callback$/);
  });

  it('lets adults connect but not children', async () => {
    await configure();
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    const status = await as(child.cookie)<GoogleSyncStatus>('GET', '/api/gcal/status');
    expect(status.body.canConnect).toBe(false);
    for (const [method, url] of [
      ['POST', '/api/gcal/connect'],
      ['GET', '/api/gcal/calendars'],
      ['PUT', '/api/gcal/links'],
      ['POST', '/api/gcal/sync'],
      ['DELETE', '/api/gcal/connection'],
    ] as const) {
      expect((await as(child.cookie)(method, url, method === 'GET' || method === 'DELETE' ? undefined : {})).status).toBe(403);
    }
  });

  it("sends the member to Google's consent screen with a fresh state", async () => {
    await configure();
    const { url, state } = await startConnect();
    expect(`${url.origin}${url.pathname}`).toBe(AUTH_URL);
    const p = url.searchParams;
    expect(p.get('client_id')).toBe('fake-client-id.apps.example');
    expect(p.get('response_type')).toBe('code');
    expect(p.get('access_type')).toBe('offline');
    expect(p.get('prompt')).toBe('consent');
    expect(p.get('scope')!.split(' ')).toEqual(['https://www.googleapis.com/auth/calendar', 'openid', 'email']);
    const status = await t.api<GoogleSyncStatus>('GET', '/api/gcal/status');
    expect(p.get('redirect_uri')).toBe(status.body.redirectUri);
    expect(state.length).toBeGreaterThanOrEqual(40);
    expect((await startConnect()).state).not.toBe(state);
    expect(url.toString()).not.toContain('fake-client-secret');
  });

  it('exchanges the code, stores the tokens server-side only, and shows who is connected', async () => {
    await configure();
    const { state } = await startConnect();
    const res = await callback(`state=${state}&code=fake-code`);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/settings/calendars?google=connected');

    const exchange = g.callsTo('POST', /oauth2\.googleapis\.com\/token$/)[0];
    expect(Object.fromEntries(exchange.form!)).toMatchObject({ grant_type: 'authorization_code', code: 'fake-code', client_id: 'fake-client-id.apps.example', client_secret: 'fake-client-secret' });
    const status = await t.api<GoogleSyncStatus>('GET', '/api/gcal/status');
    expect(exchange.form!.get('redirect_uri')).toBe(status.body.redirectUri);
    expect(status.body).toMatchObject({ connected: true, email: 'alex@example.test', needsReconnect: false });

    const account = store().accountOf(t.admin.id)!;
    expect(account.refreshToken).toMatch(/^fake-refresh-/);
    expect(account.accessToken).toMatch(/^fake-access-/);
    // Nothing a client can ask for ever carries a token.
    for (const url of ['/api/gcal/status', '/api/settings', '/api/gcal/calendars']) {
      const body = JSON.stringify((await t.api('GET', url)).body);
      expect(body).not.toMatch(/fake-(refresh|access)-/);
    }
    expect(published).toContain('feeds');
  });

  it('only lets the browser that pressed Connect finish it', async () => {
    await configure();
    const web = await t.app.inject({ method: 'POST', url: '/api/gcal/connect', headers: { cookie: t.cookie }, payload: {} });
    const state = new URL(web.json().url).searchParams.get('state')!;
    const held = web.cookies.find((c) => c.name === 'homewick_gcal_connect');
    expect(held).toMatchObject({ value: createHash('sha256').update(state).digest('hex'), httpOnly: true, sameSite: 'Lax', path: '/api/gcal' });
    // The address passed to someone else (no cookie, or somebody else's) is refused, and spends the state.
    const stranger = await callback(`state=${state}&code=fake-code`, { cookie: null });
    expect(stranger.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    expect(g.calls).toHaveLength(0);
    expect(store().accountOf(t.admin.id)).toBeNull();
    const again = await callback(`state=${state}&code=fake-code`);
    expect(again.headers.location).toBe('/settings/calendars?google=error&reason=expired');

    const second = await startConnect();
    const wrong = await callback(`state=${second.state}&code=fake-code`, { cookie: 'homewick_gcal_connect=0000' });
    expect(wrong.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    expect(store().accountOf(t.admin.id)).toBeNull();

    // Asking the way the old phone app did changes nothing: the same browser is still needed.
    const app = await t.app.inject({ method: 'POST', url: '/api/gcal/connect', headers: { cookie: t.cookie }, payload: { returnTo: 'app' } });
    expect(app.cookies.find((c) => c.name === 'homewick_gcal_connect')).toBeDefined();
    const appState = new URL(app.json().url).searchParams.get('state')!;
    const done = await callback(`state=${appState}&code=fake-code`, { cookie: null });
    expect(done.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    expect(g.calls).toHaveLength(0);
    expect(store().accountOf(t.admin.id)).toBeNull();
  });

  it('rejects a state it never issued, without talking to Google', async () => {
    await configure();
    await startConnect();
    for (const query of ['state=made-up&code=fake-code', 'code=fake-code', 'state=&code=fake-code']) {
      const res = await callback(query);
      expect(res.statusCode).toBe(302);
      expect(res.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    }
    expect(g.calls).toHaveLength(0);
    expect(store().accountOf(t.admin.id)).toBeNull();
  });

  it('rejects a state older than ten minutes', async () => {
    await configure();
    let clock = Date.now();
    gcalState(t.app).now = () => clock;
    const { state } = await startConnect();
    clock += 10 * 60_000 + 1_000;
    const res = await callback(`state=${state}&code=fake-code`);
    expect(res.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    expect(g.calls).toHaveLength(0);
    expect(store().accountOf(t.admin.id)).toBeNull();
  });

  it('lets each state be used exactly once', async () => {
    await configure();
    const { state } = await startConnect();
    expect((await callback(`state=${state}&code=fake-code`)).headers.location).toBe('/settings/calendars?google=connected');
    const exchanges = g.callsTo('POST', /token$/).length;
    const again = await callback(`state=${state}&code=fake-code`);
    expect(again.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    expect(g.callsTo('POST', /token$/)).toHaveLength(exchanges);
  });

  it('uses up the state even when the member says no at Google', async () => {
    await configure();
    const { state } = await startConnect();
    const denied = await callback(`state=${state}&error=access_denied`);
    expect(denied.headers.location).toBe('/settings/calendars?google=error&reason=denied');
    expect((await callback(`state=${state}&code=fake-code`)).headers.location).toContain('reason=expired');
    expect(g.calls).toHaveLength(0);
  });

  it('ties the state to the session that asked: signing out cancels it', async () => {
    await configure();
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const { state } = await startConnect(as(adult.cookie));
    await as(adult.cookie)('POST', '/api/auth/logout', {});
    const res = await callback(`state=${state}&code=fake-code`);
    expect(res.headers.location).toBe('/settings/calendars?google=error&reason=expired');
    expect(g.calls).toHaveLength(0);
    expect(store().accountOf(adult.member.id)).toBeNull();
  });

  it('connects the member who asked, whoever the callback arrives as', async () => {
    await configure();
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    g.share('sam@example.test', 'sam@example.test', 'owner', true);
    await connect(as(adult.cookie), 'sam@example.test');
    expect(store().accountOf(adult.member.id)?.email).toBe('sam@example.test');
    expect(store().accountOf(t.admin.id)).toBeNull();
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.connected).toBe(false);
  });

  it('reports a failed exchange and stores nothing', async () => {
    await configure();
    const { state } = await startConnect();
    const res = await callback(`state=${state}&code=wrong-code`);
    expect(res.headers.location).toBe('/settings/calendars?google=error&reason=exchange');
    expect(store().accountOf(t.admin.id)).toBeNull();
  });

  it('refuses a consent that left the calendar permission unticked', async () => {
    await configure();
    const { state } = await startConnect();
    g.nextScope = 'openid email';
    const res = await callback(`state=${state}&code=fake-code`);
    expect(res.headers.location).toBe('/settings/calendars?google=error&reason=permission');
    expect(store().accountOf(t.admin.id)).toBeNull();
  });

  it('comes back to the setup guide when the connect started there', async () => {
    await configure();
    const first = await startConnect(t.api, { page: 'setup' });
    expect((await callback(`state=${first.state}&code=fake-code`)).headers.location).toBe('/settings/setup?google=connected');
    const second = await startConnect(t.api, { returnTo: 'app', page: 'setup' });
    expect((await callback(`state=${second.state}&error=access_denied`)).headers.location).toBe('/settings/setup?google=error&reason=denied');
  });
});

/* ───────────────────────────────── Tokens ───────────────────────────────── */

describe('access tokens', () => {
  it('reuses a token with time left and refreshes one within a minute of expiry', async () => {
    await configure();
    let clock = Date.now();
    gcalState(t.app).now = () => clock;
    await connect();
    const refreshes = () => g.callsTo('POST', /token$/).filter((c) => c.form!.get('grant_type') === 'refresh_token');

    await t.api('GET', '/api/gcal/calendars');
    clock += 3600_000 - 61_000; // 61 s left
    await t.api('GET', '/api/gcal/calendars');
    expect(refreshes()).toHaveLength(0);

    clock += 2_000; // 59 s left
    const first = store().accountOf(t.admin.id)!.accessToken;
    const res = await t.api('GET', '/api/gcal/calendars');
    expect(res.status).toBe(200);
    expect(refreshes()).toHaveLength(1);
    expect(refreshes()[0].form!.get('refresh_token')).toMatch(/^fake-refresh-/);
    const account = store().accountOf(t.admin.id)!;
    expect(account.accessToken).not.toBe(first);
    expect(account.accessExpiresAt).toBe(clock + 3600_000);
    expect(g.calls.at(-1)!.headers.authorization).toBe(`Bearer ${account.accessToken}`);
  });

  it('refreshes once and retries when Google says the token is no good', async () => {
    await configure();
    await connect();
    g.access.clear(); // Google forgets every access token it issued
    const res = await t.api<GoogleCalendarInfo[]>('GET', '/api/gcal/calendars');
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(g.callsTo('POST', /token$/).filter((c) => c.form!.get('grant_type') === 'refresh_token')).toHaveLength(1);
  });

  it('says why on each calendar, and asks Google nothing, when the server has no Google client any more', async () => {
    await ready();
    t.app.settings.patch({ integrations: { googleClientId: '', googleClientSecret: '' } });
    g.calls.length = 0;
    await engine().syncAll();
    const status = (await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body;
    expect(status).toMatchObject({ connected: true, configured: false, needsReconnect: false });
    expect(status.links[0]!.lastError).toBe('Google Calendar sync is not set up on this Homewick any more.');
    expect(g.calls).toHaveLength(0);
  });

  it('asks for reconnecting when the server now has a different Google client (unauthorized_client)', async () => {
    await ready();
    g.access.clear();
    g.once((c) => /token$/.test(c.path), () => new Response(JSON.stringify({ error: 'unauthorized_client', error_description: 'Unauthorized' }), { status: 401, headers: { 'content-type': 'application/json' } }));
    expect((await sync()).needsReconnect).toBe(true);
  });

  it('marks the connection for reconnecting on invalid_grant and tells the member once', async () => {
    await ready();
    const send = vi.fn(async (_message: Record<string, unknown>) => undefined);
    t.app.services.notify = { send };
    g.refresh.clear(); // access withdrawn at Google
    g.access.clear();

    const status = await sync();
    expect(status.needsReconnect).toBe(true);
    expect(status.connected).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'system', memberIds: [t.admin.id], url: '/settings/calendars' });

    // From here on Homewick leaves Google alone until the member reconnects.
    g.calls.length = 0;
    await sync();
    await engine().syncAll();
    await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T10:00:00.000Z', memberIds: [t.admin.id] });
    expect(g.calls).toHaveLength(0);
    expect(send).toHaveBeenCalledTimes(1);
    const calendars = await t.api('GET', '/api/gcal/calendars');
    expect(calendars.status).toBe(409);
    expect(calendars.body.error).toBe('google_reconnect');

    // Reconnecting clears the flag, keeps the linked calendars, and sends what was waiting.
    await connect();
    await settle();
    const after = await sync();
    expect(after).toMatchObject({ needsReconnect: false, pendingChanges: 0 });
    expect(after.links).toHaveLength(1);
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Dentist']);
  });

  describe('the "needs connecting again" notification', () => {
    const TITLE = 'Google Calendar needs connecting again';
    const mine = async () => (await t.api<{ id: string; title: string; outcome?: string; actions?: string[] }[]>('GET', '/api/notifications')).body.filter((n) => n.title === TITLE);
    const look = async () => {
      getRuntime(t.app).flush();
      await getRuntime(t.app).idle();
    };
    const withdraw = async () => {
      await ready();
      g.refresh.clear();
      g.access.clear();
      await sync();
      await look();
    };

    it('stays while the connection is broken, has no button, and ends when it is connected again', async () => {
      await withdraw();
      const [note] = await mine();
      expect(note).toBeDefined();
      expect(note!.outcome).toBeUndefined();
      expect(note!.actions).toBeUndefined();
      await look();
      expect((await mine())[0]!.outcome).toBeUndefined();

      await connect();
      await look();
      expect(await mine()).toMatchObject([{ id: note!.id, outcome: 'done' }]);
    });

    it('ends when the account is disconnected', async () => {
      await withdraw();
      expect((await mine())[0]!.outcome).toBeUndefined();
      expect((await t.api('DELETE', '/api/gcal/connection?keepEvents=true')).status).toBe(200);
      await look();
      expect((await mine())[0]!.outcome).toBe('gone');
    });
  });
});

/* ──────────────────────────── Choosing calendars ──────────────────────────── */

describe('choosing calendars', () => {
  beforeEach(async () => {
    await configure();
    await connect();
    g.calendar('family@group.example', 'Family');
    g.share('alex@example.test', 'family@group.example', 'writer');
    g.calendar('holidays@group.example', 'UK holidays');
    g.share('alex@example.test', 'holidays@group.example', 'reader');
    g.share('alex@example.test', 'busy@group.example', 'freeBusyReader');
  });

  it('lists the account’s calendars with what Homewick may do with each', async () => {
    const res = await t.api<GoogleCalendarInfo[]>('GET', '/api/gcal/calendars');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: CAL, name: CAL, primary: true, accessRole: 'owner', writable: true, color: '#16a765' },
      { id: 'family@group.example', name: 'Family', primary: false, accessRole: 'writer', writable: true, color: '#16a765' },
      { id: 'holidays@group.example', name: 'UK holidays', primary: false, accessRole: 'reader', writable: false, color: '#16a765' },
    ]);
    const call = g.callsTo('GET', /calendarList$/)[0];
    expect(call.headers.authorization).toMatch(/^Bearer fake-access-/);
  });

  it('needs a connection', async () => {
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const res = await as(adult.cookie)('GET', '/api/gcal/calendars');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not_connected');
  });

  it('says so when Google cannot be reached', async () => {
    g.once((c) => /calendarList$/.test(c.path), () => 'network');
    const res = await t.api('GET', '/api/gcal/calendars');
    expect(res.status).toBe(502);
    expect(res.body.error).toBe('google_unavailable');
  });

  it('links calendars with sensible defaults', async () => {
    const status = await setLinks([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true }, { googleCalendarId: 'holidays@group.example', categoryId: 'cat-family', memberIds: [] }]);
    const byId = Object.fromEntries(status.links.map((l) => [l.googleCalendarId, l]));
    expect(byId[CAL]).toMatchObject({ name: CAL, direction: 'two-way', pushTarget: true, pushFamilyEvents: true, writable: true, memberIds: [t.admin.id], categoryId: null, lastError: null });
    expect(byId[CAL].lastSyncedAt).not.toBeNull();
    expect(byId['holidays@group.example']).toMatchObject({ name: 'UK holidays', direction: 'import-only', pushTarget: false, pushFamilyEvents: false, writable: false, memberIds: [], categoryId: 'cat-family' });
  });

  it('refuses choices that cannot work', async () => {
    const put = (links: unknown[]) => t.api('PUT', '/api/gcal/links', { links });
    expect((await put([{ googleCalendarId: 'nope@example.test' }])).status).toBe(400);
    expect((await put([{ googleCalendarId: CAL }, { googleCalendarId: CAL }])).status).toBe(400);
    expect((await put([{ googleCalendarId: CAL, pushTarget: true }, { googleCalendarId: 'family@group.example', pushTarget: true }])).status).toBe(400);
    expect((await put([{ googleCalendarId: 'holidays@group.example', direction: 'two-way' }])).status).toBe(400);
    expect((await put([{ googleCalendarId: CAL, direction: 'import-only', pushTarget: true }])).status).toBe(400);
    expect((await put([{ googleCalendarId: CAL, categoryId: 'no-such-category' }])).status).toBe(400);
    expect((await put([{ googleCalendarId: CAL, memberIds: ['nobody'] }])).status).toBe(400);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.links).toEqual([]);
  });

  it('moves the push target and keeps settings that were not sent', async () => {
    await setLinks([{ googleCalendarId: CAL, pushTarget: true, categoryId: 'cat-work' }, { googleCalendarId: 'family@group.example' }]);
    const status = await setLinks([{ googleCalendarId: CAL, pushTarget: false }, { googleCalendarId: 'family@group.example', pushTarget: true }]);
    const byId = Object.fromEntries(status.links.map((l) => [l.googleCalendarId, l]));
    expect(byId[CAL]).toMatchObject({ pushTarget: false, categoryId: 'cat-work' });
    expect(byId['family@group.example'].pushTarget).toBe(true);
  });
});

/* ─────────────────────────────── Google → Homewick ─────────────────────────────── */

describe('pulling from Google', () => {
  it('brings in timed and all-day events on the first sync', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00', { location: 'High Street', description: 'Bring the form' }));
    g.put(CAL, { id: 'g2', summary: 'Half term', start: { date: '2026-10-26' }, end: { date: '2026-10-31' } });
    g.put(CAL, { id: 'g3', summary: 'Sports day', start: { date: '2026-07-10' }, end: { date: '2026-07-11' } });
    await configure();
    await connect();
    const before = Date.now();
    const status = await setLinks([{ googleCalendarId: CAL, categoryId: 'cat-family' }]);

    const first = eventCalls()[0];
    expect(first.method).toBe('GET');
    expect(first.url.searchParams.has('syncToken')).toBe(false);
    expect(first.url.searchParams.get('singleEvents')).toBe('false');
    // From three months back, open-ended forward.
    const threeMonthsBack = new Date(before);
    threeMonthsBack.setUTCMonth(threeMonthsBack.getUTCMonth() - 3);
    expect(Math.abs(Date.parse(first.url.searchParams.get('timeMin')!) - threeMonthsBack.getTime())).toBeLessThan(60_000);
    // …to twelve months ahead (the default import window).
    const yearAhead = new Date(before);
    yearAhead.setUTCMonth(yearAhead.getUTCMonth() + 12);
    expect(Math.abs(Date.parse(first.url.searchParams.get('timeMax')!) - yearAhead.getTime())).toBeLessThan(60_000);

    const list = await all();
    expect(list.map((o) => [o.title, o.allDay, o.start, o.end])).toEqual([
      ['Dentist', false, '2026-07-01T09:00:00.000Z', '2026-07-01T09:30:00.000Z'],
      ['Sports day', true, '2026-07-10', '2026-07-10'],
      ['Half term', true, '2026-10-26', '2026-10-30'], // Google's end date is exclusive, Homewick's inclusive
    ]);
    const dentist = list[0];
    // Sending to Google is off by default, so what arrives is read-only in Homewick.
    expect(dentist).toMatchObject({ location: 'High Street', description: 'Bring the form', source: 'feed', feedId: null, categoryId: 'cat-family', memberIds: [t.admin.id], reminders: [], createdBy: t.admin.id });
    expect(status.links[0]).toMatchObject({ eventCount: 3, lastError: null });
    expect(published).toContain('events');
    // Nothing that arrived from Google is sent back.
    expect(writes()).toHaveLength(0);
  });

  it('reads times in whatever zone Google gives them', async () => {
    g.put(CAL, { id: 'ny', summary: 'Call New York', start: { dateTime: '2026-07-01T09:00:00-04:00', timeZone: 'America/New_York' }, end: { dateTime: '2026-07-01T10:00:00-04:00', timeZone: 'America/New_York' } });
    g.put(CAL, { id: 'utc', summary: 'Winter', start: { dateTime: '2027-01-12T18:30:00Z' }, end: { dateTime: '2027-01-12T19:00:00Z' } });
    await ready();
    const list = await all();
    expect(list.map((o) => [o.title, o.start, o.end])).toEqual([
      ['Call New York', '2026-07-01T13:00:00.000Z', '2026-07-01T14:00:00.000Z'],
      ['Winter', '2027-01-12T18:30:00.000Z', '2027-01-12T19:00:00.000Z'],
    ]);
  });

  it('follows every page and keeps the sync token from the last one', async () => {
    for (let i = 1; i <= 5; i++) g.put(CAL, timed(`p${i}`, `Event ${i}`, `2026-07-0${i}T10:00:00+01:00`, `2026-07-0${i}T11:00:00+01:00`));
    g.pageSize = 2;
    await configure();
    await connect();
    await setLinks([{ googleCalendarId: CAL }]);

    const lists = g.callsTo('GET', /\/events$/);
    expect(lists.map((c) => c.url.searchParams.get('pageToken'))).toEqual([null, 'page-2', 'page-4']);
    // Later pages repeat the original query.
    expect(lists[1].url.searchParams.get('timeMin')).toBe(lists[0].url.searchParams.get('timeMin'));
    expect((await all()).map((o) => o.title)).toEqual(['Event 1', 'Event 2', 'Event 3', 'Event 4', 'Event 5']);
    expect(store().linksOf(store().accountOf(t.admin.id)!.id)[0].syncToken).toBe('sync-5');
  });

  it('asks only for what changed after that, using the sync token', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    g.put(CAL, timed('g2', 'Swimming', '2026-07-02T16:00:00+01:00', '2026-07-02T17:00:00+01:00'));
    await ready();
    const [dentist] = await all();

    published.length = 0;
    await sync();
    const quiet = g.callsTo('GET', /\/events$/).at(-1)!;
    expect(quiet.url.searchParams.get('syncToken')).toBe('sync-2');
    expect(quiet.url.searchParams.has('timeMin')).toBe(false);
    expect(published).not.toContain('events'); // nothing changed, nobody is told to refetch

    g.put(CAL, { id: 'g1', summary: 'Dentist (moved)', start: { dateTime: '2026-07-03T10:00:00+01:00' }, end: { dateTime: '2026-07-03T10:30:00+01:00' } });
    g.put(CAL, timed('g3', 'Football', '2026-07-04T10:00:00+01:00', '2026-07-04T11:00:00+01:00'));
    await sync();
    expect(published).toContain('events');
    const list = await all();
    expect(list.map((o) => [o.title, o.start])).toEqual([
      ['Swimming', '2026-07-02T15:00:00.000Z'],
      ['Dentist (moved)', '2026-07-03T09:00:00.000Z'],
      ['Football', '2026-07-04T09:00:00.000Z'],
    ]);
    // The same Homewick event, changed in place.
    expect(list[1].id).toBe(dentist.id);
    expect(writes()).toHaveLength(0);
  });

  it('removes events that were deleted at Google', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    g.put(CAL, timed('g2', 'Swimming', '2026-07-02T16:00:00+01:00', '2026-07-02T17:00:00+01:00'));
    await ready();
    g.remove(CAL, 'g1');
    const status = await sync();
    expect((await all()).map((o) => o.title)).toEqual(['Swimming']);
    expect(status.links[0].eventCount).toBe(1);
    expect(writes()).toHaveLength(0);
  });

  it('starts again from scratch when Google says the sync token is too old (410)', async () => {
    const lastYear = new Date(Date.now() - 300 * 24 * HOUR).toISOString();
    const lastYearEnd = new Date(Date.now() - 300 * 24 * HOUR + HOUR).toISOString();
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    g.put(CAL, timed('g2', 'Swimming', '2026-07-02T16:00:00+01:00', '2026-07-02T17:00:00+01:00'));
    await ready();
    // An old event Homewick already holds for this calendar, too far back for a fresh listing to mention.
    g.put(CAL, timed('old', 'Long ago', lastYear, lastYearEnd));
    await sync();
    expect((await occurrences(lastYear.slice(0, 10), '2028-01-01')).map((o) => o.title)).toEqual(['Long ago', 'Dentist', 'Swimming']);

    // While the token goes stale, one event is deleted and one added at Google.
    g.remove(CAL, 'g2');
    g.put(CAL, timed('g3', 'Football', '2026-07-04T10:00:00+01:00', '2026-07-04T11:00:00+01:00'));
    g.expireTokens(CAL);
    g.calls.length = 0;
    const status = await sync();

    const lists = g.callsTo('GET', /\/events$/);
    expect(lists).toHaveLength(2);
    expect(lists[0].url.searchParams.has('syncToken')).toBe(true);
    expect(lists[1].url.searchParams.has('syncToken')).toBe(false);
    expect(lists[1].url.searchParams.has('timeMin')).toBe(true);
    expect(status.links[0].lastError).toBeNull();
    // Deleted-at-Google went, new arrived, and the old event outside the window was left alone.
    expect((await occurrences(lastYear.slice(0, 10), '2028-01-01')).map((o) => o.title)).toEqual(['Long ago', 'Dentist', 'Football']);

    // The fresh token works from here on.
    g.calls.length = 0;
    await sync();
    expect(g.callsTo('GET', /\/events$/)).toHaveLength(1);
    expect(g.callsTo('GET', /\/events$/)[0].url.searchParams.has('syncToken')).toBe(true);
  });

  it('maps a repeating event, its end date and its excluded dates', async () => {
    // Tuesdays 09:00 London from 2 June 2026 until the end of July; 16 June skipped.
    g.put(CAL, {
      id: 'series',
      summary: 'Swimming',
      start: { dateTime: '2026-06-02T09:00:00+01:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-06-02T10:00:00+01:00', timeZone: 'Europe/London' },
      recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20260728T080000Z;BYDAY=TU', 'EXDATE;TZID=Europe/London:20260616T090000'],
    });
    await ready();
    const list = await occurrences('2026-06-01', '2026-12-31');
    expect(list.every((o) => o.isRecurring && o.title === 'Swimming')).toBe(true);
    expect(list.map((o) => o.occurrenceStart)).toEqual([
      '2026-06-02T08:00:00.000Z',
      '2026-06-09T08:00:00.000Z',
      '2026-06-23T08:00:00.000Z',
      '2026-06-30T08:00:00.000Z',
      '2026-07-07T08:00:00.000Z',
      '2026-07-14T08:00:00.000Z',
      '2026-07-21T08:00:00.000Z',
      '2026-07-28T08:00:00.000Z',
    ]);
    const event = (await t.api<CalendarEvent>('GET', `/api/events/${list[0].id}`)).body;
    expect(event.rrule).toBe('FREQ=WEEKLY;UNTIL=20260728T090000Z;BYDAY=TU'); // Homewick keeps UNTIL as wall-clock time
    expect(event.exdates).toEqual(['2026-06-16T08:00:00.000Z']);
  });

  it('keeps a weekly event at the same time on the clock across the clocks changing', async () => {
    g.put(CAL, {
      id: 'series',
      summary: 'Club',
      start: { dateTime: '2026-10-19T17:00:00+01:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-10-19T18:00:00+01:00', timeZone: 'Europe/London' },
      recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'],
    });
    await ready();
    expect((await occurrences('2026-10-01', '2026-12-31')).map((o) => o.occurrenceStart)).toEqual([
      '2026-10-19T16:00:00.000Z', // BST
      '2026-10-26T17:00:00.000Z', // GMT: still 5pm on the wall
      '2026-11-02T17:00:00.000Z',
    ]);
  });

  it('maps all-day repeats and their excluded dates', async () => {
    g.put(CAL, { id: 'bins', summary: 'Recycling', start: { date: '2026-07-02' }, end: { date: '2026-07-03' }, recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20260813', 'EXDATE;VALUE=DATE:20260716'] });
    await ready();
    expect((await occurrences('2026-07-01', '2026-09-30')).map((o) => o.occurrenceStart)).toEqual(['2026-07-02', '2026-07-30', '2026-08-13']);
  });

  it('turns a cancelled occurrence into an excluded date and a changed one into its own event', async () => {
    const series = {
      id: 'series',
      summary: 'Swimming',
      start: { dateTime: '2026-06-02T09:00:00+01:00', timeZone: 'Europe/London' },
      end: { dateTime: '2026-06-02T10:00:00+01:00', timeZone: 'Europe/London' },
      recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4;BYDAY=TU'],
    };
    // The exceptions are listed before their series, as Google sometimes does.
    g.put(CAL, { id: 'series_20260609T080000Z', status: 'cancelled', recurringEventId: 'series', originalStartTime: { dateTime: '2026-06-09T09:00:00+01:00', timeZone: 'Europe/London' } });
    g.put(CAL, {
      ...timed('series_20260616T080000Z', 'Swimming gala', '2026-06-17T14:00:00+01:00', '2026-06-17T16:00:00+01:00'),
      recurringEventId: 'series',
      originalStartTime: { dateTime: '2026-06-16T09:00:00+01:00', timeZone: 'Europe/London' },
      iCalUID: 'series@google.example',
    });
    g.put(CAL, series);
    await ready({ categoryId: 'cat-sports' });

    const list = await occurrences('2026-06-01', '2026-07-31');
    expect(list.map((o) => [o.title, o.occurrenceStart, o.isRecurring])).toEqual([
      ['Swimming', '2026-06-02T08:00:00.000Z', true],
      ['Swimming gala', '2026-06-17T13:00:00.000Z', false],
      ['Swimming', '2026-06-23T08:00:00.000Z', true],
    ]);
    const master = (await t.api<CalendarEvent>('GET', `/api/events/${list[0].id}`)).body;
    expect(master.exdates).toEqual(['2026-06-09T08:00:00.000Z', '2026-06-16T08:00:00.000Z']);
    // The changed occurrence belongs to its series (deleting the series in Homewick takes it too) and inherits its category.
    const gala = calendarHooks(t.app).store.event(list[1].id)!;
    expect(gala).toMatchObject({ seriesId: master.id, seriesStart: '2026-06-16T08:00:00.000Z', categoryId: 'cat-sports', rrule: null });

    // A later cancellation of another date arrives on its own.
    g.remove(CAL, 'series_20260616T080000Z');
    g.put(CAL, { id: 'series_20260623T080000Z', status: 'cancelled', recurringEventId: 'series', originalStartTime: { dateTime: '2026-06-23T09:00:00+01:00' } });
    await sync();
    expect((await occurrences('2026-06-01', '2026-07-31')).map((o) => [o.title, o.occurrenceStart])).toEqual([['Swimming', '2026-06-02T08:00:00.000Z']]);
    expect(writes()).toHaveLength(0);
  });

  it('keeps a repeat Homewick cannot represent as a one-off, and never writes the rule back', async () => {
    g.put(CAL, { ...timed('odd', 'Feed the cat', '2026-07-01T08:00:00+01:00', '2026-07-01T08:05:00+01:00'), recurrence: ['RRULE:FREQ=HOURLY;INTERVAL=6'] });
    await ready();
    const [event] = await all();
    expect(event).toMatchObject({ title: 'Feed the cat', rrule: null, isRecurring: false });

    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Feed Biscuit' });
    await settle();
    const [patch] = writes();
    expect(patch.method).toBe('PATCH');
    expect(patch.json).toEqual({ summary: 'Feed Biscuit' });
    expect(g.event(CAL, 'odd')!.recurrence).toEqual(['RRULE:FREQ=HOURLY;INTERVAL=6']);
  });

  it('makes events from an import-only calendar read-only and never pushes to it', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await ready({ direction: 'import-only', pushTarget: false });
    const [event] = await all();
    expect(event).toMatchObject({ source: 'feed', feedId: null });

    const patch = await t.api('PATCH', `/api/events/${event.id}`, { title: 'Changed' });
    expect(patch.status).toBe(403);
    expect((await t.api('DELETE', `/api/events/${event.id}`)).status).toBe(403);

    // Homewick events are not sent to an import-only calendar either.
    await create({ title: 'Made in Homewick', start: '2026-07-05T09:00:00.000Z', end: '2026-07-05T10:00:00.000Z', memberIds: [t.admin.id] });
    await sync();
    expect(writes()).toHaveLength(0);
    expect(g.live(CAL)).toHaveLength(1);

    // Switching the calendar to two-way makes its events editable (and the edit goes to Google).
    await setLinks([{ googleCalendarId: CAL, direction: 'two-way' }]);
    expect((await all()).find((o) => o.id === event.id)!.source).toBe('local');
    expect((await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' })).status).toBe(200);
    await settle();
    expect(g.event(CAL, 'g1')!.summary).toBe('Dentist (Alex)');
  });

  /** A local event as an earlier file import left it, carrying the calendar's UID for `g1`. */
  function importedDentist(): void {
    const cal = calendarHooks(t.app).store;
    const now = new Date().toISOString();
    const imported: EventRecord = {
      id: 'imported-1',
      title: 'Dentist',
      description: '',
      location: '',
      categoryId: 'cat-health',
      memberIds: [],
      allDay: false,
      start: '2026-07-01T09:00:00.000Z',
      end: '2026-07-01T09:30:00.000Z',
      rrule: null,
      exdates: [],
      reminders: [30],
      albumId: null, place: null, guestIds: [], booking: null,
      source: 'local',
      feedId: null,
      createdBy: t.admin.id,
      createdAt: now,
      updatedAt: now,
      uid: 'g1@google.example',
      tz: null,
      seriesId: null,
      seriesStart: null,
    };
    cal.saveEvent(imported, 'Europe/London');
  }

  it('adopts an event already imported from a file instead of duplicating it', async () => {
    importedDentist();
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00', { location: 'High Street' }));
    await ready();
    const list = await all();
    expect(list).toHaveLength(1);
    // Same Homewick event, brought up to date; what Homewick alone knows is kept.
    expect(list[0]).toMatchObject({ id: 'imported-1', location: 'High Street', categoryId: 'cat-health', reminders: [30] });
  });

  it('brings in a new event when only the calendar UID matches', async () => {
    importedDentist();
    g.put(CAL, timed('g1', 'Dentist check-up', '2026-07-01T10:00:00+01:00', '2026-07-01T10:45:00+01:00'));
    await ready();
    const list = await all();
    expect(list.map((o) => o.title).sort()).toEqual(['Dentist', 'Dentist check-up']);
    expect(list.find((o) => o.id === 'imported-1')).toMatchObject({ title: 'Dentist', end: '2026-07-01T09:30:00.000Z' });
    // Deleting the Google event removes only what it brought.
    g.remove(CAL, 'g1');
    await sync();
    expect((await all()).map((o) => o.id)).toEqual(['imported-1']);
  });

  it('records why a calendar could not be synced, and recovers', async () => {
    await ready();
    g.once((c) => c.method === 'GET' && /\/events$/.test(c.path), () => apiError(503, 'backendError', 'Backend Error'));
    const failed = await sync();
    expect(failed.links[0].lastError).toMatch(/busy/i);
    expect(published).toContain('feeds');
    const ok = await sync();
    expect(ok.links[0].lastError).toBeNull();
  });

  it('pulls every linked calendar on the background tick', async () => {
    await ready();
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await engine().syncAll();
    expect((await all()).map((o) => o.title)).toEqual(['Dentist']);
  });
});

/* ─────────────────────────────── Homewick → Google ─────────────────────────────── */

describe('pushing to Google', () => {
  it('sends a new Homewick event to the push-target calendar without holding up the response', async () => {
    await ready();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    g.once((c) => c.method === 'POST' && /\/events$/.test(c.path), async (c) => {
      await held;
      return json(200, g.put(CAL, { ...c.json, iCalUID: `${c.json.id}@google.com` }));
    });

    const res = await t.api<CalendarEvent>('POST', '/api/events', { title: 'Dentist', location: 'High Street', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    expect(res.status).toBe(200); // answered while Google is still thinking
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(1);
    release();
    await settle();

    const [insert] = writes();
    expect(insert.method).toBe('POST');
    expect(insert.headers.authorization).toMatch(/^Bearer fake-access-/);
    expect(insert.url.searchParams.get('sendUpdates')).toBe('none');
    expect(insert.json).toMatchObject({
      summary: 'Dentist',
      location: 'High Street',
      description: '',
      start: { dateTime: '2026-07-01T09:00:00.000Z', timeZone: 'Europe/London' },
      end: { dateTime: '2026-07-01T09:30:00.000Z', timeZone: 'Europe/London' },
      extendedProperties: { private: { homewickId: res.body.id } },
    });
    expect(insert.json.id).toMatch(/^[a-v0-9]{5,}$/); // an id Google accepts, chosen by Homewick
    expect(insert.json).not.toHaveProperty('recurrence');
    expect(g.live(CAL)).toHaveLength(1);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(0);
  });

  it('sends all-day events with Google’s exclusive end date', async () => {
    await ready();
    await create({ title: 'Camping', allDay: true, start: '2026-08-01', end: '2026-08-03', memberIds: [t.admin.id] });
    expect(writes()[0].json).toMatchObject({ start: { date: '2026-08-01' }, end: { date: '2026-08-04' } });
    expect(writes()[0].json.start).not.toHaveProperty('dateTime');
  });

  it('patches only what changed, guarded by the etag, and leaves Homewick-only changes at home', async () => {
    await ready();
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    const [copy] = g.live(CAL);
    g.calls.length = 0;

    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (check-up)' });
    await settle();
    const [patch] = writes();
    expect(patch.method).toBe('PATCH');
    expect(patch.path).toContain(`/events/${copy.id}`);
    expect(patch.headers['if-match']).toBe(copy.etag);
    // What changed, and the mark that says the copy is Homewick's (whoever signed it first).
    expect(patch.json).toEqual({ summary: 'Dentist (check-up)', extendedProperties: { private: { homewickId: expect.any(String), homewickSig: expect.any(String) } } });
    expect(g.event(CAL, copy.id)!.summary).toBe('Dentist (check-up)');

    // Category, reminders: Google never hears about them.
    g.calls.length = 0;
    await t.api('PATCH', `/api/events/${event.id}`, { categoryId: 'cat-health', reminders: [30] });
    await settle();
    expect(g.calls).toHaveLength(0);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(0);

    // Timed → all-day clears the old form of the dates.
    await t.api('PATCH', `/api/events/${event.id}`, { allDay: true, start: '2026-07-01', end: '2026-07-01' });
    await settle();
    expect(g.event(CAL, copy.id)).toMatchObject({ start: { date: '2026-07-01' }, end: { date: '2026-07-02' } });
    expect(g.event(CAL, copy.id)!.start).not.toHaveProperty('dateTime');
  });

  it('deletes the Google copy when the Homewick event is deleted', async () => {
    await ready();
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    const [copy] = g.live(CAL);
    g.calls.length = 0;
    expect((await t.api('DELETE', `/api/events/${event.id}`)).status).toBe(200);
    await settle();
    const [del] = writes();
    expect(del.method).toBe('DELETE');
    expect(del.headers['if-match']).toBe(copy.etag);
    expect(g.live(CAL)).toHaveLength(0);
    expect(store().eventLinksOfEvent(event.id)).toEqual([]);
  });

  it('pushes edits and deletions of events that came from Google back to where they came from', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await ready({ pushTarget: false });
    const [event] = await all();
    await t.api('PATCH', `/api/events/${event.id}`, { start: '2026-07-02T09:00:00.000Z', end: '2026-07-02T09:30:00.000Z' });
    await settle();
    expect(writes()).toHaveLength(1);
    expect(writes()[0].json).toEqual({
      start: { dateTime: '2026-07-02T09:00:00.000Z', timeZone: 'Europe/London', date: null },
      end: { dateTime: '2026-07-02T09:30:00.000Z', timeZone: 'Europe/London', date: null },
    });
    expect(Date.parse(g.event(CAL, 'g1')!.start!.dateTime!)).toBe(Date.parse('2026-07-02T09:00:00.000Z'));

    await t.api('DELETE', `/api/events/${event.id}`);
    await settle();
    expect(g.event(CAL, 'g1')).toBeUndefined();
  });

  it('sends repeat rules with UNTIL in UTC and excluded dates as EXDATE', async () => {
    await ready();
    const event = await create({ title: 'Swimming', start: '2026-06-02T08:00:00.000Z', end: '2026-06-02T09:00:00.000Z', rrule: 'FREQ=WEEKLY;BYDAY=TU;UNTIL=20260728', memberIds: [t.admin.id] });
    const [copy] = g.live(CAL);
    // A date-only UNTIL means "through that day" in Homewick: the end of 28 July in London, in UTC.
    expect(copy.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260728T225959Z']);
    expect(copy.start).toEqual({ dateTime: '2026-06-02T08:00:00.000Z', timeZone: 'Europe/London' });

    // Delete one date in Homewick.
    await t.api('DELETE', `/api/events/${event.id}?scope=one&occurrenceStart=${encodeURIComponent('2026-06-16T08:00:00.000Z')}`);
    await settle();
    expect(g.event(CAL, copy.id)!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20260728T225959Z', 'EXDATE;TZID=Europe/London:20260616T090000']);

    // Change "just this one": the series skips the date and a separate one-off stands in on the same calendar.
    g.calls.length = 0;
    const moved = await t.api<CalendarEvent>('PATCH', `/api/events/${event.id}?scope=one&occurrenceStart=${encodeURIComponent('2026-06-23T08:00:00.000Z')}`, { title: 'Swimming gala' });
    await settle();
    expect(writes().map((c) => c.method).sort()).toEqual(['PATCH', 'POST']);
    expect(g.event(CAL, copy.id)!.recurrence![1]).toBe('EXDATE;TZID=Europe/London:20260616T090000,20260623T090000');
    const standIn = g.live(CAL).find((e) => e.id !== copy.id)!;
    expect(standIn).toMatchObject({ summary: 'Swimming gala', start: { dateTime: '2026-06-23T08:00:00.000Z' } });
    expect(standIn.extendedProperties?.private?.homewickId).toBe(moved.body.id);

    // What comes back on the next pull changes nothing and sends nothing.
    g.calls.length = 0;
    published.length = 0;
    await sync();
    expect(writes()).toHaveLength(0);
    expect(published).not.toContain('events');
    expect((await occurrences('2026-06-01', '2026-06-30')).map((o) => [o.title, o.occurrenceStart])).toEqual([
      ['Swimming', '2026-06-02T08:00:00.000Z'],
      ['Swimming', '2026-06-09T08:00:00.000Z'],
      ['Swimming gala', '2026-06-23T08:00:00.000Z'],
      ['Swimming', '2026-06-30T08:00:00.000Z'],
    ]);
  });

  it('keeps one-off changes to a Google series on that series’ calendar', async () => {
    g.calendar('family@group.example', 'Family');
    g.share('alex@example.test', 'family@group.example', 'owner');
    g.put('family@group.example', { ...timed('series', 'Swimming', '2026-06-02T09:00:00+01:00', '2026-06-02T10:00:00+01:00'), recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
    await configure();
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }, { googleCalendarId: 'family@group.example', memberIds: [] }]);
    const [first] = await occurrences('2026-06-01', '2026-06-30');
    g.calls.length = 0;

    await t.api('PATCH', `/api/events/${first.id}?scope=one&occurrenceStart=${encodeURIComponent('2026-06-09T08:00:00.000Z')}`, { title: 'Swimming gala' });
    await settle();
    expect(g.live('family@group.example').map((e) => e.summary).sort()).toEqual(['Swimming', 'Swimming gala']);
    expect(g.event('family@group.example', 'series')!.recurrence).toEqual(['RRULE:FREQ=WEEKLY;COUNT=4', 'EXDATE;TZID=Europe/London:20260609T090000']);
    expect(g.live(CAL)).toHaveLength(0);
  });

  it('never echoes: what it sent comes back on the next pull and changes nothing', async () => {
    await ready();
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (check-up)' });
    await settle();
    const before = (await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body;

    g.calls.length = 0;
    published.length = 0;
    await sync();
    await sync();
    expect(writes()).toHaveLength(0);
    expect(published).not.toContain('events');
    expect(await all()).toHaveLength(1);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body).toEqual(before);
    expect(g.live(CAL)).toHaveLength(1);
  });

  it('never echoes: an event that arrived from Google is not sent back', async () => {
    await ready();
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await sync();
    g.put(CAL, { id: 'g1', summary: 'Dentist (moved)' });
    await sync();
    await sync();
    expect((await all()).map((o) => o.title)).toEqual(['Dentist (moved)']);
    expect(writes()).toHaveLength(0);
    expect(g.live(CAL)).toHaveLength(1);
  });

  it('only sends events that involve the member, and whole-family ones when asked to', async () => {
    const other = await t.addMember({ name: 'Mia', role: 'child' });
    await ready();
    await create({ title: 'Mia’s party', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T10:00:00.000Z', memberIds: [other.member.id] });
    await create({ title: 'Family film', start: '2026-07-02T18:00:00.000Z', end: '2026-07-02T20:00:00.000Z' });
    expect(writes()).toHaveLength(0);

    await setLinks([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true }]);
    await create({ title: 'Family walk', start: '2026-07-03T09:00:00.000Z', end: '2026-07-03T11:00:00.000Z' });
    await create({ title: 'Alex and Mia', start: '2026-07-04T09:00:00.000Z', end: '2026-07-04T11:00:00.000Z', memberIds: [other.member.id, t.admin.id] });
    expect(g.live(CAL).map((e) => e.summary).sort()).toEqual(['Alex and Mia', 'Family walk']);
  });

  it('adds and removes the Google copy as the member joins or leaves an event', async () => {
    const other = await t.addMember({ name: 'Mia', role: 'child' });
    await ready();
    const event = await create({ title: 'Swimming', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T10:00:00.000Z', memberIds: [other.member.id] });
    expect(g.live(CAL)).toHaveLength(0);

    await t.api('PATCH', `/api/events/${event.id}`, { memberIds: [other.member.id, t.admin.id] });
    await settle();
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Swimming']);

    await t.api('PATCH', `/api/events/${event.id}`, { memberIds: [other.member.id] });
    await settle();
    expect(g.live(CAL)).toHaveLength(0);
    expect((await all()).map((o) => o.title)).toEqual(['Swimming']); // still in Homewick
  });

  it('retries with backoff when Google is busy, without sending twice', async () => {
    await ready();
    let clock = Date.now();
    gcalState(t.app).now = () => clock;
    g.once((c) => c.method === 'POST' && /\/events$/.test(c.path), () => apiError(503, 'backendError', 'Backend Error'));
    await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    expect(g.live(CAL)).toHaveLength(0);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(1);

    // Not before its time…
    await engine().drain();
    expect(writes()).toHaveLength(1);

    // …then rate-limited (429), which waits longer…
    clock += 31_000;
    g.once((c) => c.method === 'POST' && /\/events$/.test(c.path), () => apiError(429, 'rateLimitExceeded', 'Rate Limit Exceeded'));
    await engine().drain();
    expect(writes()).toHaveLength(2);
    clock += 31_000;
    await engine().drain();
    expect(writes()).toHaveLength(2);

    // …and through on the third go.
    clock += 31_000;
    await engine().drain();
    expect(writes()).toHaveLength(3);
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Dentist']);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(0);
    // Every attempt offered the same event id, so a retry can never make a second copy.
    expect(new Set(writes().map((c) => c.json.id)).size).toBe(1);
  });

  it('copes with a reply that got lost: the event is already there (409)', async () => {
    await ready();
    let clock = Date.now();
    gcalState(t.app).now = () => clock;
    g.once((c) => c.method === 'POST' && /\/events$/.test(c.path), (c) => {
      g.put(CAL, { ...c.json, iCalUID: `${c.json.id}@google.com` }); // Google did create it…
      return 'network'; // …but Homewick never heard
    });
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    clock += 31_000;
    await engine().drain();
    expect(g.live(CAL)).toHaveLength(1);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(0);
    // And it is properly tied up: a later edit patches that same event.
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist!' });
    await settle();
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Dentist!']);
  });

  it('stops asking when Google refuses outright, and says why', async () => {
    await ready();
    g.once((c) => c.method === 'POST' && /\/events$/.test(c.path), () => apiError(403, 'forbidden', 'You need to have writer access to this calendar.'));
    await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    const status = (await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body;
    expect(status.pendingChanges).toBe(0);
    expect(status.links[0].lastError).toContain('"Dentist"');
    // Google's own words are for the server's log.
    expect(status.links[0].lastError).not.toContain('writer access');
    await engine().drain();
    expect(writes()).toHaveLength(1);
  });

  it('treats an event Google no longer has (404/410) as deleted there', async () => {
    await ready();
    const a = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    const b = await create({ title: 'Optician', start: '2026-07-02T09:00:00.000Z', end: '2026-07-02T09:30:00.000Z', memberIds: [t.admin.id] });
    const idOf = (title: string) => g.live(CAL).find((e) => e.summary === title)!.id;
    g.remove(CAL, idOf('Dentist')); // 410 Gone
    g.calendar(CAL).events.delete(idOf('Optician')); // 404 Not Found
    published.length = 0;

    await t.api('PATCH', `/api/events/${a.id}`, { title: 'Dentist again' });
    await t.api('PATCH', `/api/events/${b.id}`, { title: 'Optician again' });
    await settle();
    expect(await all()).toEqual([]);
    expect(published.filter((p) => p === 'events').length).toBeGreaterThanOrEqual(3); // two edits + the removals
    expect(store().eventLinksOfEvent(a.id)).toEqual([]);
    expect(store().eventLinksOfEvent(b.id)).toEqual([]);
  });
});

/* ──────────────────────────────── Conflicts ──────────────────────────────── */

describe('changed in both places: last writer wins', () => {
  async function seeded(): Promise<{ event: CalendarEvent; googleId: string }> {
    await ready();
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    return { event, googleId: g.live(CAL)[0].id };
  }

  it('takes Google’s version when Google changed it later (found on push)', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, summary: 'Dentist — rescheduled', location: 'New surgery' }, Date.now() + HOUR);
    g.calls.length = 0;
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    // The guarded patch was refused (412); Homewick looked, saw a newer change, and gave way.
    expect(eventCalls().map((c) => c.method)).toEqual(['PATCH', 'GET']);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body).toMatchObject({ title: 'Dentist — rescheduled', location: 'New surgery' });
    expect(g.event(CAL, googleId)!.summary).toBe('Dentist — rescheduled');
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(0);
  });

  it('keeps the place, guests and group booking when Google changes the event', async () => {
    const { event, googleId } = await seeded();
    const nan = (await t.api<{ id: string }>('POST', '/api/guests', { name: 'Nan' })).body;
    const place = { name: 'Center Parcs Longleat Forest', address: 'Warminster, BA12 7PU', lat: 51.186312, lon: -2.266316, source: 'search', osmRef: 'way/24365411' };
    const booking = { total: 90, split: 'equal', bookedBy: t.admin.id, shares: [{ memberId: t.admin.id, paid: true }, { guestId: nan.id }] };
    const edited = await t.api<CalendarEvent>('PATCH', `/api/events/${event.id}`, { place, guestIds: [nan.id], booking });
    expect(edited.status).toBe(200);
    await settle();

    // Google changes the title and the time; a pull brings them in.
    g.put(CAL, { id: googleId, summary: 'Dentist — rescheduled', location: 'New surgery', start: { dateTime: '2026-07-01T11:00:00.000Z' }, end: { dateTime: '2026-07-01T11:30:00.000Z' } }, Date.now() + HOUR);
    await sync();
    const after = (await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body;
    expect(after).toMatchObject({ title: 'Dentist — rescheduled', location: 'New surgery', start: '2026-07-01T11:00:00.000Z' });
    expect(after.place).toEqual(edited.body.place);
    expect(after.guestIds).toEqual([nan.id]);
    expect(after.booking).toEqual(edited.body.booking);
    expect(after.booking!.shares[0]!.paidAt).toBeTruthy();

    // Nothing about them went to Google either: not the guest, the place or the booking. (Names of things and whole
    // values, never bare digits: Google's ids and times are full of them.)
    expect(JSON.stringify(g.event(CAL, googleId))).not.toMatch(/"Nan"|longleat|BA12 7PU|"(?:total|shares|booking|guestIds|place|paid)"/i);
  });

  it('overwrites Google when Homewick changed it later (found on push)', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, summary: 'Dentist — old edit', location: 'Old surgery' }, Date.now() - HOUR);
    g.calls.length = 0;
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    expect(eventCalls().map((c) => c.method)).toEqual(['PATCH', 'GET', 'PATCH']);
    const forced = eventCalls()[2];
    expect(forced.headers['if-match']).toBeUndefined();
    // Homewick's whole version replaces Google's, not just the field that was edited.
    expect(g.event(CAL, googleId)).toMatchObject({ summary: 'Dentist (Alex)', location: '' });
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.title).toBe('Dentist (Alex)');
  });

  it('applies the same rule when the clash is found on pull', async () => {
    const { event, googleId } = await seeded();
    let clock = Date.now();
    gcalState(t.app).now = () => clock;

    // Homewick's edit cannot get through (Google is down), then a pull sees an older Google edit.
    g.once((c) => c.method === 'PATCH', () => 'network');
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Homewick wins' });
    await settle();
    g.put(CAL, { id: googleId, summary: 'Google loses', location: 'Somewhere' }, Date.now() - HOUR);
    await engine().pullLink(store().linksOf(store().accountOf(t.admin.id)!.id)[0].id);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.title).toBe('Homewick wins');
    clock += 31_000;
    await engine().drain();
    expect(g.event(CAL, googleId)).toMatchObject({ summary: 'Homewick wins', location: '' });

    // The other way round: Google's edit is the newer one.
    g.once((c) => c.method === 'PATCH', () => 'network');
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Homewick loses' });
    await settle();
    g.put(CAL, { id: googleId, summary: 'Google wins' }, Date.now() + HOUR);
    g.calls.length = 0;
    await engine().pullLink(store().linksOf(store().accountOf(t.admin.id)!.id)[0].id);
    clock += 10 * 60_000;
    await engine().drain();
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.title).toBe('Google wins');
    expect(g.event(CAL, googleId)!.summary).toBe('Google wins');
    expect(writes()).toHaveLength(0);
  });

  it('brings an event back when Google changed it after Homewick deleted it', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, summary: 'Dentist — do not delete' }, Date.now() + HOUR);
    await t.api('DELETE', `/api/events/${event.id}`);
    await settle();
    expect(g.event(CAL, googleId)).toBeDefined();
    expect((await all()).map((o) => o.title)).toEqual(['Dentist — do not delete']);
  });
});

/* ──────────────────────────────── Duplicates ──────────────────────────────── */

describe('two connected parents', () => {
  const SAM = 'sam@example.test';
  let sam: Api;
  let samId: string;

  beforeEach(async () => {
    await configure();
    const member = await t.addMember({ name: 'Sam', role: 'adult' });
    sam = as(member.cookie);
    samId = member.member.id;
    g.share(SAM, SAM, 'owner', true);
    await connect();
    await connect(sam, SAM);
    await sendOn();
    await sendOn(sam);
  });

  it('sends a whole-family event to both calendars and still shows it once', async () => {
    await setLinks([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true }]);
    await setLinks([{ googleCalendarId: SAM, pushTarget: true, pushFamilyEvents: true }], sam);
    const event = await create({ title: 'Family film', start: '2026-07-02T18:00:00.000Z', end: '2026-07-02T20:00:00.000Z' });

    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Family film']);
    expect(g.live(SAM).map((e) => e.summary)).toEqual(['Family film']);
    for (const copy of [...g.live(CAL), ...g.live(SAM)]) expect(copy.extendedProperties?.private?.homewickId).toBe(event.id);

    // Both calendars now report "their" new event back to Homewick.
    g.calls.length = 0;
    await sync();
    await sync(sam);
    await sync();
    const list = await all();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(event.id);
    expect(writes()).toHaveLength(0);

    // One parent retitles it in Google: Homewick follows, the other parent's copy follows, and it stops there.
    g.put(CAL, { id: g.live(CAL)[0].id, summary: 'Family film night' });
    await sync();
    expect((await all()).map((o) => o.title)).toEqual(['Family film night']);
    expect(g.live(SAM)[0].summary).toBe('Family film night');
    g.calls.length = 0;
    await sync(sam);
    await sync();
    await sync(sam);
    expect(writes()).toHaveLength(0);
    expect(await all()).toHaveLength(1);

    // Deleted from one parent's Google calendar: gone from Homewick and from the other calendar too.
    g.remove(SAM, g.live(SAM)[0].id);
    await sync(sam);
    expect(await all()).toEqual([]);
    expect(g.live(CAL)).toEqual([]);
  });

  it('shows a shared Google calendar once when both parents link it', async () => {
    g.calendar('family@group.example', 'Family');
    g.share('alex@example.test', 'family@group.example', 'owner');
    g.share(SAM, 'family@group.example', 'writer');
    g.put('family@group.example', timed('f1', 'School fair', '2026-07-04T11:00:00+01:00', '2026-07-04T14:00:00+01:00'));
    await setLinks([{ googleCalendarId: 'family@group.example', memberIds: [] }]);
    await setLinks([{ googleCalendarId: 'family@group.example', memberIds: [] }], sam);
    expect((await all()).map((o) => o.title)).toEqual(['School fair']);

    // An edit in Homewick goes to Google once, through one account.
    const [event] = await all();
    g.calls.length = 0;
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'School summer fair' });
    await settle();
    expect(writes()).toHaveLength(1);
    await sync();
    await sync(sam);
    expect((await all()).map((o) => o.title)).toEqual(['School summer fair']);
    expect(writes()).toHaveLength(1);

    // When the first parent stops syncing it, the other parent's link takes the event over.
    await setLinks([]);
    expect((await all()).map((o) => o.title)).toEqual(['School summer fair']);
    g.put('family@group.example', { id: 'f1', summary: 'Fair (rain date)' });
    await sync(sam);
    expect((await all()).map((o) => o.title)).toEqual(['Fair (rain date)']);
  });

  it('shows an invitation both parents hold once, for both of them', async () => {
    g.put(CAL, timed('inv-a', 'Parents’ evening', '2026-07-07T18:00:00+01:00', '2026-07-07T19:00:00+01:00', { iCalUID: 'invite-1@school.example' }));
    g.put(SAM, timed('inv-b', 'Parents’ evening', '2026-07-07T18:00:00+01:00', '2026-07-07T19:00:00+01:00', { iCalUID: 'invite-1@school.example' }));
    await setLinks([{ googleCalendarId: CAL }]);
    await setLinks([{ googleCalendarId: SAM }], sam);
    const list = await all();
    expect(list).toHaveLength(1);
    expect([...list[0].memberIds].sort()).toEqual([t.admin.id, samId].sort());
    expect(writes()).toHaveLength(0);
  });

  it('does not copy one parent’s Google events into the other parent’s calendar', async () => {
    await setLinks([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true, memberIds: [] }]);
    await setLinks([{ googleCalendarId: SAM, pushTarget: true, pushFamilyEvents: true }], sam);
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await sync();
    const [event] = await all();
    expect(event.memberIds).toEqual([]); // whole family, as the link says
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (all of us)' });
    await settle();
    expect(g.live(SAM)).toEqual([]);
    expect(g.event(CAL, 'g1')!.summary).toBe('Dentist (all of us)');
  });

  it('sends an event to each parent it names', async () => {
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }]);
    await setLinks([{ googleCalendarId: SAM, pushTarget: true }], sam);
    await create({ title: 'Date night', start: '2026-07-03T19:00:00.000Z', end: '2026-07-03T22:00:00.000Z', memberIds: [t.admin.id, samId] });
    await create({ title: 'Sam’s run', start: '2026-07-04T07:00:00.000Z', end: '2026-07-04T08:00:00.000Z', memberIds: [samId] });
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Date night']);
    expect(g.live(SAM).map((e) => e.summary).sort()).toEqual(['Date night', 'Sam’s run']);
    await sync();
    await sync(sam);
    expect(await all()).toHaveLength(2);
  });
});

/* ─────────────────────────────── Disconnecting ─────────────────────────────── */

describe('disconnecting', () => {
  async function seeded(): Promise<{ made: CalendarEvent }> {
    g.put(CAL, timed('g1', 'From Google', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    g.calendar('holidays@group.example', 'UK holidays');
    g.share('alex@example.test', 'holidays@group.example', 'reader');
    g.put('holidays@group.example', { id: 'h1', summary: 'Bank holiday', start: { date: '2026-08-31' }, end: { date: '2026-09-01' } });
    await configure();
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }, { googleCalendarId: 'holidays@group.example' }]);
    const made = await create({ title: 'Made in Homewick', start: '2026-07-05T09:00:00.000Z', end: '2026-07-05T10:00:00.000Z', memberIds: [t.admin.id] });
    g.calls.length = 0;
    return { made };
  }

  it('by default keeps every event as an ordinary Homewick event and forgets the tokens', async () => {
    await seeded();
    const refreshToken = store().accountOf(t.admin.id)!.refreshToken;
    const res = await t.api('DELETE', '/api/gcal/connection');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, removedEvents: 0 });

    // Revoked at Google (best effort) and gone from the database.
    const [revoke] = g.callsTo('POST', /oauth2\.googleapis\.com\/revoke$/);
    expect(revoke.form!.get('token')).toBe(refreshToken);
    for (const table of ['gcal_accounts', 'gcal_links', 'gcal_event_links', 'gcal_oauth_states']) {
      expect((t.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n).toBe(0);
    }
    const status = (await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body;
    expect(status).toMatchObject({ connected: false, email: null, links: [] });

    const list = await all();
    expect(list.map((o) => [o.title, o.source])).toEqual([
      ['From Google', 'local'],
      ['Made in Homewick', 'local'],
      ['Bank holiday', 'local'], // was read-only; now an ordinary event
    ]);
    // Google itself is left as it was, and nothing more is sent there.
    expect(writes()).toHaveLength(0);
    g.calls.length = 0;
    expect((await t.api('PATCH', `/api/events/${list[0].id}`, { title: 'Now only in Homewick' })).status).toBe(200);
    await settle();
    await engine().syncAll();
    expect(g.calls).toHaveLength(0);
    expect(g.live(CAL)).toHaveLength(2);
  });

  it('with keepEvents=0 removes what came from Google but never what was made in Homewick', async () => {
    await seeded();
    const res = await t.api('DELETE', '/api/gcal/connection?keepEvents=0');
    expect(res.body).toEqual({ ok: true, removedEvents: 2 });
    expect((await all()).map((o) => o.title)).toEqual(['Made in Homewick']);
    expect(published).toContain('events');
    expect(writes()).toHaveLength(0);
    expect(g.live(CAL)).toHaveLength(2);
  });

  it('still disconnects when Google cannot be reached to revoke', async () => {
    await seeded();
    g.once((c) => /revoke$/.test(c.path), () => 'network');
    expect((await t.api('DELETE', '/api/gcal/connection')).status).toBe(200);
    expect(store().accountOf(t.admin.id)).toBeNull();
    expect((await t.api('DELETE', '/api/gcal/connection')).status).toBe(404);
  });

  it('re-attaches instead of duplicating when the same account is connected again', async () => {
    const { made } = await seeded();
    await t.api('DELETE', '/api/gcal/connection');
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }]);
    const list = await all();
    expect(list.map((o) => o.title)).toEqual(['From Google', 'Made in Homewick', 'Bank holiday']);
    expect(list.find((o) => o.title === 'Made in Homewick')!.id).toBe(made.id);
    expect(g.live(CAL)).toHaveLength(2);

    // And both are in step again.
    await t.api('PATCH', `/api/events/${made.id}`, { title: 'Made in Homewick, edited' });
    await settle();
    expect(g.live(CAL).map((e) => e.summary).sort()).toEqual(['From Google', 'Made in Homewick, edited']);
  });

  it('re-attaches an event Homewick sent to Google before 0.8.7 (marked hearthId)', async () => {
    const { made } = await seeded();
    await t.api('DELETE', '/api/gcal/connection');
    // The copy in Google as an earlier version made it.
    const copy = g.live(CAL).find((e) => e.summary === 'Made in Homewick')!;
    copy.extendedProperties = { private: { hearthId: made.id } };
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }]);
    const list = await all();
    expect(list.filter((o) => o.title === 'Made in Homewick').map((o) => o.id)).toEqual([made.id]);
    expect(g.live(CAL)).toHaveLength(2);
  });

  /** Disconnect, let something happen at Google, then connect the same account again. */
  async function reconnectAfter(change: () => void): Promise<void> {
    await t.api('DELETE', '/api/gcal/connection');
    change();
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }]);
  }
  const sentCopy = () => g.live(CAL).find((e) => e.summary === 'Made in Homewick')!;

  it('takes back a kept event by its UID after a change, but only on the calendar it was tied to', async () => {
    await seeded();
    const before = (await all()).find((o) => o.title === 'From Google')!;
    await t.api('DELETE', '/api/gcal/connection');
    // Another calendar holds an event with the same UID.
    g.share('alex@example.test', 'club@example.test', 'writer');
    g.put('club@example.test', timed('copy', 'Something else', '2026-07-03T10:00:00+01:00', '2026-07-03T11:00:00+01:00', { iCalUID: 'g1@google.example' }));
    await connect();
    await setLinks([{ googleCalendarId: 'club@example.test' }]);
    let list = await all();
    expect(list.find((o) => o.id === before.id)).toMatchObject({ title: 'From Google' });
    expect(list.map((o) => o.title)).toContain('Something else');

    // The calendar it came from, where it was renamed in the meantime.
    g.put(CAL, { id: 'g1', summary: 'Renamed meanwhile' }, Date.now() + HOUR);
    await setLinks([{ googleCalendarId: 'club@example.test' }, { googleCalendarId: CAL }]);
    list = await all();
    expect(list.find((o) => o.id === before.id)).toMatchObject({ title: 'Renamed meanwhile' });
    expect(list.map((o) => o.title)).not.toContain('From Google');
  });

  it('signs a copy sent before signing with its next update, so it is known again after a change', async () => {
    const { made } = await seeded();
    sentCopy().extendedProperties = { private: { homewickId: made.id } };
    await t.api('PATCH', `/api/events/${made.id}`, { title: 'Made in Homewick, moved' });
    await settle();
    const copy = g.live(CAL).find((e) => e.summary === 'Made in Homewick, moved')!;
    expect(copy.extendedProperties?.private).toMatchObject({ homewickId: made.id, homewickSig: expect.stringMatching(/^[\w-]{43}$/) });

    await reconnectAfter(() => g.put(CAL, { id: copy.id, summary: 'Renamed at Google' }, Date.now() + HOUR));
    const list = await all();
    expect(list.filter((o) => o.id === made.id).map((o) => o.title)).toEqual(['Renamed at Google']);
    expect(list).toHaveLength(3);
    expect(g.live(CAL)).toHaveLength(2);
  });

  it('signs what it sends, and takes a signed copy back even after its title changed at Google', async () => {
    const { made } = await seeded();
    expect(sentCopy().extendedProperties?.private).toMatchObject({ homewickId: made.id, homewickSig: expect.stringMatching(/^[\w-]{43}$/) });
    await reconnectAfter(() => g.put(CAL, { id: sentCopy().id, summary: 'Renamed at Google' }, Date.now() + HOUR));
    const list = await all();
    expect(list.find((o) => o.id === made.id)?.title).toBe('Renamed at Google');
    expect(list).toHaveLength(3);
  });

  it('keeps a Homewick event as it is when some other Google event names its id', async () => {
    const { made } = await seeded();
    const signature = sentCopy().extendedProperties!.private!.homewickSig!;
    await t.api('DELETE', '/api/gcal/connection');
    // Events on a shared calendar that name the Homewick event but are not its copy.
    g.share('alex@example.test', 'club@example.test', 'writer');
    g.put('club@example.test', timed('other-1', 'Something else', '2026-07-05T10:00:00+01:00', '2026-07-05T11:00:00+01:00', { extendedProperties: { private: { homewickId: made.id } } }), TODAY + 2 * HOUR);
    g.put('club@example.test', timed('other-2', 'And another', '2026-07-06T10:00:00+01:00', '2026-07-06T11:00:00+01:00', { extendedProperties: { private: { homewickId: made.id, homewickSig: signature } } }), TODAY + 2 * HOUR);
    await connect();
    await setLinks([{ googleCalendarId: 'club@example.test' }]);
    const list = await all();
    expect(list.find((o) => o.id === made.id)).toMatchObject({ title: 'Made in Homewick' });
    expect(list.map((o) => o.title)).toEqual(expect.arrayContaining(['Made in Homewick', 'Something else', 'And another']));
    // Deleting it at Google removes only what came from there.
    g.remove('club@example.test', 'other-1');
    g.remove('club@example.test', 'other-2');
    await sync();
    expect((await all()).find((o) => o.id === made.id)).toBeDefined();
  });

  it('takes back an unsigned copy from before only when it still matches, on a calendar synced both ways', async () => {
    const { made } = await seeded();
    const unsign = (extra: Partial<GoogleEvent> = {}) => {
      const copy = sentCopy();
      copy.extendedProperties = { private: { homewickId: made.id } };
      Object.assign(copy, { created: new Date(TODAY - HOUR).toISOString() }, extra);
    };
    await reconnectAfter(() => unsign());
    expect((await all()).filter((o) => o.title === 'Made in Homewick').map((o) => o.id)).toEqual([made.id]);

    // Changed at Google, so no longer a match: it comes in as an event of its own.
    await reconnectAfter(() => unsign({ summary: 'Something else' }));
    let list = await all();
    expect(list.find((o) => o.id === made.id)?.title).toBe('Made in Homewick');
    expect(list.find((o) => o.title === 'Something else')!.id).not.toBe(made.id);
  });

  it('does not take back an unsigned copy made after signing began, or on a calendar it only reads', async () => {
    const { made } = await seeded();
    const copyOf = (id: string, created: number) =>
      timed(id, 'Made in Homewick', made.start, made.end, { extendedProperties: { private: { homewickId: made.id } }, created: new Date(created).toISOString() });
    await t.api('DELETE', '/api/gcal/connection');
    g.share('alex@example.test', 'new@example.test', 'owner');
    g.share('alex@example.test', 'read@example.test', 'reader');
    g.put('new@example.test', copyOf('later', TODAY + 3 * 24 * HOUR));
    g.put('read@example.test', copyOf('readonly', TODAY - HOUR));
    await connect();
    await setLinks([{ googleCalendarId: 'new@example.test' }, { googleCalendarId: 'read@example.test' }]);
    const same = (await all()).filter((o) => o.title === 'Made in Homewick');
    expect(same).toHaveLength(3);
    expect(same.filter((o) => o.id === made.id)).toHaveLength(1);
  });

  it('keeps what was there when a calendar’s repeats would take too long to work through', async () => {
    await ready();
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await sync();
    for (let i = 0; i < 40; i++) {
      g.put(CAL, timed(`r${i}`, `Again ${i}`, `1900-01-01T10:${String(i).padStart(2, '0')}:00Z`, `1900-01-01T11:00:00Z`, { recurrence: ['RRULE:FREQ=DAILY;COUNT=99999'] }));
    }
    const status = await sync();
    expect(status.links[0].lastError).toMatch(/more repeating events than Homewick can work through/);
    expect((await all()).map((o) => o.title)).toEqual(['Dentist']);
  }, 30_000);

  it('leaves such a calendar for a day, unless someone presses Sync now', async () => {
    await ready();
    for (let i = 0; i < 40; i++) {
      g.put(CAL, timed(`r${i}`, `Again ${i}`, `1900-01-01T10:${String(i).padStart(2, '0')}:00Z`, `1900-01-01T11:00:00Z`, { recurrence: ['RRULE:FREQ=DAILY;COUNT=99999'] }));
    }
    const listings = () => g.callsTo('GET', /\/events$/).length;
    await engine().syncAll();
    expect(listings()).toBe(1);
    expect(store().links()[0].lastError).toMatch(/more repeating events than Homewick can work through/);
    for (let hour = 1; hour <= 3; hour++) {
      vi.setSystemTime(TODAY + hour * HOUR);
      await engine().syncAll();
    }
    expect(listings()).toBe(1);
    await sync();
    expect(listings()).toBe(2);
    vi.setSystemTime(TODAY + 28 * HOUR);
    await engine().syncAll();
    expect(listings()).toBe(3);

    // Once it can be worked through again, it is synced as often as any other.
    for (let i = 0; i < 40; i++) g.remove(CAL, `r${i}`);
    await sync();
    await engine().syncAll();
    await engine().syncAll();
    expect(listings()).toBe(6);
  }, 60_000);

  it('removes a calendar’s events when it is unticked, leaving Google alone', async () => {
    await seeded();
    const status = await setLinks([{ googleCalendarId: CAL }]);
    expect(status.links.map((l) => l.googleCalendarId)).toEqual([CAL]);
    expect((await all()).map((o) => o.title)).toEqual(['From Google', 'Made in Homewick']);
    expect(writes()).toHaveLength(0);
    expect(g.live('holidays@group.example')).toHaveLength(1);
  });

  it('drops the connection with the member', async () => {
    await configure();
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    g.share('sam@example.test', 'sam@example.test', 'owner', true);
    await connect(as(adult.cookie), 'sam@example.test');
    await setLinks([{ googleCalendarId: 'sam@example.test', pushTarget: true }], as(adult.cookie));
    const refreshToken = store().accountOf(adult.member.id)!.refreshToken;
    const alexToken = store().accountOf(t.admin.id)?.refreshToken ?? null;
    g.calls.length = 0;
    expect((await t.api('DELETE', `/api/members/${adult.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    expect(store().accounts()).toEqual([]);
    expect(store().links()).toEqual([]);
    // Google is told to forget Sam's token (read just before his row went), and only his.
    await settle();
    const revokes = g.callsTo('POST', /oauth2\.googleapis\.com\/revoke$/);
    expect(revokes.map((c) => c.form!.get('token'))).toEqual([refreshToken]);
    expect(revokes.map((c) => c.form!.get('token'))).not.toContain(alexToken);
  });

  it('still removes the member when Google cannot be reached to revoke their token', async () => {
    await configure();
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    g.share('sam@example.test', 'sam@example.test', 'owner', true);
    await connect(as(adult.cookie), 'sam@example.test');
    g.once((c) => /revoke$/.test(c.path), () => 'network');
    expect((await t.api('DELETE', `/api/members/${adult.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    await settle();
    expect(store().accounts()).toEqual([]);
    expect((await t.api<{ id: string }[]>('GET', '/api/members')).body.map((m) => m.id)).not.toContain(adult.member.id);
  });
});

/* ─────────────────────── A grown-up who is made a child ─────────────────────── */

describe('a grown-up made a child', () => {
  const HOME = 'sam@example.test';
  let sam: { member: { id: string }; cookie: string };

  async function connected(): Promise<void> {
    await configure();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    g.share(HOME, HOME, 'owner', true);
    g.put(HOME, timed('s1', 'Sam at the dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await connect(as(sam.cookie), HOME);
    await sendOn(as(sam.cookie));
    await setLinks([{ googleCalendarId: HOME, pushTarget: true, pushFamilyEvents: true }], as(sam.cookie));
    await create({ title: 'Family picnic', start: '2026-07-05T09:00:00.000Z', end: '2026-07-05T10:00:00.000Z', memberIds: [] });
    expect(g.live(HOME).map((e) => e.summary).sort()).toEqual(['Family picnic', 'Sam at the dentist']);
    g.calls.length = 0;
  }
  const makeChild = async () => {
    const res = await t.api('PATCH', `/api/members/${sam.member.id}`, { role: 'child', parentPin: TEST_PIN });
    expect(res.status).toBe(200);
    await settle();
  };
  const rows = () => ['gcal_accounts', 'gcal_links', 'gcal_event_links', 'gcal_oauth_states'].map((table) => (t.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
  const notices = () => t.app.db.prepare("SELECT member_id AS member, body FROM notifications WHERE title = 'Google Calendar disconnected'").all() as { member: string; body: string }[];

  it('has their connection ended at once, keeps the events, and they and the admins are told', async () => {
    await connected();
    const refreshToken = store().accountOf(sam.member.id)!.refreshToken;
    await makeChild();
    expect(rows()).toEqual([0, 0, 0, 0]);
    expect(g.callsTo('POST', /oauth2\.googleapis\.com\/revoke$/).map((c) => c.form!.get('token'))).toEqual([refreshToken]);
    expect((await all()).map((o) => [o.title, o.source])).toEqual([
      ['Sam at the dentist', 'local'],
      ['Family picnic', 'local'],
    ]);

    // Neither direction: a change at Google is not brought in, and a change here is not sent.
    g.calls.length = 0;
    g.put(HOME, { id: 's1', summary: 'Changed at Google' });
    const [dentist] = await all();
    expect((await t.api('PATCH', `/api/events/${dentist!.id}`, { title: 'Changed here' })).status).toBe(200);
    await settle();
    await engine().syncAll();
    expect(g.calls).toHaveLength(0);
    expect((await all()).map((o) => o.title)).toEqual(['Changed here', 'Family picnic']);
    expect(g.live(HOME)).toHaveLength(2);

    const told = notices();
    expect(told.map((n) => n.member).sort()).toEqual([sam.member.id, t.admin.id].sort());
    expect(told[0]!.body).toBe('Sam is now a child, so their Google Calendar was disconnected. Events already copied stay.');
  });

  it('ends a connection still held for a child at the next sync, before anything is sent or read', async () => {
    await connected();
    t.app.db.prepare("UPDATE members SET role = 'child' WHERE id = ?").run(sam.member.id);
    // Any change to the family makes the list be read again.
    await t.addMember({ name: 'Jo', role: 'adult' });
    g.calls.length = 0;
    await expect(engine().accessToken(store().accountOf(sam.member.id)!.id)).rejects.toThrow();
    await engine().syncAll();
    await settle();
    expect(rows()).toEqual([0, 0, 0, 0]);
    expect(g.calls.map((c) => c.path)).toEqual(['oauth2.googleapis.com/revoke']);
  });

  it('cannot finish a connection when the change lands while Google is answering', async () => {
    await configure();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const { state } = await startConnect(as(sam.cookie));
    g.once(
      (c) => c.path === 'oauth2.googleapis.com/token',
      async () => {
        await makeChild();
        return json(200, { access_token: 'fake-access-late', expires_in: 3600, refresh_token: 'fake-refresh-late', scope: g.nextScope, id_token: idToken(HOME) });
      },
    );
    const res = await callback(`state=${state}&code=fake-code`);
    expect(res.headers.location).toContain('google=error');
    expect(store().accounts()).toEqual([]);
    expect(g.callsTo('POST', /oauth2\.googleapis\.com\/revoke$/).map((c) => c.form!.get('token'))).toEqual(['fake-refresh-late']);
  });
});

/* ───────────────────────────── Mapping, on its own ───────────────────────────── */

describe('mapping', () => {
  const tz = 'Europe/London';

  it('strips Google’s HTML from descriptions', () => {
    expect(plainText('Bring <b>boots</b><br>and a coat &amp; hat')).toBe('Bring boots\nand a coat & hat');
    expect(plainText('<ul><li>One</li><li>Two</li></ul>')).toBe('• One\n• Two\n');
    expect(plainText('Plain 2 < 3')).toBe('Plain 2 < 3');
  });

  it('reads very long, untidy descriptions quickly', () => {
    const began = performance.now();
    expect(plainText(`&amp;${'<'.repeat(100_000)}`)).toBe(`&${'<'.repeat(100_000)}`);
    expect(plainText(`&amp;${'<a'.repeat(50_000)}`)).toBe(`&${'<a'.repeat(50_000)}`);
    expect(plainText(`&amp;${' '.repeat(100_000)}x`)).toHaveLength(100_002);
    for (let i = 0; i < 200; i++) {
      const draft = fromGoogle({ id: `x${i}`, start: { date: '2026-07-01' }, description: `&amp;${'<'.repeat(8000)}${'long '.repeat(20_000)}` }, tz)!;
      expect(draft.description).toHaveLength(5000);
    }
    expect(performance.now() - began).toBeLessThan(3000);
  });

  it('passes over an excluded date that is no date at all', () => {
    const lines = ['RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:99999999T000000', 'EXDATE:20260231T090000Z', 'EXDATE:20260702T080000Z', 'EXDATE:20260704T990000'];
    const draft = fromGoogle({ ...timed('x', 'Club', '2026-07-01T09:00:00+01:00', '2026-07-01T10:00:00+01:00'), recurrence: lines }, tz)!;
    expect(draft.exdates).toEqual(['2026-07-02T08:00:00.000Z']);
    const allDay = fromGoogle({ id: 'y', start: { date: '2026-07-01' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=5', 'EXDATE;VALUE=DATE:99999999,20261301,20260703'] }, tz)!;
    expect(allDay.exdates).toEqual(['2026-07-03']);
  });

  it('skips events it cannot place', () => {
    expect(fromGoogle({ id: 'x', summary: 'No start' }, tz)).toBeNull();
    expect(fromGoogle({ id: 'x', start: { date: '2026-02-30' } }, tz)).toBeNull();
    expect(fromGoogle({ id: 'x', start: { dateTime: 'yesterday' } }, tz)).toBeNull();
    expect(fromGoogle({ id: 'x', start: { date: '2026-07-01' } }, tz)).toMatchObject({ title: '(No title)', allDay: true, start: '2026-07-01', end: '2026-07-01' });
  });

  it('keeps a repeat in its own zone when that is not the household’s', () => {
    const draft = fromGoogle(
      { id: 'x', summary: 'Stand-up', start: { dateTime: '2026-07-01T09:00:00-04:00', timeZone: 'America/New_York' }, end: { dateTime: '2026-07-01T09:15:00-04:00', timeZone: 'America/New_York' }, recurrence: ['RRULE:FREQ=DAILY;COUNT=5', 'EXDATE:20260702T130000Z'] },
      tz,
    )!;
    expect(draft).toMatchObject({ rrule: 'FREQ=DAILY;COUNT=5', tz: 'America/New_York', exdates: ['2026-07-02T13:00:00.000Z'] });
    const body = toGoogle(draft, tz);
    expect(body.start).toEqual({ dateTime: '2026-07-01T13:00:00.000Z', timeZone: 'America/New_York', date: null });
    expect(body.recurrence).toEqual(['RRULE:FREQ=DAILY;COUNT=5', 'EXDATE;TZID=America/New_York:20260702T090000']);
  });

  it('round-trips a rule’s end date between Google’s UTC and Homewick’s wall clock', () => {
    const draft = fromGoogle({ ...timed('x', 'Club', '2026-06-02T09:00:00+01:00', '2026-06-02T10:00:00+01:00'), recurrence: ['RRULE:FREQ=WEEKLY;UNTIL=20260728T080000Z'] }, tz)!;
    expect(draft.rrule).toBe('FREQ=WEEKLY;UNTIL=20260728T090000Z');
    expect(toGoogle(draft, tz).recurrence).toEqual(['RRULE:FREQ=WEEKLY;UNTIL=20260728T080000Z']);
  });
});

describe('many changed dates of one repeating event', () => {
  it('saves the series once for all of them', async () => {
    await ready();
    g.put(CAL, timed('s', 'Practice', '2026-06-01T17:00:00+01:00', '2026-06-01T18:00:00+01:00', { recurrence: ['RRULE:FREQ=DAILY'] }));
    await sync();
    const [master] = await occurrences('2026-06-01', '2026-06-01');
    t.app.db.exec(`CREATE TEMP TABLE saves (id TEXT); CREATE TEMP TRIGGER count_saves AFTER UPDATE ON calendar_events BEGIN INSERT INTO saves VALUES (new.id); END`);
    for (let i = 0; i < 60; i++) {
      const day = new Date(Date.UTC(2026, 5, 2 + i)).toISOString().slice(0, 10);
      g.put(CAL, { id: `s_${i}`, status: 'cancelled', recurringEventId: 's', originalStartTime: { dateTime: `${day}T17:00:00+01:00` } });
    }
    await sync();
    expect((t.app.db.prepare('SELECT COUNT(*) AS n FROM saves WHERE id = ?').get(master!.id) as { n: number }).n).toBe(1);
    expect(await occurrences('2026-06-01', '2026-08-01')).toHaveLength(2);
  });
});

describe('the same invitation on two linked calendars', () => {
  const KIT = 'kit@example.test';
  const invite = (id: string) => timed(id, 'School play', '2026-07-01T18:00:00+01:00', '2026-07-01T20:00:00+01:00', { iCalUID: 'play@example.test' });
  let kit: Api;
  let kitId: string;

  beforeEach(async () => {
    const child = await t.addMember({ name: 'Kit', role: 'child' });
    kit = as(child.cookie);
    kitId = child.member.id;
    g.share('alex@example.test', KIT, 'owner');
    await ready();
    await setLinks([
      { googleCalendarId: CAL, pushTarget: true, memberIds: [t.admin.id] },
      { googleCalendarId: KIT, memberIds: [kitId] },
    ]);
  });

  it('shows the child on the event without letting them change or delete it', async () => {
    g.put(CAL, invite('mine'));
    await sync();
    g.put(KIT, invite('theirs'));
    await sync();

    const [event] = await all();
    expect(event).toMatchObject({ source: 'local', memberIds: [t.admin.id, kitId], seeOnlyIds: [kitId] });
    expect((await kit('PATCH', `/api/events/${event!.id}`, { title: 'Cancelled' })).status).toBe(403);
    expect((await kit('DELETE', `/api/events/${event!.id}`)).status).toBe(403);

    // A grown-up saving the event as it is changes nothing about that…
    expect((await t.api('PATCH', `/api/events/${event!.id}`, { memberIds: [t.admin.id, kitId] })).status).toBe(200);
    expect((await kit('DELETE', `/api/events/${event!.id}`)).status).toBe(403);
    // …but one who takes the child off and adds them again has chosen to.
    await t.api('PATCH', `/api/events/${event!.id}`, { memberIds: [t.admin.id] });
    await t.api('PATCH', `/api/events/${event!.id}`, { memberIds: [t.admin.id, kitId] });
    expect((await kit('PATCH', `/api/events/${event!.id}`, { title: 'School play (Kit)' })).status).toBe(200);
    await settle();
  });

  it('does the same for an event made in Homewick and sent to Google', async () => {
    const made = await create({ title: 'Family meal', start: '2026-07-02T18:00:00.000Z', end: '2026-07-02T19:00:00.000Z', memberIds: [t.admin.id] });
    const [sent] = g.live(CAL);
    g.put(KIT, { ...invite('copy'), iCalUID: sent!.iCalUID });
    await sync();
    expect((await all()).find((o) => o.id === made.id)).toMatchObject({ memberIds: [t.admin.id, kitId], seeOnlyIds: [kitId] });
    expect((await kit('DELETE', `/api/events/${made.id}`)).status).toBe(403);
  });

  it('leaves a child who was already named able to change it', async () => {
    g.put(KIT, invite('theirs'));
    await sync();
    g.put(CAL, invite('mine'));
    await sync();
    const [event] = await all();
    expect(event!.memberIds).toEqual([kitId, t.admin.id]);
    expect(event!.seeOnlyIds).toEqual([t.admin.id]);
  });
});

/* ─────────────── Import, the "send to Google" switch, clashes and health ─────────────── */

async function displayCookie(): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

const gcalHealth = async () => {
  const res = await t.api<{ name: string; status: string; message: string | null; verified: boolean; lastSuccessAt: string | null; detail: Record<string, unknown> }[]>('GET', '/api/admin/integrations');
  expect(res.status).toBe(200);
  return res.body.find((h) => h.name === 'gcal')!;
};

describe('sending to Google is a separate switch, off by default', () => {
  it('never writes to Google until the member turns it on, even with a calendar marked for new events', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await configure();
    await connect();
    const status = await setLinks([{ googleCalendarId: CAL, pushTarget: true }]);
    expect(status.sendToGoogle).toBe(false);
    g.calls.length = 0;

    // Events from Google are read-only: an edit could not go back, so it is not allowed.
    const [fromGoogle] = await all();
    expect(fromGoogle).toMatchObject({ title: 'Dentist', source: 'feed' });
    expect((await t.api('PATCH', `/api/events/${fromGoogle.id}`, { title: 'Changed' })).status).toBe(403);
    expect((await t.api('DELETE', `/api/events/${fromGoogle.id}`)).status).toBe(403);

    // Events made in Homewick stay in Homewick.
    const made = await create({ title: 'Made in Homewick', start: '2026-07-05T09:00:00.000Z', end: '2026-07-05T10:00:00.000Z', memberIds: [t.admin.id] });
    await t.api('PATCH', `/api/events/${made.id}`, { title: 'Made in Homewick, edited' });
    await t.api('DELETE', `/api/events/${made.id}`);
    await sync();
    expect(writes()).toHaveLength(0);
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Dentist']);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(0);
  });

  it('turning it on makes Google events editable and sends edits; turning it off drops what was waiting', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await configure();
    await connect();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true }]);
    let clock = Date.now();
    gcalState(t.app).now = () => clock;

    const on = await sendOn();
    expect(on.sendToGoogle).toBe(true);
    const [event] = await all();
    expect(event.source).toBe('local');
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    expect(g.event(CAL, 'g1')!.summary).toBe('Dentist (Alex)');

    // An edit that cannot get through yet (Google is down) is waiting…
    g.once((c) => c.method === 'PATCH', () => 'network');
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Never sent' });
    await settle();
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.pendingChanges).toBe(1);

    // …and is dropped when the switch goes off. Nothing more reaches Google; the event is read-only again.
    const off = await sendOn(t.api, false);
    expect(off).toMatchObject({ sendToGoogle: false, pendingChanges: 0 });
    g.calls.length = 0;
    clock += 60 * 60_000;
    await engine().drain();
    expect(writes()).toHaveLength(0);
    expect(g.event(CAL, 'g1')!.summary).toBe('Dentist (Alex)');
    expect((await all())[0]).toMatchObject({ title: 'Never sent', source: 'feed' });
  });

  it('brings connections made before the switch existed into line at start-up', async () => {
    await ready();
    g.put(CAL, timed('g1', 'From Google', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await sync();
    expect((await all())[0].source).toBe('local');
    // What the migration leaves behind: the column defaults to off. Start-up then applies it.
    t.app.db.prepare('UPDATE gcal_accounts SET send_to_google = 0').run();
    engine().applySendMode(store().accountOf(t.admin.id)!.id);
    expect((await all())[0].source).toBe('feed');
  });

  it('a different Google account starts with sending off again', async () => {
    await ready();
    await t.api('DELETE', '/api/gcal/connection');
    g.share('other@example.test', 'other@example.test', 'owner', true);
    await connect(t.api, 'other@example.test');
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.sendToGoogle).toBe(false);
  });

  it('only grown-ups with a connection can change it; children, the wall display and strangers cannot', async () => {
    await configure();
    const child = await t.addMember({ name: 'Finn', role: 'child' });
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const display = await displayCookie();
    for (const [method, url] of [
      ['PUT', '/api/gcal/options'],
      ['POST', '/api/gcal/import'],
      ['POST', '/api/gcal/conflicts/dismiss'],
    ] as const) {
      expect((await as(child.cookie)(method, url, {})).status, `${method} ${url} as child`).toBe(403);
      expect((await as(display)(method, url, {})).status, `${method} ${url} as display`).toBe(403);
      expect((await t.app.inject({ method, url, payload: {} })).statusCode, `${method} ${url} signed out`).toBe(401);
      expect((await as(adult.cookie)(method, url, {})).status, `${method} ${url} not connected`).toBe(409);
    }
    // The child's status never says they could connect.
    expect((await as(child.cookie)<GoogleSyncStatus>('GET', '/api/gcal/status')).body).toMatchObject({ canConnect: false, connected: false, sendToGoogle: false });
    // Someone else's switch cannot be reached: the options belong to the caller's own connection only.
    await connect();
    expect((await t.api('PUT', '/api/gcal/options', { sendToGoogle: true, memberId: adult.member.id })).status).toBe(400);
  });

  it('records turning it on in the activity log for grown-ups only', async () => {
    await configure();
    await connect();
    await sendOn();
    const child = await t.addMember({ name: 'Finn', role: 'child' });
    const adultView = await t.api<{ entries: { summary: string; module: string }[] }>('GET', '/api/activity?module=gcal');
    if (adultView.status === 404) return; // activity log not built in this checkout
    expect(adultView.body.entries.map((e) => e.summary)).toContain('Alex turned on sending Homewick changes to Google');
    expect(JSON.stringify(adultView.body)).not.toMatch(/fake-(access|refresh)|fake-client-secret/);
    const childView = await as(child.cookie)<{ entries: { summary: string }[] }>('GET', '/api/activity?module=gcal');
    expect(childView.body.entries ?? []).toEqual([]);
  });
});

describe('before sending to Google is switched on: what would leave, and a confirm', () => {
  const inDays = (days: number, hour = 10) => {
    const d = new Date(Date.now() + days * 86_400_000);
    d.setUTCHours(hour, 0, 0, 0);
    return d.toISOString();
  };
  const at = (days: number) => ({ start: inDays(days), end: inDays(days, 11) });

  it('is off for a new connection, and an API call cannot switch it on without confirming', async () => {
    await configure();
    await connect();
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.sendToGoogle).toBe(false);
    expect(t.app.db.prepare('SELECT send_to_google AS on_ FROM gcal_accounts').get()).toEqual({ on_: 0 });

    for (const body of [{ sendToGoogle: true }, { sendToGoogle: true, confirmSendToGoogle: false }]) {
      const res = await t.api<{ error: string }>('PUT', '/api/gcal/options', body);
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('confirm_required');
    }
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.sendToGoogle).toBe(false);
    expect(t.app.db.prepare('SELECT send_to_google AS on_ FROM gcal_accounts').get()).toEqual({ on_: 0 });

    // Confirmed, it goes on (and is recorded); switching off never needs confirming.
    expect((await t.api<GoogleSyncStatus>('PUT', '/api/gcal/options', { sendToGoogle: true, confirmSendToGoogle: true })).body.sendToGoogle).toBe(true);
    expect((await t.api<GoogleSyncStatus>('PUT', '/api/gcal/options', { sendToGoogle: false })).body.sendToGoogle).toBe(false);
    // Changing only the import range is not switching anything on.
    expect((await t.api('PUT', '/api/gcal/options', { importFutureMonths: 6 })).status).toBe(200);
  });

  it('the preview lists exactly what the sync then sends, by the same rule', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    g.put(CAL, timed('g1', 'From Google', inDays(3), inDays(3, 11)));
    await configure();
    await connect();
    await setLinks([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true }]);

    const made = [
      await create({ title: 'Alex only', ...at(2), memberIds: [t.admin.id] }),
      await create({ title: 'Mia’s dentist with Alex', ...at(4), memberIds: [t.admin.id, mia.member.id] }),
      await create({ title: 'Whole family', ...at(6), memberIds: [] }),
      await create({ title: 'Sam only', ...at(8), memberIds: [sam.member.id] }),
      await create({ title: 'Mia only', ...at(9), memberIds: [mia.member.id] }),
    ];
    // Sending is off: nothing has gone.
    expect(writes()).toHaveLength(0);

    const preview = await t.api<GoogleSendPreview>('GET', '/api/gcal/send-preview');
    expect(preview.status).toBe(200);
    expect(preview.body.target).toMatchObject({ googleCalendarId: CAL, wholeFamily: true });
    expect(preview.body.twoWayCalendars).toEqual([CAL]);
    expect(preview.body.total).toBe(3);
    expect(preview.body.events.map((e) => e.title)).toEqual(['Alex only', 'Mia’s dentist with Alex', 'Whole family']);
    expect(preview.body.events.find((e) => e.title === 'Mia’s dentist with Alex')!.others).toBe(1);

    // Asking about whole-family events off: the family one drops out.
    const narrower = await t.api<GoogleSendPreview>('GET', `/api/gcal/send-preview?calendar=${encodeURIComponent(CAL)}&family=0`);
    expect(narrower.body.events.map((e) => e.title)).toEqual(['Alex only', 'Mia’s dentist with Alex']);

    // Switch on (confirmed), then touch every event made in Homewick: Google receives exactly the preview's list.
    await sendOn();
    for (const e of made) await t.api('PATCH', `/api/events/${e.id}`, { description: 'touched' });
    await settle();
    await engine().drain();
    const sent = g.live(CAL).map((e) => e.summary).filter((title) => title !== 'From Google').sort();
    expect(sent).toEqual(preview.body.events.map((e) => e.title).sort());

    // The activity history says who switched it on, and how many events matched when they confirmed.
    const log = await t.api<{ entries: { summary: string; changes?: { field: string; to: string | null }[] }[] }>('GET', '/api/activity?module=gcal');
    if (log.status !== 404) {
      const entry = log.body.entries.find((e) => e.summary === 'Alex turned on sending Homewick changes to Google')!;
      expect(entry.changes).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'Upcoming events matching, when confirmed', to: '3' })]));
    }
  });

  it('with no calendar for new events yet, the preview is empty and says so', async () => {
    await configure();
    await connect();
    await setLinks([{ googleCalendarId: CAL }]);
    await create({ title: 'Alex only', ...at(2), memberIds: [t.admin.id] });
    const preview = await t.api<GoogleSendPreview>('GET', '/api/gcal/send-preview');
    expect(preview.body).toMatchObject({ target: null, events: [], total: 0, twoWayCalendars: [CAL] });
  });

  it('while on, a calendar newly taking new or whole-family Homewick events needs confirming too', async () => {
    await configure();
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL }]);
    const put = (links: unknown[], confirmSend?: boolean) => t.api<{ error?: string }>('PUT', '/api/gcal/links', { links, ...(confirmSend === undefined ? {} : { confirmSend }) });

    const refused = await put([{ googleCalendarId: CAL, pushTarget: true }]);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('confirm_required');
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.links[0]).toMatchObject({ pushTarget: false });
    expect((await put([{ googleCalendarId: CAL, pushTarget: true }], true)).status).toBe(200);

    expect((await put([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true }])).status).toBe(409);
    expect((await put([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true }], true)).status).toBe(200);
    // Narrowing, or saving without widening, needs nothing.
    expect((await put([{ googleCalendarId: CAL, pushTarget: true, pushFamilyEvents: true, categoryId: 'cat-work' }])).status).toBe(200);
    expect((await put([{ googleCalendarId: CAL, pushTarget: false }])).status).toBe(200);
  });
});

describe('the import', () => {
  beforeEach(async () => {
    await configure();
    await connect();
  });

  it('covers 3 months back to 12 ahead by default, and a chosen range when changed', async () => {
    g.put(CAL, timed('past', 'Two months ago', '2026-03-20T10:00:00+00:00', '2026-03-20T11:00:00+00:00'));
    g.put(CAL, timed('soon', 'Next month', '2026-06-20T10:00:00+01:00', '2026-06-20T11:00:00+01:00'));
    g.put(CAL, timed('far', 'In 14 months', '2027-07-20T10:00:00+01:00', '2027-07-20T11:00:00+01:00'));
    const status = await setLinks([{ googleCalendarId: CAL }]);
    expect(status.importRange).toEqual({ pastMonths: 3, futureMonths: 12 });
    const [list] = g.callsTo('GET', /\/events$/);
    expect(list.url.searchParams.get('timeMin')).toBe('2026-02-20T12:00:00.000Z');
    expect(list.url.searchParams.get('timeMax')).toBe('2027-05-20T12:00:00.000Z');

    const res = await t.api<GoogleSyncStatus>('PUT', '/api/gcal/options', { importPastMonths: 1, importFutureMonths: 18 });
    expect(res.status).toBe(200);
    expect(res.body.importRange).toEqual({ pastMonths: 1, futureMonths: 18 });
    g.calls.length = 0;
    const imported = await t.api<{ added: number; checked: number; failed: string[]; status: GoogleSyncStatus }>('POST', '/api/gcal/import', {});
    expect(imported.status).toBe(200);
    const [again] = g.callsTo('GET', /\/events$/);
    expect(again.url.searchParams.get('timeMin')).toBe('2026-04-20T12:00:00.000Z');
    expect(again.url.searchParams.get('timeMax')).toBe('2027-11-20T12:00:00.000Z');
    expect(again.url.searchParams.has('syncToken')).toBe(false);
    expect(imported.body).toMatchObject({ added: 1, failed: [] });
    expect((await occurrences('2026-01-01', '2028-01-01')).map((o) => o.title)).toEqual(['Two months ago', 'Next month', 'In 14 months']);

    // Out-of-range or unknown values are refused.
    for (const body of [{ importPastMonths: 25 }, { importFutureMonths: 0 }, { importFutureMonths: 37 }, { importPastMonths: 1.5 }, { sendToGoogle: 'yes' }]) {
      expect((await t.api('PUT', '/api/gcal/options', body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it('never doubles events: re-running, or import plus the regular sync', async () => {
    g.put(CAL, timed('g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    g.put(CAL, { ...timed('series', 'Swimming', '2026-06-02T09:00:00+01:00', '2026-06-02T10:00:00+01:00'), recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] });
    // A moved occurrence and a cancelled one.
    g.put(CAL, timed('series_20260609T080000Z', 'Swimming gala', '2026-06-09T14:00:00+01:00', '2026-06-09T15:00:00+01:00', { recurringEventId: 'series', originalStartTime: { dateTime: '2026-06-09T09:00:00+01:00', timeZone: 'Europe/London' } }));
    g.put(CAL, { id: 'series_20260616T080000Z', status: 'cancelled', recurringEventId: 'series', originalStartTime: { dateTime: '2026-06-16T09:00:00+01:00', timeZone: 'Europe/London' } });
    // The same invitation is on a second calendar the member also links (same iCalUID, different event id).
    g.calendar('family@group.example', 'Family');
    g.share('alex@example.test', 'family@group.example', 'reader');
    g.put('family@group.example', timed('copy-of-g1', 'Dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00', { iCalUID: 'g1@google.example' }));
    await setLinks([{ googleCalendarId: CAL }, { googleCalendarId: 'family@group.example' }]);

    const expected = [
      ['Swimming', '2026-06-02T08:00:00.000Z'],
      ['Swimming gala', '2026-06-09T13:00:00.000Z'],
      ['Swimming', '2026-06-23T08:00:00.000Z'],
      ['Dentist', '2026-07-01T09:00:00.000Z'],
    ];
    const shown = async () => (await occurrences('2026-05-01', '2026-08-01')).map((o) => [o.title, o.occurrenceStart]);
    expect(await shown()).toEqual(expected);
    const rows = () => (t.app.db.prepare('SELECT COUNT(*) AS n FROM calendar_events').get() as { n: number }).n;
    const eventCount = rows();

    for (let i = 0; i < 2; i++) {
      const res = await t.api<{ added: number; checked: number }>('POST', '/api/gcal/import', {});
      expect(res.status).toBe(200);
      expect(res.body.added).toBe(0);
      expect(res.body.checked).toBe(5);
    }
    await sync();
    expect(await shown()).toEqual(expected);
    expect(rows()).toBe(eventCount);

    // A change at Google arrives once through the regular sync, and a later import does not step back or double it.
    g.put(CAL, { id: 'g1', summary: 'Dentist (moved)' }, Date.now() + HOUR);
    await sync();
    await t.api('POST', '/api/gcal/import', {});
    expect((await shown()).filter(([title]) => String(title).startsWith('Dentist'))).toEqual([['Dentist (moved)', '2026-07-01T09:00:00.000Z']]);
    expect(rows()).toBe(eventCount);

    // A cancellation at Google removes the event, and re-importing does not bring it back.
    g.remove(CAL, 'g1');
    g.remove('family@group.example', 'copy-of-g1');
    await sync();
    await t.api('POST', '/api/gcal/import', {});
    expect((await shown()).some(([title]) => String(title).startsWith('Dentist'))).toBe(false);
  });

  it('needs a linked calendar, and says when Google cannot be reached', async () => {
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(400);
    await setLinks([{ googleCalendarId: CAL }]);
    g.once((c) => c.method === 'GET' && /\/events$/.test(c.path), () => 'network');
    const res = await t.api<{ added: number; failed: string[] }>('POST', '/api/gcal/import', {});
    expect(res.status).toBe(200);
    expect(res.body.failed).toHaveLength(1);
    expect(res.body.failed[0]).toMatch(/couldn't reach Google/);
  });
});

describe('clashes are shown, with which version was kept', () => {
  async function seeded(): Promise<{ event: CalendarEvent; googleId: string }> {
    await ready();
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    return { event, googleId: g.live(CAL)[0].id };
  }
  const status = async () => (await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body;

  it('records Google’s newer change winning, and Homewick’s', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, summary: 'Dentist — rescheduled' }, Date.now() + HOUR);
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    expect((await status()).conflicts).toMatchObject([{ eventId: event.id, title: 'Dentist — rescheduled', kept: 'google', kind: 'changed' }]);

    g.put(CAL, { id: googleId, summary: 'Old Google edit' }, Date.now() - HOUR);
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Homewick is newer' });
    await settle();
    const after = (await status()).conflicts!;
    expect(after.map((c) => [c.kept, c.title])).toEqual([
      ['hearth', 'Homewick is newer'],
      ['google', 'Dentist — rescheduled'],
    ]);

    // Dismissing one, then the rest.
    let res = await t.api<GoogleSyncStatus>('POST', '/api/gcal/conflicts/dismiss', { ids: [after[0].id] });
    expect(res.body.conflicts).toHaveLength(1);
    res = await t.api<GoogleSyncStatus>('POST', '/api/gcal/conflicts/dismiss', {});
    expect(res.body.conflicts).toEqual([]);
  });

  it('records a deletion that lost to a newer edit at Google', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, summary: 'Dentist — do not delete' }, Date.now() + HOUR);
    await t.api('DELETE', `/api/events/${event.id}`);
    await settle();
    expect((await status()).conflicts).toMatchObject([{ title: 'Dentist — do not delete', kept: 'google', kind: 'deleted' }]);
  });

  it('is not a clash when Google only changed something Homewick does not carry', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, colorId: '5' } as Partial<GoogleEvent> & { id: string }, Date.now() + HOUR);
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    expect((await status()).conflicts).toEqual([]);
    expect(g.event(CAL, googleId)!.summary).toBe('Dentist (Alex)');
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body.title).toBe('Dentist (Alex)');
  });

  it('keeps one member’s clashes from another', async () => {
    const { event, googleId } = await seeded();
    g.put(CAL, { id: googleId, summary: 'Dentist — rescheduled' }, Date.now() + HOUR);
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    g.share('sam@example.test', 'sam@example.test', 'owner', true);
    await connect(as(sam.cookie), 'sam@example.test');
    expect((await as(sam.cookie)<GoogleSyncStatus>('GET', '/api/gcal/status')).body.conflicts).toEqual([]);
    const theirs = (await status()).conflicts!;
    await as(sam.cookie)('POST', '/api/gcal/conflicts/dismiss', { ids: [theirs[0].id] });
    expect((await status()).conflicts).toHaveLength(1);
  });
});

describe('integration health', () => {
  it('reports a good sync, never verified against the real Google, with no tokens', async () => {
    await ready();
    await sync();
    const h = await gcalHealth();
    expect(h).toMatchObject({ status: 'ok', verified: false });
    expect(h.lastSuccessAt).not.toBeNull();
    expect(h.detail).toMatchObject({ connectedAccounts: 1, linkedCalendars: 1, sendingToGoogle: 1 });
    expect(JSON.stringify(h)).not.toMatch(/fake-(access|refresh)|fake-client|alex@example/);
  });

  it('says Google needs reconnecting when access is withdrawn (invalid_grant)', async () => {
    await ready();
    const account = store().accountOf(t.admin.id)!;
    store().setAccess(account.id, 'expired', 0);
    g.refresh.clear();
    await sync();
    const h = await gcalHealth();
    expect(h.status).toBe('error');
    expect(h.message).toBe('Google needs reconnecting for Alex. They can connect again in Settings → Calendars.');
  });

  it('warns about Google’s usage limits (quota) without calling it broken', async () => {
    await ready();
    g.once((c) => c.method === 'GET' && /\/events$/.test(c.path), () => apiError(403, 'rateLimitExceeded', 'Rate Limit Exceeded'));
    await sync();
    const h = await gcalHealth();
    expect(h.status).toBe('warning');
    expect(h.message).toMatch(/usage limit/);
    // The next good sync clears it.
    await sync();
    expect((await gcalHealth()).status).toBe('ok');
  });
});

describe('removing a family member', () => {
  it('keeps the events their calendars brought in, as ordinary editable events', async () => {
    await configure();
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    g.share('sam@example.test', 'sam@example.test', 'owner', true);
    g.put('sam@example.test', timed('s1', 'Sam’s dentist', '2026-07-01T10:00:00+01:00', '2026-07-01T10:30:00+01:00'));
    await connect(as(adult.cookie), 'sam@example.test');
    await setLinks([{ googleCalendarId: 'sam@example.test', memberIds: [] }], as(adult.cookie));
    expect((await all()).map((o) => [o.title, o.source])).toEqual([['Sam’s dentist', 'feed']]);

    expect((await t.api('DELETE', `/api/members/${adult.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
    const [kept] = await all();
    expect(kept).toMatchObject({ title: 'Sam’s dentist', source: 'local' });
    expect((await t.api('PATCH', `/api/events/${kept.id}`, { title: 'Dentist' })).status).toBe(200);
    expect(writes()).toHaveLength(0);
  });
});

describe('a deletion at Google while a Homewick edit was waiting', () => {
  it('lets the deletion win and shows it as a clash', async () => {
    await ready();
    const event = await create({ title: 'Dentist', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T09:30:00.000Z', memberIds: [t.admin.id] });
    const googleId = g.live(CAL)[0].id;
    g.once((c) => c.method === 'PATCH', () => 'network');
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Dentist (Alex)' });
    await settle();
    g.remove(CAL, googleId);
    await engine().pullLink(store().linksOf(store().accountOf(t.admin.id)!.id)[0].id);
    expect(await all()).toEqual([]);
    expect((await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.conflicts).toMatchObject([{ title: 'Dentist (Alex)', kept: 'google', kind: 'deleted', eventId: null }]);
  });
});

describe('putting a deleted event back from Recently deleted', () => {
  async function restore(title: string): Promise<void> {
    const items = (await t.api<{ id: string; title: string; module: string }[]>('GET', '/api/trash')).body;
    const item = items.find((i) => i.module === 'calendar' && i.title === title);
    expect(item, `“${title}” should be in Recently deleted`).toBeTruthy();
    expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(200);
    await new Promise((r) => setTimeout(r, 0)); // the calendar tells sync after the restore commits
    await settle();
  }
  const linkId = () => store().linksOf(store().accountOf(t.admin.id)!.id)[0].id;

  it('with sending off: ties it to the same Google event again, sends nothing, and later syncs never double it', async () => {
    await ready();
    const made = await create({ title: 'Swimming', start: '2026-07-01T16:00:00.000Z', end: '2026-07-01T17:00:00.000Z', memberIds: [t.admin.id] });
    const [copy] = g.live(CAL);
    await sendOn(t.api, false);
    g.calls.length = 0;

    expect((await t.api('DELETE', `/api/events/${made.id}`)).status).toBe(200);
    await settle();
    expect(writes()).toHaveLength(0);
    expect(g.live(CAL)).toHaveLength(1); // Google keeps its copy

    // While it is in Recently deleted, a change at Google or a fresh import does not bring it back as a new event.
    g.put(CAL, { ...copy, summary: 'Swimming (pool B)' }, g.time + 60_000);
    await sync();
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(200);
    expect(await all()).toEqual([]);

    await restore('Swimming');
    await sync();
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(200);
    await settle();
    const back = await all();
    expect(back).toHaveLength(1);
    expect(back[0].id).toBe(made.id);
    expect(store().eventLinksOfEvent(made.id).map((m) => m.googleEventId)).toEqual([copy.id]);
    expect(writes()).toHaveLength(0);

    // Google's next change reaches the restored event itself.
    g.put(CAL, { ...g.event(CAL, copy.id)!, summary: 'Swimming lesson' }, g.time + 120_000);
    await sync();
    expect((await all()).map((o) => [o.id, o.title])).toEqual([[made.id, 'Swimming lesson']]);
    expect(writes()).toHaveLength(0);
  });

  it('with sending on: puts one copy back on the same Google calendar, and the old one never returns', async () => {
    await ready();
    g.put(CAL, timed('g-party', 'Party', '2026-07-04T14:00:00+01:00', '2026-07-04T17:00:00+01:00'));
    await sync();
    const [event] = await all();
    expect(event.source).toBe('local');

    expect((await t.api('DELETE', `/api/events/${event.id}`)).status).toBe(200);
    await settle();
    expect(g.live(CAL)).toEqual([]);
    await sync(); // Google now lists the deletion

    g.calls.length = 0;
    await restore('Party');
    expect(writes().map((c) => c.method)).toEqual(['POST']);
    await sync();
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(200);
    await settle();
    expect((await all()).map((o) => [o.id, o.title])).toEqual([[event.id, 'Party']]);
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Party']);
    expect(store().eventLinksOfEvent(event.id)).toHaveLength(1);
  });

  it('with sending switched off before the deletion went out: Google keeps its copy and the restore re-ties it', async () => {
    await ready();
    g.put(CAL, timed('g-vet', 'Vet', '2026-07-08T09:00:00+01:00', '2026-07-08T09:30:00+01:00'));
    await sync();
    const [event] = await all();
    g.once((c) => c.method === 'DELETE', () => 'network');
    expect((await t.api('DELETE', `/api/events/${event.id}`)).status).toBe(200);
    await settle();
    await sendOn(t.api, false);
    g.calls.length = 0;
    await engine().drain();
    expect(writes()).toHaveLength(0);
    expect(g.live(CAL).map((e) => e.id)).toEqual(['g-vet']);

    await restore('Vet');
    await engine().pullLink(linkId());
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(200);
    await settle();
    expect((await all()).map((o) => [o.id, o.source])).toEqual([[event.id, 'feed']]);
    expect(writes()).toHaveLength(0);
  });

  it('a deleted repeating Google series comes back once, with its moved date, and no stray copies', async () => {
    await ready();
    g.put(CAL, timed('g-club', 'Chess club', '2026-06-02T16:00:00+01:00', '2026-06-02T17:00:00+01:00', { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=4'] }));
    g.put(CAL, timed('g-club_20260609T150000Z', 'Chess club (hall)', '2026-06-09T17:00:00+01:00', '2026-06-09T18:00:00+01:00', { recurringEventId: 'g-club', originalStartTime: { dateTime: '2026-06-09T16:00:00+01:00', timeZone: 'Europe/London' } }));
    await sync();
    const before = (await all()).map((o) => [o.title, o.start]);
    expect(before).toHaveLength(4);
    const series = (await all()).find((o) => o.title === 'Chess club')!;
    // Deleted in Homewick; the deletion can't reach Google before sending is switched off, so Google keeps the series.
    g.once((c) => c.method === 'DELETE', () => 'network');
    expect((await t.api('DELETE', `/api/events/${series.id}`)).status).toBe(200);
    await settle();
    await sendOn(t.api, false);
    await sync();
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(200);
    expect(await all()).toEqual([]);

    await restore('Chess club');
    await sync();
    expect((await t.api('POST', '/api/gcal/import', {})).status).toBe(200);
    await settle();
    expect((await all()).map((o) => [o.title, o.start])).toEqual(before);
  });
});

/* ─────────────────────── When one person's copy goes ─────────────────────── */

describe('an event two parents follow', () => {
  const SAM = 'sam@example.test';
  const FAMILY = 'family@group.example';
  let sam: Api;
  let samId: string;

  beforeEach(async () => {
    await configure();
    const member = await t.addMember({ name: 'Sam', role: 'adult' });
    sam = as(member.cookie);
    samId = member.member.id;
    g.share(SAM, SAM, 'owner', true);
    g.calendar(FAMILY, 'Family');
    g.share('alex@example.test', FAMILY, 'owner');
    g.share(SAM, FAMILY, 'writer');
    await connect();
    await connect(sam, SAM);
  });

  const family = { googleCalendarId: FAMILY, memberIds: [] };
  const fair = () => g.put(FAMILY, timed('f1', 'School fair', '2026-07-04T11:00:00+01:00', '2026-07-04T14:00:00+01:00'));
  const moveFair = () => g.put(FAMILY, timed('f1', 'School fair', '2026-07-04T14:00:00+01:00', '2026-07-04T16:00:00+01:00'));
  const startsAt = async () => (await all()).map((o) => o.start);
  const piano = () => {
    g.put(FAMILY, timed('p', 'Piano', '2026-06-02T16:00:00+01:00', '2026-06-02T17:00:00+01:00', { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=3'] }));
    g.put(FAMILY, timed('p_2', 'Piano (Thursday)', '2026-06-11T16:00:00+01:00', '2026-06-11T17:00:00+01:00', { recurringEventId: 'p', originalStartTime: { dateTime: '2026-06-09T16:00:00+01:00', timeZone: 'Europe/London' } }));
  };
  const pianoDates = async () => (await all()).map((o) => [o.title, o.occurrenceStart.slice(0, 10)]);
  const WEEKS = [['Piano', '2026-06-02'], ['Piano (Thursday)', '2026-06-11'], ['Piano', '2026-06-16']];

  it('keeps following after the parent it first came through is removed', async () => {
    fair();
    await setLinks([family], sam);
    await setLinks([family]);
    expect((await t.api('DELETE', `/api/members/${samId}`, { parentPin: TEST_PIN })).status).toBe(200);
    moveFair();
    await sync();
    expect(await startsAt()).toEqual(['2026-07-04T13:00:00.000Z']);
    g.remove(FAMILY, 'f1');
    await sync();
    expect(await all()).toEqual([]);
  });

  it('takes up events left with only the second copy', async () => {
    fair();
    await setLinks([family], sam);
    await setLinks([family]);
    store().deleteAccount(store().accountOf(samId)!.id);
    moveFair();
    await sync();
    expect(await startsAt()).toEqual(['2026-07-04T10:00:00.000Z']);
    t.app.db.exec(migrations.find((m) => m.id === 'gcal-005-followed-copies-take-over')!.sql!);
    await sync();
    expect(await startsAt()).toEqual(['2026-07-04T13:00:00.000Z']);
  });

  it('follows through the other copy while one connection needs connecting again', async () => {
    fair();
    piano();
    await setLinks([family]);
    await setLinks([family], sam);
    store().setNeedsReconnect(store().accountOf(t.admin.id)!.id, 'x');

    moveFair();
    g.remove(FAMILY, 'p_2');
    g.put(FAMILY, { id: 'p_3', status: 'cancelled', recurringEventId: 'p', originalStartTime: { dateTime: '2026-06-16T16:00:00+01:00', timeZone: 'Europe/London' } });
    await sync(sam);
    expect(await pianoDates()).toEqual([['Piano', '2026-06-02'], ['School fair', '2026-07-04']]);
    expect((await all()).at(-1)!.start).toBe('2026-07-04T13:00:00.000Z');

    expect((await t.api('DELETE', '/api/gcal/connection')).status).toBe(200);
    g.put(FAMILY, { id: 'f1', summary: 'Fair (rain date)' });
    await sync(sam);
    expect((await all()).map((o) => o.title)).toEqual(['Piano', 'Fair (rain date)']);
  });

  it('keeps a moved date when the parent it came through unticks the calendar', async () => {
    piano();
    await setLinks([family]);
    await setLinks([family], sam);
    expect(await pianoDates()).toEqual(WEEKS);
    await setLinks([]);
    expect(await pianoDates()).toEqual(WEEKS);
    await sync(sam);
    expect(await pianoDates()).toEqual(WEEKS);
    g.put(FAMILY, { id: 'p_2', summary: 'Piano (hall)' });
    await sync(sam);
    expect((await pianoDates())[1]).toEqual(['Piano (hall)', '2026-06-11']);
  });

  /** Both send to Google; the fair is moved in Homewick while the parent it is tied through cannot send it. */
  async function movedWhileWaiting(samSends: boolean, why: 'access lost' | 'no signal' = 'access lost'): Promise<void> {
    fair();
    await sendOn();
    if (samSends) await sendOn(sam);
    await setLinks([family]);
    await setLinks([family], sam);
    if (why === 'no signal') g.once((c) => c.method === 'PATCH', () => 'network');
    else store().setNeedsReconnect(store().accountOf(t.admin.id)!.id, 'x');
    const [event] = await all();
    expect((await t.api('PATCH', `/api/events/${event.id}`, { start: '2026-07-04T13:00:00.000Z', end: '2026-07-04T15:00:00.000Z' })).status).toBe(200);
    await settle();
  }
  const atGoogle = () => Date.parse(g.event(FAMILY, 'f1')!.start!.dateTime!);

  it.each([
    ['disconnects', 'access lost', () => t.api('DELETE', '/api/gcal/connection')],
    ['unticks the calendar', 'no signal', () => setLinks([])],
  ] as const)('sends a waiting change through the other copy when the parent it waited under %s', async (_how, why, leave) => {
    await movedWhileWaiting(true, why);
    await leave();
    await settle();
    await sync(sam);
    expect(await startsAt()).toEqual(['2026-07-04T13:00:00.000Z']);
    expect(atGoogle()).toBe(Date.parse('2026-07-04T13:00:00.000Z'));
  });

  it('keeps a waiting change in Homewick when the other copy cannot be sent to', async () => {
    await movedWhileWaiting(false);
    g.calls.length = 0;
    expect((await t.api('DELETE', '/api/gcal/connection')).status).toBe(200);
    await sync(sam);
    expect(await startsAt()).toEqual(['2026-07-04T13:00:00.000Z']);
    expect(writes()).toEqual([]);
  });

  it('lets a newer change at Google win over a waiting one that is handed on', async () => {
    await movedWhileWaiting(true);
    g.put(FAMILY, timed('f1', 'School fair', '2026-07-04T16:00:00+01:00', '2026-07-04T18:00:00+01:00'), TODAY + HOUR);
    expect((await t.api('DELETE', '/api/gcal/connection')).status).toBe(200);
    await settle();
    await sync(sam);
    expect(await startsAt()).toEqual(['2026-07-04T15:00:00.000Z']);
    expect(atGoogle()).toBe(Date.parse('2026-07-04T15:00:00.000Z'));
  });

  it('takes a cancelled invitation from both, however far ahead it is', async () => {
    const invite = { iCalUID: 'wedding-3@example.test' };
    const wedding = () => timed('wed', 'Wedding', '2027-07-17T12:00:00+01:00', '2027-07-17T18:00:00+01:00', invite);
    await setLinks([{ googleCalendarId: CAL }]);
    await setLinks([{ googleCalendarId: SAM }], sam);
    // Beyond the 12 months a first listing covers, so both hear of it from the changes since.
    g.put(CAL, wedding());
    g.put(SAM, wedding());
    await engine().syncAll();
    expect(await all()).toHaveLength(1);
    g.remove(CAL, 'wed');
    g.remove(SAM, 'wed');
    await engine().syncAll();
    expect(await all()).toEqual([]);
  });

  it('keeps an invitation for the other parent when one deletes their copy', async () => {
    const invite = { iCalUID: 'invite-9@school.example' };
    g.put(CAL, timed('inv', 'Parents’ evening', '2026-07-07T18:00:00+01:00', '2026-07-07T19:00:00+01:00', invite));
    g.put(SAM, timed('inv', 'Parents’ evening', '2026-07-07T18:00:00+01:00', '2026-07-07T19:00:00+01:00', invite));
    await setLinks([{ googleCalendarId: CAL }]);
    await setLinks([{ googleCalendarId: SAM }], sam);

    g.remove(CAL, 'inv');
    await sync();
    expect((await all()).map((o) => [o.title, o.memberIds])).toEqual([['Parents’ evening', [samId]]]);
    g.put(SAM, { id: 'inv', summary: 'Parents’ evening (online)' });
    await sync(sam);
    expect((await all()).map((o) => o.title)).toEqual(['Parents’ evening (online)']);
    g.remove(SAM, 'inv');
    await sync(sam);
    expect(await all()).toEqual([]);
  });

  const invite = { iCalUID: 'invite-9@school.example' };
  const evening = (calendarId: string, hour: number, rest: object = {}) =>
    g.put(calendarId, timed('inv', 'Parents’ evening', `2026-07-07T${hour}:00:00+01:00`, `2026-07-07T${hour + 1}:00:00+01:00`, { ...invite, ...rest }));

  /** Both hold the invitation, through Alex's copy first. */
  async function bothInvited(rest: object = {}): Promise<void> {
    evening(CAL, 18, rest);
    evening(SAM, 18, rest);
    await setLinks([{ googleCalendarId: CAL }]);
    await setLinks([{ googleCalendarId: SAM }], sam);
  }

  it('takes a new time that was seen on the other copy first when the first copy goes', async () => {
    await bothInvited();
    evening(SAM, 19);
    await sync(sam);
    g.remove(CAL, 'inv');
    await sync();
    expect(await startsAt()).toEqual(['2026-07-07T18:00:00.000Z']);
  });

  it('removes an invitation at once when the other copy turns out to have gone as well', async () => {
    await bothInvited();
    g.remove(CAL, 'inv');
    g.remove(SAM, 'inv');
    await sync();
    expect(await all()).toEqual([]);
  });

  it('reads the other copy at a later sync when Google does not answer for it', async () => {
    await bothInvited();
    evening(SAM, 19);
    await sync(sam);
    g.remove(CAL, 'inv');
    g.once((c) => c.method === 'GET' && c.path.endsWith('/events/inv'), () => 'network');
    await sync();
    expect(await startsAt()).toEqual(['2026-07-07T17:00:00.000Z']);
    await sync();
    expect(await startsAt()).toEqual(['2026-07-07T18:00:00.000Z']);
  });

  it('takes a moved date of a repeating invitation that was seen on the other copy first', async () => {
    await bothInvited({ recurrence: ['RRULE:FREQ=WEEKLY;COUNT=2'] });
    g.put(SAM, timed('inv_2', 'Parents’ evening', '2026-07-14T20:00:00+01:00', '2026-07-14T21:00:00+01:00', { recurringEventId: 'inv', originalStartTime: { dateTime: '2026-07-14T18:00:00+01:00', timeZone: 'Europe/London' } }));
    await sync(sam);
    g.remove(CAL, 'inv');
    await sync();
    expect(await startsAt()).toEqual(['2026-07-07T17:00:00.000Z', '2026-07-14T19:00:00.000Z']);
  });

  it('does not read the other copy over a change still waiting to be sent', async () => {
    await sendOn();
    await bothInvited();
    g.once((c) => c.method === 'PATCH', () => 'network');
    const [event] = await all();
    expect((await t.api('PATCH', `/api/events/${event.id}`, { title: 'Parents’ evening (room 4)' })).status).toBe(200);
    await settle();
    g.remove(CAL, 'inv');
    await sync();
    expect((await all()).map((o) => o.title)).toEqual(['Parents’ evening (room 4)']);
  });
});

describe('an edit that meets a change Homewick does not carry', () => {
  const RULE = ['RRULE:FREQ=HOURLY;INTERVAL=6'];
  const NOTES = '<b>Bowl</b> by the <a href="https://example.test/door">door</a>';

  async function seeded(): Promise<CalendarEvent> {
    g.put(CAL, timed('cat', 'Feed the cat', '2026-07-01T08:00:00+01:00', '2026-07-01T08:15:00+01:00', { recurrence: RULE, description: NOTES }));
    await ready();
    const [event] = await all();
    return (await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body;
  }
  const untouched = (summary: string) => expect(g.event(CAL, 'cat')).toMatchObject({ summary, recurrence: RULE, description: NOTES });

  it('sends only the edit when Google refuses the first try', async () => {
    const event = await seeded();
    g.put(CAL, { id: 'cat', colorId: '5' } as Partial<GoogleEvent> & { id: string });
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Feed Tibby' });
    await settle();
    expect(writes().at(-1)!.json).not.toHaveProperty('recurrence');
    untouched('Feed Tibby');
  });

  it('sends only the edit when the change is pulled in first', async () => {
    const event = await seeded();
    g.once((c) => c.method === 'PATCH', () => 'network');
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Feed Tibby' });
    await settle();
    g.put(CAL, { id: 'cat', colorId: '5' } as Partial<GoogleEvent> & { id: string });
    await engine().pullLink(store().linksOf(store().accountOf(t.admin.id)!.id)[0].id);
    vi.setSystemTime(TODAY + HOUR);
    await sync();
    untouched('Feed Tibby');
  });

  it('keeps a repeat it cannot show when Homewick’s newer version wins a clash', async () => {
    const event = await seeded();
    g.put(CAL, { id: 'cat', summary: 'Feed the cats' }, TODAY - HOUR);
    await t.api('PATCH', `/api/events/${event.id}`, { title: 'Feed Tibby' });
    await settle();
    untouched('Feed Tibby');
  });
});

describe('Google-held events and what only Homewick keeps', () => {
  it('keeps guests and the group booking while sending is switched off and on again', async () => {
    g.put(CAL, timed('cp', 'Center Parcs', '2026-07-01T10:00:00+01:00', '2026-07-01T12:00:00+01:00'));
    await ready();
    const [event] = await all();
    const nan = (await t.api<{ id: string }>('POST', '/api/guests', { name: 'Nan' })).body;
    const booking = { total: 90, split: 'equal', bookedBy: t.admin.id, shares: [{ memberId: t.admin.id, paid: true }, { guestId: nan.id }] };
    const before = (await t.api<CalendarEvent>('PATCH', `/api/events/${event.id}`, { guestIds: [nan.id], booking })).body;
    await settle();
    await sendOn(t.api, false);
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body).toMatchObject({ source: 'feed', booking: before.booking });
    await sendOn();
    expect((await t.api<CalendarEvent>('GET', `/api/events/${event.id}`)).body).toMatchObject({ source: 'local', guestIds: [nan.id], booking: before.booking });
  });

  it('keeps a date Google holds as moved when every other date is deleted here', async () => {
    g.put(CAL, timed('p', 'Piano', '2026-06-02T16:00:00+01:00', '2026-06-02T17:00:00+01:00', { recurrence: ['RRULE:FREQ=WEEKLY;COUNT=2'] }));
    g.put(CAL, timed('p_2', 'Piano (Thursday)', '2026-06-11T16:00:00+01:00', '2026-06-11T17:00:00+01:00', { recurringEventId: 'p', originalStartTime: { dateTime: '2026-06-09T16:00:00+01:00', timeZone: 'Europe/London' } }));
    await ready();
    const [first, moved] = await all();
    expect((await t.api('DELETE', `/api/events/${first.id}?scope=one&occurrenceStart=${encodeURIComponent(first.occurrenceStart)}`)).status).toBe(200);
    await settle();
    await sync();
    expect((await all()).map((o) => o.title)).toEqual(['Piano (Thursday)']);
    expect(g.event(CAL, 'p')).toBeDefined();

    // With the last changed date gone too, the empty series goes, here and at Google.
    await t.api('DELETE', `/api/events/${moved.id}`);
    await settle();
    expect((await t.api('GET', `/api/events/${first.id}`)).status).toBe(404);
    expect(g.event(CAL, 'p')).toBeUndefined();
  });
});

describe('a linked calendar Google has taken back', () => {
  it('does not stop the other calendars being changed', async () => {
    g.share('alex@example.test', 'school@group.example', 'writer');
    g.share('alex@example.test', 'club@group.example', 'writer');
    g.share('alex@example.test', 'swim@group.example', 'writer');
    await configure();
    await connect();
    await sendOn();
    await setLinks([{ googleCalendarId: CAL }, { googleCalendarId: 'school@group.example', pushTarget: true }, { googleCalendarId: 'club@group.example' }]);
    // One becomes view-only and another stops being shared at all.
    g.lists.set('alex@example.test', [{ id: CAL, accessRole: 'owner' }, { id: 'school@group.example', accessRole: 'reader' }, { id: 'swim@group.example', accessRole: 'writer' }]);

    const ids = [CAL, 'school@group.example', 'club@group.example', 'swim@group.example'];
    const status = await setLinks(ids.map((googleCalendarId) => ({ googleCalendarId })));
    expect(status.links.find((l) => l.googleCalendarId === 'school@group.example')).toMatchObject({ direction: 'import-only', pushTarget: false });
    expect(status.links).toHaveLength(4);
    const refused = await t.api<{ message: string }>('PUT', '/api/gcal/links', { links: ids.map((id) => ({ googleCalendarId: id, ...(id === 'school@group.example' ? { direction: 'two-way' } : {}) })) });
    expect(refused.status).toBe(400);
    expect(refused.body.message).toMatch(/Into Homewick only/);
    await setLinks([{ googleCalendarId: CAL }, { googleCalendarId: 'school@group.example' }]);
  });
});

/* ────────────── Limits, Plus, month ends and who may change what ─────────────── */

describe('how much of a linked calendar is read', () => {
  const listing = (c: Call) => c.method === 'GET' && /\/events$/.test(c.path);
  const linkError = async () => (await t.api<GoogleSyncStatus>('GET', '/api/gcal/status')).body.links[0]!.lastError;

  beforeEach(async () => {
    await ready();
    g.put(CAL, timed('a', 'Swimming', '2026-06-01T17:00:00+01:00', '2026-06-01T18:00:00+01:00'));
    await sync();
    g.expireTokens(CAL);
  });

  it('stops reading a reply that is far too large, and changes nothing', async () => {
    let sent = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 1;
        if (sent > 200) controller.close();
        else controller.enqueue(new Uint8Array(1024 * 1024).fill(32));
      },
    });
    g.once((c) => listing(c) && !c.url.searchParams.has('syncToken'), () => new Response(endless, { status: 200 }));
    g.once(listing, () => apiError(410, 'fullSyncRequired'));
    await sync();
    expect(sent).toBeLessThan(40);
    expect(await linkError()).toBe('This calendar holds more than Homewick can read at once, so nothing was changed.');
    expect((await all()).map((o) => o.title)).toEqual(['Swimming']);
  });

  it('takes in no more than ten thousand events from one listing', async () => {
    const items = Array.from({ length: 10_001 }, (_, i) => timed(`n${i}`, 'Filler', '2026-06-02T09:00:00+01:00', '2026-06-02T10:00:00+01:00'));
    g.once((c) => listing(c) && !c.url.searchParams.has('syncToken'), () => json(200, { items, nextSyncToken: 'sync-0' }));
    g.once(listing, () => apiError(410, 'fullSyncRequired'));
    await sync();
    expect(await linkError()).toMatch(/more than Homewick can read/);
    expect((await all()).map((o) => o.title)).toEqual(['Swimming']);
  });

  it('does not take a reply that breaks off for an empty calendar', async () => {
    const broken = new ReadableStream<Uint8Array>({ start: (controller) => controller.error(new Error('connection reset')) });
    g.once((c) => listing(c) && !c.url.searchParams.has('syncToken'), () => new Response(broken, { status: 200 }));
    g.once(listing, () => apiError(410, 'fullSyncRequired'));
    await sync();
    expect((await all()).map((o) => o.title)).toEqual(['Swimming']);
    expect(await linkError()).toMatch(/couldn't reach Google/);
  });
});

describe('what waits to be sent', () => {
  it('waits while Homewick has no Plus, and goes when Plus is back', async () => {
    await ready();
    t.app.entitlements.removeLicences();
    await create({ title: 'Swimming', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T10:00:00.000Z', memberIds: [t.admin.id] });
    await engine().drain();
    expect(writes()).toEqual([]);
    t.app.entitlements.importLicence(plusLicence(), t.admin.id);
    await engine().drain();
    expect(g.live(CAL).map((e) => e.summary)).toEqual(['Swimming']);
  });

  it('asks for no retry while the account needs connecting again', async () => {
    await ready();
    g.once((c) => c.method === 'POST' && /\/events$/.test(c.path), () => 'network');
    await create({ title: 'Swimming', start: '2026-07-01T09:00:00.000Z', end: '2026-07-01T10:00:00.000Z', memberIds: [t.admin.id] });
    expect(store().nextDueAt()).not.toBeNull();
    const account = store().accountOf(t.admin.id)!;
    store().setNeedsReconnect(account.id, 'Connect again.');
    expect(store().nextDueAt()).toBeNull();
    expect(store().due(TODAY + 24 * HOUR)).toEqual([]);
    // The change is still there for when they have.
    expect(store().pendingCountOf(account.id)).toBe(1);
  });
});

describe('the import window at the end of a month', () => {
  it('starts on the last day of a shorter month rather than running into the next', async () => {
    vi.setSystemTime(new Date('2026-05-31T12:00:00.000Z'));
    await configure();
    await connect();
    await setLinks([{ googleCalendarId: CAL }]);
    const listed = g.callsTo('GET', /\/events$/)[0]!.url.searchParams;
    expect(listed.get('timeMin')).toBe('2026-02-28T12:00:00.000Z');
    expect(listed.get('timeMax')).toBe('2027-05-31T12:00:00.000Z');
  });
});

describe('an invitation a child had already brought in from a file', () => {
  it('belongs to the grown-up once it is on their calendar', async () => {
    const child = await t.addMember({ name: 'Kit', role: 'child' });
    const kit = as(child.cookie);
    const boundary = '----homewicktest';
    const file = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'BEGIN:VEVENT', 'UID:play@example.test', 'DTSTART:20260701T170000Z', 'DTEND:20260701T190000Z', 'SUMMARY:School play', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
    const payload = [`--${boundary}`, 'Content-Disposition: form-data; name="file"; filename="play.ics"', 'Content-Type: text/calendar', '', file, `--${boundary}--`, ''].join('\r\n');
    const imported = await t.app.inject({ method: 'POST', url: '/api/calendar/import', payload, headers: { 'content-type': `multipart/form-data; boundary=${boundary}`, cookie: child.cookie } });
    expect(imported.statusCode).toBe(200);
    await ready({ memberIds: [t.admin.id] });
    g.put(CAL, timed('mine', 'School play', '2026-07-01T18:00:00+01:00', '2026-07-01T20:00:00+01:00', { iCalUID: 'play@example.test' }));
    await sync();

    const events = await all();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ createdBy: t.admin.id, memberIds: [t.admin.id] });
    expect((await kit('PATCH', `/api/events/${events[0]!.id}`, { title: 'Cancelled' })).status).toBe(403);
    expect((await kit('DELETE', `/api/events/${events[0]!.id}`)).status).toBe(403);
  });
});

describe('a child named through a calendar that is then unticked', () => {
  it('stays on the event without becoming able to change it in the other grown-up’s calendar', async () => {
    await configure();
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Kit', role: 'child' });
    const sam = as(adult.cookie);
    const kit = as(child.cookie);
    g.share('sam@example.test', 'sam@example.test', 'owner', true);
    await connect();
    await sendOn();
    await connect(sam, 'sam@example.test');
    await sendOn(sam);
    const invite = (id: string) => timed(id, 'School play', '2026-07-01T18:00:00+01:00', '2026-07-01T20:00:00+01:00', { iCalUID: 'play@example.test' });
    g.put('sam@example.test', invite('theirs'));
    await setLinks([{ googleCalendarId: 'sam@example.test', memberIds: [child.member.id] }], sam);
    g.put(CAL, invite('mine'));
    await setLinks([{ googleCalendarId: CAL, memberIds: [t.admin.id] }]);
    const [before] = await all();
    expect((await kit('PATCH', `/api/events/${before!.id}`, { description: 'Bring a costume' })).status).toBe(200);
    await settle();

    await setLinks([], sam);
    const [event] = await all();
    expect(event!.memberIds).toContain(child.member.id);
    expect(event!.seeOnlyIds).toContain(child.member.id);
    expect((await kit('PATCH', `/api/events/${event!.id}`, { title: 'Cancelled' })).status).toBe(403);
    expect((await kit('DELETE', `/api/events/${event!.id}`)).status).toBe(403);
  });
});
