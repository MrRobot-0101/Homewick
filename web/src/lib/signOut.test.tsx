import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthStatus } from '@homewick/shared';

/** What happens to the things kept on a device when a session ends, however it ends. */

const page = await vi.hoisted(async () => (await import('../test/page')).standInPage());

const asked = await vi.hoisted(async () => [] as { title: string; body?: unknown }[]);
vi.mock('../ui', async (original) => ({ ...(await original<object>()), confirmDialog: async (o: { title: string }) => (asked.push(o), true) }));

const approved = { status: 'approved', kind: 'member' };
const person = (id: string, role = 'adult') => ({ setupComplete: true, device: approved, session: { role, member: { id, name: id, role } }, members: [] }) as unknown as AuthStatus;
const nobody = { setupComplete: true, device: approved, session: null, members: [] } as unknown as AuthStatus;
const untrusted = { setupComplete: true, device: { status: 'none' }, session: null, members: [] } as unknown as AuthStatus;

const entry = (owner: string) => ({
  id: `ob-${owner}-0123456789012345`, seq: 1, owner, createdAt: '2026-12-01T10:00:00.000Z', method: 'POST' as const, path: '/api/lists/l1/items', body: { text: 'Milk' },
  label: 'Add “Milk” to Shopping', topic: 'lists' as const, effect: { type: 'chore.tick' as const, choreId: 'c', title: 't', date: '2026-12-01' as never, assigneeId: null, done: true, doneBy: null }, state: 'waiting' as const, attempts: 0,
});

let status: AuthStatus;
let logoutAnswer: () => Response;
let deleted: string[];
let posted: { type: string; notifications?: boolean }[];

beforeEach(() => {
  vi.resetModules();
  page.saved.clear();
  deleted = [];
  posted = [];
  logoutAnswer = () => Response.json({ ok: true });
  vi.stubGlobal('caches', { delete: async (name: string) => (deleted.push(name), true), has: async () => false });
  vi.stubGlobal('navigator', { onLine: true, userAgent: 'test', serviceWorker: { getRegistration: async () => ({ active: { postMessage: (m: { type: string }) => posted.push(m) } }) } });
  vi.stubGlobal('fetch', async (url: string, init?: { method?: string }) => {
    if (url === '/api/auth/status') return Response.json(status);
    if (url === '/api/auth/logout') return logoutAnswer();
    // Anything queued cannot be sent in these tests.
    if (init?.method && init.method !== 'GET') throw new TypeError('offline');
    return Response.json([]);
  });
});
afterEach(() => vi.unstubAllGlobals());

/** The app with a stored answer from last time (who was signed in then), and what it now hears. */
async function open(before: AuthStatus | null, now: AuthStatus, queued: string[] = []) {
  if (before) page.saved.set('homewick-auth-status', JSON.stringify(before));
  status = now;
  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider, useMutation } = await import('@tanstack/react-query');
  const { AuthProvider, useAuth } = await import('./auth');
  const storage = await import('./outbox/storage');
  await storage.saveEntries(queued.map(entry));
  const seen: { auth?: ReturnType<typeof useAuth>; save?: () => void; rolledBack: number; fail?: () => void } = { rolledBack: 0 };
  function Probe() {
    seen.auth = useAuth();
    const save = useMutation({
      mutationFn: () => new Promise((_resolve, reject) => (seen.fail = () => reject(new Error('lost the connection')))),
      onError: () => void seen.rolledBack++,
    });
    seen.save = () => save.mutate();
    return null;
  }
  const qc = new QueryClient();
  const root = createRoot(page.container());
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <AuthProvider fallback={null}>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
  });
  const { until } = await import('../test/page');
  await until(act, () => seen.auth !== undefined);
  await act(() => new Promise((r) => setTimeout(r, 20)));
  return { seen, act, root, kept: async () => (await storage.loadEntries()).map((e) => e.owner) };
}

const remembered = () => ['homewick-money-last-account', 'homewick-money-last-category'].filter((k) => page.saved.has(k));
const remember = () => {
  page.saved.set('homewick-money-last-account', 'Joint account');
  page.saved.set('homewick-money-last-category', 'gifts');
};

describe('a session that ended while the app was closed', () => {
  it('takes the offline copies, the shown notifications and the form choices with it, and keeps unsent changes', async () => {
    remember();
    const app = await open(person('anna'), nobody, ['anna']);
    expect(deleted).toEqual(expect.arrayContaining(['homewick-api', 'homewick-media']));
    expect(posted).toContainEqual({ type: 'CLEAR_PRIVATE_CACHES', notifications: true });
    expect(remembered()).toEqual([]);
    expect(await app.kept()).toEqual(['anna']);
  });

  it('also when somebody else is signed in by now', async () => {
    remember();
    await open(person('anna'), person('ben'));
    expect(deleted).toContain('homewick-api');
    expect(remembered()).toEqual([]);
  });

  it('leaves everything for the same person, so it still works offline', async () => {
    remember();
    await open(person('anna'), person('anna'), ['anna']);
    expect(deleted).toEqual([]);
    expect(posted).toEqual([]);
    expect(remembered()).toHaveLength(2);
  });

  it('drops the offline copies when the same person has a different role now', async () => {
    await open(person('anna', 'admin'), person('anna', 'adult'));
    expect(deleted).toContain('homewick-api');
  });

  it('keeps nothing of the old role when the same person is a child now, and keeps unsent changes', async () => {
    remember();
    const app = await open(person('anna'), person('anna', 'child'), ['anna']);
    expect(deleted).toEqual(expect.arrayContaining(['homewick-api', 'homewick-media']));
    expect(posted).toContainEqual({ type: 'CLEAR_PRIVATE_CACHES', notifications: true });
    expect(remembered()).toEqual([]);
    expect(await app.kept()).toEqual(['anna']);
  });
});

/** A screen keyed as the app keys its own (by person and role), showing what a query of its own holds. */
describe('what is on screen when the person or their role changes while the app is open', () => {
  async function screen(first: AuthStatus, next: AuthStatus) {
    status = first;
    const { act, Fragment } = await import('react');
    const { createRoot } = await import('react-dom/client');
    const { QueryClient, QueryClientProvider, useQuery } = await import('@tanstack/react-query');
    const { AuthProvider, useAuth } = await import('./auth');
    const drawn: { who: string; presents: string | undefined }[] = [];
    let answer = async () => 'a bike';
    function Presents({ who }: { who: string }) {
      const q = useQuery({ queryKey: ['presents'], queryFn: () => answer() });
      drawn.push({ who, presents: q.data });
      return null;
    }
    function Screens() {
      const { status: s } = useAuth();
      const who = `${s.session?.member?.id}:${s.session?.role}`;
      return (
        <Fragment key={who}>
          <Presents who={who} />
        </Fragment>
      );
    }
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await act(async () => {
      createRoot(page.container()).render(
        <QueryClientProvider client={qc}>
          <AuthProvider fallback={null}>
            <Screens />
          </AuthProvider>
        </QueryClientProvider>,
      );
    });
    const { until } = await import('../test/page');
    await until(act, () => drawn.some((d) => d.presents === 'a bike'));
    // Whatever is read from now on has not arrived yet: anything shown is what was held from before.
    answer = () => new Promise<string>(() => undefined);
    status = next;
    await act(() => qc.invalidateQueries({ queryKey: ['auth-status'] }));
    const who = `${next.session?.member?.id}:${next.session?.role}`;
    await until(act, () => drawn.some((d) => d.who === who));
    await act(() => new Promise((r) => setTimeout(r, 20)));
    return { after: drawn.filter((d) => d.who === who), held: qc.getQueryData(['presents']) };
  }

  it('shows the next person nothing that was read for the last one', async () => {
    const { after, held } = await screen(person('anna'), person('ben'));
    expect(after.map((d) => d.presents)).not.toContain('a bike');
    expect(held).toBeUndefined();
  });

  it('shows a child nothing that was read while they were a grown-up', async () => {
    const { after, held } = await screen(person('anna'), person('anna', 'child'));
    expect(after.map((d) => d.presents)).not.toContain('a bike');
    expect(held).toBeUndefined();
    expect(posted).toContainEqual({ type: 'CLEAR_PRIVATE_CACHES', notifications: true });
  });
});

describe('a device that is no longer trusted', () => {
  it('keeps nothing, changes waiting to be sent included', async () => {
    remember();
    const app = await open(person('anna'), untrusted, ['anna', 'ben']);
    await vi.waitFor(async () => expect(await app.kept()).toEqual([]));
    expect(posted).toContainEqual({ type: 'CLEAR_PRIVATE_CACHES', notifications: true });
    expect(remembered()).toEqual([]);
  });
});

describe('signing out', () => {
  it('takes what was remembered and unsent with it', async () => {
    const app = await open(person('anna'), person('anna'), ['anna', 'ben']);
    remember();
    status = nobody;
    await app.act(() => app.seen.auth!.logout());
    expect(await app.kept()).toEqual(['ben']);
    expect(remembered()).toEqual([]);
    expect(posted).toContainEqual({ type: 'CLEAR_PRIVATE_CACHES', notifications: true });
  });

  it('still tidies up when the session had already been ended on the server', async () => {
    const app = await open(person('anna'), person('anna'), ['anna']);
    remember();
    status = nobody;
    logoutAnswer = () => Response.json({ error: 'unauthenticated', message: 'Please sign in' }, { status: 401 });
    await app.act(() => app.seen.auth!.logout());
    expect(await app.kept()).toEqual([]);
    expect(remembered()).toEqual([]);
  });

  it('says the device was not forgotten when the session had ended before it was asked', async () => {
    const app = await open(person('anna'), person('anna'));
    asked.length = 0;
    status = nobody;
    logoutAnswer = () => Response.json({ error: 'unauthenticated', message: 'Please sign in' }, { status: 401 });
    await app.act(() => app.seen.auth!.logout({ forget: true }));
    expect(asked.map((q) => q.title)).toEqual(['This device was not forgotten']);
    expect(asked[0]!.body).toContain('A family admin has to remove it');
  });

  it('says nothing of that after a plain sign-out, or when the device is no longer trusted anyway', async () => {
    const app = await open(person('anna'), person('anna'));
    asked.length = 0;
    status = nobody;
    logoutAnswer = () => Response.json({ error: 'unauthenticated', message: 'Please sign in' }, { status: 401 });
    await app.act(() => app.seen.auth!.logout());
    status = untrusted;
    await app.act(() => app.seen.auth!.logout({ forget: true }));
    expect(asked).toEqual([]);
  });

  it('stops a change still on its way from putting the old screen back afterwards', async () => {
    const app = await open(person('anna'), person('anna'));
    await app.act(async () => app.seen.save!());
    const { until } = await import('../test/page');
    await until(app.act, () => app.seen.fail !== undefined);
    status = nobody;
    await app.act(() => app.seen.auth!.logout());
    await app.act(async () => {
      app.seen.fail!();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(app.seen.rolledBack).toBe(0);
  });
});

describe('an answer that arrives after the person has signed out', () => {
  it('writes nothing into the app for whoever comes next', async () => {
    const answers: ((res: Response) => void)[] = [];
    const app = await open(person('anna'), person('anna'));
    const { useGoogleImport, GCAL_STATUS_KEY } = await import('../features/settings/home/googleData');
    const { useLightCommand } = await import('../features/smarthome/api');
    const { createRoot } = await import('react-dom/client');
    const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
    const { AuthProvider, useAuth } = await import('./auth');
    const { until } = await import('../test/page');
    const house = { lights: [{ id: 'l1', name: 'Hall', on: false }], presence: ['anna'] };
    let go: (() => void) | undefined;
    let leave: (() => Promise<void>) | undefined;
    function Probe() {
      const google = useGoogleImport();
      const light = useLightCommand();
      leave = useAuth().logout;
      go = () => {
        google.mutate(undefined);
        light.mutate({ id: 'l1', command: { on: true } });
      };
      return null;
    }
    const qc = new QueryClient();
    qc.setQueryData(['smarthome', 'view'], house);
    await app.act(async () => app.root.unmount());
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) =>
      url.startsWith('/api/gcal') || url.startsWith('/api/smarthome') ? new Promise<Response>((resolve) => answers.push(resolve)) : plain(url, init),
    );
    await app.act(async () =>
      createRoot(page.container()).render(
        <QueryClientProvider client={qc}>
          <AuthProvider fallback={null}>
            <Probe />
          </AuthProvider>
        </QueryClientProvider>,
      ),
    );
    await until(app.act, () => go !== undefined);
    await app.act(async () => go!());
    await until(app.act, () => answers.length === 2);
    status = nobody;
    await app.act(() => leave!());
    await app.act(async () => {
      answers[0]!(Response.json({ status: { email: 'anna@example.com' } }));
      answers[1]!(Response.json({ error: 'unreachable', message: 'No answer' }, { status: 502 }));
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(qc.getQueryData(GCAL_STATUS_KEY)).toBeUndefined();
    expect(qc.getQueryData(['smarthome', 'view'])).toBeUndefined();
  });
});
