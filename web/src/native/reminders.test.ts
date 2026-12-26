import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('does not set reminders from a read that was still on its way when they were cancelled', async () => {
  const schedule = vi.fn(async () => undefined);
  let answer!: (r: Response) => void;
  vi.stubGlobal('window', {
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    Capacitor: { Plugins: { LocalNotifications: { checkPermissions: async () => ({ display: 'granted' }), getPending: async () => ({ notifications: [] }), cancel: async () => undefined, schedule } } },
  });
  vi.stubGlobal('fetch', () => new Promise<Response>((resolve) => (answer = resolve)));
  const { cancelAllReminders, syncReminders } = await import('./reminders');

  const sync = syncReminders();
  await vi.waitFor(() => expect(answer).toBeDefined());
  await cancelAllReminders(); // signed out
  answer(Response.json([{ id: 'r1', title: 'Dentist', body: '', fireAt: new Date(Date.now() + 3_600_000).toISOString(), url: '/' }]));
  await sync;
  expect(schedule).not.toHaveBeenCalled();
});

const reminder = { id: 'r2', title: 'Dentist', body: '', fireAt: new Date(Date.now() + 3_600_000).toISOString(), url: '/' };

function phone(plugin: Record<string, unknown>) {
  vi.resetModules();
  const ln = { checkPermissions: async () => ({ display: 'granted' }), getPending: async () => ({ notifications: [] }), cancel: vi.fn(async () => undefined), schedule: vi.fn(async () => undefined), ...plugin };
  vi.stubGlobal('window', { setTimeout: () => 0, clearTimeout: () => undefined, Capacitor: { Plugins: { LocalNotifications: ln } } });
  return ln;
}

it('takes down reminders that have already fired, along with those still to come', async () => {
  const removeAllDeliveredNotifications = vi.fn(async () => undefined);
  const ln = phone({
    getAll: async ({ state }: { state: string }) => ({ notifications: [{ id: state === 'TRIGGERED' ? 7 : 8, extra: { homewick: true } }] }),
    removeAllDeliveredNotifications,
  });
  const { cancelAllReminders } = await import('./reminders');
  await cancelAllReminders();
  expect(ln.cancel).toHaveBeenCalledWith({ notifications: [{ id: 8 }] });
  expect(ln.cancel).toHaveBeenCalledWith({ notifications: [{ id: 7 }] });
  expect(removeAllDeliveredNotifications).toHaveBeenCalled();
});

it('neither sets nor cancels reminders from a copy the service worker saved', async () => {
  const ln = phone({ getPending: async () => ({ notifications: [{ id: 3, extra: { homewick: true } }] }) });
  vi.stubGlobal('fetch', async () => Response.json([reminder], { headers: { 'X-Homewick-Saved-At': '1700000000000' } }));
  const { syncReminders } = await import('./reminders');
  await syncReminders();
  expect(ln.schedule).not.toHaveBeenCalled();
  expect(ln.cancel).not.toHaveBeenCalled();
});

it('reads the reminders afresh when the same person has a new role', async () => {
  vi.useFakeTimers();
  try {
    const ln = phone({});
    const listeners = { addEventListener: () => undefined, removeEventListener: () => undefined };
    vi.stubGlobal('window', {
      ...listeners,
      setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
      clearTimeout: (id: number) => clearTimeout(id),
      setInterval: () => 0,
      Capacitor: { isNativePlatform: () => true, Plugins: { LocalNotifications: { ...ln, addListener: async () => ({ remove: () => undefined }) } } },
    });
    vi.stubGlobal('document', { ...listeners, visibilityState: 'visible' });
    let reads = 0;
    vi.stubGlobal('fetch', async (url: string) => {
      if (String(url).startsWith('/api/notifications/upcoming')) reads++;
      return Response.json([]);
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { queryClient } = await import('../lib/queryClient');
    const { initNative } = await import('./index');
    initNative();
    const sam = (role: string) => ({ session: { role, member: { id: 'sam' } } });
    queryClient.setQueryData(['auth-status'], sam('adult'));
    await vi.advanceTimersByTimeAsync(10_000);
    const before = reads;
    queryClient.setQueryData(['auth-status'], sam('child'));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reads).toBe(before + 1);
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
