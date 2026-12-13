/**
 * Customisable dashboards: the widget contract, Today card sizes in member prefs, saved wall layouts, which
 * layout each display shows (and when), reading settings saved before any of this existed, and the privacy rules:
 * switched-off areas disappear, adults-only widgets never reach children or displays, and a display only gets
 * data it could already see.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  activeLayout,
  cleanCardSizes,
  cleanPanelSizes,
  DISPLAY_PANELS,
  inPeriod,
  widgetRoute,
  widgetsFor,
  WIDGETS,
  type DisplayInfo,
  type DisplayLayout,
  type DisplayLink,
  type HouseholdSettings,
  type MemberPrefs,
  type ModuleKey,
} from '@homewick/shared';
import { ALL_PANELS } from '../../../web/src/features/display/layout';
import { buildPlan } from '../../../web/src/features/display/layout';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { as, displayCookie, noInternet, plus, today } from '../test/scenario-kit.js';
import { effectiveDisplay } from './devices.js';
import { layoutPlan, readLayouts } from './layouts.js';
import { MODULE_KEYS, moduleForPath } from './modules.js';

/** Query strings the summary routes need. */
const QUERY: Record<string, () => string> = {
  '/api/events': () => `?from=${today()}&to=${plus(7)}`,
  '/api/agenda': () => `?from=${today()}&to=${plus(7)}`,
  '/api/chores/schedule': () => `?from=${today()}&to=${today()}`,
  '/api/holidays': () => `?from=${today()}&to=${plus(7)}`,
  '/api/discover/events': () => `?from=${today()}&to=${plus(14)}`,
};
const url = (route: string) => `${route}${QUERY[route]?.() ?? ''}`;

const routesOf = (surface: 'today' | 'display') => WIDGETS.filter((w) => w[surface]).map((w) => ({ w, route: widgetRoute(w, surface) }));

describe('the widget contract', () => {
  it('has one widget per id, card and panel, and every widget names its sizes, route and area', () => {
    const ids = WIDGETS.map((w) => w.id);
    expect(new Set(ids).size).toBe(ids.length);
    const cards = WIDGETS.flatMap((w) => (w.today ? [w.today.card] : []));
    expect(new Set(cards).size).toBe(cards.length);
    // Today's cards, in the order they have always come in (ids are stored in people's prefs: never renamed).
    expect(cards).toEqual(['briefing', 'agenda', 'dinner', 'chores', 'pets', 'coming-up', 'bins', 'trip', 'smarthome', 'renewals', 'money', 'car', 'house', 'shopping', 'locations', 'photo', 'ideas', 'medicines']);
    // Every panel the display has ever had, and the layout engine knows each one.
    expect([...DISPLAY_PANELS].sort()).toEqual([...ALL_PANELS].sort());
    for (const w of WIDGETS) {
      expect(w.sizes.length).toBeGreaterThan(0);
      expect(w.dataRoute.startsWith('/api/')).toBe(true);
      if (w.today) expect(w.sizes).toContain(w.today.defaultSize);
    }
  });

  it('owns each widget by the area whose routes serve its data', () => {
    for (const surface of ['today', 'display'] as const) {
      for (const { w, route } of routesOf(surface)) {
        // A widget of a switchable area reads that area's route (so switching the area off empties it);
        // a widget of an always-on part reads no switchable area's route.
        expect([w.id, moduleForPath(route)]).toEqual([w.id, w.module]);
      }
    }
  });

  it('never offers an adults-only widget to a wall display or a child', () => {
    expect(WIDGETS.filter((w) => w.adultOnly && w.display)).toEqual([]);
    for (const role of ['admin', 'adult', 'child', 'display'] as const) {
      expect(widgetsFor('display', { role, disabledModules: [] }).some((w) => w.adultOnly)).toBe(false);
    }
    expect(widgetsFor('today', { role: 'child', disabledModules: [] }).some((w) => w.adultOnly)).toBe(false);
    expect(widgetsFor('today', { role: 'adult', disabledModules: [] }).some((w) => w.adultOnly)).toBe(true);
  });

  it('leaves out the widgets of switched-off areas', () => {
    const off: ModuleKey[] = ['meals', 'pets', 'money'];
    for (const surface of ['today', 'display'] as const) {
      const shown = widgetsFor(surface, { role: 'admin', disabledModules: off });
      expect(shown.some((w) => w.module && off.includes(w.module))).toBe(false);
      expect(shown.length).toBeGreaterThan(0);
    }
  });

  it('cleans sizes: unknown cards and panels, sizes a widget does not offer, and default sizes are dropped', () => {
    expect(cleanCardSizes({ bins: 'large', agenda: 'medium', made_up: 'large', trip: 'huge', money: 'medium' })).toEqual({ bins: 'large', money: 'medium' });
    // Strips come in one size; medium is the default and is not stored.
    expect(cleanPanelSizes({ clock: 'large', photos: 'large', today: 'medium', chores: 'small', money: 'large', nope: 'small' })).toEqual({ photos: 'large', chores: 'small' });
    expect(cleanCardSizes(null)).toEqual({});
    expect(cleanPanelSizes(['photos'])).toEqual({});
  });

  it('switches by time of day, across midnight too', () => {
    expect(inPeriod('07:00', '06:00', '09:30')).toBe(true);
    expect(inPeriod('09:30', '06:00', '09:30')).toBe(false);
    expect(inPeriod('23:15', '22:00', '06:00')).toBe(true);
    expect(inPeriod('05:59', '22:00', '06:00')).toBe(true);
    expect(inPeriod('12:00', '22:00', '06:00')).toBe(false);
    const base = { layoutId: 'household', name: 'Household default', panels: [], panelSizes: {} };
    const morning = { layoutId: 'm', name: 'Morning', panels: [], panelSizes: {}, from: '06:00', to: '09:00' };
    expect(activeLayout({ base, schedule: [morning] }, '08:59').layoutId).toBe('m');
    expect(activeLayout({ base, schedule: [morning] }, '09:00').layoutId).toBe('household');
  });

  it('lays panels out exactly as before when nobody has chosen sizes', () => {
    const sets = [
      ['clock', 'weather', 'dinner', 'today', 'upcoming', 'bins', 'chores', 'lists', 'suggestions', 'photos'],
      ['clock', 'today', 'upcoming', 'chores', 'pets', 'photos', 'nearby'],
      ['weather', 'clock', 'home', 'dinner', 'lists'],
    ] as const;
    for (const mode of ['portrait', 'landscape', 'compact'] as const) {
      for (const panels of sets) {
        const before = buildPlan(mode, [...panels], { listCount: 1 });
        const allMedium = buildPlan(mode, [...panels], { listCount: 1, sizes: Object.fromEntries(panels.map((p) => [p, 'medium'])) });
        expect(allMedium).toEqual(before);
      }
    }
  });

  it('gives a large panel a row of its own on an upright screen, and a small one less height', () => {
    const plain = buildPlan('portrait', ['today', 'upcoming', 'chores', 'lists'], { listCount: 1 });
    const content = <R extends { cells: { id: string }[] }>(rows: R[]): R[] => rows.filter((r) => r.cells.some((c) => ['today', 'upcoming', 'chores', 'lists'].includes(c.id)));
    expect(content(plain.columns[0]!.rows).map((r) => r.cells.length)).toEqual([2, 2]);
    const sized = buildPlan('portrait', ['today', 'upcoming', 'chores', 'lists'], { listCount: 1, sizes: { today: 'large', chores: 'small' } });
    const rows = content(sized.columns[0]!.rows);
    expect(rows.map((r) => r.cells.map((c) => c.id))).toEqual([['today'], ['upcoming', 'chores'], ['lists']]);
    const pair = rows[1]!;
    expect(pair.cells[1]!.width).toBeLessThan(pair.cells[0]!.width);
    const land = buildPlan('landscape', ['today', 'upcoming'], { listCount: 0, sizes: { today: 'large', upcoming: 'small' } });
    const weights = Object.fromEntries(land.columns.flatMap((c) => c.rows).map((r) => [r.cells[0]!.id, r.weight]));
    expect(weights.today).toBeGreaterThan(weights.upcoming * 2);
  });
});

describe('dashboards on the server', () => {
  let t: TestApp;
  beforeEach(async () => {
    noInternet();
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const settings = async (cookie = t.cookie) => (await as<HouseholdSettings>(t, cookie, 'GET', '/api/settings')).body;
  const layout = async (name: string, panels: string[], panelSizes: Record<string, string> = {}) => {
    const res = await t.api<DisplayLayout>('POST', '/api/display/layouts', { name, panels, panelSizes });
    expect(res.status).toBe(200);
    return res.body;
  };
  const linkId = async (name: string) => (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body.find((l) => l.name === name)!.id;

  describe('Today card sizes in member prefs', () => {
    it('saves sizes per person, cleans them and resets to the default', async () => {
      const saved = await t.api<MemberPrefs>('PUT', '/api/me/prefs', { todaySizes: { bins: 'large', agenda: 'small', briefing: 'medium', nonsense: 'large', trip: 'enormous' }, todayOrder: ['bins', 'agenda'] });
      expect(saved.status).toBe(200);
      expect(saved.body.todaySizes).toEqual({ bins: 'large', agenda: 'small' });
      // Other fields are untouched by a sizes-only change, and the other way round.
      expect((await t.api<MemberPrefs>('PUT', '/api/me/prefs', { todayHidden: ['ideas'] })).body).toMatchObject({ todaySizes: { bins: 'large', agenda: 'small' }, todayOrder: ['bins', 'agenda'] });
      const sam = await t.addMember({ name: 'Sam' });
      expect((await as<MemberPrefs>(t, sam.cookie, 'GET', '/api/me/prefs')).body.todaySizes).toEqual({});
      const reset = await t.api<MemberPrefs>('PUT', '/api/me/prefs', { todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {} });
      expect(reset.body).toMatchObject({ todayHidden: [], todayShown: [], todayOrder: [], todaySizes: {}, favourites: ['lists', 'chores'] });
      expect((await t.api('PUT', '/api/me/prefs', { todaySizes: ['bins'] })).status).toBe(400);
      expect((await t.api('PUT', '/api/me/prefs', { todaySizes: { '<b>': 'large' } })).status).toBe(400);
    });

    it('reads prefs saved before cards had sizes', async () => {
      const old = { favourites: ['meals'], todayHidden: ['bins'], todayShown: ['money'], todayOrder: ['chores', 'agenda'], appearance: { palette: null, scheme: null } };
      t.app.db.prepare('INSERT INTO member_prefs (member_id, value, updated_at) VALUES (?, ?, ?)').run(t.admin.id, JSON.stringify(old), new Date().toISOString());
      expect((await t.api<MemberPrefs>('GET', '/api/me/prefs')).body).toEqual({ ...old, todaySizes: {} });
      // An older shape still saves without losing anything.
      expect((await t.api<MemberPrefs>('PUT', '/api/me/prefs', { todaySizes: { bins: 'medium' } })).body).toMatchObject({ ...old, todaySizes: { bins: 'medium' } });
    });

    it('gives a wall display no personal sizes', async () => {
      const hall = await displayCookie(t);
      expect((await as(t, hall, 'PUT', '/api/me/prefs', { todaySizes: { bins: 'large' } })).status).toBe(403);
      expect((await as<MemberPrefs>(t, hall, 'GET', '/api/me/prefs')).body.todaySizes).toEqual({});
    });
  });

  describe('the household default and settings saved before layouts', () => {
    it('reads old display settings unchanged: same panels, all medium, no times of day', async () => {
      const stored = JSON.parse((t.app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string }).value);
      stored.display = { theme: 'dark', nightStart: '22:00', nightEnd: '06:00', slideshowSeconds: 15, panels: ['clock', 'today', 'photos', 'made-up'], pinnedListIds: [] };
      t.app.db.prepare("UPDATE settings SET value = ? WHERE key = 'household'").run(JSON.stringify(stored));
      (t.app.settings as unknown as { patch: (p: object) => unknown }).patch({}); // drop the cache
      const s = await settings();
      expect(s.display.panels).toEqual(['clock', 'today', 'photos']);
      expect(s.display.panelSizes).toEqual({});
      expect(s.display.schedule).toEqual([]);
      expect(s.display.layout).toEqual({ base: { layoutId: 'household', name: 'Household default', panels: ['clock', 'today', 'photos'], panelSizes: {} }, schedule: [] });
      // A display paired before layouts shows exactly the household panels.
      const hall = await displayCookie(t);
      expect((await settings(hall)).display.panels).toEqual(['clock', 'today', 'photos']);
    });

    it('saves sizes and times of day for the household default, and refuses nonsense', async () => {
      const morning = await layout('Morning', ['clock', 'today']);
      const res = await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { panelSizes: { photos: 'large', clock: 'large' }, schedule: [{ from: '06:30', to: '09:00', layoutId: morning.id }], layout: { base: 'ignored' } } });
      expect(res.status).toBe(200);
      expect(res.body.display.panelSizes).toEqual({ photos: 'large' });
      expect(res.body.display.schedule).toEqual([{ from: '06:30', to: '09:00', layoutId: morning.id }]);
      const stored = JSON.parse((t.app.db.prepare("SELECT value FROM settings WHERE key = 'household'").get() as { value: string }).value);
      expect(stored.display.layout).toBeUndefined();
      expect((await t.api('PATCH', '/api/settings', { display: { schedule: [{ from: '6am', to: '09:00', layoutId: morning.id }] } })).status).toBe(400);
      expect((await t.api('PATCH', '/api/settings', { display: { schedule: [{ from: '09:00', to: '09:00', layoutId: morning.id }] } })).status).toBe(400);
      expect((await t.api('PATCH', '/api/settings', { display: { schedule: 'mornings' } })).status).toBe(400);
      expect((await t.api('PATCH', '/api/settings', { display: { panelSizes: ['photos'] } })).status).toBe(400);
    });
  });

  describe('saved layouts', () => {
    it('lets admins make, change and remove layouts; members may look; displays may not', async () => {
      const guests = await layout('Guests', ['clock', 'photos', 'photos', 'nonsense', 'money'], { photos: 'large', clock: 'small' });
      expect(guests).toMatchObject({ name: 'Guests', panels: ['clock', 'photos'], panelSizes: { photos: 'large' } });
      const changed = await t.api<DisplayLayout>('PATCH', `/api/display/layouts/${guests.id}`, { name: 'Visitors', panels: ['weather', 'photos'] });
      expect(changed.body).toMatchObject({ name: 'Visitors', panels: ['weather', 'photos'], panelSizes: { photos: 'large' } });
      expect((await t.api('PATCH', '/api/display/layouts/nope', { name: 'x' })).status).toBe(404);
      expect((await t.api('POST', '/api/display/layouts', { name: '', panels: [] })).status).toBe(400);

      const adult = await t.addMember({ name: 'Sam' });
      const child = await t.addMember({ name: 'Pip', role: 'child' });
      expect((await as(t, adult.cookie, 'POST', '/api/display/layouts', { name: 'Mine', panels: ['clock'] })).status).toBe(403);
      expect((await as(t, child.cookie, 'PATCH', `/api/display/layouts/${guests.id}`, { name: 'Mine' })).status).toBe(403);
      expect((await as(t, adult.cookie, 'DELETE', `/api/display/layouts/${guests.id}`)).status).toBe(403);
      expect((await as<DisplayLayout[]>(t, child.cookie, 'GET', '/api/display/layouts')).body.map((l) => l.name)).toEqual(['Visitors']);
      const hall = await displayCookie(t);
      expect((await as(t, hall, 'GET', '/api/display/layouts')).status).toBe(403);
      expect((await as(t, hall, 'POST', '/api/display/layouts', { name: 'x', panels: [] })).status).toBe(403);

      expect((await t.api('DELETE', `/api/display/layouts/${guests.id}`)).status).toBe(200);
      expect((await t.api<DisplayLayout[]>('GET', '/api/display/layouts')).body).toEqual([]);
    });

    it('shows each display its own layout, or the household default with its times of day', async () => {
      const morning = await layout('Morning', ['clock', 'weather', 'today', 'chores'], { today: 'large' });
      const guests = await layout('Guests', ['clock', 'photos'], { photos: 'large' });
      await t.api('PATCH', '/api/settings', { display: { schedule: [{ from: '06:00', to: '09:00', layoutId: morning.id }, { from: '10:00', to: '11:00', layoutId: 'gone' }] } });
      const hall = await displayCookie(t, 'Hall');
      const kitchen = await displayCookie(t, 'Kitchen');
      const kitchenId = await linkId('Kitchen');
      const set = await t.api<DisplayLink>('PATCH', `/api/auth/display-links/${kitchenId}`, { config: { layoutId: guests.id } });
      expect(set.body.config!.layoutId).toBe(guests.id);

      const household = await settings();
      const k = await settings(kitchen);
      expect(k.display.panels).toEqual(['clock', 'photos']);
      expect(k.display.panelSizes).toEqual({ photos: 'large' });
      expect(k.display.layout).toEqual({ base: { layoutId: guests.id, name: 'Guests', panels: ['clock', 'photos'], panelSizes: { photos: 'large' } }, schedule: [] });
      // The household's whole schedule is not a display's business: it gets its own plan only.
      expect(k.display.schedule).toEqual([]);
      const info = (await as<DisplayInfo>(t, kitchen, 'GET', '/api/auth/display')).body;
      expect(info.panels).toEqual(['clock', 'photos']);

      const h = await settings(hall);
      expect(h.display.layout!.base.panels).toEqual(household.display.panels);
      // A time-of-day change to a layout that no longer exists is skipped.
      expect(h.display.layout!.schedule).toEqual([{ layoutId: morning.id, name: 'Morning', panels: ['clock', 'weather', 'today', 'chores'], panelSizes: { today: 'large' }, from: '06:00', to: '09:00' }]);

      // What the server works out for a given time (household time, Europe/London).
      const s = t.app.settings.get();
      const access = { id: 'x', name: 'Hall', config: { panels: null, layoutId: null, pinnedListIds: null, areas: null, allowTicks: true, allowStepUp: true, palette: null, theme: null } };
      const layouts = readLayouts(t.app.db);
      expect(effectiveDisplay(access, s, layouts, new Date('2026-12-08T07:30:00Z')).panels).toEqual(['clock', 'weather', 'today', 'chores']);
      expect(effectiveDisplay(access, s, layouts, new Date('2026-12-08T12:30:00Z')).panels).toEqual(household.display.panels);
      // A display with its own panel list from before layouts keeps it, all day.
      expect(effectiveDisplay({ ...access, config: { ...access.config, panels: ['clock', 'bins'] } }, s, layouts, new Date('2026-12-08T07:30:00Z')).panels).toEqual(['clock', 'bins']);

      // Removing a layout sends its displays back to the household default and drops its times of day.
      await t.api('DELETE', `/api/display/layouts/${guests.id}`);
      await t.api('DELETE', `/api/display/layouts/${morning.id}`);
      expect((await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body.find((l) => l.id === kitchenId)!.config!.layoutId).toBeNull();
      expect((await settings(kitchen)).display.panels).toEqual(household.display.panels);
      expect((await settings()).display.schedule).toEqual([{ from: '10:00', to: '11:00', layoutId: 'gone' }]);
    });
  });

  describe('privacy', () => {
    it('drops widgets of switched-off areas from every layout a display can show', async () => {
      const busy = await layout('Busy', ['clock', 'chores', 'pets', 'lists', 'dinner'], { chores: 'large' });
      await t.api('PATCH', '/api/settings', { disabledModules: ['chores', 'meals'], display: { panels: ['clock', 'chores', 'dinner', 'today'], panelSizes: { chores: 'large' }, schedule: [{ from: '00:00', to: '23:59', layoutId: busy.id }] } });
      const hall = await displayCookie(t, 'Hall');
      const kitchen = await displayCookie(t, 'Kitchen');
      await t.api('PATCH', `/api/auth/display-links/${await linkId('Kitchen')}`, { config: { layoutId: busy.id, areas: ['lists'] } });

      const h = (await settings(hall)).display.layout!;
      for (const v of [h.base, ...h.schedule]) {
        expect(v.panels).not.toContain('chores');
        expect(v.panels).not.toContain('dinner');
        expect(v.panelSizes).toEqual({});
      }
      expect(h.schedule[0]!.panels).toEqual(['clock', 'pets', 'lists']);
      // The kitchen may only use lists: pets go too, on top of the household's switched-off areas.
      expect((await settings(kitchen)).display.panels).toEqual(['clock', 'lists']);
      // Members previewing see the household default without the switched-off areas too.
      expect((await settings()).display.layout!.base.panels).toEqual(['clock', 'today']);
      // And the routes behind them refuse, whatever the layout says.
      expect((await as(t, hall, 'GET', url('/api/chores/schedule'))).status).toBe(404);
      expect((await as(t, kitchen, 'GET', '/api/pets/today')).status).toBe(403);
    });

    it('never lets an adults-only widget onto a display, and its route refuses children and displays', async () => {
      const sneaky = await layout('Sneaky', ['clock', 'money', 'car', 'house', 'renewals']);
      expect(sneaky.panels).toEqual(['clock']);
      expect((await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { panels: ['clock', 'money'] } })).body.display.panels).toEqual(['clock']);
      const hall = await displayCookie(t);
      expect((await t.api<DisplayLink>('PATCH', `/api/auth/display-links/${await linkId('Hall')}`, { config: { panels: ['clock', 'money', 'car'] } })).body.config!.panels).toEqual(['clock']);

      const child = await t.addMember({ name: 'Pip', role: 'child' });
      const adult = await t.addMember({ name: 'Sam' });
      const adultOnly = WIDGETS.filter((w) => w.adultOnly);
      expect(adultOnly.map((w) => w.id).sort()).toEqual(['car', 'house', 'money', 'renewals']);
      for (const w of adultOnly) {
        const route = url(widgetRoute(w, 'today'));
        expect([w.id, (await as(t, child.cookie, 'GET', route)).status]).toEqual([w.id, 403]);
        expect([w.id, (await as(t, hall, 'GET', route)).status]).toEqual([w.id, 403]);
        expect([w.id, (await as(t, adult.cookie, 'GET', route)).status]).toEqual([w.id, 200]);
      }
    });

    it('empties every widget of an area that is switched off, on both surfaces', async () => {
      await t.api('PATCH', '/api/settings', { disabledModules: [...MODULE_KEYS] });
      const hall = await displayCookie(t);
      for (const surface of ['today', 'display'] as const) {
        for (const { w, route } of routesOf(surface)) {
          if (!w.module) continue;
          const who = surface === 'display' ? hall : t.cookie;
          expect([w.id, surface, (await as(t, who, 'GET', url(route))).status]).toEqual([w.id, surface, 404]);
        }
      }
    });

    it('gives a display only the widget data it could already see', async () => {
      const hall = await displayCookie(t, 'Hall');
      const kitchen = await displayCookie(t, 'Kitchen');
      // The kitchen display may use no switchable areas at all, whatever layout it shows.
      const all = await layout('Everything', [...DISPLAY_PANELS]);
      await t.api('PATCH', `/api/auth/display-links/${await linkId('Kitchen')}`, { config: { layoutId: all.id, areas: [] } });
      const shown = (await settings(kitchen)).display.panels;
      expect(shown.every((p) => !WIDGETS.find((w) => w.display?.panel === p)?.module)).toBe(true);
      for (const { w, route } of routesOf('display')) {
        const hallStatus = (await as(t, hall, 'GET', url(route))).status;
        const kitchenStatus = (await as(t, kitchen, 'GET', url(route))).status;
        // Every display widget answers a display that may use its area…
        expect([w.id, hallStatus]).toEqual([w.id, 200]);
        // …and one that may not is refused for the areas it may not use.
        expect([w.id, kitchenStatus]).toEqual([w.id, w.module ? 403 : 200]);
      }
      // The plan a display gets never names anything outside its own layouts.
      const plan = layoutPlan(null, t.app.settings.get(), readLayouts(t.app.db), []);
      expect(plan.base.panels.every((p) => !WIDGETS.find((w) => w.display?.panel === p)?.module)).toBe(true);
    });
  });
});

describe('wall layout times', () => {
  it('reads the time of day in the household time zone, not the screen\'s', async () => {
    const { clockIn } = await import('@homewick/shared');
    const at = Date.parse('2026-12-08T07:30:00Z');
    expect(clockIn(at, 'America/New_York')).toBe('02:30');
    expect(clockIn(at, 'Europe/London')).toBe('07:30');
    expect(clockIn(Date.parse('2026-12-08T23:05:00Z'), 'Asia/Tokyo')).toBe('08:05');
    expect(clockIn(at, 'Not/AZone')).toMatch(/^\d\d:\d\d$/);
  });
});
