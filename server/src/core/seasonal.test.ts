/**
 * Seasonal appearance on the wall display: the dates of each theme, off until chosen, the household's choice and one
 * display's own, and nothing stored that this version does not know.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanDisplaySeasonal, cleanSeasonal, DEFAULT_SEASON_THEMES, defaultSeasonal, easterSunday, nextSeasonDates, SEASON_THEMES, seasonDates, seasonOn, seasonToShow, type DisplayLink, type HouseholdSettings, type SeasonTheme } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { as, displayCookie, noInternet } from '../test/scenario-kit.js';

const england = { region: 'england-and-wales', country: 'GB' } as const;
const scotland = { region: 'scotland', country: 'GB' } as const;
const northernIreland = { region: 'northern-ireland', country: 'GB' } as const;
const usual = (date: string, place: Parameters<typeof seasonOn>[2] = england) => seasonOn(date, DEFAULT_SEASON_THEMES, place);

describe('the dates of each theme', () => {
  it('starts and ends on the right day', () => {
    const edges: [string, SeasonTheme | null][] = [
      ['2026-11-30', null], ['2026-12-01', 'christmas'], ['2026-12-30', 'christmas'],
      ['2026-12-31', 'new-year'], ['2027-01-01', 'new-year'], ['2027-01-02', 'christmas'], ['2027-01-05', 'christmas'],
      ['2027-01-06', 'winter'], ['2027-01-31', 'winter'], ['2027-02-01', null],
      ['2027-03-19', null], ['2027-03-20', 'spring'], ['2027-04-30', 'spring'], ['2027-05-01', null],
      ['2027-06-20', null], ['2027-06-21', 'summer'], ['2027-08-31', 'summer'], ['2027-09-01', null],
      ['2027-09-21', null], ['2027-09-22', 'autumn'], ['2027-10-24', 'autumn'], ['2027-10-25', 'halloween'], ['2027-10-31', 'halloween'],
      ['2027-11-01', 'autumn'], ['2027-11-02', 'autumn'], ['2027-11-03', 'bonfire'], ['2027-11-05', 'bonfire'], ['2027-11-06', 'autumn'], ['2027-11-14', 'autumn'], ['2027-11-15', null],
    ];
    for (const [date, theme] of edges) expect([date, usual(date)]).toEqual([date, theme]);
  });

  it('moves Easter with the year, from Palm Sunday to Easter Monday', () => {
    for (const [year, sunday] of [[2008, '2008-03-23'], [2024, '2024-03-31'], [2026, '2026-04-05'], [2027, '2027-03-28'], [2028, '2028-04-16'], [2038, '2038-04-25']] as const) expect(easterSunday(year)).toBe(sunday);
    expect(seasonDates('easter', 2027)).toEqual({ from: '2027-03-21', to: '2027-03-29' });
    expect([usual('2027-03-20'), usual('2027-03-21'), usual('2027-03-29'), usual('2027-03-30')]).toEqual(['spring', 'easter', 'easter', 'spring']);
    // The earliest Easters begin before spring does here, the latest ends with April.
    expect([usual('2008-03-15'), usual('2008-03-16')]).toEqual([null, 'easter']);
    expect([usual('2038-04-26'), usual('2038-04-27')]).toEqual(['easter', 'spring']);
  });

  it('follows where the household is', () => {
    // 2 January is a holiday in Scotland.
    expect([usual('2027-01-02', scotland), usual('2027-01-03', scotland), usual('2027-01-02', northernIreland)]).toEqual(['new-year', 'christmas', 'christmas']);
    // Bonfire Night is not kept in Northern Ireland or outside the UK; autumn goes on.
    expect([usual('2027-11-05', scotland), usual('2027-11-05', northernIreland), usual('2027-11-05', { ...england, country: 'IE' })]).toEqual(['bonfire', 'autumn', 'autumn']);
    expect([usual('2027-11-05', { ...england, country: '' }), usual('2027-01-02', { ...scotland, country: 'FR' })]).toEqual(['bonfire', 'christmas']);
    expect(nextSeasonDates('bonfire', '2027-06-01', northernIreland)).toBeNull();
  });

  it('shows nothing for a theme that is switched off, and the season under it where there is one', () => {
    const without = (...off: SeasonTheme[]) => DEFAULT_SEASON_THEMES.filter((t) => !off.includes(t));
    expect(seasonOn('2026-12-25', without('christmas'))).toBe('winter');
    expect(seasonOn('2026-12-25', without('christmas', 'winter'))).toBeNull();
    expect(seasonOn('2027-10-31', without('halloween'))).toBe('autumn');
    expect(seasonOn('2026-12-25', [])).toBeNull();
  });

  it('keeps the single days to a household that adds them', () => {
    const days = ['2027-02-14', '2027-03-01', '2027-03-17', '2027-04-23', '2027-11-30'];
    expect(days.map((d) => usual(d))).toEqual([null, null, null, 'spring', null]);
    expect(days.map((d) => seasonOn(d, SEASON_THEMES))).toEqual(['valentines', 'st-davids', 'st-patricks', 'st-georges', 'st-andrews']);
  });

  it('gives the dates that are on or come next', () => {
    expect(nextSeasonDates('christmas', '2027-01-03')).toEqual({ from: '2026-12-01', to: '2027-01-05' });
    expect(nextSeasonDates('christmas', '2027-01-06')).toEqual({ from: '2027-12-01', to: '2028-01-05' });
    expect(nextSeasonDates('easter', '2027-04-01')).toEqual({ from: '2028-04-09', to: '2028-04-17' });
  });

  it('has a yearly place for every theme, and an answer for every day of twelve years', () => {
    for (const t of SEASON_THEMES) expect(seasonDates(t, 2028), t).not.toBeNull();
    const seen = new Set<string | null>();
    for (let d = Date.parse('2026-01-01'); d < Date.parse('2038-01-01'); d += 86_400_000) seen.add(seasonOn(new Date(d).toISOString().slice(0, 10), SEASON_THEMES));
    expect([...seen].filter(Boolean).sort()).toEqual([...SEASON_THEMES].sort());
    expect(seen.has(null)).toBe(true);
    expect(seasonOn('nonsense', SEASON_THEMES)).toBeNull();
  });
});

describe('what is stored', () => {
  it('reads anything unknown as off, never as an error', () => {
    for (const v of [undefined, null, 'christmas', [], { mode: 'diwali-2031' }, { mode: 7 }]) expect(cleanSeasonal(v).mode).toBe('off');
    expect(cleanSeasonal({ mode: 'automatic', themes: ['winter', 'made-up', 'winter'], movement: 'yes' })).toEqual({ mode: 'automatic', themes: ['winter'], movement: false });
    expect(cleanDisplaySeasonal({ mode: 'made-up' })).toBeNull();
    expect(cleanDisplaySeasonal({ mode: 'off', themes: ['winter'] })).toEqual({ mode: 'off', movement: false });
    expect(seasonToShow(undefined, '2026-12-25')).toBeNull();
    expect(seasonToShow(defaultSeasonal(), '2026-12-25')).toBeNull();
    expect(seasonToShow({ ...defaultSeasonal(), mode: 'summer' }, '2026-12-25')).toBe('summer');
  });
});

describe('the settings', () => {
  let t: TestApp;
  beforeEach(async () => {
    noInternet();
    t = await createTestApp();
  });
  afterEach(() => t.close());
  const seasonal = async (cookie = t.cookie) => (await as<HouseholdSettings>(t, cookie, 'GET', '/api/settings')).body.display.seasonal;
  const patch = (value: unknown) => t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { seasonal: value } });

  it('is off to begin with, also for a household that saved its settings before there was one', async () => {
    expect(await seasonal()).toEqual(defaultSeasonal());
    await t.api('PATCH', '/api/settings', { display: { theme: 'dark' } });
    const row = t.app.db.prepare(`SELECT value FROM settings WHERE key = 'household'`).get() as { value: string };
    expect(JSON.parse(row.value).display.seasonal).toBeUndefined();
  });

  it('saves what was sent and leaves the rest, and refuses what it does not know', async () => {
    expect((await patch({ mode: 'automatic' })).body.display.seasonal).toEqual({ ...defaultSeasonal(), mode: 'automatic' });
    expect((await patch({ themes: ['winter', 'easter'] })).body.display.seasonal).toEqual({ mode: 'automatic', themes: ['easter', 'winter'], movement: false });
    expect((await patch({ movement: true })).body.display.seasonal).toMatchObject({ mode: 'automatic', movement: true });
    for (const bad of [null, 'christmas', [], { mode: 'party' }, { themes: 'winter' }, { themes: ['party'] }, { movement: 'yes' }]) expect((await patch(bad)).status).toBe(400);
    expect(await seasonal()).toEqual({ mode: 'automatic', themes: ['easter', 'winter'], movement: true });
    expect((await patch({ mode: 'off' })).body.display.seasonal?.mode).toBe('off');
  });

  it('lets one display differ, and needs no licence', async () => {
    const hall = await displayCookie(t, 'Hall');
    const link = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body[0]!;
    await patch({ mode: 'automatic', themes: ['winter'], movement: true });
    expect(await seasonal(hall)).toEqual({ mode: 'automatic', themes: ['winter'], movement: true });

    const own = (value: unknown) => t.api<DisplayLink>('PATCH', `/api/auth/display-links/${link.id}`, { config: { seasonal: value } });
    expect((await own({ mode: 'automatic', movement: false })).body.config).toMatchObject({ seasonal: { mode: 'automatic', movement: false } });
    // Which themes "automatic" may show stays the household's.
    expect(await seasonal(hall)).toEqual({ mode: 'automatic', themes: ['winter'], movement: false });
    // Changing something else about the display keeps it.
    expect((await t.api<DisplayLink>('PATCH', `/api/auth/display-links/${link.id}`, { config: { allowTicks: false } })).body.config).toMatchObject({ allowTicks: false, seasonal: { mode: 'automatic', movement: false } });
    await own({ mode: 'off', movement: false });
    expect((await seasonal(hall))?.mode).toBe('off');
    expect(await seasonal()).toMatchObject({ mode: 'automatic', movement: true });
    expect((await own(null)).body.config?.seasonal ?? null).toBeNull();
    expect((await seasonal(hall))?.mode).toBe('automatic');
    // A display cannot change it.
    expect((await as(t, hall, 'PATCH', '/api/settings', { display: { seasonal: { mode: 'summer' } } })).status).toBe(403);
  });
});
