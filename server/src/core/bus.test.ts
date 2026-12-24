import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Topic } from '@homewick/shared';
import { cookieFrom, createTestApp, deviceOnly, TEST_PIN, type TestApp } from '../test/helpers.js';
import { mayHear } from './bus.js';
import { resetDevices } from './operator.js';

describe('who hears which topic', () => {
  it('tells grown-ups everything, and children and displays only the areas they can open', () => {
    const quiet: Topic[] = ['money', 'vehicles', 'renewals', 'medicines', 'house'];
    for (const topic of quiet) {
      expect(mayHear({ role: 'admin', areas: null }, topic), `admin ${topic}`).toBe(true);
      expect(mayHear({ role: 'adult', areas: null }, topic), `adult ${topic}`).toBe(true);
      expect(mayHear({ role: 'child', areas: null }, topic), `child ${topic}`).toBe(false);
      expect(mayHear({ role: 'display', areas: null }, topic), `display ${topic}`).toBe(false);
    }
    for (const topic of ['lists', 'events', 'chores', 'albums', 'occasions', 'meals'] as Topic[]) expect(mayHear({ role: 'child', areas: null }, topic), `child ${topic}`).toBe(true);
    // A display set up for the chores and photos only.
    const wall = { role: 'display' as const, areas: ['chores', 'photos'] as const };
    expect(mayHear(wall, 'chores')).toBe(true);
    expect(mayHear(wall, 'albums')).toBe(true);
    expect(mayHear(wall, 'lists')).toBe(false);
    expect(mayHear(wall, 'pets')).toBe(false);
    expect(mayHear(wall, 'events')).toBe(true); // the calendar is not a switchable area
    expect(mayHear(wall, 'activity')).toBe(false);
    expect(mayHear({ role: 'display', areas: null }, 'lists')).toBe(true);
  });
});

describe('the live stream', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    await t.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterEach(() => t.close());

  /** Open the stream, let `publish` run once it is connected, and return the topics received. */
  async function topicsFor(cookie: string, publish: () => void): Promise<string[]> {
    const address = t.app.server.address() as { port: number };
    const ctl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${address.port}/api/stream`, { headers: { cookie }, signal: ctl.signal });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // the "retry" line: the stream is registered
    publish();
    t.app.bus.publish('events'); // a last one every stream hears, so we know the others have been written
    const got: string[] = [];
    let text = '';
    const decoder = new TextDecoder();
    while (!got.includes('events')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
      for (const m of text.matchAll(/"topic":"([a-z]+)"/g)) if (!got.includes(m[1])) got.push(m[1]);
    }
    ctl.abort();
    return got.filter((x) => x !== 'assistant'); // the assistant announces itself on its own
  }

  it('sends each session only the topics of areas it may open', async () => {
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const everything = () => (['money', 'medicines', 'lists', 'albums', 'chores'] as Topic[]).forEach((x) => t.app.bus.publish(x));
    expect(await topicsFor(t.cookie, everything)).toEqual(['money', 'medicines', 'lists', 'albums', 'chores', 'events']);
    expect(await topicsFor(child.cookie, everything)).toEqual(['lists', 'albums', 'chores', 'events']);
    const wall = (await t.pairDisplay('Hall', { areas: ['chores'] })).cookie;
    expect(await topicsFor(wall, everything)).toEqual(['chores', 'events']);
  });
});

describe('a live stream opened just after a change', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
    await t.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.close();
  });

  /** What a new stream is told before anything else happens. */
  async function toldFirst(cookie: string): Promise<string> {
    const { port } = t.app.server.address() as { port: number };
    const ctl = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { headers: { cookie }, signal: ctl.signal });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const reading = (async () => {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return;
        text += decoder.decode(value);
      }
    })().catch(() => undefined);
    await vi.waitFor(() => expect(text).toContain('retry:'));
    await new Promise((done) => setTimeout(done, 50));
    ctl.abort();
    await reading;
    return text;
  }

  it('is told about it, if it may hear of it, and not about older changes', async () => {
    const child = await t.addMember({ name: 'Sam', role: 'child' });
    const start = performance.now();
    const clock = vi.spyOn(performance, 'now').mockReturnValue(start);
    t.app.bus.publish('pets');
    clock.mockReturnValue(start + 61_000);
    t.app.bus.publish('events');
    t.app.bus.publish('events');
    t.app.bus.publish('money');
    const mine = await toldFirst(t.cookie);
    expect(mine.match(/"events"/g)).toHaveLength(1);
    expect(mine).toContain('"money"');
    expect(mine).not.toContain('"pets"');
    const theirs = await toldFirst(child.cookie);
    expect(theirs).toContain('"events"');
    expect(theirs).not.toContain('"money"');
  });
});

describe('a live stream when someone is signed out, or may see less', () => {
  let t: TestApp;
  beforeEach(async () => {
    // Only the heartbeat's timer is held still, so a test can move it on.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    t = await createTestApp();
    await t.app.listen({ port: 0, host: '127.0.0.1' });
  });
  afterEach(async () => {
    await t.close();
    vi.useRealTimers();
  });

  /** Open a stream. `after()` says whether it has been closed since, and which of a few topics published now still reach it. */
  async function open(cookie: string): Promise<{ after(): Promise<{ closed: boolean; heard: string[] }> }> {
    const { port } = t.app.server.address() as { port: number };
    const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { headers: { cookie } });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read(); // the "retry" line: the stream is registered
    return {
      async after() {
        // The last one is heard by everybody: once it arrives the others have been written.
        for (const topic of ['money', 'lists', 'chores', 'events'] as Topic[]) t.app.bus.publish(topic);
        const decoder = new TextDecoder();
        let text = '';
        let closed = false;
        while (!closed && !text.includes('"events"')) {
          const { value, done } = await reader.read();
          closed = done;
          text += decoder.decode(value);
        }
        if (!closed) await reader.cancel();
        return { closed, heard: (['money', 'lists', 'chores', 'events'] as const).filter((x) => text.includes(`"${x}"`)) };
      },
    };
  }
  const gone = { closed: true, heard: [] };
  const send = async (cookie: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const res = await t.app.inject({ method, url, headers: { cookie }, payload });
    expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(200);
    return res;
  };
  /** Sign `memberId` in again, on the household's shared computer or on `device`. */
  const signIn = async (memberId: string, device = t.deviceCookie, pin: string | null = TEST_PIN) =>
    cookieFrom(await send(device, 'POST', '/api/auth/login', { memberId, ...(pin ? { pin } : {}) }), deviceOnly(device));

  it('closes when they sign out, and leaves their other devices alone', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const elsewhere = await open(await signIn(jo.member.id));
    const here = await open(jo.cookie);
    await send(jo.cookie, 'POST', '/api/auth/logout');
    expect(await here.after()).toEqual(gone);
    expect(await elsewhere.after()).toEqual({ closed: false, heard: ['money', 'lists', 'chores', 'events'] });
  });

  it('closes when someone else signs in on the same browser', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const stream = await open(jo.cookie);
    await send(jo.cookie, 'POST', '/api/auth/login', { memberId: sam.member.id });
    expect(await stream.after()).toEqual(gone);
  });

  it('closes when one device is signed out from the list of devices', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const stream = await open(jo.cookie);
    const [{ id }] = (await send(jo.cookie, 'GET', '/api/auth/devices')).json() as { id: string }[];
    await send(t.cookie, 'DELETE', `/api/auth/devices/${id}`);
    expect(await stream.after()).toEqual(gone);
  });

  it('closes everywhere else when they sign out all their other devices', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const elsewhere = await open(await signIn(jo.member.id));
    const here = await open(jo.cookie);
    await send(jo.cookie, 'POST', '/api/auth/devices/sign-out-others');
    expect(await elsewhere.after()).toEqual(gone);
    expect((await here.after()).closed).toBe(false);
  });

  it('closes everywhere else when they change their PIN', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const elsewhere = await open(await signIn(jo.member.id));
    const here = await open(jo.cookie);
    await send(jo.cookie, 'PATCH', `/api/members/${jo.member.id}`, { pin: '719352', currentPin: TEST_PIN });
    expect(await elsewhere.after()).toEqual(gone);
    expect((await here.after()).closed).toBe(false);
  });

  it('closes everywhere else, and signs them out there, when they replace a PIN from before the present rules', async () => {
    const jo = await t.addMember({ name: 'Jo', role: 'admin' });
    const other = await signIn(jo.member.id);
    t.app.db.prepare(`UPDATE members SET pin_status = 'weak' WHERE id = ?`).run(jo.member.id);
    const elsewhere = await open(other);
    const here = await open(jo.cookie);
    await send(jo.cookie, 'POST', '/api/auth/pin-upgrade', { currentPin: TEST_PIN, newPin: '719352' });
    expect(await elsewhere.after()).toEqual(gone);
    expect((await t.app.inject({ method: 'GET', url: '/api/auth/display-links', headers: { cookie: other } })).statusCode).toBe(401);
    expect((await here.after()).closed).toBe(false);
    await send(jo.cookie, 'GET', '/api/auth/display-links');
  });

  it('closes when an admin sets a child’s PIN', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const stream = await open(sam.cookie);
    await send(t.cookie, 'PATCH', `/api/members/${sam.member.id}`, { pin: '7193', parentPin: TEST_PIN });
    expect(await stream.after()).toEqual(gone);
  });

  it('closes when a new PIN is chosen with a reset link', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const stream = await open(jo.cookie);
    const link = (await send(t.cookie, 'POST', `/api/members/${jo.member.id}/reset-pin`, { parentPin: TEST_PIN })).json() as { code: string };
    await send((await t.newDevice()).cookie, 'POST', '/api/auth/join', { code: link.code, pin: '719352' });
    expect(await stream.after()).toEqual(gone);
  });

  it('starts again with the new role when someone’s role changes', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const stream = await open(jo.cookie);
    await send(t.cookie, 'PATCH', `/api/members/${jo.member.id}`, { role: 'child', parentPin: TEST_PIN });
    expect(await stream.after()).toEqual(gone);
    // They are still signed in: the page connects again, now as a child.
    expect(await (await open(jo.cookie)).after()).toEqual({ closed: false, heard: ['lists', 'chores', 'events'] });
    // And the other way round.
    const child = await open(jo.cookie);
    await send(t.cookie, 'PATCH', `/api/members/${jo.member.id}`, { role: 'adult', parentPin: TEST_PIN });
    expect(await child.after()).toEqual(gone);
  });

  it('closes when their device stops being trusted, one at a time or all at once', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const phone = await t.newDevice();
    const one = await open(await signIn(jo.member.id, phone.cookie));
    await send(t.cookie, 'POST', `/api/security/devices/${phone.deviceId}/revoke`, { parentPin: TEST_PIN });
    expect(await one.after()).toEqual(gone);
    const all = await open(await signIn(jo.member.id, (await t.newDevice()).cookie));
    await send(t.cookie, 'POST', '/api/security/devices/revoke-others', { parentPin: TEST_PIN });
    expect(await all.after()).toEqual(gone);
  });

  it('closes when they are removed from the family', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const stream = await open(jo.cookie);
    await send(t.cookie, 'DELETE', `/api/members/${jo.member.id}`, { parentPin: TEST_PIN });
    expect(await stream.after()).toEqual(gone);
  });

  it('starts again with the new areas when a display’s areas change, and carries on when only its look does', async () => {
    const wall = await t.pairDisplay('Hall', { areas: ['chores', 'lists'] });
    const same = await open(wall.cookie);
    await send(t.cookie, 'PATCH', `/api/auth/display-links/${wall.displayLinkId}`, { name: 'Landing', config: { theme: 'dark' } });
    expect(await same.after()).toEqual({ closed: false, heard: ['lists', 'chores', 'events'] });
    const stream = await open(wall.cookie);
    await send(t.cookie, 'PATCH', `/api/auth/display-links/${wall.displayLinkId}`, { config: { areas: ['chores'] } });
    expect(await stream.after()).toEqual(gone);
    expect(await (await open(wall.cookie)).after()).toEqual({ closed: false, heard: ['chores', 'events'] });
  });

  it('starts to tell a display about an area once the household puts its panel on the wall', async () => {
    const wall = await t.pairDisplay('Hall', { place: 'hallway' });
    await send(t.cookie, 'PATCH', '/api/settings', { display: { panels: ['clock'] } });
    const before = await open(wall.cookie);
    expect((await before.after()).heard).toEqual(['lists', 'events']);
    const stream = await open(wall.cookie);
    await send(t.cookie, 'PATCH', '/api/settings', { display: { panels: ['clock', 'chores'] } });
    expect(await stream.after()).toEqual({ closed: false, heard: ['lists', 'chores', 'events'] });
  });

  it('closes when a display’s settings are removed', async () => {
    const wall = await t.pairDisplay('Hall');
    const stream = await open(wall.cookie);
    await send(t.cookie, 'DELETE', `/api/auth/display-links/${wall.displayLinkId}`, { parentPin: TEST_PIN });
    expect(await stream.after()).toEqual(gone);
  });

  it('closes when a session that has run out is noticed', async () => {
    const jo = await t.addMember({ name: 'Jo' });
    const stream = await open(jo.cookie);
    t.app.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE member_id = ?').run(new Date(Date.now() - 400 * 86_400_000).toISOString(), jo.member.id);
    expect((await t.app.inject({ method: 'GET', url: '/api/members', headers: { cookie: jo.cookie } })).statusCode).toBe(401);
    expect(await stream.after()).toEqual(gone);
  });

  it('closes within half a minute when everyone is signed out from the server’s own command line', async () => {
    const stream = await open(t.cookie);
    const wall = await open((await t.pairDisplay('Hall')).cookie);
    resetDevices(t.app.db, { keepDisplays: true });
    vi.advanceTimersByTime(25_000);
    expect(await stream.after()).toEqual(gone);
    expect((await wall.after()).closed).toBe(false);
  });
});
