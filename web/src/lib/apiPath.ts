/**
 * Parts of an API path that are not fixed words: an id or a key from the address bar, a stored link, this
 * device's storage or an answer from the server. Each stays one part of the path, whatever it holds.
 */

/** Stands for no record: the server answers "not found". */
const NOTHING = '_';

/** Any text that names a record (a name used as a key, say), encoded. "." and ".." are not names of records. */
export function pathKey(value: string | number | null | undefined): string {
  const text = String(value ?? '');
  return text === '' || text === '.' || text === '..' ? NOTHING : encodeURIComponent(text);
}

/** Homewick's ids: letters, numbers and `- _ . : ~`. Anything else is not an id, so it names no record. */
const ID = /^[A-Za-z0-9_.:~-]{1,200}$/;

export function pathId(value: string | number | null | undefined): string {
  const text = String(value ?? '');
  return ID.test(text) ? pathKey(text) : NOTHING;
}
