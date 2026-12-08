import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance, InjectOptions } from 'fastify';
import type { Member } from '@hearth/shared';
import { buildApp } from '../app.js';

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
  close(): Promise<void>;
}

/** The PIN every grown-up made by these helpers has (the admin from setup included). Not a common or sequential PIN. */
export const TEST_PIN: string = '4826';

/** Grown-ups must have a PIN; children may. */
export const pinFor = (role: 'admin' | 'adult' | 'child' | undefined, pin?: string | null): string | null =>
  pin !== undefined ? pin : role === 'child' ? null : TEST_PIN;

export const cookieFrom = (res: { cookies: { name: string; value: string }[] }) => {
  const c = res.cookies.find((x) => x.name === 'hearth_session');
  return c ? `hearth_session=${c.value}` : '';
};

/** A fresh in-memory household (timezone Europe/London, jobs disabled) with an admin signed in. */
export async function createTestApp(): Promise<TestApp> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-test-'));
  const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'no-web') });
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
  const admin = (setup.json() as { member: Member }).member;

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
    async addMember(input) {
      const pin = pinFor(input.role, input.pin);
      const created = await api<Member>('POST', '/api/members', { ...input, pin });
      if (created.status !== 200) throw new Error(`adding ${input.name} failed: ${JSON.stringify(created.body)}`);
      const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { memberId: created.body.id, ...(pin ? { pin } : {}) } });
      if (login.statusCode !== 200) throw new Error(`signing in as ${input.name} failed: ${login.body}`);
      return { member: created.body, cookie: cookieFrom(login) };
    },
    async stepUp(cookie, memberId, pin = TEST_PIN) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/step-up', headers: { cookie }, payload: { memberId, pin } });
      if (res.statusCode !== 200) throw new Error(`step-up failed: ${res.body}`);
      return { 'x-hearth-step-up': (res.json() as { token: string }).token };
    },
    async close() {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}
