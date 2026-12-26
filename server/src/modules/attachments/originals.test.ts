/** Preparing originals: a couple at a time, turns shared between people, and a plain answer when the line is full. */
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import type { Album, Attachment, Photo } from '@homewick/shared';
import { createTestApp } from '../../test/helpers.js';
import { createFairQueue, ORIGINALS_AT_ONCE, ORIGINALS_WAITING_EACH } from './originals.js';

// The cleaning itself, held back until the test lets it go, and counted.
const held = vi.hoisted(() => ({ on: false, running: 0, most: 0, waiting: [] as (() => void)[] }));
vi.mock('./location.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('./location.js')>();
  return {
    ...real,
    withoutLocation: async (input: Buffer) => {
      if (!held.on) return real.withoutLocation(input);
      held.most = Math.max(held.most, ++held.running);
      await new Promise<void>((resolve) => held.waiting.push(resolve));
      held.running -= 1;
      return real.withoutLocation(input);
    },
  };
});

const gate = () => {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => (open = resolve));
  return { wait, open };
};

describe('the line for preparing originals', () => {
  it('runs a few at a time and gives each person a turn', async () => {
    const run = createFairQueue({ atOnce: 1, waitingEach: 10, waitingAll: 20 });
    const first = gate();
    const order: string[] = [];
    const ask = (who: string, name: string) => run(who, async () => void order.push(name));
    const busy = run('a', () => first.wait);
    const rest = [ask('a', 'a1'), ask('a', 'a2'), ask('a', 'a3'), ask('b', 'b1'), ask('c', 'c1')];
    first.open();
    await Promise.all([busy, ...rest]);
    expect(order).toEqual(['a1', 'b1', 'c1', 'a2', 'a3']);
  });

  it('says it is busy once one person, or everyone together, has too many waiting', async () => {
    const run = createFairQueue({ atOnce: 1, waitingEach: 2, waitingAll: 3 });
    const first = gate();
    const nothing = async () => 'ok';
    const busy = run('a', () => first.wait);
    const waiting = [run('a', nothing), run('a', nothing)];
    await expect(run('a', nothing)).rejects.toMatchObject({ statusCode: 503, code: 'busy', details: { retryAfterSeconds: 10 } });
    waiting.push(run('b', nothing)); // someone else still gets in
    await expect(run('c', nothing)).rejects.toMatchObject({ statusCode: 503 });
    first.open();
    await Promise.all([busy, ...waiting]);
    expect(await run('a', nothing)).toBe('ok');
  });

  it('does no work for someone who has stopped waiting, and carries on after a failure', async () => {
    const run = createFairQueue({ atOnce: 1, waitingEach: 5, waitingAll: 5 });
    const work = vi.fn(async () => 'done');
    await expect(run('a', work, () => true)).rejects.toMatchObject({ statusCode: 503 });
    expect(work).not.toHaveBeenCalled();
    await expect(run('a', async () => Promise.reject(new Error('broken')))).rejects.toThrow('broken');
    expect(await run('a', work)).toBe('done');
  });
});

describe('originals sent by the server', () => {
  it('are prepared two at a time across photos and attachments, while thumbnails are sent straight away', async () => {
    const t = await createTestApp();
    try {
      t.app.services.attachments!.guard!('demo.', () => true);
      const picture = await sharp({ create: { width: 40, height: 30, channels: 3, background: '#336699' } }).jpeg().toBuffer();
      const send = (url: string, parts: Buffer[]) =>
        t.app.inject({ method: 'POST', url, payload: Buffer.concat([...parts, Buffer.from('--x--\r\n')]), headers: { cookie: t.cookie, 'content-type': 'multipart/form-data; boundary=x' } });
      const filePart = (field: string) => Buffer.concat([Buffer.from(`--x\r\nContent-Disposition: form-data; name="${field}"; filename="p.jpg"\r\nContent-Type: image/jpeg\r\n\r\n`), picture, Buffer.from('\r\n')]);
      const textPart = (field: string, value: string) => Buffer.from(`--x\r\nContent-Disposition: form-data; name="${field}"\r\n\r\n${value}\r\n`);
      const album = (await t.api<Album>('POST', '/api/albums', { title: 'A' })).body;
      const [photo] = (await send(`/api/albums/${album.id}/photos`, [filePart('photos')])).json() as Photo[];
      const [attached] = (await send('/api/attachments', [textPart('ownerType', 'demo.record'), textPart('ownerId', 'r1'), filePart('file')])).json() as Attachment[];
      const get = (url: string) => t.app.inject({ method: 'GET', url, headers: { cookie: t.cookie } });

      held.on = true;
      const originals = [photo!.originalUrl, attached!.url, photo!.originalUrl, attached!.url].map((url) => get(url).then((r) => r.statusCode));
      await vi.waitFor(() => expect(held.waiting).toHaveLength(ORIGINALS_AT_ONCE));
      // Browsing an album does not wait in that line.
      expect((await get(photo!.thumbUrl)).statusCode).toBe(200);
      expect((await get(photo!.displayUrl)).statusCode).toBe(200);
      expect((await get(attached!.thumbUrl!)).statusCode).toBe(200);

      // Fill this person's line: the next one is told plainly.
      const more = Array.from({ length: ORIGINALS_WAITING_EACH - 2 }, () => get(photo!.originalUrl).then((r) => r.statusCode));
      let full: Awaited<ReturnType<typeof get>> | undefined;
      await vi.waitFor(async () => {
        const extra = get(attached!.url);
        const answered = await Promise.race([extra, new Promise<null>((resolve) => setTimeout(() => resolve(null), 100))]);
        if (answered) full = answered;
        else originals.push(extra.then((r) => r.statusCode));
        expect(full).toBeDefined();
      }, { timeout: 15_000 });
      expect(full!.statusCode).toBe(503);
      expect(full!.json()).toMatchObject({ error: 'busy', message: 'Homewick is busy getting other pictures ready. Try again in a moment.' });
      expect(full!.headers['retry-after']).toBe('10');

      held.on = false;
      for (const release of held.waiting.splice(0)) release();
      expect(new Set(await Promise.all([...originals, ...more]))).toEqual(new Set([200]));
      expect(held.most).toBe(ORIGINALS_AT_ONCE);
    } finally {
      held.on = false;
      for (const release of held.waiting.splice(0)) release();
      await t.close();
    }
  }, 60_000);
});
