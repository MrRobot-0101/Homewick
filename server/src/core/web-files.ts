import path from 'node:path';
import type { FastifyStaticOptions } from '@fastify/static';

/** Vite puts a hash of the contents in the name of every file it writes to assets/: a changed file has a new name. */
const HASHED = /^assets\/.+-[\w-]{8}\.\w+$/;

/** How long a browser may use one of the web app's files without asking again. `file` is its path inside the built app. */
export function webFileCacheControl(file: string): string {
  // Everything else (the page, sw.js, the manifest, icons) keeps its name between releases, so it is checked every time.
  return HASHED.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache';
}

/**
 * Serving the built web app. The build leaves a .br and a .gz copy next to each file worth compressing
 * (web/scripts/precompress.mjs), and the one the browser accepts is sent, so nothing is compressed while someone
 * waits. A file with no copy, or a build made without them, is sent as it is.
 *
 * Only these files are ever compressed here. API answers, live streams and household files are not: they hold
 * private data, and compressing that together with text someone else chose can give it away by its size (BREACH).
 */
export function webFileOptions(root: string): FastifyStaticOptions {
  return {
    root,
    wildcard: false,
    preCompressed: true,
    // The copies are other forms of a file, not addresses of their own.
    globIgnore: ['**/*.br', '**/*.gz'],
    setHeaders(reply, sent) {
      const file = path.relative(root, sent).split(path.sep).join('/').replace(/\.(?:br|gz)$/, '');
      reply.header('cache-control', webFileCacheControl(file));
    },
  };
}
