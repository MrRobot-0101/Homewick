import { beforeEach, describe, expect, it, vi } from 'vitest';

/** The service worker's own wiring, with the Workbox pieces recorded rather than run. */

type Plugin = Record<string, ((args: Record<string, unknown>) => Promise<unknown>) | undefined>;
interface Strategy {
  kind: 'network-first' | 'cache-first';
  options: { cacheName: string; plugins: Plugin[] };
}
interface Route {
  match: (args: unknown) => boolean;
  handler: Strategy & ((args: { request: unknown }) => Promise<Response>);
  method?: string;
}

const seen = vi.hoisted(() => ({ routes: [] as unknown[], listeners: new Map<string, ((e: unknown) => void)[]>(), closed: 0, shown: [] as { title: string; body: string }[] }));
vi.mock('workbox-core', () => ({ clientsClaim: () => undefined }));
vi.mock('workbox-precaching', () => ({ cleanupOutdatedCaches: () => undefined, createHandlerBoundToURL: () => null, precacheAndRoute: () => undefined }));
vi.mock('workbox-routing', () => ({ NavigationRoute: class {}, registerRoute: (match: unknown, handler: unknown, method?: string) => seen.routes.push({ match, handler, method }) }));
vi.mock('workbox-strategies', () => ({
  NetworkFirst: class {
    kind = 'network-first';
    constructor(public options: unknown) {}
  },
  CacheFirst: class {
    kind = 'cache-first';
    constructor(public options: unknown) {}
  },
}));
vi.mock('workbox-expiration', () => ({ ExpirationPlugin: class {} }));

const ORIGIN = 'https://homewick.example';
/** Every cache, by name: address to answer. */
let stores: Map<string, Map<string, Response>>;
const urlOf = (r: string | { url: string }) => (typeof r === 'string' ? r : r.url);
const open = async (name: string) => {
  if (!stores.has(name)) stores.set(name, new Map());
  const store = stores.get(name)!;
  return {
    keys: async () => [...store.keys()].map((url) => ({ url })),
    match: async (r: string) => store.get(urlOf(r))?.clone(),
    put: async (r: string, res: Response) => void store.set(urlOf(r), res),
    delete: async (r: string) => store.delete(urlOf(r)),
  };
};

async function start() {
  vi.resetModules();
  seen.routes = [];
  seen.listeners.clear();
  seen.closed = 0;
  seen.shown = [];
  stores = new Map();
  vi.stubGlobal('caches', { open, delete: async (name: string) => stores.delete(name) });
  vi.stubGlobal('self', {
    __WB_MANIFEST: [],
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: (e: unknown) => void) => seen.listeners.set(type, [...(seen.listeners.get(type) ?? []), fn]),
    registration: {
      getNotifications: async () => [{ tag: 't', data: {}, close: () => void seen.closed++ }],
      showNotification: async (title: string, options: { body: string }) => void seen.shown.push({ title, body: options.body }),
    },
    clients: { matchAll: async () => [] },
    navigator: {},
  });
  await import('./sw');
}

const route = (sample: { url: string; method?: string; destination?: string }) => {
  const url = new URL(sample.url, ORIGIN);
  const request = { method: sample.method ?? 'GET', destination: sample.destination ?? '', headers: new Headers(), url: url.href };
  const found = (seen.routes as Route[]).find((r) => typeof r.match === 'function' && (r.method ?? 'GET') === request.method && r.match({ url, request, sameOrigin: true }));
  if (!found) throw new Error(`no route for ${sample.url}`);
  return found;
};

async function emit(type: string, event: Record<string, unknown>) {
  const waits: Promise<unknown>[] = [];
  for (const fn of seen.listeners.get(type) ?? []) fn({ ...event, waitUntil: (p: Promise<unknown>) => waits.push(p) });
  await Promise.all(waits);
}

/** What Workbox does with one answer: each plugin in turn may refuse to keep it. */
async function keeping(plugins: Plugin[], between: () => Promise<void> = async () => undefined) {
  const states = plugins.map(() => ({}));
  const request = { url: `${ORIGIN}/api/lists` };
  for (const [i, p] of plugins.entries()) await p.handlerWillStart?.({ state: states[i] });
  await between();
  let response: unknown = Response.json([]);
  for (const [i, p] of plugins.entries()) if (response && p.cacheWillUpdate) response = await p.cacheWillUpdate({ response, request, state: states[i] });
  return response !== null;
}

beforeEach(start);

describe('answers still on their way when what was kept is cleared', () => {
  it('are not kept for whoever comes next', async () => {
    for (const address of ['/api/lists', '/media/photos/p1/thumb']) {
      const { plugins } = route({ url: address }).handler.options;
      expect(await keeping(plugins)).toBe(true);
      expect(await keeping(plugins, () => emit('message', { data: { type: 'CLEAR_PRIVATE_CACHES' } }))).toBe(false);
    }
  });
});

describe('photos', () => {
  it('are asked of the server first, so who may see them is checked', () => {
    expect(route({ url: '/media/photos/p1/display' }).handler.kind).toBe('network-first');
  });

  const hears = async (url: string, response: Response) => {
    for (const p of route({ url }).handler.options.plugins) await p.fetchDidSucceed?.({ request: { url }, response });
  };

  it('that are refused leave the device', async () => {
    const url = `${ORIGIN}/media/photos/p1/display`;
    await (await open('homewick-media')).put(url, new Response('x'));
    await hears(url, Response.json({ error: 'not_found', message: 'No such photo' }, { status: 404 }));
    expect(stores.get('homewick-media')!.has(url)).toBe(false);
  });

  it('and lists stay when a proxy in front of Homewick answers with its own page', async () => {
    const photo = `${ORIGIN}/media/photos/p1/display`;
    const list = `${ORIGIN}/api/lists`;
    await (await open('homewick-media')).put(photo, new Response('x'));
    await (await open('homewick-api')).put(list, Response.json([]));
    for (const status of [401, 403, 404]) {
      await hears(photo, new Response('404 page not found', { status }));
      await hears(list, new Response('404 page not found', { status }));
    }
    expect(stores.get('homewick-media')!.has(photo)).toBe(true);
    expect(stores.get('homewick-api')!.has(list)).toBe(true);
  });
});

it('drops the photo copies of an album that a fresh list no longer has, with no album page open', async () => {
  const api = await open('homewick-api');
  await api.put(`${ORIGIN}/api/albums`, Response.json([{ id: 'party', photoCount: 1 }]));
  await (await open('homewick-media')).put(`${ORIGIN}/media/photos/p1/display`, new Response('x'));
  for (const p of route({ url: '/api/albums' }).handler.options.plugins) await p.fetchDidSucceed?.({ request: { url: `${ORIGIN}/api/albums` }, response: Response.json([]) });
  expect(stores.has('homewick-media')).toBe(false);
});

it('takes down shown notifications when the page says the person has gone', async () => {
  await emit('message', { data: { type: 'CLEAR_PRIVATE_CACHES' } });
  expect(seen.closed).toBe(0);
  await emit('message', { data: { type: 'CLEAR_PRIVATE_CACHES', notifications: true } });
  expect(seen.closed).toBe(1);
});

describe('a push that waited', () => {
  const dentist = { title: 'Dentist for Anna', body: '3pm, High Street', url: '/calendar', kind: 'event', id: 'n1', to: 'anna' };
  const elsewhere = { title: 'Homewick', body: 'A notification arrived for someone who isn’t signed in here.' };
  const arrive = async (answer: () => Promise<Response>, push: object = dentist) => {
    vi.stubGlobal('fetch', async (path: string) => {
      expect(path).toBe('/api/auth/who');
      return answer();
    });
    await (await open('homewick-api')).put(`${ORIGIN}/api/lists`, Response.json([]));
    await emit('push', { data: { json: () => push } });
    return seen.shown;
  };

  it('is shown in full to the person it was sent to', async () => {
    expect(await arrive(async () => Response.json({ who: 'anna' }))).toEqual([{ title: dentist.title, body: dentist.body }]);
  });

  it('says nothing of itself with nobody signed in, and what was kept and shown goes', async () => {
    expect(await arrive(async () => Response.json({ who: null }))).toEqual([elsewhere]);
    expect(stores.has('homewick-api')).toBe(false);
    expect(seen.closed).toBe(1);
  });

  it('says nothing of itself to somebody else, or on a wall display, whose own things stay', async () => {
    expect(await arrive(async () => Response.json({ who: 'ben' }))).toEqual([elsewhere]);
    expect(stores.has('homewick-api')).toBe(true);
    await start();
    expect(await arrive(async () => Response.json({ who: 'display:d1' }))).toEqual([elsewhere]);
    await start();
    expect(await arrive(async () => Response.json({ who: 'display:d1' }), { ...dentist, to: undefined })).toEqual([{ title: dentist.title, body: dentist.body }]);
  });

  it('is shown as sent when Homewick cannot be asked', async () => {
    for (const answer of [async () => Promise.reject(new TypeError('offline')), async () => new Response('<html>', { status: 403 }), async () => new Response('<html>')]) {
      await start();
      expect(await arrive(answer)).toEqual([{ title: dentist.title, body: dentist.body }]);
    }
  });
});

describe('a button press that gets no answer', () => {
  const press = async (meanwhile: () => Promise<unknown>) => {
    let fail!: () => void;
    vi.stubGlobal('fetch', () => new Promise<Response>((_resolve, reject) => (fail = () => reject(new TypeError('offline')))));
    const note = { tag: 'homewick-n1', title: 'Bins for Anna', data: { url: '/', id: 'n1', kind: 'bin', actions: ['done'] }, close: () => undefined };
    const pressed = emit('notificationclick', { action: 'done', notification: note });
    await meanwhile();
    fail();
    await pressed;
    return seen.shown.map((s) => s.title);
  };

  it('leaves the notification where it was, saying so', async () => {
    expect(await press(async () => undefined)).toEqual(['Bins for Anna']);
  });

  it('does not put it back once everything has been taken down', async () => {
    expect(await press(() => emit('message', { data: { type: 'CLEAR_PRIVATE_CACHES', notifications: true } }))).toEqual([]);
  });
});

it('takes down shown notifications when a set-up ticket turns the browser into a wall display', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ status: 'approved' }));
  const url = `${ORIGIN}/api/auth/device/start-ticket`;
  await route({ url, method: 'POST' }).handler({ request: { url } });
  expect(seen.closed).toBe(1);
});

it('drops kept copies of addresses that are not kept when a new version takes over', async () => {
  const api = await open('homewick-api');
  for (const path of ['/api/search?q=a', '/api/geocode?q=a', '/api/notifications?limit=50', '/api/lists']) await api.put(`${ORIGIN}${path}`, Response.json([]));
  await emit('activate', {});
  expect([...stores.get('homewick-api')!.keys()]).toEqual([`${ORIGIN}/api/lists`]);
});

describe('the share target', () => {
  const share = async (referrer: string, site: string | null = null) => {
    const form = new FormData();
    form.append('photos', new File(['x'], 'a.jpg', { type: 'image/jpeg' }));
    const request = { url: `${ORIGIN}/share-target`, method: 'POST', referrer, headers: new Headers(site ? { 'sec-fetch-site': site } : {}), formData: async () => form };
    vi.stubGlobal('Response', Object.assign(class extends Response {}, { redirect: (url: string) => new Response(null, { status: 303, headers: { location: url } }) }));
    await route({ url: '/share-target', method: 'POST' }).handler({ request });
    return stores.get('homewick-share-target')?.size ?? 0;
  };

  it('takes photos from the share sheet, which names no page', async () => {
    expect(await share('')).toBe(1);
  });

  it('ignores a form posted from a page on another site', async () => {
    expect(await share('https://elsewhere.example/')).toBe(0);
  });
});

describe('a read the page knows its copy is too old for', () => {
  it('gives the server longer before the copy is used, and keeps its answer with the other copies', async () => {
    await start();
    const url = new URL('/api/lists', ORIGIN);
    const ask = (headers: Record<string, string>) =>
      (seen.routes as Route[]).find((r) => typeof r.match === 'function' && (r.method ?? 'GET') === 'GET' && r.match({ url, request: { method: 'GET', destination: '', headers: new Headers(headers) }, sameOrigin: true }))!.handler.options as {
        cacheName: string;
        networkTimeoutSeconds?: number;
      };
    expect(ask({}).networkTimeoutSeconds).toBe(4);
    expect(ask({ 'X-Homewick-Wait-For-Server': '1' }).networkTimeoutSeconds).toBe(12);
    expect(ask({ 'X-Homewick-Wait-For-Server': '1' }).cacheName).toBe(ask({}).cacheName);
  });
});
