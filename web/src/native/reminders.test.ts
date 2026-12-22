import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UpcomingReminder } from '@homewick/shared';
import type { LocalNotificationInput, StoredLocalNotification } from './capacitor';
import { actionTypeIdFor, actionsOf, cancelAllReminders, handleReminderAction, listenForReminderTaps, localDay, numericId, syncReminders } from './reminders';

/** A stand-in for the Capacitor plugins, keeping the same lists the real plugin keeps. */
function makePlugins(opts: { withActions?: boolean; withRemoveById?: boolean } = {}) {
  const scheduled = new Map<number, LocalNotificationInput>();
  const triggered = new Map<number, LocalNotificationInput>();
  const prefs = new Map<string, string>();
  const registered: { id: string; actions: { id: string; title: string }[] }[] = [];
  const removed: number[] = [];
  let listener: ((a: { actionId?: string; notification?: StoredLocalNotification }) => void) | undefined;
  const ln: Record<string, unknown> = {
    checkPermissions: async () => ({ display: 'granted' }),
    requestPermissions: async () => ({ display: 'granted' }),
    createChannel: async () => undefined,
    schedule: async ({ notifications }: { notifications: LocalNotificationInput[] }) => {
      for (const n of notifications) scheduled.set(n.id, n);
    },
    getPending: async () => ({ notifications: [...scheduled.values()] }),
    getAll: async ({ state }: { state?: string } = {}) => ({ notifications: [...(state === 'TRIGGERED' ? triggered : scheduled).values()] }),
    cancel: async ({ notifications }: { notifications: { id: number }[] }) => {
      for (const n of notifications) scheduled.delete(n.id);
    },
    addListener: async (_event: string, cb: typeof listener) => {
      listener = cb;
      return { remove: () => undefined };
    },
  };
  if (opts.withActions !== false) {
    ln.registerActionTypes = async ({ types }: { types: typeof registered }) => {
      registered.push(...types);
    };
  }
  if (opts.withRemoveById !== false) {
    ln.removeDeliveredNotificationsById = async ({ ids }: { ids: number[] }) => {
      for (const id of ids) {
        removed.push(id);
        triggered.delete(id);
      }
    };
  }
  const preferences = {
    get: async ({ key }: { key: string }) => ({ value: prefs.get(key) ?? null }),
    set: async ({ key, value }: { key: string; value: string }) => void prefs.set(key, value),
    remove: async ({ key }: { key: string }) => void prefs.delete(key),
  };
  vi.stubGlobal('window', {
    Capacitor: { isNativePlatform: () => true, Plugins: { LocalNotifications: ln, Preferences: preferences } },
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
  });
  return { scheduled, triggered, prefs, registered, removed, fire: (a: Parameters<NonNullable<typeof listener>>[0]) => listener?.(a) };
}

type Route = (method: string, path: string, body: unknown) => { status: number; json?: unknown };

function stubServer(route: Route) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (path: string, init: { method: string; body?: string }) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method: init.method, path, body });
    const r = route(init.method, path, body);
    return { ok: r.status >= 200 && r.status < 300, status: r.status, text: async () => (r.json === undefined ? '' : JSON.stringify(r.json)) };
  });
  return calls;
}

const inAnHour = () => new Date(Date.now() + 3_600_000).toISOString();
const choreReminder = (over: Partial<UpcomingReminder> = {}): UpcomingReminder => ({ id: 'chore:2030-01-01', kind: 'chore', title: 'Bins', body: 'Take them out', url: '/chores', fireAt: inAnHour(), actions: ['done'], ...over });

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('actionsOf / actionTypeIdFor', () => {
  it('keeps known buttons once each and drops the rest', () => {
    expect(actionsOf({ actions: ['done', 'done', 'fed', 'bogus' as never] })).toEqual(['done', 'fed']);
    expect(actionsOf({})).toEqual([]);
    expect(actionTypeIdFor(['done'])).toBe('homewick-actions:done');
    expect(actionTypeIdFor([])).toBe('');
  });
});

describe('syncReminders', () => {
  it('registers the button sets once and schedules with them', async () => {
    const fake = makePlugins();
    stubServer((_m, path) => (path.startsWith('/api/notifications/upcoming') ? { status: 200, json: [choreReminder(), choreReminder({ id: 'chore:2030-01-02', fireAt: new Date(Date.now() + 7_200_000).toISOString() })] } : { status: 404 }));
    await syncReminders();
    await syncReminders();
    expect(fake.registered).toEqual([{ id: 'homewick-actions:done', actions: [{ id: 'done', title: 'Done' }] }]);
    const first = fake.scheduled.get(numericId('chore:2030-01-01'));
    expect(first?.actionTypeId).toBe('homewick-actions:done');
    expect(first?.extra?.homewick).toBe(true);
  });

  it('reschedules a reminder that was scheduled before it had buttons', async () => {
    const fake = makePlugins();
    const plain = choreReminder({ actions: undefined });
    let list = [plain];
    stubServer((_m, path) => (path.startsWith('/api/notifications/upcoming') ? { status: 200, json: list } : { status: 404 }));
    await syncReminders();
    expect(fake.scheduled.get(numericId(plain.id))?.actionTypeId).toBeUndefined();
    list = [{ ...plain, actions: ['done'] }];
    await syncReminders();
    expect(fake.scheduled.get(numericId(plain.id))?.actionTypeId).toBe('homewick-actions:done');
  });

  it('still schedules when the plugin cannot register buttons', async () => {
    const fake = makePlugins({ withActions: false });
    stubServer(() => ({ status: 200, json: [choreReminder()] }));
    await syncReminders();
    expect(fake.scheduled.size).toBe(1);
  });

  it('removes fired reminders the server names, and only ours', async () => {
    const fake = makePlugins();
    fake.triggered.set(11, { id: 11, title: 'a', body: '', extra: { homewick: true, rid: 'chore:old' } });
    fake.triggered.set(12, { id: 12, title: 'b', body: '', extra: { homewick: true, rid: 'chore:open' } });
    fake.triggered.set(13, { id: 13, title: 'c', body: '', extra: { rid: 'chore:old' } });
    const calls = stubServer((_m, path) => (path === '/api/notifications/showing' ? { status: 200, json: { close: ['chore:old'] } } : { status: 200, json: [] }));
    await syncReminders();
    expect(calls.find((c) => c.path === '/api/notifications/showing')?.body).toEqual({ keys: ['chore:old', 'chore:open'] });
    expect(fake.removed).toEqual([11]);
    expect([...fake.triggered.keys()].sort()).toEqual([12, 13]);
  });

  it('leaves everything on screen when the server cannot be asked', async () => {
    const fake = makePlugins();
    fake.triggered.set(11, { id: 11, title: 'a', body: '', extra: { homewick: true, rid: 'chore:old' } });
    stubServer((_m, path) => (path === '/api/notifications/showing' ? { status: 503 } : { status: 200, json: [] }));
    await syncReminders();
    expect(fake.removed).toEqual([]);
  });
});

describe('buttons', () => {
  const tapped = (actionId: string): NonNullable<Parameters<typeof handleReminderAction>[0]> => ({ actionId, notification: { id: 1, extra: { homewick: true, rid: 'chore:2030-01-01', url: '/chores' } } });

  it('posts the action and does not open anything', async () => {
    makePlugins();
    const calls = stubServer((_m, path) => (path === '/api/notifications/act' ? { status: 200, json: { ok: true, result: 'done' } } : { status: 200, json: [] }));
    const open = vi.fn();
    await handleReminderAction(tapped('done'), open);
    expect(calls[0]).toEqual({ method: 'POST', path: '/api/notifications/act', body: { key: 'chore:2030-01-01', action: 'done' } });
    expect(open).not.toHaveBeenCalled();
  });

  it('opens the page when the server refuses', async () => {
    makePlugins();
    stubServer(() => ({ status: 404 }));
    const open = vi.fn();
    await handleReminderAction(tapped('done'), open);
    expect(open).toHaveBeenCalledWith('/chores');
  });

  it('keeps the press when the server cannot be reached and sends it once at the next sync', async () => {
    const fake = makePlugins();
    let up = false;
    const calls = stubServer((_m, path) => (path === '/api/notifications/act' ? (up ? { status: 200, json: { ok: true, result: 'done' } } : { status: 503 }) : { status: 200, json: [] }));
    const open = vi.fn();
    await handleReminderAction(tapped('done'), open);
    expect(open).not.toHaveBeenCalled();
    expect(JSON.parse(fake.prefs.get('homewick.pendingActions') ?? '[]')).toEqual([{ rid: 'chore:2030-01-01', action: 'done', day: localDay(new Date()) }]);
    up = true;
    await syncReminders();
    await syncReminders();
    expect(calls.filter((c) => c.path === '/api/notifications/act')).toHaveLength(2); // the press that failed, then one resend
    expect(fake.prefs.has('homewick.pendingActions')).toBe(false);
  });

  it('drops a kept press from an earlier day', async () => {
    const fake = makePlugins();
    fake.prefs.set('homewick.pendingActions', JSON.stringify([{ rid: 'chore:2020-01-01', action: 'done', day: '2020-01-01' }]));
    const calls = stubServer(() => ({ status: 200, json: [] }));
    await syncReminders();
    expect(calls.some((c) => c.path === '/api/notifications/act')).toBe(false);
    expect(fake.prefs.has('homewick.pendingActions')).toBe(false);
  });

  it('opens the page on a plain tap and ignores notifications that are not ours', async () => {
    makePlugins();
    stubServer(() => ({ status: 200, json: [] }));
    const open = vi.fn();
    await handleReminderAction(tapped('tap'), open);
    expect(open).toHaveBeenCalledWith('/chores');
    open.mockClear();
    await handleReminderAction({ actionId: 'done', notification: { id: 2, extra: { rid: 'x', url: '/x' } } }, open);
    expect(open).not.toHaveBeenCalled();
  });

  it('is wired to the plugin listener', async () => {
    const fake = makePlugins();
    stubServer(() => ({ status: 404 }));
    const open = vi.fn();
    listenForReminderTaps(open);
    await Promise.resolve();
    fake.fire(tapped('done'));
    await new Promise((r) => setTimeout(r, 0));
    expect(open).toHaveBeenCalledWith('/chores');
  });
});

describe('someone else signs in on this phone', () => {
  it('nothing is left of the last person: not on screen, not waiting to fire, and no unsent press', async () => {
    const p = makePlugins();
    const mine = { id: 7, title: 'Hoover', body: '', extra: { homewick: true, rid: 'chore:2030-01-01', url: '/chores' } } as LocalNotificationInput;
    p.triggered.set(7, mine);
    p.triggered.set(8, { id: 8, title: 'Another app', body: '' } as LocalNotificationInput);
    p.scheduled.set(9, { ...mine, id: 9 });
    let online = false;
    const calls = stubServer((_m, path) => (path.includes('/act') && !online ? { status: 503 } : { status: 200, json: [] }));
    await handleReminderAction({ actionId: 'done', notification: mine as StoredLocalNotification }, () => undefined);
    await cancelAllReminders();
    expect([...p.triggered.keys()]).toEqual([8]);
    expect(p.scheduled.size).toBe(0);
    online = true;
    calls.length = 0;
    await syncReminders();
    expect(calls.filter((c) => c.path.includes('/act'))).toEqual([]);
  });

  it('a press on something that was deleted opens its page instead of looking as if it worked', async () => {
    makePlugins();
    stubServer(() => ({ status: 200, json: { ok: true, result: 'already', notification: { outcome: 'gone' } } }));
    const opened: string[] = [];
    await handleReminderAction({ actionId: 'done', notification: { id: 1, extra: { homewick: true, rid: 'chore:2030-01-01', url: '/chores' } } as unknown as StoredLocalNotification }, (u) => opened.push(u));
    expect(opened).toEqual(['/chores']);
  });
});
