import { createHash } from 'node:crypto';

/** Short stable hex digest used for ids and cache keys. */
/** The longest web address kept from a feed. */
export const MAX_URL_LENGTH = 2000;

export function hash(input: string, length = 16): string {
  return createHash('sha1').update(input).digest('hex').slice(0, length);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  pound: '£',
  euro: '€',
  dollar: '$',
  yen: '¥',
  cent: '¢',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  sbquo: '‚',
  ldquo: '“',
  rdquo: '”',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  times: '×',
  frac12: '½',
  frac14: '¼',
  frac34: '¾',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  aacute: 'á',
  ccedil: 'ç',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
  ntilde: 'ñ',
  iacute: 'í',
  oacute: 'ó',
  uacute: 'ú',
  ecirc: 'ê',
  ocirc: 'ô',
  szlig: 'ß',
  shy: '',
  zwnj: '',
  zwj: '',
};

function fromCodePoint(code: number, fallback: string): string {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return fallback;
  try {
    return String.fromCodePoint(code);
  } catch {
    return fallback;
  }
}

/** Decode the XML/HTML character references that turn up in feeds. Unknown names are left alone. */
export function decodeEntities(input: string): string {
  if (!input.includes('&')) return input;
  return input.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,10});/gi, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return fromCodePoint(code, whole);
    }
    const named = NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()];
    return named === undefined ? whole : named;
  });
}

/** After "free entry": who it is free for, when that is not everyone. */
const FREE_FOR_SOME =
  /^\s*(?:(?:for|to)\s+(?:all\s+)?(?:(?:the|our|accompanied)\s+)?(?:under[- ]?(?:\d+|five|twelve|sixteen)s?|kids?|children|child|babies|infants|toddlers|carers)\b|with\s+(?:a |an |each )?(?:(?:full[- ])?paying\s+)?adult\b)/i;
/** Before it: "under 5s get free entry", "children: free admission", "get one free entry". */
const SOME_GET_IT =
  /(?:\b(?:under[- ]?(?:\d+|fives?|twelves?|sixteens?)s?|kids?|children|child|babies|infants|toddlers|carers)(?:\s+(?:get|gets|have|has|enjoy|enjoys|receive|receives|go))?|\bget (?:one|another|a second|the second))\s*:?\s*$/i;
/** The same for members, who pay nothing where everyone else does. */
const MEMBERS_ONLY_AFTER = /^\s*(?:for|to)\s+(?:all\s+)?(?:(?:the|our)\s+)?members\b/i;
const MEMBERS_ONLY_BEFORE = /\bmembers(?:\s+(?:get|have|enjoy|receive|go))?\s*:?\s*$/i;

/**
 * Does the text say something is free for everyone? `phrase` (a global pattern) finds "free entry" and the like;
 * one that is only for children or carers (and, with `orMembers`, only for members) does not count.
 */
export function saysFree(text: string, phrase: RegExp, orMembers = false): boolean {
  for (const m of text.matchAll(phrase)) {
    const before = text.slice(Math.max(0, m.index - 40), m.index);
    const end = m.index + m[0].length;
    const after = text.slice(end, end + 60);
    if (FREE_FOR_SOME.test(after) || SOME_GET_IT.test(before)) continue;
    if (orMembers && (MEMBERS_ONLY_AFTER.test(after) || MEMBERS_ONLY_BEFORE.test(before))) continue;
    return true;
  }
  return false;
}

/*
 * Everything below reads text that came from somewhere else (a feed, a web page, a pasted email), so no
 * pattern may rescan the rest of the input from every opening token when its closing token is missing:
 * that is quadratic, and the server answers nothing while it runs. Closing tokens are looked for with
 * `indexOf` / a search that is given up for good once it fails, and a tag may not contain "<" or run
 * past a couple of thousand characters. Each field is also cut to a generous length before any cleaning.
 */

/** The longest field read before it is cleaned. Real titles and descriptions are far shorter; whole emails and pages pass their own limit. */
export const MAX_FIELD_CHARS = 200_000;
const MAX_TAG = 2000;

/** Replace every `open … close` span (the markers included) using `keep` for what is left in its place. A span with no closing marker is left as it is, and the search stops there. */
function replaceSpans(input: string, open: string, close: string, keep: (inner: string) => string): string {
  let at = input.indexOf(open);
  if (at < 0) return input;
  let out = '';
  let from = 0;
  while (at >= 0) {
    const end = input.indexOf(close, at + open.length);
    if (end < 0) break;
    out += input.slice(from, at) + keep(input.slice(at + open.length, end));
    from = end + close.length;
    at = input.indexOf(open, from);
  }
  return out + input.slice(from);
}

/** Remove CDATA wrappers, leaving their contents. */
export function unwrapCdata(input: string): string {
  return replaceSpans(input, '<![CDATA[', ']]>', (inner) => inner);
}

/** Drop `<script>`, `<style>` and similar blocks with what is inside them. A block that is never closed is left for the tag stripping. */
function dropBlocks(input: string): string {
  const open = /<(script|style|noscript|iframe|svg)\b/gi;
  const unclosed = new Set<string>();
  let out = '';
  let pos = 0;
  for (let m = open.exec(input); m; m = open.exec(input)) {
    const name = m[1].toLowerCase();
    if (unclosed.has(name)) continue;
    const close = new RegExp(`</${name}\\s*>`, 'gi');
    close.lastIndex = m.index + m[0].length;
    const c = close.exec(input);
    if (!c) {
      unclosed.add(name);
      continue;
    }
    out += `${input.slice(pos, m.index)} `;
    pos = c.index + c[0].length;
    open.lastIndex = pos;
  }
  return out + input.slice(pos);
}

const BLOCK_TAGS = new RegExp(`<\\/?(?:br|p|div|li|ul|ol|tr|td|th|h[1-6]|blockquote|section|article)\\b[^<>]{0,${MAX_TAG}}>`, 'gi');
const ANY_TAG = new RegExp(`<\\/?[a-z][^<>]{0,${MAX_TAG}}>`, 'gi');
const DECLARATION = new RegExp(`<![^<>]{0,${MAX_TAG}}>`, 'g');

/**
 * Turn a feed field (plain text, CDATA, real HTML or entity-escaped HTML) into
 * a single line of readable text. Never returns markup. Only the first MAX_FIELD_CHARS characters are read.
 */
export function htmlToText(raw: string): string {
  return htmlToTextUpTo(raw, MAX_FIELD_CHARS);
}

/** `htmlToText` reading up to `max` characters instead of the usual limit (a whole page or email rather than one field). */
export function htmlToTextUpTo(raw: string, max: number): string {
  let s = unwrapCdata(raw.slice(0, max));
  // Entity-escaped markup ("&lt;p&gt;…") only becomes tags after one decode.
  if (!/<[a-z!/]/i.test(s)) s = decodeEntities(s);
  s = dropBlocks(replaceSpans(s, '<!--', '-->', () => ' '))
    .replace(BLOCK_TAGS, ' ')
    .replace(ANY_TAG, '')
    .replace(DECLARATION, ' ');
  s = decodeEntities(s);
  return s
    .replace(/[\u0000-\u001f\u007f​‌‍﻿]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Cut text at a word boundary, adding an ellipsis when something was removed. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const slice = text.slice(0, max - 1);
  const lastSpace = slice.lastIndexOf(' ');
  let cut = lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice;
  // Never end on the first half of a two-part character (most emoji).
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  // Trimmed from the end one character at a time: a pattern would rescan a long run of punctuation.
  let end = cut.length;
  while (end > 0 && /[\s,;:.–—-]/.test(cut[end - 1]!)) end -= 1;
  return `${cut.slice(0, end)}…`;
}

const IMG_SRC = new RegExp(`<img\\b[^<>]{0,${MAX_TAG}}?\\bsrc\\s*=\\s*(?:"([^"]{1,${MAX_TAG}})"|'([^']{1,${MAX_TAG}})'|([^\\s<>]{1,${MAX_TAG}}))`, 'i');

/** First `<img src>` found in a chunk of (possibly escaped) HTML. */
export function firstImageSrc(rawHtml: string): string | null {
  let s = unwrapCdata(rawHtml.slice(0, MAX_FIELD_CHARS));
  if (!/<img\b/i.test(s)) s = decodeEntities(s);
  const m = IMG_SRC.exec(s);
  const src = m ? (m[1] ?? m[2] ?? m[3]) : null;
  return src ? decodeEntities(src.trim()) : null;
}

/**
 * The text inside every `<script …>…</script>` whose opening tag matches `attrs`. A script that is never
 * closed ends the search. Linear in the length of the page.
 */
export function scriptBodies(html: string, attrs: RegExp): string[] {
  const out: string[] = [];
  const open = new RegExp(`<script\\b([^<>]{0,${MAX_TAG}})>`, 'gi');
  const close = /<\/script\s*>/gi;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    if (!attrs.test(m[1])) continue;
    close.lastIndex = open.lastIndex;
    const c = close.exec(html);
    if (!c) break;
    out.push(html.slice(open.lastIndex, c.index));
    open.lastIndex = c.index + c[0].length;
  }
  return out;
}

/** Lower-case, accent-free, alphanumeric-only form used for de-duplication keys. */
export function normaliseKey(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const CURRENCY_SYMBOLS: Record<string, string> = { GBP: '£', EUR: '€', USD: '$' };

/** "£79", "£79.50", "€120", "CHF 80". */
export function formatMoney(amount: number, currency: string): string {
  const value = Number.isInteger(amount) ? String(amount) : amount.toFixed(2);
  const symbol = CURRENCY_SYMBOLS[currency.toUpperCase()];
  return symbol ? `${symbol}${value}` : `${currency.toUpperCase()} ${value}`;
}

/** `encodeURIComponent` for text from outside, which may hold half of a two-part character. */
export const encodePart = (text: string): string => encodeURIComponent(text.replace(/\p{Cs}/gu, '\ufffd'));

/** Encode a free-text query the way search deep links expect ("a+b+c"). */
export function plusEncode(query: string): string {
  return encodePart(query.trim().replace(/\s+/g, ' ')).replace(/%20/g, '+');
}
