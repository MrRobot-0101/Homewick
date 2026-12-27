import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { EMBER_DIETARY_CONSENT_VERSION, EMBER_DISCLAIMER_VERSION, type Member } from '@homewick/shared';
import { buildApp } from '../app.js';
import type { Config } from '../core/config.js';
import { cloudLicence, plusLicence, TEST_KEYS } from './licence-fixtures.js';

export interface TestApp {
  app: FastifyInstance;
  /** The admin created by setup. */
  admin: Member;
  /** Cookie header value for the admin session. */
  cookie: string;
  /** Authenticated inject as the admin; returns parsed JSON body alongside the status. */
  api<T = any>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, body?: unknown): Promise<{ status: number; body: T }>;
  /**
   * Add another member and get a cookie for them. Grown-ups (the default role is adult) get `TEST_PIN`
   * unless `pin` says otherwise and sign in with it; children get no PIN unless one is given.
   */
  addMember(input: { name: string; role?: 'admin' | 'adult' | 'child'; birthday?: string | null; pin?: string | null }): Promise<{ member: Member; cookie: string }>;
  /**
   * Step-up for one sensitive action on a wall display: the member enters their PIN on `cookie`'s session
   * (a display), and this returns the headers to send with that one request.
   */
  stepUp(cookie: string, memberId: string, pin?: string): Promise<Record<string, string>>;
  /** Cookie for the trusted device the admin set the household up on (no session). */
  deviceCookie: string;
  /**
   * Pair a wall display the way a parent does: the screen asks with a code, the admin types it in with their PIN.
   * Uses (or makes) display settings called `name`. Returns the display's cookie (device + display session).
   */
  pairDisplay(name?: string, config?: Record<string, unknown>): Promise<{ cookie: string; deviceId: string; displayLinkId: string }>;
  /** Another phone or computer, approved by the admin with a pairing code. Returns its device cookie (nobody signed in). */
  newDevice(): Promise<{ cookie: string; deviceId: string }>;
  close(): Promise<void>;
}

/** The PIN every grown-up made by these helpers has (the admin from setup included). Six digits, not easy to guess. */
/**
 * For "this figure must not appear" checks. Record ids, clock times and long timestamps are full of digits by chance, so
 * a check for "455" would sometimes find it in an id or in the milliseconds of a time and fail for no reason. This
 * returns the text without them. Dates, amounts and every other value stay exactly as they were.
 */
export const withoutIdsOrTimes = (text: string): string =>
  text
    .replace(/T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, 'T<time>')
    .replace(/(?<![\w-])(?!\d{4}-\d{2}-\d{2})(?=[\w-]*[A-Za-z])(?=[\w-]*\d)[\w-]{10,}(?![\w-])/g, '<id>')
    .replace(/(?<![\w.])\d{12,}(?![\w.])/g, '<number>');

export const TEST_PIN: string = '482613';

/** Grown-ups must have a PIN; children may. */
export const pinFor = (role: 'admin' | 'adult' | 'child' | undefined, pin?: string | null): string | null =>
  pin !== undefined ? pin : role === 'child' ? null : TEST_PIN;

/** The session and device cookies a response set, as a Cookie header (`extra` keeps cookies already held, e.g. the device). */
export const cookieFrom = (res: { cookies: { name: string; value: string }[] }, extra = ''): string => {
  const jar = new Map<string, string>();
  for (const part of extra.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) jar.set(k, v.join('='));
  }
  for (const c of res.cookies) if (c.name === 'homewick_session' || c.name === 'homewick_device' || c.name === 'homewick_device_request') jar.set(c.name, c.value);
  return [...jar].filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
};

/**
 * The household export as an admin downloads it: confirm with the PIN for a one-download ticket, then fetch.
 * `query` is the rest of the query string ("?photos=display"), as before.
 */
export async function downloadExport(app: FastifyInstance, cookie: string, query = '', pin: string = TEST_PIN) {
  const asked = await app.inject({ method: 'POST', url: '/api/admin/export/ticket', headers: { cookie }, payload: { parentPin: pin } });
  if (asked.statusCode !== 200) return asked;
  const ticket = (asked.json() as { ticket: string }).ticket;
  return app.inject({ method: 'GET', url: `/api/admin/export${query}${query.includes('?') ? '&' : '?'}ticket=${ticket}`, headers: { cookie } });
}

/** Just the device cookie out of a Cookie header. */
export const deviceOnly = (cookie: string): string => cookie.split(';').map((p) => p.trim()).filter((p) => p.startsWith('homewick_device=')).join('; ');

/**
 * A new browser asks with a pairing code; the admin (`adminCookie`, PIN `TEST_PIN`) approves it as `kind`.
 * Returns the new browser's cookies once it has collected its credential (a display also gets its session).
 */
export async function pairWithCode(app: FastifyInstance, adminCookie: string, kind: 'member' | 'display', extra: Record<string, unknown> = {}): Promise<{ cookie: string; deviceId: string }> {
  const ask = await app.inject({ method: 'POST', url: '/api/auth/device/request', payload: { via: 'code', kind } });
  if (ask.statusCode !== 200) throw new Error(`device request failed: ${ask.body}`);
  let jar = cookieFrom(ask);
  const pair = await app.inject({ method: 'POST', url: '/api/security/devices/pair', headers: { cookie: adminCookie }, payload: { code: ask.json().pairCode, parentPin: TEST_PIN, kind, ...extra } });
  if (pair.statusCode !== 200) throw new Error(`pairing failed: ${pair.body}`);
  const collect = await app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie: jar } });
  jar = cookieFrom(collect, jar)
    .split('; ')
    .filter((p) => !p.startsWith('homewick_device_request='))
    .join('; ');
  if (!jar.includes('homewick_device=')) throw new Error(`device was not trusted: ${collect.body}`);
  return { cookie: jar, deviceId: (pair.json() as { id: string }).id };
}

/** Pair a wall display on any app: new display settings called `name`. */
export async function pairDisplayOn(app: FastifyInstance, adminCookie: string, name = 'Hall'): Promise<string> {
  return (await pairWithCode(app, adminCookie, 'display', { name })).cookie;
}

/** The admin reads Ember's privacy note, agrees and switches Ember on (POST /api/admin/ember/consent). */
export async function agreeToEmber(app: FastifyInstance, adminCookie: string, enable = true): Promise<void> {
  const res = await app.inject({ method: 'POST', url: '/api/admin/ember/consent', headers: { cookie: adminCookie }, payload: { version: EMBER_DISCLAIMER_VERSION, accept: true, enable } });
  if (res.statusCode !== 200) throw new Error(`agreeing to Ember failed: ${res.body}`);
}

/** A grown-up agrees to share their own allergies and diets with Ember (POST /api/assistant/dietary-sharing/:memberId). */
export async function agreeToDietary(app: FastifyInstance, cookie: string, memberId: string): Promise<void> {
  const res = await app.inject({ method: 'POST', url: `/api/assistant/dietary-sharing/${memberId}`, headers: { cookie }, payload: { version: EMBER_DIETARY_CONSENT_VERSION, accept: true } });
  if (res.statusCode !== 200) throw new Error(`agreeing to share allergies and diets failed: ${res.body}`);
}

/**
 * Settings for a paid-up Homewick Cloud household, for `createTestApp({ edition: 'free', config: cloudHousehold() })`
 * (the licence comes from the host, so none is imported). `over` adds to them.
 */
export function cloudHousehold(over: Partial<Config> = {}): Partial<Config> {
  const installationId = '0b5e8c1a-7d2f-4e3a-9c1b-2a3d4e5f6a7b';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-cloud-test-'));
  const licenceFile = path.join(dir, 'licence');
  fs.writeFileSync(licenceFile, `${cloudLicence(installationId)}\n`);
  return { cloud: { installationId, licenceFile, statusFile: path.join(dir, 'status.json') }, ...over };
}

/**
 * A fresh in-memory household (timezone Europe/London, jobs disabled) with an admin signed in.
 * It has Homewick Plus (a test-signed licence) so feature tests see every feature; `edition: 'free'` leaves it on Free.
 * `config` overrides server settings (e.g. the Homewick Cloud AI gateway).
 * Server diagnostics are on here (off on a real server unless asked for), because many tests check what they say.
 *
 * Ember: a new household has Ember off until an admin agrees to its privacy note. Most tests are about what Ember
 * does once it is on, so by default the admin agrees and switches it on here, through the real route.
 * `ember: 'new'` leaves the household as first-run setup leaves it (Ember off, nobody has agreed).
 */
export async function createTestApp(opts: { edition?: 'free' | 'plus'; config?: Partial<Config>; ember?: 'agreed' | 'new' } = {}): Promise<TestApp> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-test-'));
  const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'no-web'), licenceTestKeys: TEST_KEYS, diagnostics: true, ...opts.config });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: {
      householdName: 'Test Family',
      member: { name: 'Alex', pin: TEST_PIN },
      locationName: 'Bristol',
      latitude: 51.4545,
      longitude: -2.5879,
      timezone: 'Europe/London',
    },
  });
  if (setup.statusCode !== 200) throw new Error(`setup failed: ${setup.body}`);
  const cookie = cookieFrom(setup);
  const deviceCookie = deviceOnly(cookie);
  const admin = (setup.json() as { member: Member }).member;
  if ((opts.edition ?? 'plus') === 'plus') app.entitlements.importLicence(plusLicence(), admin.id);
  // A demo's Ember is simulated and already on (nothing is sent anywhere), and a demo refuses changes to it.
  if ((opts.ember ?? 'agreed') === 'agreed' && !opts.config?.demo) await agreeToEmber(app, cookie);

  const pairByCode = (kind: 'member' | 'display', extra: Record<string, unknown> = {}) => pairWithCode(app, cookie, kind, extra);

  const api: TestApp['api'] = async (method, url, body) => {
    const opts: InjectOptions = { method, url, headers: { cookie } };
    if (body !== undefined) opts.payload = body as object;
    const res = await app.inject(opts);
    let parsed: unknown = undefined;
    try {
      parsed = res.json();
    } catch {
      parsed = res.body;
    }
    return { status: res.statusCode, body: parsed as any };
  };

  return {
    app,
    admin,
    cookie,
    api,
    deviceCookie,
    async addMember(input) {
      const pin = pinFor(input.role, input.pin);
      const created = await api<Member>('POST', '/api/members', { ...input, pin, parentPin: TEST_PIN });
      if (created.status !== 200) throw new Error(`adding ${input.name} failed: ${JSON.stringify(created.body)}`);
      // Signed in on the household's trusted device (a shared family computer), without the admin's session.
      const login = await app.inject({ method: 'POST', url: '/api/auth/login', headers: { cookie: deviceCookie }, payload: { memberId: created.body.id, ...(pin ? { pin } : {}) } });
      if (login.statusCode !== 200) throw new Error(`signing in as ${input.name} failed: ${login.body}`);
      return { member: created.body, cookie: cookieFrom(login, deviceCookie) };
    },
    async pairDisplay(name = 'Kitchen', config) {
      const links = (await api<{ id: string; name: string }[]>('GET', '/api/auth/display-links')).body;
      let link = links.find((l) => l.name === name);
      if (!link) {
        const made = await api<{ id: string; name: string }>('POST', '/api/auth/display-links', { name, ...(config ? { config } : {}) });
        if (made.status !== 200) throw new Error(`display settings failed: ${JSON.stringify(made.body)}`);
        link = made.body;
      }
      const paired = await pairByCode('display', { name, displayLinkId: link.id });
      if (!paired.cookie.includes('homewick_session=')) throw new Error('the display did not get a session');
      return { ...paired, displayLinkId: link.id };
    },
    newDevice: () => pairByCode('member'),
    async stepUp(cookie, memberId, pin = TEST_PIN) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/step-up', headers: { cookie }, payload: { memberId, pin } });
      if (res.statusCode !== 200) throw new Error(`step-up failed: ${res.body}`);
      return { 'x-homewick-step-up': (res.json() as { token: string }).token };
    },
    async close() {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
