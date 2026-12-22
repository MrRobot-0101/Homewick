/** The live connection of a device waiting to be approved (core/device-wait.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { DeviceRequestResult } from '@homewick/shared';
import { cookieFrom, createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';
import { MAX_PER_DEVICE } from './device-wait.js';

let t: TestApp;
let opened: AbortController[] = [];
beforeEach(async () => {
  // Only the timer that repeats the message is held still, so a test can move it on.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  t = await createTestApp();
  await t.app.listen({ port: 0, host: '127.0.0.1' });
});
afterEach(async () => {
  opened.forEach((c) => c.abort());
  opened = [];
  await t.close();
  vi.useRealTimers();
});

const portOf = (app: FastifyInstance) => (app.server.address() as { port: number }).port;

/** Open the connection with these cookies: the messages so far, and the rest until the server ends it. */
async function wait(cookie: string) {
  const ctl = new AbortController();
  opened.push(ctl);
  const res = await fetch(`http://127.0.0.1:${portOf(t.app)}/api/stream/device`, { headers: { cookie }, signal: ctl.signal });
  const said: string[] = [];
  let ended = false;
  let endedAt = 0;
  let text = '';
  const reading =
    res.status === 200
      ? (async () => {
          const reader = res.body!.getReader();
          const decoder = new TextDecoder();
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
            said.splice(0, said.length, ...[...text.matchAll(/^data: (.*)$/gm)].map((m) => m[1]!));
          }
          ended = true;
          endedAt = Date.now();
        })().catch(() => undefined)
      : Promise.resolve();
  if (res.status === 200) await vi.waitFor(() => expect(said.length).toBeGreaterThan(0));
  return { status: res.status, said, text: () => text, ended: () => ended, endedAt: () => endedAt, end: () => reading, hangUp: () => ctl.abort() };
}
const PENDING = '{"status":"pending"}';

async function askWithCode(kind: 'member' | 'display' = 'member') {
  const res = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', payload: { via: 'code', kind } });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: cookieFrom(res), code: (res.json() as DeviceRequestResult).pairCode! };
}
async function askWithPin() {
  const res = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', payload: { via: 'sign-in', name: t.admin.name, pin: TEST_PIN } });
  expect(res.statusCode, res.body).toBe(200);
  return { cookie: cookieFrom(res) };
}
const pair = (code: string, kind: 'member' | 'display' = 'member') => t.api('POST', '/api/security/devices/pair', { code, kind, parentPin: TEST_PIN });
const statusFor = async (cookie: string) => t.app.inject({ method: 'GET', url: '/api/auth/status', headers: { cookie } });
const requests = async () => (await t.api<{ requests: { id: string }[] }>('GET', '/api/security/devices')).body.requests;

describe('a device waiting for an answer', () => {
  it('is told the moment its code is entered, and then collects its credential itself', async () => {
    const { cookie, code } = await askWithCode();
    const w = await wait(cookie);
    expect(w.said).toEqual([PENDING]);
    const at = Date.now();
    expect((await pair(code)).status).toBe(200);
    await w.end();
    expect(w.endedAt() - at).toBeLessThan(2_000);
    expect(w.said).toEqual([PENDING, '{"status":"approved"}']);
    // Only the word: nothing about the household, and no credential.
    expect(w.text().replace(/^(retry: \d+|data: \{"status":"[a-z]+"\}|)$/gm, '').trim()).toBe('');

    const collect = await statusFor(cookie);
    expect(collect.json().device.status).toBe('approved');
    expect(cookieFrom(collect)).toContain('homewick_device=');
  });

  it('is told when it is turned down', async () => {
    const { cookie } = await askWithPin();
    const w = await wait(cookie);
    const [request] = await requests();
    await t.api('POST', `/api/security/devices/${request!.id}/reject`, { parentPin: TEST_PIN });
    await w.end();
    expect(w.said.at(-1)).toBe('{"status":"rejected"}');
    expect((await statusFor(cookie)).json().device.status).toBe('rejected');
  });

  it('is told when its request is cancelled in another tab, and the admins hear of that', async () => {
    const { cookie } = await askWithPin();
    const w = await wait(cookie);
    const publish = vi.spyOn(t.app.bus, 'publish');
    await t.app.inject({ method: 'DELETE', url: '/api/auth/device/request', headers: { cookie } });
    await w.end();
    expect(w.said.at(-1)).toBe('{"status":"expired"}');
    expect(publish).toHaveBeenCalledWith('members');
    expect(await requests()).toEqual([]);
  });

  it('is told when its time is up, not before, and the code no longer works', async () => {
    const { cookie, code } = await askWithCode();
    t.app.db.prepare("UPDATE devices SET expires_at = ? WHERE status = 'pending'").run(new Date(Date.now() + 700).toISOString());
    const w = await wait(cookie);
    expect(w.said).toEqual([PENDING]);
    await w.end();
    expect(w.said).toEqual([PENDING, '{"status":"expired"}']);
    expect((await pair(code)).status).toBe(404);
  });

  it('keeps waiting when a request has longer to run than a timer can wait', async () => {
    const { cookie } = await askWithPin();
    t.app.db.prepare("UPDATE devices SET expires_at = ? WHERE status = 'pending'").run(new Date(Date.now() + 30 * 86_400_000).toISOString());
    const w = await wait(cookie);
    await new Promise((done) => setTimeout(done, 100));
    expect(w.said).toEqual([PENDING]);
    expect(w.ended()).toBe(false);
  });

  it('hears that it is still waiting every 25 seconds, and an answer given by another process with it', async () => {
    const { cookie } = await askWithPin();
    const w = await wait(cookie);
    vi.advanceTimersByTime(25_000);
    await vi.waitFor(() => expect(w.said).toEqual([PENDING, PENDING]));
    t.app.db.prepare("UPDATE devices SET status = 'rejected' WHERE status = 'pending'").run();
    vi.advanceTimersByTime(25_000);
    await w.end();
    expect(w.said).toEqual([PENDING, PENDING, '{"status":"rejected"}']);
  });

  it('asking again tells the connection of the request it replaces', async () => {
    const first = await askWithCode();
    const w = await wait(first.cookie);
    await t.app.inject({ method: 'POST', url: '/api/auth/device/request', headers: { cookie: first.cookie }, payload: { via: 'code' } });
    await w.end();
    expect(w.said.at(-1)).toBe('{"status":"expired"}');
  });

  it('one answer does not disturb another device that is waiting', async () => {
    const one = await askWithCode();
    const two = await askWithCode();
    const [a, b] = [await wait(one.cookie), await wait(two.cookie)];
    await pair(one.code);
    await a.end();
    expect(b.ended()).toBe(false);
    expect(b.said).toEqual([PENDING]);
  });

  it('tells the tabs of one browser one after another, so that the second already has the credential', async () => {
    const { cookie, code } = await askWithCode();
    const [a, b] = [await wait(cookie), await wait(cookie)];
    await pair(code);
    await a.end();
    expect(b.ended()).toBe(false);
    await b.end();
    expect(b.said.at(-1)).toBe('{"status":"approved"}');
    expect(b.endedAt() - a.endedAt()).toBeGreaterThan(1_000);
  });
});

describe('who may hold such a connection', () => {
  it('nobody without a request of their own', async () => {
    await askWithCode();
    expect((await wait('')).status).toBe(404);
    expect((await wait('homewick_device_request=made-up')).status).toBe(404);
    // A trusted, signed-in browser is not waiting for anything either.
    expect((await wait(t.cookie)).status).toBe(404);
  });

  it('a few per browser, and one that is closed makes room', async () => {
    const { cookie } = await askWithCode();
    const held = [];
    for (let i = 0; i < MAX_PER_DEVICE; i++) held.push(await wait(cookie));
    expect(held.map((w) => w.status)).toEqual(held.map(() => 200));
    expect((await wait(cookie)).status).toBe(429);
    held[0]!.hangUp();
    await vi.waitFor(async () => expect((await wait(cookie)).status).toBe(200));
  });

  it('it counts towards no limit on asking: the tenth code in an hour still works, the eleventh is still refused', async () => {
    for (let i = 0; i < 10; i++) (await wait((await askWithCode()).cookie)).hangUp();
    const res = await t.app.inject({ method: 'POST', url: '/api/auth/device/request', payload: { via: 'code' } });
    expect(res.statusCode).toBe(429);
  });

  it('closes with the server', async () => {
    const w = await wait((await askWithCode()).cookie);
    await t.app.close();
    await w.end();
    expect(w.said).toEqual([PENDING]);
  });
});

describe('an app from before this connection', () => {
  it('still gets its answer by asking for its status', async () => {
    const { cookie, code } = await askWithCode('display');
    expect((await statusFor(cookie)).json().device).toMatchObject({ status: 'pending', kind: 'display', via: 'code' });
    await pair(code, 'display');
    const collect = (await statusFor(cookie)).json();
    expect(collect.device.status).toBe('approved');
    expect(collect.session.role).toBe('display');
  });

  it('the admins’ page hears when an approved device has arrived, which is when it is listed', async () => {
    const { cookie, code } = await askWithCode();
    await pair(code);
    const publish = vi.spyOn(t.app.bus, 'publish');
    await statusFor(cookie);
    expect(publish).toHaveBeenCalledWith('members');
  });
});
