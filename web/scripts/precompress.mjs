/**
 * Writes a Brotli (.br) and a gzip (.gz) copy next to each built file that is worth compressing, so the server can
 * send the small copy without spending any processor time on it (server/src/core/web-files.ts). Part of
 * `npm run build`, after Vite has written everything, the service worker included.
 *
 * Browsers only ask for Brotli over https (and on localhost); on a plain http home address they get the gzip copy.
 *
 *   node scripts/precompress.mjs [folder]     default: web/dist
 */
import { readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';

const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);

/** Text. Pictures and woff2 fonts are compressed already. */
const TEXT = /\.(?:js|css|svg|json|webmanifest|txt)$/i;
/** Smaller files fit in a packet or two either way. */
const MIN_BYTES = 1024;

/**
 * index.html is left out on purpose. It is about 3 KB, and the server works out the page's security policy from it,
 * so there is only ever one copy of it to go by.
 */
export async function precompress(dir) {
  const files = (await readdir(dir, { recursive: true })).filter((file) => TEXT.test(file));
  const total = { files: 0, plain: 0, br: 0, gzip: 0 };
  await Promise.all(
    files.map(async (name) => {
      const file = path.join(dir, name);
      const data = await readFile(file);
      const big = data.length >= MIN_BYTES;
      const br = big ? await brotli(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }) : null;
      const gz = big ? await gzip(data, { level: 9 }) : null;
      // A copy that is no smaller is not kept, nor one left by an earlier run.
      for (const [copy, ending] of [[br, '.br'], [gz, '.gz']]) {
        if (copy && copy.length < data.length) await writeFile(file + ending, copy);
        else await rm(file + ending, { force: true });
      }
      if (!big) return;
      total.files += 1;
      total.plain += data.length;
      total.br += Math.min(br.length, data.length);
      total.gzip += Math.min(gz.length, data.length);
    }),
  );
  return total;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : fileURLToPath(new URL('../dist', import.meta.url));
  const { files, plain, br, gzip: gz } = await precompress(dir);
  const kb = (bytes) => `${Math.round(bytes / 1024)} KB`;
  console.log(`Compressed ${files} files: ${kb(plain)} becomes ${kb(br)} (Brotli) or ${kb(gz)} (gzip)`);
}
