/** Settings → Integrations as the server answers it: who sees what, on Homewick Cloud and on a server of your own. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IntegrationsView } from '@homewick/shared';
import type { Config } from '../../core/config.js';
import { cloudHousehold, createTestApp, type TestApp } from '../../test/helpers.js';
import { displayCookie } from '../../test/scenario-kit.js';
import { discoverHandle } from '../discover/index.js';
import { icsToEvents } from '../discover/sources/events/icsfeeds.js';

const KEYS: Partial<Config> = { ticketmasterApiKey: 'tm-from-env', googleClientId: 'id-from-env', googleClientSecret: 'secret-from-env', dvlaApiKey: 'dvla-from-env', anthropicApiKey: 'sk-ant-from-env' };
const BLACKPOOL = { locationName: 'Blackpool', latitude: 53.8175, longitude: -3.0357 };
const LONDON = { locationName: 'London', latitude: 51.5072, longitude: -0.1276 };

/** Words that belong to whoever runs Homewick, never in an answer to a household. */
const INTERNAL = /HOMEWICK_|_API_KEY|api key|licen[cs]ed|agreement|commercial|withdrawn|skiddle|wowcher|awin|pangolin|proxy|PUBLIC_URL|catalogue|overpass|nominatim|HTTP \d|ECONN|from-env|client.?id/i;
const LOCAL = /a zoo|a theatre|blackpool|lancashire/i;

let t: TestApp;
afterEach(async () => {
  vi.restoreAllMocks();
  // Not every test needs a household.
  await (t as TestApp | undefined)?.close();
});
const view = async (app = t) => {
  const res = await app.api<IntegrationsView>('GET', '/api/integrations');
  expect(res.status).toBe(200);
  return res.body;
};
const ids = (v: IntegrationsView) => ({ connections: v.connections.map((c) => c.id), sources: v.sources.map((s) => s.id), lookups: v.lookups.map((l) => l.id), savedKeys: v.savedKeys.map((k) => k.id) });

/** What an old household's database still holds from providers since removed. */
function oldRecords(app: TestApp) {
  const at = new Date(Date.now() - 40 * 86_400_000).toISOString();
  const add = app.app.db.prepare("INSERT OR REPLACE INTO integration_health (name, label, status, message, last_error_at, last_error_message, last_report_at) VALUES (?, ?, 'error', ?, ?, ?, ?)");
  for (const [name, label, message] of [
    ['discover-skiddle', 'Discover: Skiddle', 'Needs a Skiddle API key'],
    ['discover-wowcher', 'Discover: Wowcher', 'Needs wowcher cities'],
    ['discover-price-a-zoo', 'Discover: A zoo prices', 'HTTP 403'],
    ['discover-a-theatre', 'Discover: A theatre', 'fetch failed: ECONNREFUSED'],
    ['discover-icsfeeds', 'Discover: Community calendars (ICS)', 'Needs calendar feed addresses'],
    ['regional-catalogue', 'Regional catalogue', 'Not available (unauthorised)'],
    ['deal-feeds', 'Deal feeds', '2 of 2 deal feeds could not be read'],
    ['pangolin', 'Remote access (Pangolin)', "doesn't match PUBLIC_URL"],
  ]) add.run(name, label, message, at, message, at);
}

describe('a fresh household', () => {
  it.each(['free', 'plus'] as const)('on a server of your own (%s), with no optional keys: nothing wrong, and nothing about keys', async (edition) => {
    t = await createTestApp({ edition, config: { diagnostics: false } });
    await discoverHandle(t.app)!.sources.tick();
    const v = await view();
    expect(v.issues).toEqual([]);
    expect(v.savedKeys).toEqual([]);
    expect(v.diagnostics).toBe(false);
    expect(ids(v)).toMatchObject(
      edition === 'plus'
        ? { connections: ['home-assistant'], sources: ['community-calendars', 'deal-feeds', 'nearby-places'] }
        : { connections: [], sources: [] },
    );
    expect(JSON.stringify(v)).not.toMatch(INTERNAL);
    expect(JSON.stringify(v)).not.toMatch(LOCAL);
    // Nothing optional has written a fault either.
    expect(t.app.db.prepare("SELECT name FROM integration_health WHERE name LIKE 'discover-%' OR status IN ('error', 'warning')").all()).toEqual([]);
  });

  it('on Homewick Cloud: only what works there, with no keys to add', async () => {
    t = await createTestApp({ edition: 'free', config: cloudHousehold({ diagnostics: true }) });
    const v = await view();
    expect(v.issues).toEqual([]);
    expect(ids(v)).toEqual({ connections: [], sources: [], lookups: ['weather', 'maps', 'place-search', 'bank-holidays'], savedKeys: [] });
    expect(v.diagnostics).toBe(false);
    expect(JSON.stringify(v)).not.toMatch(INTERNAL);
    expect((await t.api('GET', '/api/gcal/status')).body).toMatchObject({ configured: false, redirectUri: '' });
    expect((await t.api('POST', '/api/gcal/connect', {})).status).toBe(409);
    const refused = await t.api('PATCH', '/api/settings', { integrations: { googleClientId: 'mine', googleClientSecret: 'mine' } });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain('no key to add');
    expect((await t.api('GET', '/api/settings')).body.integrationStatus).toMatchObject({ calendarLinks: false, homeAssistant: false });
  });

  it('offers a plain Connect for each connection that is available on Homewick Cloud', async () => {
    t = await createTestApp({ edition: 'free', config: cloudHousehold({ googleClientId: 'id-from-env', googleClientSecret: 'secret-from-env', cloudConnections: ['home-assistant', 'calendar-links', 'feeds'] }) });
    const v = await view();
    expect(v.connections).toEqual([
      { id: 'google-calendar', name: 'Google Calendar', detail: 'Each grown-up connects their own.', state: 'not-connected', to: '/settings/calendars' },
      { id: 'home-assistant', name: 'Home Assistant', detail: 'Lights, heating and sensors in your home.', state: 'not-connected', to: '/smarthome/setup' },
    ]);
    // Never on Cloud: it would send the home's exact position to a public server.
    expect(ids(v).sources).toEqual(['community-calendars', 'deal-feeds']);
    expect((await t.api('GET', '/api/settings')).body.integrationStatus).toMatchObject({ calendarLinks: true, homeAssistant: true });
  });
});

describe('a household that has been here a while', () => {
  it.each([['no location', { latitude: null, longitude: null, locationName: '' }], ['Blackpool', BLACKPOOL], ['London', LONDON], ['Inverness', { locationName: 'Inverness', latitude: 57.4778, longitude: -4.2247 }]] as const)(
    'hears nothing of old records from removed local sources: %s',
    async (_where, location) => {
      for (const cloud of [false, true]) {
        t = await createTestApp(cloud ? { edition: 'free', config: cloudHousehold() } : {});
        t.app.settings.patch(location as never);
        oldRecords(t);
        const v = await view();
        expect(v.issues).toEqual([]);
        expect(JSON.stringify(v)).not.toMatch(LOCAL);
        expect(JSON.stringify(v)).not.toMatch(INTERNAL);
        if (!cloud) expect(JSON.stringify((await t.api('GET', '/api/admin/integrations')).body)).not.toMatch(LOCAL);
        if (!cloud) await t.close();
      }
    },
  );

  it('with keys saved in the app by an earlier version: everything goes on working, and they can be removed', async () => {
    t = await createTestApp();
    t.app.settings.patch({ integrations: { ticketmasterApiKey: 'tm-saved-key', googleClientId: 'saved-id', googleClientSecret: 'saved-secret', dvlaApiKey: 'dvla-saved-key' } });
    let v = await view();
    expect(ids(v)).toMatchObject({ connections: ['google-calendar', 'home-assistant'], savedKeys: ['ticketmaster', 'google-calendar', 'dvla'] });
    expect(ids(v).sources).toContain('ticketmaster');
    expect(v.savedKeys.every((k) => !k.onServer)).toBe(true);
    expect(JSON.stringify(v)).not.toMatch(/saved-(id|secret|key)/);
    expect((await t.api('GET', '/api/gcal/status')).body.configured).toBe(true);
    expect((await t.api('GET', '/api/vehicles/dvla/status')).body).toEqual({ configured: true });

    v = (await t.api<IntegrationsView>('DELETE', '/api/integrations/saved-keys/ticketmaster')).body;
    expect(ids(v).savedKeys).toEqual(['google-calendar', 'dvla']);
    expect(ids(v).sources).not.toContain('ticketmaster');
    expect((await t.api('DELETE', '/api/integrations/saved-keys/ticketmaster')).status).toBe(404);
  });

  it('on Homewick Cloud with a connection made earlier: it is still shown, and still theirs', async () => {
    t = await createTestApp({ edition: 'free', config: cloudHousehold() });
    t.app.settings.patch({ integrations: { googleClientId: 'saved-id', googleClientSecret: 'saved-secret', dealFeeds: ['https://deals.example/feed'] } });
    expect(ids(await view()).connections).toEqual([]);
    t.app.db.prepare("INSERT INTO gcal_accounts (id, member_id, email, refresh_token, needs_reconnect, created_at) VALUES ('g1', ?, 'alex@example.org', 'r', 1, '2026-01-01')").run(t.admin.id);
    const v = await view();
    expect(v.connections).toEqual([{ id: 'google-calendar', name: 'Google Calendar', detail: 'alex@example.org', state: 'attention', to: '/settings/calendars' }]);
    expect(v.issues).toEqual([{ id: 'google-reconnect', message: 'Your Google Calendar needs reconnecting.', action: { label: 'Reconnect', to: '/settings/calendars' } }]);
    // What they added can be seen and removed, not added to.
    expect(v.sources).toMatchObject([{ id: 'deal-feeds', addresses: ['https://deals.example/feed'], canAdd: false }]);
    expect((await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: ['https://deals.example/feed', 'https://more.example/feed'] })).status).toBe(400);
    expect((await t.api<IntegrationsView>('PATCH', '/api/integrations/sources/deal-feeds', { addresses: [] })).body.sources).toEqual([]);
  });
});

describe('a server of your own with keys in its environment', () => {
  it('shows what they switch on, and never the keys', async () => {
    t = await createTestApp({ config: KEYS });
    const v = await view();
    expect(ids(v)).toMatchObject({ connections: ['google-calendar', 'home-assistant'], savedKeys: [] });
    expect(ids(v).sources).toEqual(['community-calendars', 'deal-feeds', 'nearby-places', 'ticketmaster']);
    expect(JSON.stringify([v, (await t.api('GET', '/api/settings')).body, (await t.api('GET', '/api/gcal/status')).body])).not.toContain('from-env');
    // Saved as well: said so, and removing it changes nothing that works.
    t.app.settings.patch({ integrations: { ticketmasterApiKey: 'tm-saved' } });
    expect((await view()).savedKeys).toEqual([{ id: 'ticketmaster', name: 'Ticketmaster', onServer: true, reconnect: false }]);
    expect(ids((await t.api<IntegrationsView>('DELETE', '/api/integrations/saved-keys/ticketmaster')).body).sources).toContain('ticketmaster');
  });

  it('a source switched off makes no request and is no fault; switched on again, it runs', async () => {
    t = await createTestApp({ config: KEYS });
    const fetch = vi.fn(async () => new Response('{}', { status: 503 }));
    vi.stubGlobal('fetch', fetch);
    try {
      const off = await t.api<IntegrationsView>('PATCH', '/api/integrations/sources/ticketmaster', { on: false });
      expect(off.body.sources.find((s) => s.id === 'ticketmaster')).toMatchObject({ on: false, state: 'not-connected' });
      const { sources } = discoverHandle(t.app)!;
      expect((await sources.tick()).map((o) => o.sourceId)).toEqual([]);
      expect(fetch).not.toHaveBeenCalled();
      expect(off.body.issues).toEqual([]);
      const on = await t.api<IntegrationsView>('PATCH', '/api/integrations/sources/ticketmaster', { on: true });
      expect(on.body.sources.find((s) => s.id === 'ticketmaster')).toMatchObject({ on: true, state: 'connected' });
      expect(t.app.providers.permits('ticketmaster')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('who may ask', () => {
  it('admins only; everyone may read the credits', async () => {
    t = await createTestApp();
    const adult = (await t.addMember({ name: 'Sam', role: 'adult' })).cookie;
    const child = (await t.addMember({ name: 'Kid', role: 'child' })).cookie;
    const display = await displayCookie(t);
    for (const cookie of [adult, child, display]) {
      for (const [method, url] of [['GET', '/api/integrations'], ['PATCH', '/api/integrations/sources/deal-feeds'], ['PATCH', '/api/integrations/lookups/maps'], ['DELETE', '/api/integrations/saved-keys/dvla'], ['GET', '/api/admin/integrations'], ['GET', '/api/admin/providers']] as const) {
        expect((await t.app.inject({ method, url, headers: { cookie }, payload: method === 'GET' ? undefined : {} })).statusCode, `${method} ${url}`).toBe(403);
      }
      const credits = await t.app.inject({ method: 'GET', url: '/api/integrations/credits', headers: { cookie } });
      expect(credits.statusCode).toBe(200);
      expect(credits.body).toContain('MET Norway');
    }
    // Nothing about the local listings, their mode or their errors, for anyone.
    for (const cookie of [child, adult, t.cookie]) {
      const planner = await t.app.inject({ method: 'GET', url: '/api/discover/planner', headers: { cookie } });
      expect(planner.json().regional).toEqual({ configured: false });
    }
    expect((await t.app.inject({ method: 'GET', url: '/api/gcal/status', headers: { cookie: child } })).json().redirectUri).toBe('');
  });

  it('a source that is not on offer cannot be reached by asking for it', async () => {
    t = await createTestApp({ edition: 'free', config: cloudHousehold() });
    for (const id of ['nearby-places', 'ticketmaster', 'skiddle', 'awin', 'community-calendars', 'nonsense']) {
      expect((await t.api('PATCH', `/api/integrations/sources/${id}`, { on: true })).status, id).toBe(404);
    }
    expect(t.app.providers.permits('osm-overpass')).toBe(false);
  });
});

describe('changes', () => {
  it('community calendars: public addresses only, tidied, and never written to the log', async () => {
    t = await createTestApp();
    const put = (addresses: string[]) => t.api<IntegrationsView>('PATCH', '/api/integrations/sources/community-calendars', { addresses });
    expect((await put(['http://127.0.0.1/x.ics'])).status).toBe(400);
    const ok = await put(['webcal://school.example.org/events.ics?token=private123']);
    expect(ok.body.sources[0]).toMatchObject({ id: 'community-calendars', addresses: ['https://school.example.org/events.ics?token=private123'], on: true });
    expect(JSON.stringify(t.app.db.prepare('SELECT * FROM platform_activity').all())).not.toContain('private123');
    expect((await put([])).body.sources[0]).toMatchObject({ addresses: [], state: 'not-connected' });
  });

  it('look-ups: one plain choice stops every provider behind it, and is not a fault', async () => {
    t = await createTestApp();
    const off = await t.api<IntegrationsView>('PATCH', '/api/integrations/lookups/weather', { on: false });
    expect(off.body.lookups.find((l) => l.id === 'weather')).toEqual({ id: 'weather', on: false });
    expect(t.app.providers.permits('met-norway')).toBe(false);
    expect((await t.api('GET', '/api/weather')).status).toBe(200);
    expect((await view()).issues).toEqual([]);
    await t.api('PATCH', '/api/integrations/lookups/place-search', { on: false });
    for (const id of ['osm-nominatim', 'open-meteo-geocoding', 'postcodes-io', 'postcodes-io-places'] as const) expect(t.app.providers.permits(id), id).toBe(false);
    await t.api('PATCH', '/api/integrations/lookups/place-search', { on: true });
    expect(t.app.providers.permits('postcodes-io')).toBe(true);
    // A part switched off before 0.9.21 on its own: still said to be on, because something is still sent.
    t.app.providers.setEnabled('osm-nominatim', false, null);
    expect((await view()).lookups.find((l) => l.id === 'place-search')).toEqual({ id: 'place-search', on: true });
  });

  it('an area switched off takes its connections and sources with it', async () => {
    t = await createTestApp({ config: KEYS });
    t.app.settings.patch({ disabledModules: ['discover', 'smarthome'] });
    const v = await view();
    expect(ids(v)).toMatchObject({ connections: ['google-calendar'], sources: [] });
    expect(v.pictures).toBe(false);
  });
});

describe('what is worth telling an admin', () => {
  it('only a real, present fault in something in use, in plain words', async () => {
    t = await createTestApp({ config: KEYS });
    const health = t.app.services.health!;
    // One bad answer from the weather service a moment after a good one is not news.
    health.report('weather', { status: 'ok', ok: true });
    health.report('weather', { status: 'error', message: 'HTTP 503 from api.met.no' });
    expect((await view()).issues).toEqual([]);
    const long = new Date(Date.now() - 8 * 3_600_000).toISOString();
    t.app.db.prepare("UPDATE integration_health SET last_success_at = ? WHERE name = 'weather'").run(long);
    t.app.db.prepare("INSERT INTO calendar_feeds (id, name, url, member_ids, created_at, last_error) VALUES ('f1', 'Football club', 'https://club.example/x.ics', '[]', '2026-01-01', 'HTTP 500')").run();
    const { sources } = discoverHandle(t.app)!;
    for (let i = 0; i < 3; i++) sources.state.recordFailure('ticketmaster', { at: new Date().toISOString(), error: 'HTTP 401', backoffUntil: new Date().toISOString() });
    const { issues } = await view();
    expect(issues.map((i) => i.message)).toEqual([
      'Your calendar subscription “Football club” could not be refreshed.',
      'Some local events are temporarily unavailable. We’ll try again automatically.',
      'The weather forecast is temporarily unavailable. We’ll try again automatically.',
    ]);
    expect(JSON.stringify(issues)).not.toMatch(INTERNAL);
    // Heard long ago and not since: history.
    t.app.db.prepare("UPDATE integration_health SET last_report_at = '2026-01-01T00:00:00.000Z' WHERE name = 'weather'").run();
    expect((await view()).issues.map((i) => i.id)).not.toContain('weather');
  });
});

/** Things an update must keep working, and keep private. */
describe('what an update must not break or give away', () => {
  const ics = 'BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:a1\r\nSUMMARY:School fair\r\nDTSTART:' + new Date(Date.now() + 5 * 86_400_000).toISOString().replace(/[-:]|\.\d+/g, '') + '\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';

  it('an event without a link gets the calendar’s website', () => {
    const [event] = icsToEvents(ics, 'https://school.example.org/cal/private-SECRET/basic.ics', { timezone: 'Europe/London', window: { from: '2020-01-01', to: '2099-01-01' } } as never);
    expect(event).toMatchObject({ title: 'School fair', url: 'https://school.example.org/' });
  });

  it('community calendars switched off before: said so, switched on by a press or by adding one', async () => {
    for (const change of [{ on: true }, { addresses: ['https://school.example.org/events.ics', 'https://club.example.org/events.ics'] }]) {
      t = await createTestApp();
      const { sources } = discoverHandle(t.app)!;
      sources.setConfig('icsfeeds', ['https://school.example.org/events.ics']);
      sources.setEnabled('icsfeeds', false);
      t.app.providers.setEnabled('ics-feeds', false, t.admin.id);
      expect((await view()).sources[0]).toMatchObject({ id: 'community-calendars', on: false, canAdd: true });
      expect((await t.api<IntegrationsView>('PATCH', '/api/integrations/sources/community-calendars', change)).body.sources[0]).toMatchObject({ on: true, state: 'connected' });
      expect(t.app.providers.permits('ics-feeds')).toBe(true);
      if ('on' in change) await t.close();
    }
  });

  it('an added calendar is due at once, however recently the others were read', async () => {
    t = await createTestApp();
    const { sources } = discoverHandle(t.app)!;
    await t.api('PATCH', '/api/integrations/sources/community-calendars', { addresses: ['https://school.example.org/events.ics'] });
    t.app.db.prepare("UPDATE discover_sources SET last_attempt_at = ?, next_run_at = NULL WHERE id = 'icsfeeds'").run(new Date(Date.now() - 3_600_000).toISOString());
    await t.api('PATCH', '/api/integrations/sources/community-calendars', { addresses: ['https://school.example.org/events.ics', 'https://club.example.org/events.ics'] });
    expect(t.app.db.prepare("SELECT last_attempt_at FROM discover_sources WHERE id = 'icsfeeds'").get()).toEqual({ last_attempt_at: null });
    expect(sources.isOn('icsfeeds')).toBe(true);
  });

  it('makes no Ticketmaster request while it is switched off', async () => {
    t = await createTestApp({ config: KEYS });
    t.app.settings.patch(LONDON);
    discoverHandle(t.app)!.sources.setEnabled('ticketmaster', false);
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    try {
      expect((await view()).sources.find((s) => s.id === 'ticketmaster')).toMatchObject({ on: false });
      await t.api('POST', '/api/discover/refresh', {});
      await t.api('GET', '/api/discover/events');
      expect(JSON.stringify(fetch.mock.calls)).not.toContain('ticketmaster');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('Google connected, but the server has no Google client any more: said on the page and on the calendar, and nothing is lost', async () => {
    t = await createTestApp();
    t.app.db.prepare("INSERT INTO gcal_accounts (id, member_id, email, refresh_token, created_at) VALUES ('g1', ?, 'alex@example.org', 'r', '2026-01-01')").run(t.admin.id);
    const v = await view();
    expect(v.connections[0]).toMatchObject({ id: 'google-calendar', state: 'unavailable' });
    expect(v.issues.map((i) => i.id)).toEqual(['google-off']);
    expect((await t.api('GET', '/api/gcal/status')).body).toMatchObject({ connected: true, configured: false });
  });

  it('a saved Google client that differs from the server’s own: everyone would connect again, and the page is told', async () => {
    t = await createTestApp({ config: KEYS });
    t.app.settings.patch({ integrations: { googleClientId: 'another-id', googleClientSecret: 'another-secret' } });
    expect((await view()).savedKeys).toEqual([{ id: 'google-calendar', name: 'Google Calendar', onServer: true, reconnect: true }]);
    t.app.settings.patch({ integrations: { googleClientId: 'id-from-env' } });
    expect((await view()).savedKeys[0]).toMatchObject({ reconnect: false });
  });

  it('feed addresses are only in the integrations answer, and an old page cannot overwrite the list', async () => {
    t = await createTestApp();
    await t.api('PATCH', '/api/integrations/sources/deal-feeds', { addresses: ['https://deals.example/feed?token=PRIVATE'] });
    expect(JSON.stringify((await t.api('GET', '/api/settings')).body)).not.toContain('PRIVATE');
    const old = await t.api('PATCH', '/api/settings', { integrations: { dealFeeds: ['http://192.168.1.1/admin'] } });
    expect(old.status).toBe(409);
    expect(t.app.settings.get().integrations.dealFeeds).toEqual(['https://deals.example/feed?token=PRIVATE']);
    expect((await t.api('PATCH', '/api/settings', { integrations: { dealFeeds: [] } })).status).toBe(200);
  });

  it('one failed Ember call is not a standing fault; a refused key is', async () => {
    t = await createTestApp({ config: KEYS });
    const report = (detail: Record<string, unknown>) => t.app.services.health!.report('anthropic', { label: 'Ember', status: 'error', message: 'x', verified: false, detail } as never);
    t.app.services.health!.report('anthropic', { label: 'Ember', status: 'ok', ok: true, message: 'Working', verified: true });
    report({ httpStatus: 529 });
    expect((await view()).issues).toEqual([]);
    report({ httpStatus: 401 });
    expect((await view()).issues).toHaveLength(1);
    // It ends when the key is changed, without waiting for somebody to chat.
    const added = await t.api('POST', '/api/admin/ember/providers', { kind: 'anthropic', apiKey: 'sk-ant-a-new-key-0123456789', models: [{ id: 'claude-sonnet-5-5' }] });
    expect(added.status).toBe(200);
    expect((await view()).issues).toEqual([]);
  });

  it('no switch for maps where the server has a tile service of its own', async () => {
    vi.stubEnv('HOMEWICK_MAP_TILE_URL', 'https://tiles.example/{z}/{x}/{y}.png');
    vi.stubEnv('HOMEWICK_MAP_TILE_ATTRIBUTION', 'Example');
    try {
      t = await createTestApp();
      expect(ids(await view()).lookups).not.toContain('maps');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('on Homewick Cloud, only what is available there is offered', async () => {
    t = await createTestApp({ edition: 'free', config: cloudHousehold() });
    expect((await t.api('GET', '/api/energy/price-cap')).body.feed).toMatchObject({ offered: false, url: '' });
    expect((await t.api('PUT', '/api/energy/price-cap/settings', { feedUrl: 'https://files.example/cap.json' })).status).toBe(400);
    expect((await t.api('PUT', '/api/vehicles/charging/fuel-feed', { enabled: true, urls: ['https://fuel.example/prices.json'] })).status).toBe(400);
    expect((await t.api('POST', '/api/calendar/feeds', { name: 'Club', url: 'https://club.example/a.ics' })).status).toBe(400);
    // Nor asked to fetch, where one was saved before.
    expect((await t.api('POST', '/api/meals/recipes/import', { url: 'https://recipes.example/toast' })).status).toBe(400);
    expect((await t.api('PUT', '/api/vehicles/charging/setup', { mode: 'agile', agileRegion: 'G' })).status).toBe(400);
    expect((await t.api('PUT', '/api/smarthome/connection', { url: 'https://home.example.org', token: 'x'.repeat(60) })).status).toBe(400);
    expect((await t.api('GET', '/api/settings')).body.integrationStatus).toMatchObject({ recipeImport: false, energyPrices: false, homeAssistant: false, calendarLinks: false });
    expect((await t.api('POST', '/api/energy/price-cap/fetch')).status).toBe(400);
    expect((await t.api('POST', '/api/vehicles/charging/fuel-feed/refresh')).status).toBe(400);
  });

  it('switching a source off and on does not get round its provider’s waiting time', async () => {
    t = await createTestApp({ config: KEYS });
    const waiting = { last_attempt_at: new Date(Date.now() - 60_000).toISOString() };
    const { sources } = discoverHandle(t.app)!;
    sources.setEnabled('ticketmaster', true);
    t.app.db.prepare("UPDATE discover_sources SET last_attempt_at = ? WHERE id = 'ticketmaster'").run(waiting.last_attempt_at);
    await t.api('PATCH', '/api/integrations/sources/ticketmaster', { on: false });
    await t.api('PATCH', '/api/integrations/sources/ticketmaster', { on: true });
    expect(t.app.db.prepare("SELECT last_attempt_at FROM discover_sources WHERE id = 'ticketmaster'").get()).toEqual(waiting);
  });

  it('keeps offering Home Assistant to a household that connected it before', async () => {
    t = await createTestApp({ edition: 'free', config: cloudHousehold() });
    const offered = async () => (await t.api('GET', '/api/settings')).body.integrationStatus.homeAssistant;
    expect(await offered()).toBe(false);
    t.app.db.prepare("INSERT INTO smarthome_kv (key, value, updated_at) VALUES ('address', '\"https://home.example\"', '2026-01-01')").run();
    t.app.settings.patch({ units: 'metric' });
    expect(await offered()).toBe(true);
  });
});
