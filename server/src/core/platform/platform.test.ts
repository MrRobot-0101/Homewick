import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityPage, DeletedItem, SearchHit, SearchResults } from '@homewick/shared';
import { createTestApp, TEST_PIN, type TestApp, withoutIdsOrTimes } from '../../test/helpers.js';
import { as, displayCookie } from '../../test/scenario-kit.js';
import { platformOf, tidyPlatform } from './index.js';
import { actorOf, canSee } from './visibility.js';
import { cleanChanges, isSecretField } from './activity.js';
import { rank } from './search.js';

describe('visibility rule', () => {
  const admin = { role: 'admin' as const, memberId: 'a' };
  const adult = { role: 'adult' as const, memberId: 'b' };
  const child = { role: 'child' as const, memberId: 'c' };
  const display = { role: 'display' as const, memberId: null };
  const all = [admin, adult, child, display];
  const who = (v: Parameters<typeof canSee>[0], module?: string) => all.filter((x) => canSee(v, x, module)).map((x) => x.role);

  it('applies each field for each role', () => {
    expect(who({})).toEqual(['admin', 'adult', 'child', 'display']);
    expect(who({ adminOnly: true })).toEqual(['admin']);
    expect(who({ adultOnly: true })).toEqual(['admin', 'adult']);
    expect(who({ hiddenFrom: ['b'] })).toEqual(['admin']); // not Sam, not a child, not the display
    expect(who({ hiddenFrom: ['a'] })).toEqual(['adult']);
    expect(who({ memberIds: ['b', 'c'] })).toEqual(['adult', 'child']);
    expect(who({ memberIds: ['a'], adultOnly: true })).toEqual(['admin']);
  });

  it('treats grown-up areas as adults-only even when the record forgot to say', () => {
    for (const m of ['money', 'house', 'vehicles', 'renewals']) expect(who({}, m)).toEqual(['admin', 'adult']);
    expect(who({}, 'lists')).toEqual(['admin', 'adult', 'child', 'display']);
  });
});

describe('platform services over HTTP', () => {
  let t: TestApp;
  let sam: { member: { id: string }; cookie: string };
  let jo: { member: { id: string }; cookie: string };
  let display: string;
  const signedOut = '';

  beforeEach(async () => {
    t = await createTestApp();
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    jo = await t.addMember({ name: 'Jo', role: 'child' });
    display = await displayCookie(t);
    // Start from an empty log (signing in and making the display link write lines of their own).
    t.app.db.prepare('DELETE FROM platform_activity').run();
  });
  afterEach(() => t.close());

  const activity = () => t.app.services.activity!;
  const log = (summary: string, extra: Record<string, unknown> = {}) =>
    activity().record({ module: 'lists', action: 'updated', recordType: 'lists.list', recordId: 'x', summary, actor: { memberId: t.admin.id }, ...extra });

  describe('activity log', () => {
    it('filters every entry by the viewer', async () => {
      log('everyone');
      log('adults', { adultOnly: true });
      log('admins', { adminOnly: true });
      log('not for Sam', { hiddenFrom: [sam.member.id] });
      log('Jo only', { memberIds: [jo.member.id] });
      log('bank stuff', { module: 'money' });
      // Only the lines written here (sign-ins and other core lines are logged too, under their own module).
      const seen = async (cookie: string) =>
        (await as<ActivityPage>(t, cookie, 'GET', '/api/activity')).body.entries
          .filter((e) => e.module === 'lists' || e.module === 'money')
          .map((e) => e.summary)
          .sort();
      expect(await seen(t.cookie)).toEqual(['admins', 'adults', 'bank stuff', 'everyone', 'not for Sam'].sort());
      expect(await seen(sam.cookie)).toEqual(['adults', 'bank stuff', 'everyone'].sort());
      expect(await seen(jo.cookie)).toEqual(['Jo only', 'everyone'].sort());
      expect((await as(t, display, 'GET', '/api/activity')).status).toBe(403);
      expect((await as(t, signedOut, 'GET', '/api/activity')).status).toBe(401);
    });

    it('pages newest first and filters by area and person', async () => {
      for (let i = 0; i < 7; i++) log(`line ${i}`, { adultOnly: i % 2 === 1 });
      activity().record({ module: 'chores', action: 'completed', recordType: 'chores.chore', recordId: 'c', summary: 'Jo did the bins', actor: { memberId: jo.member.id } });
      // Children: only the 4 household-visible list lines + the chore, in pages of 2.
      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const res: { status: number; body: ActivityPage } = await as<ActivityPage>(t, jo.cookie, 'GET', `/api/activity?limit=2${cursor ? `&before=${encodeURIComponent(cursor)}` : ''}`);
        expect(res.status).toBe(200);
        seen.push(...res.body.entries.map((e) => e.summary));
        cursor = res.body.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(seen).toEqual(['Jo did the bins', 'line 6', 'line 4', 'line 2', 'line 0']);
      expect(pages).toBe(3);
      const chores = await t.api<ActivityPage>('GET', '/api/activity?module=chores');
      expect(chores.body.entries.map((e) => e.summary)).toEqual(['Jo did the bins']);
      const byJo = await t.api<ActivityPage>('GET', `/api/activity?memberId=${jo.member.id}`);
      expect(byJo.body.entries).toHaveLength(1);
      expect(byJo.body.entries[0]!.memberId).toBe(jo.member.id);
      expect((await t.api('GET', '/api/activity?before=nonsense')).status).toBe(400);
    });

    it('refuses secret-looking fields and values, and never throws', async () => {
      log('changed the settings', {
        changes: [
          { field: 'pin', from: '1234', to: '9999' },
          { field: 'apiKey', from: null, to: 'abc' },
          { field: 'refresh_token', from: null, to: 'abc' },
          { field: 'Password', from: null, to: 'hunter2' },
          { field: 'Note', from: null, to: 'Bearer abcdefghijklmnopqrstuvwxyz' },
          { field: 'Name', from: 'Old', to: 'New' },
          { field: 'Pinned', from: 'no', to: 'yes' },
        ],
      });
      expect(() => activity().record(null as never)).not.toThrow();
      const page = await t.api<ActivityPage>('GET', '/api/activity?module=lists');
      expect(page.body.entries).toHaveLength(1);
      expect(page.body.entries[0]!.changes).toEqual([
        { field: 'Name', from: 'Old', to: 'New' },
        { field: 'Pinned', from: 'no', to: 'yes' },
      ]);
      expect(withoutIdsOrTimes(JSON.stringify(page.body))).not.toMatch(/1234|9999|hunter2|abcdefghij/);
      expect(isSecretField('householdPin')).toBe(true);
      expect(isSecretField('keyboard')).toBe(false);
      expect(cleanChanges([{ field: 'x', from: 'sk-ant-api03-abcdefghijklmnop', to: null }]).refused).toEqual(['x']);
    });

    it('works out who did it from a request or as stated', () => {
      const req = (role: string, memberId: string | null) => ({ raw: {}, headers: {}, auth: { sessionId: 's', role, memberId } }) as never;
      expect(actorOf(req('display', null))).toEqual({ memberId: null, viaDisplay: true });
      expect(actorOf(req('adult', sam.member.id))).toEqual({ memberId: sam.member.id, viaDisplay: false });
      expect(actorOf({ memberId: null })).toEqual({ memberId: null, viaDisplay: false });
    });

    it('keeps a year by default, as long as an admin says otherwise', async () => {
      log('old');
      t.app.db.prepare(`UPDATE platform_activity SET at = '2000-01-01T00:00:00.000Z'`).run();
      log('new');
      const p = platformOf(t.app)!;
      expect(await tidyPlatform(p)).toEqual({ activity: 1, trash: 0 });
      expect((await t.api<ActivityPage>('GET', '/api/activity?module=lists')).body.entries.map((e) => e.summary)).toEqual(['new']);

      expect((await t.api('GET', '/api/platform/retention')).body).toEqual({ activityDays: 365, trashDays: 30 });
      expect((await as(t, sam.cookie, 'PUT', '/api/platform/retention', { activityDays: 60 })).status).toBe(403);
      expect((await as(t, jo.cookie, 'GET', '/api/platform/retention')).status).toBe(403);
      expect((await t.api('PUT', '/api/platform/retention', { activityDays: 5 })).status).toBe(400);
      expect((await t.api('PUT', '/api/platform/retention', { activityDays: 60, parentPin: TEST_PIN })).body).toEqual({ activityDays: 60, trashDays: 30 });
      const at40 = new Date(Date.now() - 40 * 86_400_000).toISOString();
      t.app.db.prepare(`UPDATE platform_activity SET at = ? WHERE summary = 'new'`).run(at40);
      expect((await tidyPlatform(p)).activity).toBe(0);
      expect((await tidyPlatform(p, new Date(Date.now() + 30 * 86_400_000))).activity).toBe(1);
    });

    it('is kept for less time only with the admin’s PIN, and the other admins are told', async () => {
      const robin = await t.addMember({ name: 'Robin', role: 'admin' });
      const url = '/api/platform/retention';
      const kept = async () => (await t.api('GET', url)).body;
      for (const less of [{ trashDays: 1 }, { activityDays: 30 }, { trashDays: 60, activityDays: 30 }]) {
        const bare = await t.api('PUT', url, less);
        expect([bare.status, bare.body.error]).toEqual([403, 'parent_pin_required']);
        expect((await t.api('PUT', url, { ...less, parentPin: '000000' })).status).toBe(401);
      }
      expect(await kept()).toEqual({ activityDays: 365, trashDays: 30 });

      // Longer, or the same, needs none and tells nobody.
      expect((await t.api('PUT', url, { trashDays: 60, activityDays: 365 })).status).toBe(200);
      const told = async (cookie: string) =>
        ((await as(t, cookie, 'GET', '/api/notifications')).body as { title: string; body: string }[]).filter((n) => n.title === 'History is now kept for less time').map((n) => n.body);
      expect(await told(robin.cookie)).toEqual([]);

      expect((await t.api('PUT', url, { trashDays: 1, parentPin: TEST_PIN })).body).toEqual({ activityDays: 365, trashDays: 1 });
      expect(await told(robin.cookie)).toEqual(['Alex set Homewick to keep deleted things for 1 day. Anything older is removed for good at the next daily tidy-up.']);
      expect(await told(t.cookie)).toEqual([]);
      expect(await told(sam.cookie)).toEqual([]);
      const lines = (await t.api<ActivityPage>('GET', '/api/activity?module=platform')).body.entries;
      expect(lines[0]).toMatchObject({ memberId: t.admin.id, summary: 'Alex changed how long Homewick keeps history' });
      expect(JSON.stringify(t.app.db.prepare('SELECT * FROM platform_settings').all())).not.toContain('parentPin');
    });

    it('keeps history when someone leaves, without their id, and what was private to them stays private', async () => {
      activity().record({ module: 'lists', action: 'created', recordType: 'lists.list', recordId: 'l', summary: 'Sam made a list', actor: { memberId: sam.member.id } });
      log('for Sam only', { memberIds: [sam.member.id] });
      log('Alex tidied up');
      t.app.services.trash!.put({ recordType: 'lists.thing', recordId: 'z', title: 'Old list', snapshot: {}, actor: { memberId: sam.member.id } });
      // A real sign-in line about him (core writes these as admin-only lines, pointing at the member).
      const again = await t.app.inject({ method: 'POST', url: '/api/auth/login', payload: { memberId: sam.member.id, pin: TEST_PIN }, headers: { cookie: t.deviceCookie, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/120.0' } });
      expect(again.statusCode).toBe(200);
      expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);
      const page = await t.api<ActivityPage>('GET', '/api/activity');
      expect(page.body.entries.map((e) => e.summary)).toContain('Sam made a list');
      // His lines read as a former member's: no id, no link back to him; other people's lines are untouched.
      const his = page.body.entries.filter((e) => e.summary.startsWith('Sam '));
      expect(his.map((e) => e.action).sort()).toEqual(['created', 'signed-in']);
      for (const e of his) expect(e).toMatchObject({ memberId: null, formerMember: true });
      expect(his.find((e) => e.action === 'signed-in')).toMatchObject({ module: 'auth', recordId: null, url: null });
      expect(page.body.entries.find((e) => e.summary === 'Alex tidied up')).toMatchObject({ memberId: t.admin.id });
      expect(page.body.entries.find((e) => e.summary === 'Alex tidied up')!.formerMember).toBeUndefined();
      expect(page.body.entries.map((e) => e.summary)).not.toContain('for Sam only');
      const trashed = await t.api('GET', '/api/trash');
      expect(trashed.body).toMatchObject([{ title: 'Old list', deletedBy: null }]);
      expect(JSON.stringify(page.body) + JSON.stringify(trashed.body)).not.toContain(sam.member.id);
    });

    it('hides the activity of a switched-off area', async () => {
      log('on the shopping list');
      await t.api('PATCH', '/api/settings', { disabledModules: ['lists'] });
      const page = await t.api<ActivityPage>('GET', '/api/activity');
      expect(page.body.entries.map((e) => e.summary)).not.toContain('on the shopping list');
    });
  });

  describe('recently deleted', () => {
    beforeEach(() => {
      t.app.db.exec(`CREATE TABLE _t_things (id TEXT PRIMARY KEY, name TEXT NOT NULL); CREATE TABLE _t_parts (id TEXT PRIMARY KEY, thing_id TEXT NOT NULL, label TEXT)`);
    });
    const purged: unknown[] = [];
    const register = () =>
      t.app.services.trash!.handler('lists.thing', {
        module: 'lists',
        restore(snap) {
          const s = snap as { id: string; name: string; parts: { id: string; label: string }[] };
          t.app.db.prepare('INSERT INTO _t_things (id, name) VALUES (?, ?)').run(s.id, s.name);
          for (const p of s.parts) t.app.db.prepare('INSERT INTO _t_parts (id, thing_id, label) VALUES (?, ?, ?)').run(p.id, s.id, p.label);
        },
        purge(snap) {
          purged.push(snap);
        },
      });
    const del = (id: string, extra: Record<string, unknown> = {}) =>
      t.app.services.trash!.put({ recordType: 'lists.thing', recordId: id, title: `Thing ${id}`, snapshot: { id, name: `Thing ${id}`, parts: [{ id: `${id}-p1`, label: 'a' }, { id: `${id}-p2`, label: 'b' }] }, actor: { memberId: sam.member.id }, ...extra });
    const items = async (cookie: string) => (await as<DeletedItem[]>(t, cookie, 'GET', '/api/trash')).body;

    it('lists by visibility, adults by default; children only what they may put back', async () => {
      register();
      del('1');
      del('2', { adultOnly: true });
      del('3', { childrenMayRestore: true });
      del('4', { childrenMayRestore: true, hiddenFrom: [sam.member.id] });
      expect((await items(t.cookie)).map((i) => i.recordId).sort()).toEqual(['1', '2', '3', '4']);
      expect((await items(sam.cookie)).map((i) => i.recordId).sort()).toEqual(['1', '2', '3']);
      expect((await items(jo.cookie)).map((i) => i.recordId)).toEqual(['3']);
      expect((await as(t, display, 'GET', '/api/trash')).status).toBe(403);
      expect((await as(t, signedOut, 'GET', '/api/trash')).status).toBe(401);
      const one = (await items(t.cookie)).find((i) => i.recordId === '1')!;
      expect(one).toMatchObject({ module: 'lists', recordType: 'lists.thing', title: 'Thing 1', deletedBy: sam.member.id });
      expect(Date.parse(one.purgeAt) - Date.parse(one.deletedAt)).toBe(30 * 86_400_000);
    });

    it('restores once with child rows, and refuses a duplicate', async () => {
      register();
      del('1');
      const [item] = await items(sam.cookie);
      const r = await as(t, sam.cookie, 'POST', `/api/trash/${item!.id}/restore`);
      expect(r.status).toBe(200);
      expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM _t_parts').get()).toEqual({ n: 2 });
      expect(await items(sam.cookie)).toEqual([]);
      expect((await as(t, sam.cookie, 'POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);
      // Deleted again but the record is somehow back already: the restore is refused and rolled back.
      del('1');
      const [again] = await items(sam.cookie);
      const dup = await as(t, sam.cookie, 'POST', `/api/trash/${again!.id}/restore`);
      expect(dup.status).toBe(409);
      expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM _t_parts').get()).toEqual({ n: 2 });
      expect(await items(sam.cookie)).toHaveLength(1);
      // The restore shows up in the activity log.
      const page = await t.api<ActivityPage>('GET', '/api/activity');
      expect(page.body.entries.some((e) => e.action === 'restored' && e.summary.includes('Thing 1'))).toBe(true);
    });

    it('half-restored records are rolled back', async () => {
      register();
      t.app.db.prepare(`INSERT INTO _t_parts (id, thing_id, label) VALUES ('9-p2', 'other', 'x')`).run();
      del('9');
      const [item] = await items(t.cookie);
      expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(409);
      expect(t.app.db.prepare(`SELECT COUNT(*) AS n FROM _t_things WHERE id = '9'`).get()).toEqual({ n: 0 });
      expect(await items(t.cookie)).toHaveLength(1);
    });

    it('enforces who may restore and delete for good', async () => {
      register();
      del('1');
      del('2', { childrenMayRestore: true });
      del('3', { hiddenFrom: [sam.member.id] });
      const all = await items(t.cookie);
      const id = (r: string) => all.find((i) => i.recordId === r)!.id;
      expect((await as(t, jo.cookie, 'POST', `/api/trash/${id('1')}/restore`)).status).toBe(404);
      expect((await as(t, display, 'POST', `/api/trash/${id('1')}/restore`)).status).toBe(403);
      expect((await as(t, sam.cookie, 'POST', `/api/trash/${id('3')}/restore`)).status).toBe(404);
      expect((await as(t, sam.cookie, 'DELETE', `/api/trash/${id('3')}`)).status).toBe(404);
      expect((await as(t, jo.cookie, 'DELETE', `/api/trash/${id('2')}`)).status).toBe(403);
      expect((await as(t, jo.cookie, 'POST', `/api/trash/${id('2')}/restore`)).status).toBe(200);
      purged.length = 0;
      expect((await as(t, sam.cookie, 'DELETE', `/api/trash/${id('1')}`)).status).toBe(200);
      expect(purged).toHaveLength(1);
      expect((await as(t, sam.cookie, 'POST', `/api/trash/${id('1')}/restore`)).status).toBe(404);
    });

    it('purges after the retention period and follows a changed setting', async () => {
      register();
      del('1');
      const p = platformOf(t.app)!;
      purged.length = 0;
      expect((await tidyPlatform(p, new Date(Date.now() + 29 * 86_400_000))).trash).toBe(0);
      expect((await t.api('PUT', '/api/platform/retention', { trashDays: 7, parentPin: TEST_PIN })).status).toBe(200);
      const [item] = await items(t.cookie);
      expect(Date.parse(item!.purgeAt) - Date.parse(item!.deletedAt)).toBe(7 * 86_400_000);
      expect((await tidyPlatform(p, new Date(Date.now() + 8 * 86_400_000))).trash).toBe(1);
      expect(purged).toHaveLength(1);
      expect(await items(t.cookie)).toEqual([]);
    });

    it('two people pressing "Put back" at once restore it exactly once', async () => {
      register();
      del('1');
      const [item] = await items(t.cookie);
      const results = await Promise.all([as(t, t.cookie, 'POST', `/api/trash/${item!.id}/restore`), as(t, sam.cookie, 'POST', `/api/trash/${item!.id}/restore`)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 404]);
      expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM _t_things').get()).toEqual({ n: 1 });
    });

    it('a switched-off area’s deleted things are hidden and cannot be restored', async () => {
      register();
      del('1');
      const [item] = await items(t.cookie);
      await t.api('PATCH', '/api/settings', { disabledModules: ['lists'] });
      expect(await items(t.cookie)).toEqual([]);
      expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(404);
    });

    it('without a handler it says it cannot be put back yet', async () => {
      t.app.services.trash!.put({ recordType: 'nowhere.thing', recordId: 'p1', title: 'Rex', snapshot: {}, actor: { memberId: null } });
      const [item] = await items(t.cookie);
      expect((await t.api('POST', `/api/trash/${item!.id}/restore`)).status).toBe(409);
    });
  });

  describe('search', () => {
    const hit = (id: string, title: string, extra: Partial<SearchHit> = {}): SearchHit => ({ module: 'x', type: 'thing', id, title, url: `/x/${id}`, ...extra });

    beforeEach(() => {
      t.app.services.search!.provider('occasions', (q) =>
        [
          hit('g1', 'Bike for Sam', { hiddenFrom: [sam.member.id], adultOnly: true }),
          hit('g2', 'Bike lights (surprise)', { hiddenFrom: [sam.member.id] }),
          hit('o1', 'Bike ride day'),
        ].filter((h) => h.title.toLowerCase().includes(q.toLowerCase())),
      );
      t.app.services.search!.provider('house', () => [hit('h1', 'Bike shed', { subtitle: 'Garden' })]);
      t.app.services.search!.provider('lists', () => [hit('d1', 'Bike', { memberIds: [t.admin.id], date: '2026-01-01' }), hit('d2', 'Bike', { date: '2026-03-01' }), hit('bad', 'Bike', { url: 'https://evil.example' })]);
      t.app.services.search!.provider('chores', () => {
        throw new Error('broken provider');
      });
    });
    const titles = async (cookie: string, q = 'bike') => (await as<SearchResults>(t, cookie, 'GET', `/api/search?q=${q}`)).body.hits.map((h) => `${h.module}:${h.id}`);

    it('removes restricted hits centrally for children, displays and the hidden-from member', async () => {
      expect(await titles(t.cookie)).toEqual(['lists:d2', 'lists:d1', 'occasions:g1', 'occasions:g2', 'occasions:o1', 'house:h1']);
      expect(await titles(sam.cookie)).toEqual(['lists:d2', 'occasions:o1', 'house:h1']);
      expect(await titles(jo.cookie)).toEqual(['lists:d2', 'occasions:o1']);
      expect((await as(t, display, 'GET', '/api/search?q=bike')).status).toBe(403);
      expect((await as(t, signedOut, 'GET', '/api/search?q=bike')).status).toBe(401);
      const raw = (await as(t, sam.cookie, 'GET', '/api/search?q=bike')).raw;
      expect(raw).not.toMatch(/surprise|Bike for Sam|hiddenFrom/);
    });

    it('skips switched-off areas and answers empty for an empty query', async () => {
      await t.api('PATCH', '/api/settings', { disabledModules: ['occasions'] });
      expect(await titles(t.cookie)).toEqual(['lists:d2', 'lists:d1', 'house:h1']);
      expect((await t.api<SearchResults>('GET', '/api/search?q=')).body).toEqual({ q: '', hits: [] });
      expect((await t.api('GET', `/api/search?q=${'x'.repeat(101)}`)).status).toBe(400);
    });

    it('ranks exact, then starts with, then contains; newest first within each', () => {
      const ranked = rank([hit('c', 'A big bike', { date: '2026-05-01' }), hit('s', 'Bike shed'), hit('e', 'bike', { date: '2025-01-01' }), hit('e2', 'Bike', { date: '2026-01-01' }), hit('n', 'Shed', { subtitle: 'bike' })], 'Bike');
      expect(ranked.map((h) => h.id)).toEqual(['e2', 'e', 's', 'c', 'n']);
    });
  });
});
