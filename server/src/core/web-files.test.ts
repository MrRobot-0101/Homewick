import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { webFileCacheControl } from './web-files.js';

/** The web app's files as a build leaves them: some with .br and .gz copies, some without. */
const SCRIPT = `/* the app */ ${'console.log("Homewick");'.repeat(400)}`;
const FILES: Record<string, string> = {
  'index.html': '<!doctype html><title>Homewick</title><script>document.title</script><script type="module" src="/assets/index-AbCd_-12.js"></script>',
  'assets/index-AbCd_-12.js': SCRIPT,
  'assets/index-Zz34Yy56.css': `body { color: green } ${'.a { margin: 0 } '.repeat(200)}`,
  'sw.js': `/* worker */ ${'self.x = 1;'.repeat(300)}`,
  'manifest.webmanifest': JSON.stringify({ name: 'Homewick', description: 'x'.repeat(2000) }),
};
const NO_COPIES: Record<string, string> = {
  'assets/old-Qw12Er34.js': 'console.log("built without copies")',
  'assets/unhashed.js': 'console.log("same name in every release")',
  'icons/icon-192.png': 'not really a picture',
};
const JS = '/assets/index-AbCd_-12.js';
const YEAR = 'public, max-age=31536000, immutable';

let t: TestApp;
let root: string;
const get = (url: string, headers: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET') => t.app.inject({ method, url, headers });

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'homewick-web-'));
  for (const [name, text] of Object.entries({ ...FILES, ...NO_COPIES })) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
    if (name in NO_COPIES || name === 'index.html') continue;
    fs.writeFileSync(`${file}.br`, zlib.brotliCompressSync(text));
    fs.writeFileSync(`${file}.gz`, zlib.gzipSync(text));
  }
  t = await createTestApp({ config: { webDist: root } });
});
afterAll(async () => {
  await t.close();
  fs.rmSync(root, { recursive: true, force: true });
});

describe('the web app is sent compressed', () => {
  it.each([
    ['gzip, deflate, br, zstd', 'br', zlib.brotliDecompressSync],
    ['gzip, deflate', 'gzip', zlib.gunzipSync],
    ['br;q=0, gzip', 'gzip', zlib.gunzipSync],
  ] as const)('"%s" gets %s', async (accept, encoding, open) => {
    for (const [name, type] of [
      ['assets/index-AbCd_-12.js', 'application/javascript; charset=utf-8'],
      ['assets/index-Zz34Yy56.css', 'text/css; charset=utf-8'],
      ['sw.js', 'application/javascript; charset=utf-8'],
      ['manifest.webmanifest', 'application/manifest+json'],
    ] as const) {
      const res = await get(`/${name}`, { 'accept-encoding': accept });
      expect(res.statusCode, name).toBe(200);
      expect(res.headers['content-encoding'], name).toBe(encoding);
      expect(res.headers['content-type'], name).toBe(type);
      expect(res.headers.vary, name).toMatch(/accept-encoding/i);
      expect(Number(res.headers['content-length']), name).toBe(res.rawPayload.length);
      expect(res.rawPayload.length, name).toBeLessThan(FILES[name]!.length);
      expect(open(res.rawPayload).toString('utf8'), name).toBe(FILES[name]);
      expect(res.headers['x-content-type-options'], name).toBe('nosniff');
    }
  });

  it('a browser that accepts neither gets the plain file, marked as one of several forms', async () => {
    for (const headers of [{}, { 'accept-encoding': 'identity' }, { 'accept-encoding': 'deflate' }] as Record<string, string>[]) {
      const res = await get(JS, headers);
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(res.headers.vary).toMatch(/accept-encoding/i);
      expect(res.headers['content-type']).toBe('application/javascript; charset=utf-8');
      expect(res.body).toBe(SCRIPT);
    }
  });

  it('a file with no compressed copy is sent as it is', async () => {
    for (const [name, text] of Object.entries(NO_COPIES)) {
      const res = await get(`/${name}`, { 'accept-encoding': 'gzip, br' });
      expect(res.statusCode, name).toBe(200);
      expect(res.headers['content-encoding'], name).toBeUndefined();
      expect(res.body, name).toBe(text);
    }
  });

  it('the copies have no address of their own', async () => {
    for (const url of [`${JS}.br`, `${JS}.gz`, '/sw.js.gz']) expect((await get(url)).statusCode, url).toBe(404);
  });
});

describe('how long browsers keep the web app', () => {
  it('files with a hash in their name are kept for a year, compressed or not', async () => {
    for (const url of [JS, '/assets/index-Zz34Yy56.css', '/assets/old-Qw12Er34.js'])
      for (const accept of ['br', 'gzip', 'identity']) expect((await get(url, { 'accept-encoding': accept })).headers['cache-control'], `${url} ${accept}`).toBe(YEAR);
  });

  it('the page, the service worker, the manifest and anything else with a fixed name are checked every time', async () => {
    for (const url of ['/', '/index.html', '/calendar', '/lists/abc', '/sw.js', '/manifest.webmanifest', '/icons/icon-192.png', '/assets/unhashed.js'])
      for (const accept of ['br', 'gzip', 'identity']) {
        const res = await get(url, { 'accept-encoding': accept });
        expect(res.statusCode, url).toBe(200);
        expect(res.headers['cache-control'], `${url} ${accept}`).toBe('no-cache');
      }
  });

  it('only a real hash in the built files folder counts', () => {
    expect(webFileCacheControl('assets/index-BG3PN9bF.js')).toBe(YEAR);
    for (const name of ['assets/index.js', 'icons/icon-12345678.png', 'index-BG3PN9bF.js', 'sw.js']) expect(webFileCacheControl(name), name).toBe('no-cache');
  });

  it('a missing file is not kept: an open page from before an update can ask again', async () => {
    const res = await get('/assets/index-Gone1234.js', { 'accept-encoding': 'br' });
    expect(res.statusCode).toBe(404);
    expect(res.headers['cache-control']).toBeUndefined();
  });
});

describe('checks and part requests', () => {
  it('each form has its own ETag, and only its own ETag says "not changed"', async () => {
    const tags = await Promise.all(['br', 'gzip', 'identity'].map(async (accept) => `${(await get(JS, { 'accept-encoding': accept })).headers.etag}`));
    expect(new Set(tags).size).toBe(3);
    const same = await get(JS, { 'accept-encoding': 'br', 'if-none-match': tags[0]! });
    expect(same.statusCode).toBe(304);
    expect(same.rawPayload.length).toBe(0);
    expect(same.headers['cache-control']).toBe(YEAR);
    expect(same.headers['content-encoding']).toBeUndefined();
    expect(same.headers.vary).toMatch(/accept-encoding/i);
    expect((await get(JS, { 'accept-encoding': 'gzip', 'if-none-match': tags[0]! })).statusCode).toBe(200);
  });

  it('the service worker is checked with its ETag', async () => {
    const first = await get('/sw.js', { 'accept-encoding': 'gzip' });
    expect((await get('/sw.js', { 'accept-encoding': 'gzip', 'if-none-match': `${first.headers.etag}` })).statusCode).toBe(304);
  });

  it('HEAD describes what GET sends', async () => {
    const [head, full] = [await get(JS, { 'accept-encoding': 'br' }, 'HEAD'), await get(JS, { 'accept-encoding': 'br' })];
    for (const h of ['content-length', 'content-encoding', 'content-type', 'etag', 'vary', 'cache-control']) expect(head.headers[h], h).toBe(full.headers[h]);
    expect(head.rawPayload.length).toBe(0);
  });

  it('a part request gets that part of the form it was offered', async () => {
    const plain = await get(JS, { range: 'bytes=10-19' });
    expect(plain.statusCode).toBe(206);
    expect(plain.headers['content-range']).toBe(`bytes 10-19/${SCRIPT.length}`);
    expect(plain.body).toBe(SCRIPT.slice(10, 20));

    const whole = await get(JS, { 'accept-encoding': 'gzip' });
    const part = await get(JS, { 'accept-encoding': 'gzip', range: 'bytes=10-19' });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-encoding']).toBe('gzip');
    expect(part.headers['content-range']).toBe(`bytes 10-19/${whole.rawPayload.length}`);
    expect(part.rawPayload.equals(whole.rawPayload.subarray(10, 20))).toBe(true);
    // Carrying on a download that began in another form starts again instead of joining two halves.
    const other = await get(JS, { 'accept-encoding': 'gzip', range: 'bytes=10-19', 'if-range': `${plain.headers.etag}` });
    expect(other.statusCode).toBe(200);
    expect(other.rawPayload.equals(whole.rawPayload)).toBe(true);
  });
});

describe('private answers are never compressed', () => {
  const accept = { 'accept-encoding': 'gzip, deflate, br' };

  it('API answers', async () => {
    for (const url of ['/api/health', '/api/settings', '/api/members']) {
      const res = await get(url, { ...accept, cookie: t.cookie });
      expect(res.statusCode, url).toBe(200);
      expect(res.headers['content-encoding'], url).toBeUndefined();
      expect(() => res.json(), url).not.toThrow();
    }
  });

  it('the live stream, which also starts straight away', async () => {
    await t.app.listen({ port: 0, host: '127.0.0.1' });
    const { port } = t.app.server.address() as AddressInfo;
    const req = http.get({ port, host: '127.0.0.1', path: '/api/stream', headers: { ...accept, cookie: t.cookie } });
    try {
      const { res, first } = await new Promise<{ res: http.IncomingMessage; first: string }>((resolve, reject) => {
        req.on('error', reject);
        req.on('response', (res) => res.once('data', (d: Buffer) => resolve({ res, first: d.toString('utf8') })));
      });
      expect(res.headers['content-type']).toBe('text/event-stream');
      expect(res.headers['content-encoding']).toBeUndefined();
      expect(first).toContain('retry: 3000');
    } finally {
      req.destroy();
    }
  });
});
