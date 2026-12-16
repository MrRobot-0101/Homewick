import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Topic } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { mayHear } from './bus.js';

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
