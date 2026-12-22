/**
 * "Where is this screen?": a newly paired wall display may read what suits the place it is in, plus the areas of the
 * panels it shows. Displays from before the question keep what they had.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DISPLAY_PANELS, type Briefing, type DisplayInfo, type DisplayLayout, type DisplayLink, type StartPairing } from '@homewick/shared';
import { assistantState } from '../modules/assistant/state.js';
import { cookieFrom, createTestApp, pairWithCode, TEST_PIN, type TestApp } from '../test/helpers.js';
import { cleanDisplayConfig } from './devices.js';
import { localDate } from './util.js';
import { DEFAULT_DISPLAY_PANELS } from './settings.js';

vi.setConfig({ testTimeout: 60_000 });
let t: TestApp;
afterEach(async () => t?.close());

const as = async (cookie: string, url: string) => {
  const res = await t.app.inject({ method: 'GET', url, headers: { cookie } });
  return { status: res.statusCode, body: res.json() };
};
const pair = async (extra: Record<string, unknown> = {}) => (await pairWithCode(t.app, t.cookie, 'display', { name: 'New screen', ...extra })).cookie;
const info = async (cookie: string) => (await as(cookie, '/api/auth/display')).body as DisplayInfo;
const links = async () => (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body;
const TRIPS = '/api/trips';
const EMERGENCY = '/api/house/emergency';

describe('a newly paired wall display', () => {
  it('when nobody says where it is, keeps every panel and Photos, but cannot read trips or the emergency page', async () => {
    t = await createTestApp();
    const cookie = await pair();
    expect((await info(cookie)).panels).toEqual([...DEFAULT_DISPLAY_PANELS]);
    for (const url of ['/api/photos/slideshow', '/api/meals/today', '/api/pets/today', '/api/occasions', '/api/discover/suggestions', '/api/lists']) expect((await as(cookie, url)).status, url).toBe(200);
    for (const url of [TRIPS, EMERGENCY, '/api/smarthome/summary']) expect(await as(cookie, url), url).toMatchObject({ status: 403, body: { error: 'display_area_off' } });
  });

  it.each(['hallway', 'kitchen', 'private'])('as %s, shows every panel the household chose', async (place) => {
    t = await createTestApp();
    await t.api('PATCH', '/api/settings', { display: { panels: [...DISPLAY_PANELS] } });
    expect((await info(await pair({ place }))).panels).toEqual([...DISPLAY_PANELS]);
  });

  it('in a hallway reads only lists and what its panels show; in a private room, every area', async () => {
    t = await createTestApp();
    await t.api('PATCH', '/api/settings', { display: { panels: ['clock', 'today', 'photos'] } });
    const hall = await pair({ place: 'hallway' });
    expect((await info(hall)).areas).toEqual(['lists', 'photos']);
    expect((await as(hall, '/api/pets')).status).toBe(403);
    const bedroom = await pair({ place: 'private' });
    for (const url of [TRIPS, EMERGENCY, '/api/pets']) expect((await as(bedroom, url)).status, url).toBe(200);
    expect((await as(bedroom, '/api/money/summary')).status).toBe(403);
    // Admins see both, in the same terms.
    expect((await links()).map((l) => [l.config?.place, l.areas])).toEqual([
      ['hallway', ['lists', 'photos']],
      ['private', ['lists', 'chores', 'meals', 'photos', 'discover', 'occasions', 'trips', 'pets', 'house', 'smarthome']],
    ]);
  });

  it('gains and loses areas with its panels, at any time of day, without being set up again', async () => {
    t = await createTestApp();
    const hall = await pair({ place: 'hallway' });
    expect((await as(hall, '/api/pets/today')).status).toBe(403);
    await t.api('PATCH', '/api/settings', { display: { panels: ['clock', 'pets'] } });
    expect((await as(hall, '/api/pets/today')).status).toBe(200);
    expect(await info(hall)).toMatchObject({ panels: ['clock', 'pets'], areas: ['lists', 'pets'] });
    // A saved layout used for part of the day counts all day, so nothing is missing when its time comes.
    const morning = (await t.api<DisplayLayout>('POST', '/api/display/layouts', { name: 'Morning', panels: ['chores'] })).body;
    await t.api('PATCH', '/api/settings', { display: { schedule: [{ from: '06:00', to: '06:01', layoutId: morning.id }] } });
    expect((await info(hall)).areas).toEqual(['lists', 'chores', 'pets']);
    const [link] = await links();
    await t.api('PATCH', `/api/auth/display-links/${link!.id}`, { config: { panels: ['photos'] }, parentPin: TEST_PIN });
    expect(await info(hall)).toMatchObject({ panels: ['photos'], areas: ['lists', 'photos'] });
  });

  it("shows the household's own briefing unless it may not see the chores or lists in it", async () => {
    t = await createTestApp();
    await t.api('PATCH', '/api/settings', { display: { panels: ['clock', 'today'] } });
    const state = assistantState(t.app);
    state.store.addBriefing({ kind: 'morning', memberId: null, headline: 'Written by AI', text: 'Hoover the stairs today.', generatedBy: 'ai', localDate: localDate(t.app.settings.get().timezone, state.now()) });
    state.householdBriefingVersion = state.eventsVersion;
    const briefing = async (cookie: string) => (await as(cookie, '/api/assistant/briefing?scope=household')).body as Briefing;
    for (const place of ['kitchen', 'private']) expect(await briefing(await pair({ place })), place).toMatchObject({ generatedBy: 'ai', text: 'Hoover the stairs today.' });
    const hall = await pair({ place: 'hallway' });
    const limited = await briefing(hall);
    expect(limited).toMatchObject({ id: 'display', generatedBy: 'rules' });
    expect(limited.text).not.toContain('Hoover');
    // With a chores panel it may see chores as well as lists, so nothing in the household's briefing is hidden from it.
    await t.api('PATCH', '/api/settings', { display: { panels: ['clock', 'chores'] } });
    expect((await briefing(hall)).generatedBy).toBe('ai');
  });

  it.each([
    ['private', { place: 'private' }],
    ['kitchen', {}],
  ])('through start.homewick.app, is set up for the place the admin chose (%s)', async (place, extra) => {
    const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'hw-place-'));
    t = await createTestApp({ edition: 'free', config: { cloud: { installationId: '6f1c2a4e-1b2c-4d5e-8f90-123456789abc', licenceFile: path.join(dir, 'licence'), statusFile: path.join(dir, 'status.json') } } });
    const { start } = (await t.api<StartPairing>('POST', '/api/security/devices/pair', { code: 'KX7P-3MRD', parentPin: TEST_PIN, kind: 'display', name: 'Wall', ...extra })).body;
    const cookie = cookieFrom(await t.app.inject({ method: 'POST', url: '/api/auth/device/start-ticket', payload: { ticket: start.ticket } }));
    expect((await links()).map((l) => l.config?.place)).toEqual([place]);
    expect((await as(cookie, EMERGENCY)).status).toBe(place === 'private' ? 200 : 403);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a display that is already set up', () => {
  it('from before the question still reads every area, also for a screen paired to its settings', async () => {
    t = await createTestApp();
    const cookie = await pair();
    const [link] = await links();
    // What pairing stored before.
    t.app.db.prepare(`UPDATE display_links SET config = '{}' WHERE id = ?`).run(link!.id);
    for (const url of [TRIPS, EMERGENCY, '/api/pets']) expect((await as(cookie, url)).status, url).toBe(200);
    const second = await pair({ displayLinkId: link!.id, place: 'hallway' });
    expect((await as(second, TRIPS)).status).toBe(200);
    expect((await links())[0]!.config).toMatchObject({ areas: null, place: null });
  });

  it('keeps one answer: areas chosen by hand or a place, whichever was given last', () => {
    const hall = cleanDisplayConfig({ place: 'hallway' });
    // An app from before the question sends no place: the display keeps it.
    expect(cleanDisplayConfig({ areas: null, allowTicks: false }, hall)).toMatchObject({ areas: null, place: 'hallway', allowTicks: false });
    const own = cleanDisplayConfig({ areas: ['trips'] }, hall);
    expect(own).toMatchObject({ areas: ['trips'], place: null });
    expect(cleanDisplayConfig({ theme: 'dark' }, own)).toMatchObject({ areas: ['trips'], place: null });
    expect(cleanDisplayConfig({ place: 'kitchen' }, own)).toMatchObject({ areas: null, place: 'kitchen' });
    // One this version does not know never means "everything".
    expect(cleanDisplayConfig({ place: 'garage' })).toMatchObject({ place: 'hallway' });
  });
});
