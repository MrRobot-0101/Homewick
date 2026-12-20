/**
 * Shared plumbing for the cross-module household scenario tests (household-*.test.ts).
 *
 * A realistic family — Alex (admin) and Sam (adult), Jo (10) and Finn (7) — plus one wall display,
 * all talking to the real modules through the real routes (in-process `inject` with cookies).
 */
import { expect, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { Member } from '@homewick/shared';
import { addDays, localDate } from '../core/util.js';
import { setOutboundTransport } from '../core/outbound.js';
import { cookieFrom, createTestApp, pinFor, TEST_PIN, type TestApp } from './helpers.js';

export type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface Person {
  member: Member;
  cookie: string;
}

export interface Family {
  t: TestApp;
  alex: Person;
  sam: Person;
  jo: Person;
  finn: Person;
  display: string;
}

export const TZ = 'Europe/London';
export const today = (): string => localDate(TZ, new Date());
export const plus = (days: number): string => addDays(today(), days);
/** A date of birth `age` years ago whose next birthday is `inDays` from today. */
export const bornAgo = (age: number, inDays: number): string => {
  const next = plus(inDays);
  return `${Number(next.slice(0, 4)) - age}${next.slice(4)}`;
};
/** Noon today, household time (London is on GMT in December, so 12:00Z). */
export const noonOn = (date: string): Date => new Date(`${date}T12:00:00Z`);

export async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown): Promise<{ status: number; body: T; raw: string }> {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T, raw: res.body };
}

/** Like `as`, but the call must succeed. */
export async function ok<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown): Promise<T> {
  const res = await as<T>(t, cookie, method, url, body);
  expect(res.status, `${method} ${url} → ${res.raw.slice(0, 400)}`).toBe(200);
  return res.body;
}

/** Add a member and sign them in. Grown-ups get `TEST_PIN` (they must have a PIN) and sign in with it. */
export async function join(t: TestApp, input: { name: string; role: 'admin' | 'adult' | 'child'; birthday?: string; pin?: string | null }): Promise<Person> {
  const pin = pinFor(input.role, input.pin);
  const created = await t.api<Member>('POST', '/api/members', { ...input, pin, parentPin: TEST_PIN });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const login = await t.app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: t.deviceCookie }, payload: { memberId: created.body.id, ...(pin ? { pin } : {}) } });
  expect(login.statusCode, login.body).toBe(200);
  return { member: created.body, cookie: cookieFrom(login, t.deviceCookie) };
}

export async function displayCookie(t: TestApp, name = 'Hall'): Promise<string> {
  return (await t.pairDisplay(name)).cookie;
}

/**
 * No outside world: weather, holidays, councils, DVLA, Octopus, Ticketmaster, Google and Anthropic all
 * get a refusal, so every area has to cope without them (and a test never reaches the internet).
 */
export function noInternet(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: unknown) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as { url?: string })?.url ?? input);
      // Local fakes (the fake Home Assistant) are allowed through.
      if (/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/)/.test(url)) return realFetch(input as never, init as never);
      throw new TypeError(`network blocked in tests: ${url}`);
    }),
  );
  // Requests through the guarded helper (core/outbound.ts) go through the same stub, so place search and map tiles are refused too.
  setOutboundTransport((url, init) => globalThis.fetch(url.toString(), { method: init.method ?? 'GET', headers: init.headers, body: init.body, redirect: 'manual', signal: init.signal }));
}
const realFetch = globalThis.fetch;

/** Alex (admin), Sam (adult), Jo (10, birthday in a week) and Finn (7), and a wall display in the hall. */
export async function family(opts: { joBirthdayInDays?: number } = {}): Promise<Family> {
  noInternet();
  const t = await createTestApp();
  const alex: Person = { member: t.admin, cookie: t.cookie };
  const sam = await join(t, { name: 'Sam', role: 'adult', birthday: bornAgo(41, 120) });
  const jo = await join(t, { name: 'Jo', role: 'child', birthday: bornAgo(10, opts.joBirthdayInDays ?? 7) });
  const finn = await join(t, { name: 'Finn', role: 'child', birthday: bornAgo(7, 200) });
  const display = await displayCookie(t);
  return { t, alex, sam, jo, finn, display };
}

/* ───────────────────────────── Multipart upload ───────────────────────────── */

export async function upload(t: TestApp, cookie: string, ownerType: string, ownerId: string, file: { name: string; type: string; data: Buffer }) {
  const boundary = `----hearth-scenario-${Math.random().toString(36).slice(2)}`;
  const parts = [
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="ownerType"\r\n\r\n${ownerType}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="ownerId"\r\n\r\n${ownerId}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ];
  const res = await t.app.inject({
    method: 'POST',
    url: '/api/attachments',
    payload: Buffer.concat(parts),
    headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
  });
  let body: any;
  try {
    body = res.json();
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body };
}

export const PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
  'latin1',
);

/* ───────────────────────────── Every route there is ───────────────────────────── */

export interface RouteInfo {
  method: Method;
  path: string;
}

/** Every route the running app serves, read from Fastify's own route tree (so new routes are swept too). */
export function allRoutes(app: FastifyInstance): RouteInfo[] {
  const tree = app.printRoutes({ commonPrefix: false });
  const out: RouteInfo[] = [];
  const stack: string[] = [];
  for (const line of tree.split('\n')) {
    const m = /^((?:│ {3}| {4})*)(?:├── |└── )(.+?)(?: \(([A-Z, ]+)\))?$/.exec(line);
    if (!m) continue;
    const depth = m[1].length / 4;
    stack.length = depth;
    const full = (depth ? stack[depth - 1] : '') + m[2];
    stack[depth] = full;
    if (!m[3]) continue;
    for (const method of m[3].split(',').map((s) => s.trim())) {
      if (method === 'HEAD' || method === 'OPTIONS') continue;
      out.push({ method: method as Method, path: full });
    }
  }
  return out;
}

/** Fill in `:params` from a lookup (by the path so far + param name), with a made-up id as the fallback. */
export function fillPath(path: string, ids: (prefix: string, param: string) => string | undefined): string {
  return path.replace(/:([A-Za-z]+)/g, (_m, param: string, offset: number) => {
    const prefix = path.slice(0, offset);
    return encodeURIComponent(ids(prefix, param) ?? 'no-such-id');
  });
}

/** The areas a path belongs to, for the permission sweeps. */
export const areaOf = (path: string): string | null => {
  const m = /^\/api\/([a-z-]+)/.exec(path);
  if (!m) return null;
  return m[1] === 'energy' ? 'renewals' : m[1];
};
