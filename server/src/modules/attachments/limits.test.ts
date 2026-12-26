/** Which records files may hang off, how much of a request is taken in before that is known, and the limit set by whoever runs the server. */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Attachment, StorageUsage } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { storageQuota } from './quota.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  t.app.services.attachments!.guard!('demo.', () => true);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await t.close();
});

interface Part {
  field: string;
  value?: string;
  file?: { name: string; data: Buffer };
}
function body(parts: Part[]) {
  const boundary = '----attachments-limits';
  const chunks: Buffer[] = [];
  for (const p of parts) {
    if (p.file) chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.field}"; filename="${p.file.name}"\r\nContent-Type: text/plain\r\n\r\n`), p.file.data, Buffer.from('\r\n'));
    else chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${p.field}"\r\n\r\n${p.value}\r\n`));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(chunks), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}
const send = async (parts: Part[], cookie = t.cookie) => {
  const { payload, headers } = body(parts);
  const res = await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { ...headers, cookie } });
  return { status: res.statusCode, body: res.json() as any };
};
const text = (kb: number) => Buffer.alloc(kb * 1024, 'a');
const owner = (type = 'demo.record', id = 'r1'): Part[] => [{ field: 'ownerType', value: type }, { field: 'ownerId', value: id }];
const tmpFiles = () => {
  const dir = path.join(t.app.config.dataDir, 'attachments', '.tmp');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
};

describe('records files may hang off', () => {
  it('refuses a kind of record no area has registered, however it is asked', async () => {
    const made = await send([...owner('misc.note', 'x1'), { field: 'file', file: { name: 'a.txt', data: text(1) } }]);
    expect(made.status).toBe(404);
    expect((await t.api('GET', '/api/attachments?ownerType=misc.note&ownerId=x1')).status).toBe(404);
    expect((await t.api('GET', '/api/attachments/counts?ownerType=misc.note')).status).toBe(404);
    expect(tmpFiles()).toEqual([]);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get()).toEqual({ n: 0 });
    // A registered one works.
    expect((await send([...owner(), { field: 'file', file: { name: 'a.txt', data: text(1) } }])).status).toBe(200);
  });

  it('takes a kind of record by its whole name, unless the area covers everything under it', async () => {
    t.app.services.attachments!.guard!('other.photo', () => true);
    const file: Part = { field: 'file', file: { name: 'a.txt', data: text(1) } };
    expect((await send([...owner('other.photo-x'), file])).status).toBe(404);
    expect((await send([...owner('other.photos'), file])).status).toBe(404);
    expect((await t.api('GET', '/api/attachments?ownerType=other.photo-x&ownerId=r1')).status).toBe(404);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get()).toEqual({ n: 0 });
    expect((await send([...owner('other.photo'), file])).status).toBe(200);
    // "demo." ends in a dot, so it covers the whole area.
    expect((await send([...owner('demo.anything'), file])).status).toBe(200);
  });

  it('has the browser ask again before it shows a picture’s preview', async () => {
    const png = await (await import('sharp')).default({ create: { width: 20, height: 20, channels: 3, background: '#fff' } }).png().toBuffer();
    const { payload, headers } = body([...owner(), { field: 'file', file: { name: 'p.png', data: png } }]);
    const made = await t.app.inject({ method: 'POST', url: '/api/attachments', payload, headers: { ...headers, cookie: t.cookie } });
    const [row] = made.json() as Attachment[];
    expect(row.thumbUrl).toBeTruthy();
    const thumb = await t.app.inject({ method: 'GET', url: row.thumbUrl!, headers: { cookie: t.cookie } });
    expect(thumb.headers['cache-control']).toBe('private, no-cache');
    const again = await t.app.inject({ method: 'GET', url: row.thumbUrl!, headers: { cookie: t.cookie, 'if-none-match': String(thumb.headers.etag) } });
    expect(again.statusCode).toBe(304);
  });
});

describe('an upload that names its record after the files', () => {
  it('is turned away once it has sent more than a couple of megabytes without saying where they go', async () => {
    const res = await send([{ field: 'file', file: { name: 'big.txt', data: text(3 * 1024) } }, ...owner()]);
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/ownerType and ownerId before the files/);
    expect(tmpFiles()).toEqual([]);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get()).toEqual({ n: 0 });
  });

  it('is turned away as soon as the record is known to be off limits, with the same cap for a child', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const res = await send([...owner('house.item', 'x'), { field: 'file', file: { name: 'a.txt', data: text(1) } }], sam.cookie);
    expect(res.status).toBe(403);
    const late = await send([{ field: 'file', file: { name: 'big.txt', data: text(3 * 1024) } }, ...owner('house.item', 'x')], sam.cookie);
    expect(late.status).toBe(400);
    expect(tmpFiles()).toEqual([]);
  });
});

describe('a storage limit set by whoever runs the server', () => {
  const MB = 1024 * 1024;
  const put = (quotaBytes: number | null, cookie = t.cookie) => t.app.inject({ method: 'PUT', url: '/api/storage/quota', headers: { cookie }, payload: { quotaBytes } });

  it('cannot be removed or raised by the household’s admin, only lowered', async () => {
    vi.stubEnv('HOMEWICK_STORAGE_QUOTA_BYTES', String(500 * MB));
    const usage = (await t.api<StorageUsage>('GET', '/api/storage')).body;
    expect(usage).toMatchObject({ quotaBytes: 500 * MB, operatorQuotaBytes: 500 * MB });

    const remove = await put(null);
    expect(remove.statusCode).toBe(400);
    expect(remove.json().message).toMatch(/storage limit of 500 MB/);
    expect((await put(600 * MB)).statusCode).toBe(400);
    expect((await put(500 * MB)).statusCode).toBe(200);
    const lower = await put(200 * MB);
    expect(lower.statusCode).toBe(200);
    expect(lower.json()).toMatchObject({ quotaBytes: 200 * MB, operatorQuotaBytes: 500 * MB });
    // Taking the operator's limit away later leaves the household's own.
    vi.stubEnv('HOMEWICK_STORAGE_QUOTA_BYTES', '');
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body).toMatchObject({ quotaBytes: 200 * MB, operatorQuotaBytes: null });
    expect((await put(null)).statusCode).toBe(200);
  });

  it('is not changed by anything but a whole number of at least a megabyte', async () => {
    for (const bad of ['abc', '1.5', '-5', '100', '0']) {
      vi.stubEnv('HOMEWICK_STORAGE_QUOTA_BYTES', bad);
      expect((await t.api<StorageUsage>('GET', '/api/storage')).body.operatorQuotaBytes, bad).toBeNull();
    }
  });

  it('counts files waiting in Recently deleted, so uploading and deleting does not get past it', async () => {
    vi.stubEnv('HOMEWICK_STORAGE_QUOTA_BYTES', String(1 * MB));
    const first = await send([...owner(), { field: 'file', file: { name: 'a.txt', data: text(600) } }]);
    expect(first.status).toBe(200);
    expect((await send([...owner(), { field: 'file', file: { name: 'b.txt', data: text(600) } }])).status).toBe(409);
    expect((await t.api('DELETE', `/api/attachments/${first.body[0].id}`)).status).toBe(200);
    // The deleted file is still held, so there is still no room.
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body).toMatchObject({ deletedBytes: 600 * 1024, usedBytes: 600 * 1024, full: false });
    const again = await send([...owner(), { field: 'file', file: { name: 'b.txt', data: text(600) } }]);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('storage_full');
  });

  it('leaves the household’s own limit as it was when the operator sets none', async () => {
    const first = await send([...owner(), { field: 'file', file: { name: 'a.txt', data: text(600) } }]);
    expect(first.status).toBe(200);
    expect((await put(100 * MB)).statusCode).toBe(200);
    expect((await t.api('DELETE', `/api/attachments/${first.body[0].id}`)).status).toBe(200);
    expect((await t.api<StorageUsage>('GET', '/api/storage')).body).toMatchObject({ usedBytes: 0, deletedBytes: 600 * 1024, operatorQuotaBytes: null });
  });
});

describe('the pieces of text sent beside the files', () => {
  const file: Part = { field: 'file', file: { name: 'a.txt', data: text(1) } };
  const nothingKept = () => {
    expect(tmpFiles()).toEqual([]);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM attachments').get()).toEqual({ n: 0 });
  };

  it('are limited in number', async () => {
    const res = await send([...owner(), ...Array.from({ length: 30 }, (_, i): Part => ({ field: `extra${i}`, value: 'x' })), file]);
    expect(res.status).toBe(413);
    expect(res.body.message).toBe('There is too much in that upload. Try sending just the files.');
    nothingKept();
  });

  it('are limited in length, and a long one is turned away rather than cut', async () => {
    for (const part of [{ field: 'label', value: 'x'.repeat(5000) }, { field: 'other', value: 'x'.repeat(5000) }]) {
      const res = await send([...owner(), part, file]);
      expect(res.status, part.field).toBe(413);
      nothingKept();
    }
    expect((await send([...owner(), { field: 'label', value: '🧾'.repeat(40) }, file])).status).toBe(200);
  });
});

describe('files still arriving', () => {
  const MB = 1024 * 1024;

  it('stop being taken in once they hold far more than there is room for', async () => {
    vi.stubEnv('HOMEWICK_STORAGE_QUOTA_BYTES', String(1 * MB));
    // Zeros are not a kind of file we keep: the bytes are counted as they arrive, before the kind is known.
    const big: Part[] = ['a.bin', 'b.bin', 'c.bin'].map((name) => ({ field: 'file', file: { name, data: Buffer.alloc(30 * MB) } }));
    const res = await send([...owner(), ...big]);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('storage_full');
    expect(tmpFiles()).toEqual([]);
    // Nothing is left counted once the request is over.
    expect((await send([...owner(), { field: 'file', file: { name: 'a.txt', data: text(1) } }])).status).toBe(200);
  });

  it('are counted together when several uploads run at once', () => {
    vi.stubEnv('HOMEWICK_STORAGE_QUOTA_BYTES', String(1 * MB));
    const quota = storageQuota(t.app);
    const first = quota.arriving();
    const second = storageQuota(t.app).arriving();
    first.take(60 * MB);
    expect(() => second.take(30 * MB)).toThrow(/room|full/);
    second.end();
    first.drop(60 * MB);
    const third = quota.arriving();
    expect(() => third.take(30 * MB)).not.toThrow();
    third.end();
    first.end();
  });
});
