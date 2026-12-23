/**
 * Wall display layouts for school days, weekends and holidays: working out what kind of day a date is (and saying
 * nothing when that is not known), changing at the household's midnight, and keeping the rules layouts already have:
 * off until chosen, part of Plus, and never showing a display an area it may not see.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { activeLayout, dayKind, planPanels, type DisplayLayout, type DisplayLink, type HouseholdSettings, type SchoolHoliday } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { as, displayCookie, noInternet } from '../test/scenario-kit.js';
import { effectiveDisplay, withAreas, DEFAULT_DISPLAY_CONFIG, scheduleIfEntitled } from './devices.js';
import { dayDates, readLayouts } from './layouts.js';

const HOLIDAYS: SchoolHoliday[] = [
  { name: 'Half term', start: '2027-05-31', end: '2027-06-04' },
  { name: 'Summer holidays', start: '2027-07-22', end: '2027-09-02' },
];

describe('what kind of day a date is', () => {
  it('tells school days, weekends and holidays apart', () => {
    expect(dayKind('2027-06-16', HOLIDAYS, false)).toBe('school'); // a Wednesday in term
    expect(dayKind('2027-06-19', HOLIDAYS, false)).toBe('weekend');
    expect(dayKind('2027-06-20', HOLIDAYS, false)).toBe('weekend');
    expect(dayKind('2027-05-03', HOLIDAYS, true)).toBe('holiday'); // the early May bank holiday
    expect(dayKind('2027-05-31', HOLIDAYS, false)).toBe('holiday'); // first and last day of a school holiday
    expect(dayKind('2027-06-04', HOLIDAYS, false)).toBe('holiday');
    expect(dayKind('2027-06-07', HOLIDAYS, false)).toBe('school');
    expect(dayKind('2027-08-07', HOLIDAYS, false)).toBe('weekend'); // a Saturday in the summer holidays is still a weekend
  });

  it('says nothing when it cannot know', () => {
    // After the last school holiday on the list, or with none, a weekday may or may not be a school day.
    expect(dayKind('2027-09-03', HOLIDAYS, false)).toBeNull();
    expect(dayKind('2027-06-16', [], false)).toBeNull();
    expect(dayKind('2027-06-16', undefined, false)).toBeNull();
    // Without the bank holiday dates it could be one.
    expect(dayKind('2027-06-16', HOLIDAYS, null)).toBeNull();
    // What is known without them still counts.
    expect(dayKind('2027-06-19', [], null)).toBe('weekend');
    expect(dayKind('2027-07-26', HOLIDAYS, null)).toBe('holiday');
    // Entries that are not real ranges count for nothing.
    expect(dayKind('2027-06-16', [{ name: 'x', start: 'summer', end: 'autumn' }, { name: 'y', start: '2027-09-01', end: '2027-07-01' }], false)).toBeNull();
    expect(dayKind('nonsense', HOLIDAYS, false)).toBeNull();
  });
});

describe('layouts for kinds of day', () => {
  let t: TestApp;
  beforeEach(async () => {
    // The days below are in June 2027. Set up before them, so that no clock here ever goes back.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-06-01T11:00:00Z') });
    noInternet();
    t = await createTestApp();
  });
  afterEach(async () => {
    vi.useRealTimers();
    await t.close();
  });

  const settings = async (cookie = t.cookie) => (await as<HouseholdSettings>(t, cookie, 'GET', '/api/settings')).body;
  const layout = async (name: string, panels: string[]) => {
    const res = await t.api<DisplayLayout>('POST', '/api/display/layouts', { name, panels });
    expect(res.status).toBe(200);
    return res.body;
  };
  const bankHolidays = (...dates: string[]) => {
    for (const date of dates) t.app.db.prepare("INSERT INTO home_bank_holidays (division, date, title) VALUES ('england-and-wales', ?, 'Bank holiday')").run(date);
  };
  const access = { id: 'x', name: 'Hall', config: { ...DEFAULT_DISPLAY_CONFIG } };
  const shown = (iso: string, config = access.config) => {
    const at = new Date(iso);
    const s = scheduleIfEntitled(t.app, t.app.settings.get());
    return effectiveDisplay({ ...access, config }, s, readLayouts(t.app.db), at, dayDates(t.app, s, at)).panels;
  };
  const choose = async (dayLayouts: object, extra: object = {}) => t.api<HouseholdSettings>('PATCH', '/api/settings', { schoolHolidays: HOLIDAYS, display: { dayLayouts, ...extra } });

  it('changes nothing until a layout is chosen', async () => {
    const before = await settings();
    expect(before.display).not.toHaveProperty('dayLayouts');
    expect(before.display.layout).not.toHaveProperty('days');
    await choose({ school: null, weekend: null });
    const after = await settings();
    expect(after.display).not.toHaveProperty('dayLayouts');
    expect(after.display.layout).toEqual(before.display.layout);
  });

  it('shows each kind of day its layout, changing at midnight in the household’s time zone', async () => {
    bankHolidays('2027-05-03', '2027-08-30', '2027-12-27');
    const school = await layout('School', ['clock', 'today', 'bins']);
    const weekend = await layout('Weekend', ['clock', 'photos']);
    const holiday = await layout('Holiday', ['clock', 'weather']);
    const usual = (await settings()).display.panels;
    expect((await choose({ school: school.id, weekend: weekend.id, holiday: holiday.id })).status).toBe(200);
    expect((await settings()).display.dayLayouts).toEqual({ school: school.id, weekend: weekend.id, holiday: holiday.id });

    // British Summer Time: midnight in London is 23:00 the day before in UTC.
    expect(shown('2027-06-18T22:59:00Z')).toEqual(school.panels); // Friday 23:59
    expect(shown('2027-06-18T23:00:00Z')).toEqual(weekend.panels); // Saturday 00:00
    expect(shown('2027-06-20T22:59:00Z')).toEqual(weekend.panels);
    expect(shown('2027-06-20T23:00:00Z')).toEqual(school.panels);
    expect(shown('2027-05-03T11:00:00Z')).toEqual(holiday.panels); // a bank holiday Monday
    expect(shown('2027-07-26T11:00:00Z')).toEqual(holiday.panels); // the summer holidays
    expect(shown('2027-09-03T11:00:00Z')).toEqual(usual); // after the last school holiday on the list

    await t.api('PATCH', '/api/settings', { timezone: 'America/New_York' });
    expect(shown('2027-06-18T23:00:00Z')).toEqual(school.panels); // still Friday evening there
    expect(shown('2027-06-19T04:00:00Z')).toEqual(weekend.panels);
  });

  it('keeps the ordinary layout on a weekday while the bank holiday dates are missing or run out', async () => {
    const school = await layout('School', ['clock', 'today']);
    await choose({ school: school.id });
    const usual = (await settings()).display.panels;
    expect(shown('2027-06-16T11:00:00Z')).toEqual(usual);
    bankHolidays('2026-12-28');
    expect(shown('2027-06-16T11:00:00Z')).toEqual(usual);
    bankHolidays('2027-12-28');
    expect(shown('2027-06-16T11:00:00Z')).toEqual(school.panels);
    // Another country has no gov.uk dates to wait for: its public holidays go on the school holidays list.
    t.app.db.prepare('DELETE FROM home_bank_holidays').run();
    await t.api('PATCH', '/api/settings', { country: 'IE' });
    expect(shown('2027-06-16T11:00:00Z')).toEqual(school.panels);
  });

  it('gives a display dates for two weeks, so it changes by itself without the server', async () => {
    const weekend = await layout('Weekend', ['clock', 'photos']);
    await choose({ weekend: weekend.id });
    const hall = await displayCookie(t);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-06-16T11:00:00Z') });
    const got = (await settings(hall)).display;
    expect(got).not.toHaveProperty('dayLayouts'); // its own plan only, not the household's choices
    const plan = got.layout!;
    expect(plan.days).toEqual([{ layoutId: weekend.id, name: 'Weekend', panels: ['clock', 'photos'], panelSizes: {}, dates: ['2027-06-19', '2027-06-20', '2027-06-26', '2027-06-27'] }]);
    expect(activeLayout(plan, '23:59', '2027-06-18').layoutId).toBe('household');
    expect(activeLayout(plan, '00:00', '2027-06-19').layoutId).toBe(weekend.id);
    // Beyond the dates it was given, the ordinary layout.
    expect(activeLayout(plan, '12:00', '2027-07-03').layoutId).toBe('household');
  });

  it('lets a time of day win, and leaves a display with a layout of its own alone', async () => {
    const weekend = await layout('Weekend', ['clock', 'photos']);
    const morning = await layout('Morning', ['clock', 'weather']);
    await choose({ weekend: weekend.id }, { schedule: [{ from: '06:00', to: '09:00', layoutId: morning.id }] });
    expect(shown('2027-06-19T07:00:00Z')).toEqual(morning.panels);
    expect(shown('2027-06-19T11:00:00Z')).toEqual(weekend.panels);
    expect(shown('2027-06-19T11:00:00Z', { ...DEFAULT_DISPLAY_CONFIG, layoutId: morning.id })).toEqual(morning.panels);
    expect(shown('2027-06-19T11:00:00Z', { ...DEFAULT_DISPLAY_CONFIG, panels: ['clock', 'bins'] })).toEqual(['clock', 'bins']);
  });

  it('never shows a display an area it may not see, on any day', async () => {
    const weekend = await layout('Weekend', ['clock', 'chores', 'pets', 'lists']);
    await choose({ weekend: weekend.id });
    const saturday = '2027-06-19T11:00:00Z';
    expect(shown(saturday, { ...DEFAULT_DISPLAY_CONFIG, areas: ['lists'] })).toEqual(['clock', 'lists']);
    await t.api('PATCH', '/api/settings', { disabledModules: ['pets'] });
    expect(shown(saturday)).toEqual(['clock', 'chores', 'lists']);

    // A display's place lets it see what its panels show. That must not come and go with the date, and is written down.
    await displayCookie(t, 'Hall');
    const id = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body.find((l) => l.name === 'Hall')!.id;
    await t.api('PATCH', '/api/settings', { disabledModules: [], display: { dayLayouts: {}, panels: ['clock'] } });
    expect((await t.api('PATCH', `/api/auth/display-links/${id}`, { config: { place: 'hallway' } })).status).toBe(200);
    const hallway = { ...DEFAULT_DISPLAY_CONFIG, place: 'hallway' as const };
    expect(withAreas(t.app, hallway).areas).not.toContain('pets');
    await choose({ weekend: weekend.id });
    expect(withAreas(t.app, hallway).areas).toEqual(expect.arrayContaining(['pets', 'chores', 'lists']));
    const log = t.app.db.prepare("SELECT summary FROM platform_activity WHERE action = 'display-areas-changed' ORDER BY rowid DESC").get() as { summary: string };
    expect(log.summary).toContain('was allowed to show more areas');
  });

  it('needs Plus: refused on Free, and choices made before are kept but not followed', async () => {
    const weekend = await layout('Weekend', ['clock', 'photos']);
    await choose({ weekend: weekend.id });
    const hall = await displayCookie(t);
    const saturday = '2027-06-19T11:00:00Z';
    expect((await settings(hall)).display.layout).toHaveProperty('days');
    expect(shown(saturday)).toEqual(weekend.panels);
    t.app.entitlements.removeLicences();
    expect((await settings(hall)).display.layout).not.toHaveProperty('days');
    expect(shown(saturday)).toEqual((await settings()).display.panels);
    expect((await settings()).display.dayLayouts).toEqual({ weekend: weekend.id });
    expect((await choose({ school: weekend.id })).status).toBe(403);
    // Taking them away is always allowed.
    expect((await choose({})).status).toBe(200);
    expect((await settings()).display).not.toHaveProperty('dayLayouts');
  });

  it('refuses nonsense, and drops a layout that is removed', async () => {
    const weekend = await layout('Weekend', ['clock', 'photos']);
    const school = await layout('School', ['clock', 'today']);
    for (const bad of ['weekend', [], null, { weekend: 5 }, { weekend: '' }, { bankHoliday: weekend.id }]) {
      expect((await t.api('PATCH', '/api/settings', { display: { dayLayouts: bad } })).status).toBe(400);
    }
    await choose({ weekend: weekend.id, school: school.id, holiday: 'gone' });
    // One that no longer exists is left out of the plan.
    expect(planPanels((await settings()).display.layout!)).not.toHaveLength(0);
    expect((await settings()).display.layout!.days!.map((d) => d.name)).toEqual(['School', 'Weekend']);
    await t.api('DELETE', `/api/display/layouts/${weekend.id}`);
    expect((await settings()).display.dayLayouts).toEqual({ school: school.id, holiday: 'gone' });
    const adult = await t.addMember({ name: 'Sam' });
    expect((await as(t, adult.cookie, 'PATCH', '/api/settings', { display: { dayLayouts: {} } })).status).toBe(403);
  });
});
