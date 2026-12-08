import { createHash } from 'node:crypto';

/** Short stable hex digest used for ids and cache keys. */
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

/** Remove CDATA wrappers, leaving their contents. */
export function unwrapCdata(input: string): string {
  return input.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

/**
 * Turn a feed field (plain text, CDATA, real HTML or entity-escaped HTML) into
 * a single line of readable text. Never returns markup.
 */
export function htmlToText(raw: string): string {
  let s = unwrapCdata(raw);
  // Entity-escaped markup ("&lt;p&gt;…") only becomes tags after one decode.
  if (!/<[a-z!/]/i.test(s)) s = decodeEntities(s);
  s = s
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|iframe|svg)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<\/?(?:br|p|div|li|ul|ol|tr|td|th|h[1-6]|blockquote|section|article)\b[^>]*>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/<![^>]*>/g, ' ');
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
  const cut = lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,;:.–—-]+$/, '')}…`;
}

/** First `<img src>` found in a chunk of (possibly escaped) HTML. */
export function firstImageSrc(rawHtml: string): string | null {
  let s = unwrapCdata(rawHtml);
  if (!/<img\b/i.test(s)) s = decodeEntities(s);
  const m = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(s);
  const src = m ? (m[1] ?? m[2] ?? m[3]) : null;
  return src ? decodeEntities(src.trim()) : null;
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

/** Encode a free-text query the way search deep links expect ("a+b+c"). */
export function plusEncode(query: string): string {
  return encodeURIComponent(query.trim().replace(/\s+/g, ' ')).replace(/%20/g, '+');
}
