import http from 'node:http';
import { test, expect } from '../support/fixtures.ts';

/** An answer as it was sent: fetch would unpack it and hide how it travelled. */
const get = (url: string) =>
  new Promise<{ headers: http.IncomingHttpHeaders; bytes: number }>((resolve, reject) => {
    http
      .get(url, { headers: { 'accept-encoding': 'gzip, deflate, br' } }, (res) => {
        let bytes = 0;
        res.on('data', (d: Buffer) => (bytes += d.length)).on('end', () => resolve({ headers: res.headers, bytes }));
      })
      .on('error', reject);
  });

test('the built app is sent compressed, and only its hashed files are kept by the browser', async ({ server, newDevice }) => {
  const { page } = await newDevice();
  const assets: string[] = [];
  page.on('requestfinished', (r) => {
    if (r.url().startsWith(`${server.url}/assets/`)) assets.push(r.url());
  });
  await page.goto('/');
  await expect(page.getByRole('button').first()).toBeVisible();

  // Every script, style and font the page asked for has a hash in its name.
  expect(assets.length).toBeGreaterThan(1);
  for (const url of assets) expect((await get(url)).headers['cache-control'], url).toBe('public, max-age=31536000, immutable');

  const main = assets.find((url) => /\/index-[^/]+\.js$/.test(url))!;
  const sent = await get(main);
  expect(sent.headers['content-encoding']).toBe('br');
  expect(sent.bytes).toBeLessThan((await (await fetch(main)).text()).length / 2);

  for (const file of ['/', '/sw.js', '/manifest.webmanifest']) expect((await get(server.url + file)).headers['cache-control'], file).toBe('no-cache');
});
