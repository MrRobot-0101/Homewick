/**
 * Changes that weaken the household's protection: each leaves a line in the activity log (admins only), and
 * turning backups off, showing more on a wall display and deleting the Home Assistant set-up take the admin's PIN.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ActivityEntry, ActivityPage, BackupOverview, DisplayLink, EmberConfig, EmberProvider, HouseholdSettings } from '@homewick/shared';
import { startFakeHomeAssistant, type FakeHomeAssistant } from '../modules/smarthome/fake/server.js';
import { createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';

const BACKUPS = '/api/admin/backups/settings';
const HA = '/api/smarthome/connection';
const WRONG = '910374';

describe('important admin changes', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(() => t.close());

  const as = async (cookie: string, url: string) => (await t.app.inject({ method: 'GET', url, headers: { cookie } })).json();
  const log = async (...actions: string[]): Promise<ActivityEntry[]> =>
    (await t.api<ActivityPage>('GET', '/api/activity?limit=100')).body.entries.filter((e) => actions.includes(e.action));
  const enabled = async () => (await t.api<BackupOverview>('GET', '/api/admin/backups')).body.settings.enabled;

  describe('nightly backups', () => {
    it('are turned off only with the admin’s PIN; an older page gets the answer it knows', async () => {
      const bare = await t.api('PUT', BACKUPS, { enabled: false });
      expect([bare.status, bare.body.error]).toEqual([403, 'parent_pin_required']);
      expect(bare.body.message).toBe('Enter your PIN to confirm this.');
      // Hidden among other settings it is refused too, and none of them are saved.
      expect((await t.api('PUT', BACKUPS, { time: '04:15', enabled: false })).status).toBe(403);
      const wrong = await t.api('PUT', BACKUPS, { enabled: false, parentPin: WRONG });
      expect([wrong.status, wrong.body.error]).toEqual([401, 'wrong_pin']);
      expect((await t.api<BackupOverview>('GET', '/api/admin/backups')).body.settings).toMatchObject({ enabled: true, time: '02:30' });
      expect(await log('backups-off')).toEqual([]);

      expect((await t.api('PUT', BACKUPS, { enabled: false, parentPin: TEST_PIN })).status).toBe(200);
      expect(await enabled()).toBe(false);
      // The PIN is checked, never kept.
      expect(JSON.stringify(t.app.db.prepare('SELECT * FROM backup_settings').all())).not.toMatch(new RegExp(`${TEST_PIN}|parentPin`));
    });

    it('need no PIN for anything else', async () => {
      expect((await t.api('PUT', BACKUPS, { time: '04:15', keepNightly: 10 })).status).toBe(200);
      expect((await t.api('PUT', BACKUPS, { enabled: true })).status).toBe(200);
      await t.api('PUT', BACKUPS, { enabled: false, parentPin: TEST_PIN });
      // Already off: nothing is being turned off.
      expect((await t.api('PUT', BACKUPS, { enabled: false, time: '05:00' })).status).toBe(200);
      expect((await t.api('PUT', BACKUPS, { enabled: true })).status).toBe(200);
      expect(await enabled()).toBe(true);
      expect((await log('backups-off', 'backups-on')).map((e) => e.summary)).toEqual(['Turned nightly backups on', 'Turned nightly backups off']);
    });

    it('are recorded for admins when turned off, and the other admins are told every time', async () => {
      const robin = await t.addMember({ name: 'Robin', role: 'admin' });
      const sam = await t.addMember({ name: 'Sam', role: 'adult' });
      for (let i = 0; i < 2; i++) {
        await t.api('PUT', BACKUPS, { enabled: false, parentPin: TEST_PIN });
        await t.api('PUT', BACKUPS, { enabled: true });
      }
      const entry = (await log('backups-off'))[0]!;
      expect(entry).toMatchObject({ memberId: t.admin.id, summary: 'Turned nightly backups off', url: '/settings/backups' });
      expect(JSON.stringify(await as(sam.cookie, '/api/activity?limit=100'))).not.toContain('nightly backups');

      const told = async (cookie: string) => ((await as(cookie, '/api/notifications')) as { title: string; body: string }[]).filter((n) => n.title === 'Nightly backups were turned off');
      const mail = await told(robin.cookie);
      expect(mail).toHaveLength(2);
      expect(mail[0]!.body).toContain('Alex turned them off');
      expect(await told(t.cookie)).toEqual([]);
      expect(await told(sam.cookie)).toEqual([]);
    });
  });

  describe('how many backups are kept', () => {
    const kept = async () => (await t.api<BackupOverview>('GET', '/api/admin/backups')).body.settings;

    it('goes down only with the admin’s PIN, is recorded for admins and the other admins are told', async () => {
      const robin = await t.addMember({ name: 'Robin', role: 'admin' });
      const sam = await t.addMember({ name: 'Sam', role: 'adult' });
      for (const fewer of [{ keepNightly: 1 }, { keepWeekly: 0 }, { keepNightly: 30, keepWeekly: 3, time: '04:15' }]) {
        const bare = await t.api('PUT', BACKUPS, fewer);
        expect([bare.status, bare.body.error]).toEqual([403, 'parent_pin_required']);
        expect((await t.api('PUT', BACKUPS, { ...fewer, parentPin: WRONG })).status).toBe(401);
      }
      expect(await kept()).toMatchObject({ keepNightly: 7, keepWeekly: 4, time: '02:30' });
      expect(await log('backups-fewer-kept')).toEqual([]);

      expect((await t.api('PUT', BACKUPS, { keepNightly: 1, parentPin: TEST_PIN })).status).toBe(200);
      expect(await kept()).toMatchObject({ keepNightly: 1, keepWeekly: 4 });
      expect(await log('backups-fewer-kept')).toMatchObject([{ memberId: t.admin.id, url: '/settings/backups', summary: 'Set Homewick to keep fewer backups: 1 nightly copy and 4 weekly copies' }]);
      expect(JSON.stringify(await as(sam.cookie, '/api/activity?limit=100'))).not.toContain('fewer backups');
      const told = async (cookie: string) => ((await as(cookie, '/api/notifications')) as { title: string; body: string }[]).filter((n) => n.title === 'Fewer backups are now kept');
      expect((await told(robin.cookie)).map((n) => n.body)).toEqual([expect.stringMatching(/^Alex set Homewick to keep 1 nightly copy and 4 weekly copies\./)]);
      expect(await told(t.cookie)).toEqual([]);
      expect(await told(sam.cookie)).toEqual([]);
    });

    it('goes up, and the time changes, without one', async () => {
      expect((await t.api('PUT', BACKUPS, { keepNightly: 14, keepWeekly: 8, time: '23:59' })).status).toBe(200);
      expect((await t.api('PUT', BACKUPS, { keepNightly: 14, keepWeekly: 8 })).status).toBe(200);
      expect(await log('backups-fewer-kept')).toEqual([]);
    });
  });

  it('to the backup passphrase are recorded for admins, without the passphrase or the recovery key', async () => {
    const PROTECTION = '/api/admin/backups/protection';
    const words = ['copper kettle windy harbour', 'violet ladder morning ferry'];
    const keys: string[] = [];
    expect((await t.api('POST', PROTECTION, { passphrase: words[0], parentPin: WRONG })).status).toBe(401);
    await t.api('POST', `${PROTECTION}/off`, { parentPin: TEST_PIN }); // nothing to switch off
    for (const passphrase of words) keys.push((await t.api<{ recoveryKey: string }>('POST', PROTECTION, { passphrase, parentPin: TEST_PIN })).body.recoveryKey);
    await t.api('POST', `${PROTECTION}/off`, { parentPin: TEST_PIN });
    const lines = await log('backup-passphrase-on', 'backup-passphrase-changed', 'backup-passphrase-off');
    expect(lines.map((e) => e.summary)).toEqual(['Stopped protecting backups with a passphrase', 'Changed the passphrase that protects backups', 'Started protecting backups with a passphrase']);
    for (const e of lines) expect(e).toMatchObject({ memberId: t.admin.id, url: '/settings/backups' });
    const kept = JSON.stringify(t.app.db.prepare('SELECT * FROM platform_activity').all());
    for (const secret of [...words, ...keys, TEST_PIN]) expect(kept).not.toContain(secret);
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect(JSON.stringify(await as(sam.cookie, '/api/activity?limit=100'))).not.toContain('passphrase');
  });

  describe('a wall display’s areas', () => {
    let id: string;
    const patch = (body: unknown) => t.api<DisplayLink & { error?: string }>('PATCH', `/api/auth/display-links/${id}`, body);
    beforeEach(async () => {
      id = (await t.pairDisplay('Kitchen', { areas: ['chores', 'lists'] })).displayLinkId;
    });

    it('grow only with the admin’s PIN', async () => {
      for (const areas of [null, ['chores', 'lists', 'money'], ['money']]) {
        const res = await patch({ name: 'Renamed', config: { areas } });
        expect([res.status, res.body.error]).toEqual([403, 'parent_pin_required']);
      }
      expect((await patch({ config: { areas: null }, parentPin: WRONG })).status).toBe(401);
      const link = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body.find((l) => l.id === id)!;
      expect([link.name, link.config!.areas]).toEqual(['Kitchen', ['chores', 'lists']]);
      expect(await log('display-areas-changed')).toEqual([]);

      const ok = await patch({ config: { areas: ['chores', 'lists', 'smarthome'] }, parentPin: TEST_PIN });
      expect([ok.status, ok.body.config!.areas]).toEqual([200, ['chores', 'lists', 'smarthome']]);
      expect(await log('display-areas-changed')).toMatchObject([
        { memberId: t.admin.id, recordId: id, summary: 'The wall display "Kitchen" was allowed to show more areas', changes: [{ field: 'Areas', from: 'chores, lists', to: 'chores, lists, smart home' }] },
      ]);
    });

    it('shrink, and everything else about the display changes, without one', async () => {
      // What the settings dialog sends on every save: the same areas (in any order) are not "more".
      expect((await patch({ name: 'Landing', config: { areas: ['lists', 'chores'], theme: 'dark', allowTicks: false } })).status).toBe(200);
      expect(await log('display-areas-changed')).toEqual([]);
      expect((await patch({ config: { areas: [] } })).status).toBe(200);
      expect(await log('display-areas-changed')).toMatchObject([{ summary: 'The wall display "Landing" was set to show fewer areas', changes: [{ to: 'no areas' }] }]);
    });

    it('from every area to a list needs no PIN, and going back does', async () => {
      await patch({ config: { areas: null }, parentPin: TEST_PIN });
      expect((await patch({ config: { areas: ['chores'] } })).status).toBe(200);
      expect((await patch({ config: { areas: null } })).status).toBe(403);
    });

    describe('that follow from where it is', () => {
      const HALL = ['clock', 'today', 'lists'];
      const shared = (panels: string[]) => t.api('PATCH', '/api/settings', { display: { panels } });
      const refused = async (config: unknown) => {
        const res = await patch({ config });
        expect([res.status, res.body.error], JSON.stringify(config)).toEqual([403, 'parent_pin_required']);
      };
      beforeEach(async () => {
        await shared(HALL);
        await patch({ config: { place: 'hallway' }, parentPin: TEST_PIN });
        t.app.db.prepare('DELETE FROM platform_activity').run();
      });

      it('grow with a more open place, or with its own panels, only with the PIN', async () => {
        for (const config of [{ place: 'kitchen' }, { place: 'private' }, { place: null }, { areas: ['lists', 'trips'] }, { panels: ['clock', 'photos'] }]) await refused(config);
        // A saved layout with more on it is no way round.
        const { body: layout } = await t.api<{ id: string }>('POST', '/api/display/layouts', { name: 'Everything', panels: ['photos', 'pets'] });
        await refused({ layoutId: layout.id });
        expect(await log('display-areas-changed')).toEqual([]);

        expect((await patch({ config: { place: 'kitchen' }, parentPin: TEST_PIN })).body.config).toMatchObject({ place: 'kitchen', areas: null });
        expect(await log('display-areas-changed')).toMatchObject([
          {
            summary: 'The wall display "Kitchen" was allowed to show more areas',
            changes: [
              { field: 'Where it is', from: 'hallway', to: 'kitchen or living room' },
              { field: 'Areas', from: 'lists', to: 'lists, chores, meals, occasions, pets, photos' },
            ],
          },
        ]);
      });

      it('shrink, or stay the same, without one', async () => {
        await patch({ config: { place: 'private' }, parentPin: TEST_PIN });
        for (const config of [{ place: null }, { place: 'kitchen' }, { place: 'hallway' }, { place: 'hallway', panels: ['clock', 'lists'], theme: 'dark' }]) expect((await patch({ config })).status, JSON.stringify(config)).toBe(200);
        expect((await log('display-areas-changed')).map((e) => e.summary.replace(/.*" was /, ''))).toEqual([
          'set to show fewer areas',
          'set to show fewer areas',
          'allowed to show more areas',
        ]);
      });

      it('need the PIN to replace areas chosen by hand, as they then follow the shared layouts', async () => {
        expect((await patch({ config: { areas: ['lists'] } })).status).toBe(200);
        await refused({ place: 'hallway' });
        // The shared layouts never add to areas chosen by hand.
        await shared([...HALL, 'photos']);
        const link = (await t.api<DisplayLink[]>('GET', '/api/auth/display-links')).body.find((l) => l.id === id)!;
        expect(link.areas).toEqual(['lists']);
        expect(await log('display-areas-changed')).toEqual([]);
      });

      it('are recorded when a change to the shared layouts changes them', async () => {
        await shared([...HALL, 'photos']);
        const { body: layout } = await t.api<{ id: string }>('POST', '/api/display/layouts', { name: 'Morning', panels: ['pets'] });
        await t.api('PATCH', '/api/settings', { display: { schedule: [{ from: '06:00', to: '09:00', layoutId: layout.id }] } });
        await t.api('PATCH', `/api/display/layouts/${layout.id}`, { panels: ['pets', 'chores'] });
        await t.api('PATCH', `/api/display/layouts/${layout.id}`, { name: 'Early' });
        await t.api('DELETE', `/api/display/layouts/${layout.id}`);
        const more = 'The wall display "Kitchen" was allowed to show more areas by a change to the shared layouts';
        expect((await log('display-areas-changed')).map((e) => [e.summary, e.changes?.[0]?.to])).toEqual([
          ['The wall display "Kitchen" was set to show fewer areas by a change to the shared layouts', 'lists, photos'],
          [more, 'lists, photos, pets, chores'],
          [more, 'lists, photos, pets'],
          [more, 'lists, photos'],
        ]);
      });
    });
  });

  describe('Home Assistant', () => {
    let ha: FakeHomeAssistant;
    const TOKEN = 'long-lived-test-token-abcdef';
    beforeEach(async () => {
      ha = await startFakeHomeAssistant({ token: TOKEN });
      expect((await t.api('PUT', HA, { url: ha.url, token: TOKEN })).status).toBe(200);
    });
    afterEach(() => ha.stop());
    const rooms = async () => (await t.api<{ rooms: unknown[] }>('GET', '/api/smarthome/setup')).body.rooms.length;

    it('is disconnected without a PIN, and that is recorded once, even with the Smart home area off', async () => {
      expect((await t.api('DELETE', HA)).status).toBe(200);
      expect((await t.api('DELETE', HA)).status).toBe(200);
      await t.api('PATCH', '/api/settings', { disabledModules: ['smarthome'] });
      const entries = await log('home-assistant-disconnected', 'home-assistant-forgotten');
      expect(entries).toMatchObject([{ memberId: t.admin.id, summary: 'Disconnected Home Assistant' }]);
      expect(JSON.stringify(entries)).not.toContain(TOKEN);
    });

    it('has its set-up deleted only with the admin’s PIN', async () => {
      const before = await rooms();
      expect(before).toBeGreaterThan(0);
      const bare = await t.api('DELETE', `${HA}?forget=1`);
      expect([bare.status, bare.body.error]).toEqual([403, 'parent_pin_required']);
      expect((await t.api('DELETE', `${HA}?forget=1`, { parentPin: WRONG })).status).toBe(401);
      // Refused means nothing happened: still connected, still set up.
      expect((await t.api('GET', '/api/smarthome/status')).body.configured).toBe(true);
      expect(await rooms()).toBe(before);

      expect((await t.api('DELETE', `${HA}?forget=1`, { parentPin: TEST_PIN })).status).toBe(200);
      expect(await rooms()).toBe(0);
      expect(await log('home-assistant-disconnected', 'home-assistant-forgotten')).toMatchObject([{ summary: 'Disconnected Home Assistant and deleted its set-up' }]);
    });

    it('has its set-up started again only with the admin’s PIN, and that is recorded', async () => {
      const RESET = '/api/smarthome/setup/reset';
      await waitForRooms();
      const bare = await t.api('POST', RESET);
      expect([bare.status, bare.body.error]).toEqual([403, 'parent_pin_required']);
      expect((await t.api('POST', RESET, { parentPin: WRONG })).status).toBe(401);
      expect(await log('home-assistant-setup-reset')).toEqual([]);
      expect((await t.api('POST', RESET, { parentPin: TEST_PIN })).status).toBe(200);
      expect(await log('home-assistant-setup-reset')).toMatchObject([{ memberId: t.admin.id, summary: 'Deleted the Home Assistant set-up and started it again' }]);
    });

    it('leaves a line when new details for it are typed into the household settings, without the token', async () => {
      await t.api('PATCH', '/api/settings', { searchRadiusKm: 30 });
      expect(await log('home-assistant-settings')).toEqual([]);
      expect((await t.api('PATCH', '/api/settings', { integrations: { homeAssistantUrl: ha.url, homeAssistantToken: TOKEN } })).status).toBe(200);
      const entries = await log('home-assistant-settings');
      expect(entries).toMatchObject([{ memberId: t.admin.id, summary: 'Entered new Home Assistant details in Settings' }]);
      expect(JSON.stringify(entries)).not.toContain(TOKEN);
    });

    /** The house is read shortly after the connection is made. */
    const waitForRooms = async () => {
      for (let i = 0; i < 200 && !(await rooms()); i++) await new Promise((r) => setTimeout(r, 20));
    };
  });

  it('changes to the AI service are recorded for admins, without a PIN and never with a key', async () => {
    const KEY = 'sk-proj-abcdefghijklmnop1234';
    const NEW_KEY = 'plainlookingkey99';
    const made = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'openai', label: KEY, apiKey: KEY, models: [{ id: 'small' }] });
    expect(made.status).toBe(200);
    const url = `/api/admin/ember/providers/${made.body.id}`;
    const config = (await t.api<{ config: EmberConfig }>('GET', '/api/admin/ember')).body.config;
    const choice = { providerId: made.body.id, model: 'small' };
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, routing: { ...config.routing, economy: choice } })).status).toBe(200);
    // Other Ember settings are not a change of service.
    expect((await t.api('PUT', '/api/admin/ember/config', { ...config, routing: { ...config.routing, economy: choice }, currency: 'EUR' })).status).toBe(200);
    expect((await t.api('PUT', url, { apiKey: NEW_KEY, label: NEW_KEY })).status).toBe(200);
    expect((await t.api('PUT', url, { enabled: false })).status).toBe(200);
    expect((await t.api('DELETE', url)).status).toBe(200);
    const local = await t.api<EmberProvider>('POST', '/api/admin/ember/providers', { kind: 'ollama', baseUrl: 'http://192.168.1.9:11434/v1', models: [{ id: 'small' }] });
    await t.api('PUT', `/api/admin/ember/providers/${local.body.id}`, { baseUrl: 'http://192.168.1.10:11434/v1' });

    const entries = (await log('ai-service-added', 'ai-service-changed', 'ai-service-removed', 'ai-service-chosen')).reverse();
    expect(entries.map((e) => [e.summary, e.changes])).toEqual([
      ['Added an AI service for Ember: OpenAI', []],
      ['Changed which AI services or models Ember uses', [{ field: 'Everyday model', from: 'not set', to: 'OpenAI' }]],
      ['Changed an AI service Ember uses: OpenAI (with a new key)', []],
      ['Changed an AI service Ember uses: OpenAI', [{ field: 'Switched on', from: 'yes', to: 'no' }]],
      ['Removed an AI service from Ember: OpenAI', []],
      ['Added an AI service for Ember: Ollama (on your network)', [{ field: 'Address', from: null, to: '192.168.1.9:11434' }]],
      ['Changed an AI service Ember uses: Ollama (on your network)', [{ field: 'Address', from: '192.168.1.9:11434', to: '192.168.1.10:11434' }]],
    ]);
    expect(entries.every((e) => e.memberId === t.admin.id)).toBe(true);
    const stored = JSON.stringify(t.app.db.prepare('SELECT * FROM platform_activity').all());
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain(NEW_KEY);
    const sam = await t.addMember({ name: 'Sam', role: 'adult' });
    expect(JSON.stringify(await as(sam.cookie, '/api/activity?limit=100'))).not.toContain('AI service');
  });

  it('removing an Anthropic key saved by an earlier version is recorded, never the key', async () => {
    const KEY = 'sk-ant-api03-NOTREALKEY';
    t.app.settings.patch({ integrations: { anthropicApiKey: KEY } });
    const save = (anthropicApiKey: string) => t.api<HouseholdSettings>('PATCH', '/api/settings', { integrations: { anthropicApiKey } });
    // A page from an earlier version, still open, sends back what it was shown: no change, and no new line.
    expect((await save('••••••••TKEY')).status).toBe(200);
    // A new one is not taken.
    expect((await save('sk-ant-api03-NOTREALKEY2')).status).toBe(409);
    expect((await save('')).status).toBe(200);
    expect((await log('ai-service-key')).map((e) => e.summary)).toEqual(['Removed the Anthropic key Ember can use']);
    expect(JSON.stringify(t.app.db.prepare('SELECT * FROM platform_activity').all())).not.toContain('NOTREALKEY');
  });
});
