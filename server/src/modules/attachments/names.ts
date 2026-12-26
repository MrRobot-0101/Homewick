/**
 * File names as people see them. A name is only ever a label: it is stored in the
 * database and sent back in `Content-Disposition`, and never becomes part of a path
 * on disk (see storage.ts), so there is nothing here for "../" to escape from. It is
 * still cleaned up so that it is safe to show, to put in a header and to save on
 * any family computer.
 */

export const MAX_NAME_LENGTH = 120;
/** A longer name than this, as sent, is only looked at from its two ends: the middle would be cut anyway. */
const MAX_SENT_LENGTH = 1000;

/** Control characters, zero-width characters and the bidi overrides used to disguise extensions ("exe.gpj"). */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/g;
/** Characters that Windows (and so a download folder) will not take in a file name. */
const AWKWARD = /[<>:"|?*]/g;

/** The extension of a name, lower-cased and without the dot; '' when there is none. */
export function extensionOf(name: string): string {
  const m = /\.([A-Za-z0-9]{1,10})$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

/** Without the dots and spaces at its end, read from the end in one pass. */
function withoutTrailingDots(s: string): string {
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) end--;
  return s.slice(0, end);
}

function capLength(name: string): string {
  const chars = Array.from(name);
  if (chars.length <= MAX_NAME_LENGTH) return name;
  const ext = extensionOf(name);
  const tail = ext ? name.slice(name.length - ext.length - 1) : '';
  const room = MAX_NAME_LENGTH - Array.from(tail).length;
  return `${chars.slice(0, room).join('').replace(/[. ]+$/, '')}${tail}`;
}

/**
 * Turn whatever a browser (or anything else) sent as a file name into something
 * presentable: the last path segment only, no control or invisible characters, no
 * leading dots, no trailing dots or spaces, at most 120 characters. Returns '' when
 * nothing usable is left.
 */
export function sanitiseName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let s = raw.split(/[\\/]/).pop() ?? '';
  if (s.length > MAX_SENT_LENGTH) {
    // By characters, so that none is cut in half. The end is where the extension is.
    const chars = Array.from(s);
    s = chars.slice(0, MAX_SENT_LENGTH / 2).join('') + chars.slice(-MAX_SENT_LENGTH / 2).join('');
  }
  s = s.normalize('NFC');
  s = s.replace(/\t/g, ' ').replace(INVISIBLE, '').replace(AWKWARD, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^[. ]+/, '');
  return capLength(withoutTrailingDots(s));
}

/**
 * Make sure a name ends in an extension that matches what the file really is, so a
 * download opens in the right program and a picture can never be passed off as
 * "invoice.html". `exts[0]` is the one added when none of them is there already.
 */
export function withExtension(name: string, exts: readonly string[]): string {
  const base = name || 'File';
  if (exts.includes(extensionOf(base))) return base;
  const suffix = `.${exts[0]}`;
  const chars = Array.from(base);
  const room = MAX_NAME_LENGTH - suffix.length;
  const head = chars.length > room ? chars.slice(0, room).join('').replace(/[. ]+$/, '') : base;
  return `${head || 'File'}${suffix}`;
}

/** A name made safe to quote back in an error message. */
export function nameForMessage(raw: unknown): string {
  const name = sanitiseName(raw);
  if (!name) return 'That file';
  const chars = Array.from(name);
  return `"${chars.length > 60 ? `${chars.slice(0, 57).join('')}…` : name}"`;
}

/**
 * `Content-Disposition` for a download or an in-browser view: a plain-ASCII
 * `filename` for old clients plus the real name as RFC 5987 `filename*`.
 */
export function contentDisposition(disposition: 'inline' | 'attachment', name: string): string {
  const clean = sanitiseName(name) || 'file';
  const ascii = clean.replace(/[^\x20-\x7e]/g, '_').replace(/["\\%]/g, '_');
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
