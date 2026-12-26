/**
 * Promotional emails → an offer draft, for a person to check before anything is saved.
 *
 * Accepts a raw .eml (headers, MIME parts, quoted-printable or base64) or plain pasted text. Everything is
 * read with fixed rules: the subject is the title, prices come from `parsePrice`, dates from lead-in
 * phrases ("ends", "ballot closes", "on sale"), the booking link is the first link that is not an
 * unsubscribe/social/footer link, and a code only when the email says "code". Nothing is invented: a field
 * the email does not state stays empty. No AI.
 */
import type { IsoDate, OfferDraft } from '@homewick/shared';
import { zonedToUtc } from '../../../core/util.js';
import { parsePrice } from '../deals.js';
import { decodeEntities, htmlToText, truncate } from '../text.js';
import { classifyOffer, groupSizeFrom, percentSaved, pricePerFrom, saysFreeOffer, statedPercent } from './classify.js';
import { dateAfter, dateRangeAfter, timeIn, DATE_SOURCE } from './dates.js';
import { placeIn } from './places.js';
import { membershipFromText, presetByKey } from './presets.js';

export interface ParsedEmail {
  subject: string;
  from: string;
  date: Date | null;
  text: string;
  html: string;
}

/* ───────────────────────────── MIME ───────────────────────────── */

function unfoldHeaders(block: string): Map<string, string> {
  const out = new Map<string, string>();
  const lines = block.replace(/\r\n/g, '\n').replace(/\n[ \t]+/g, ' ').split('\n');
  for (const line of lines) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim().toLowerCase();
    if (!out.has(name)) out.set(name, line.slice(i + 1).trim());
  }
  return out;
}

function decodeBytes(bytes: Buffer, charset: string): string {
  try {
    return new TextDecoder(/^(utf-?8|us-ascii|iso-8859-1|latin1|windows-1252)$/i.test(charset) ? charset : 'utf-8').decode(bytes);
  } catch {
    return bytes.toString('utf8');
  }
}

function decodeQuotedPrintable(s: string, charset: string): string {
  const raw = s.replace(/=\r?\n/g, '');
  const bytes: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (c === '=' && /^[0-9A-F]{2}$/i.test(raw.slice(i + 1, i + 3))) {
      bytes.push(parseInt(raw.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      for (const b of Buffer.from(c, 'utf8')) bytes.push(b);
    }
  }
  return decodeBytes(Buffer.from(bytes), charset);
}

/** RFC 2047 "=?utf-8?Q?…?=" / "=?utf-8?B?…?=" words in headers. */
export function decodeMimeWords(s: string): string {
  return s
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([QB])\?([^?]*)\?=/gi, (_w, charset: string, enc: string, text: string) =>
      enc.toUpperCase() === 'B' ? decodeBytes(Buffer.from(text, 'base64'), charset) : decodeQuotedPrintable(text.replace(/_/g, ' '), charset),
    );
}

function param(header: string | undefined, name: string): string | null {
  if (!header) return null;
  const m = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i').exec(header);
  return m ? (m[1] ?? m[2] ?? null) : null;
}

function decodePart(headers: Map<string, string>, body: string): string {
  const enc = (headers.get('content-transfer-encoding') ?? '').toLowerCase();
  const charset = param(headers.get('content-type'), 'charset') ?? 'utf-8';
  if (enc === 'base64') return decodeBytes(Buffer.from(body.replace(/\s+/g, ''), 'base64'), charset);
  if (enc === 'quoted-printable') return decodeQuotedPrintable(body, charset);
  return body;
}

const MAX_BOUNDARY_CHARS = 200;

function walk(headers: Map<string, string>, body: string, out: { text: string[]; html: string[] }, depth = 0): void {
  const type = (headers.get('content-type') ?? 'text/plain').toLowerCase();
  if (type.startsWith('multipart/') && depth < 6) {
    const boundary = param(headers.get('content-type'), 'boundary');
    // The mail standard allows 70 characters; a much longer one is not a real message.
    if (!boundary || boundary.length > MAX_BOUNDARY_CHARS) return;
    const parts = body.split(new RegExp(`\\r?\\n?--${boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?[ \\t]*\\r?\\n?`));
    for (const part of parts) {
      const split = /\r?\n\r?\n/.exec(part);
      if (!split) continue;
      walk(unfoldHeaders(part.slice(0, split.index)), part.slice(split.index + split[0].length), out, depth + 1);
    }
    return;
  }
  if (/attachment/i.test(headers.get('content-disposition') ?? '')) return;
  if (type.startsWith('text/html')) out.html.push(decodePart(headers, body));
  else if (type.startsWith('text/plain')) out.text.push(decodePart(headers, body));
}

/**
 * Is this block made only of header lines ("Name: value") and their folded continuations (lines starting with a
 * space or tab)? Checked one line at a time, so the work grows with the length of the text and no faster.
 */
export function isHeaderBlock(block: string): boolean {
  const lines = block.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  if (lines.length === 0) return false;
  let seenHeader = false;
  for (const line of lines) {
    if (/^[\w-]+:/.test(line)) seenHeader = true;
    else if (!seenHeader || !/^[ \t]/.test(line)) return false;
  }
  return true;
}

/** Read a raw .eml or plain pasted text. */
export function parseEmail(raw: string): ParsedEmail {
  const input = raw.replace(/^﻿/, '');
  const split = /\r?\n\r?\n/.exec(input);
  const headBlock = split ? input.slice(0, split.index) : '';
  const looksLikeEml = !!split && isHeaderBlock(headBlock) && /^(?:subject|from|mime-version|content-type|received|date|to|return-path|delivered-to):/im.test(headBlock);
  if (!looksLikeEml) {
    const isHtml = /<(?:html|body|table|div|p|a)\b/i.test(input);
    const firstLine = (isHtml ? htmlToText(input) : input).trim().split(/\r?\n/)[0] ?? '';
    const subjectLine = /^subject:\s*(.+)$/im.exec(input)?.[1];
    const fromLine = /^from:\s*(.+)$/im.exec(input)?.[1];
    return {
      // Pasted text has no subject: its first line, up to the first full stop, stands in for one.
      subject: (subjectLine ?? (isHtml ? firstLine : (sentences(firstLine)[0] ?? firstLine))).trim(),
      from: fromLine?.trim() ?? '',
      date: null,
      text: isHtml ? '' : input,
      html: isHtml ? input : '',
    };
  }
  const headers = unfoldHeaders(headBlock);
  const out = { text: [] as string[], html: [] as string[] };
  walk(headers, input.slice(split!.index + split![0].length), out);
  const dateHeader = headers.get('date');
  const date = dateHeader ? new Date(dateHeader) : null;
  return {
    subject: decodeMimeWords(headers.get('subject') ?? '').trim(),
    from: decodeMimeWords(headers.get('from') ?? '').trim(),
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    text: out.text.join('\n'),
    html: out.html.join('\n'),
  };
}

/* ───────────────────────────── Links ───────────────────────────── */

const SKIP_LINK =
  /unsubscribe|optout|opt-out|preferences|privacy|cookie|terms|help|support|contact|facebook|twitter|x\.com|instagram|tiktok|youtube|linkedin|pinterest|apps\.apple|play\.google|view(?:-|_|\s)?(?:in|online|browser|email)|webversion|mailto:|\.(?:png|jpe?g|gif|svg|webp)(?:\?|$)/i;
const ACTION_TEXT = /\b(book|claim|get|grab|enter|buy|view|see|find out|shop|redeem|reserve|discover|apply|access)\b/i;

interface Link {
  url: string;
  text: string;
}

function linksFromHtml(html: string): Link[] {
  const out: Link[] = [];
  const open = /<a\b([^<>]{0,2000})>/gi;
  const href = /\bhref\s*=\s*(?:"([^"]{1,2000})"|'([^']{1,2000})')/i;
  const close = /<\/a\s*>/gi;
  for (let m = open.exec(html); m; m = open.exec(html)) {
    const h = href.exec(m[1]);
    if (!h) continue;
    // The closing tag is looked for from here on; once there is none, there are no more links to read.
    close.lastIndex = open.lastIndex;
    const c = close.exec(html);
    if (!c) break;
    out.push({ url: decodeEntities((h[1] ?? h[2] ?? '').trim()), text: htmlToText(html.slice(open.lastIndex, c.index)) });
    open.lastIndex = c.index + c[0].length;
  }
  return out;
}

/** Full stops, commas and semicolons after an address belong to the sentence, not to the address. */
function withoutTrailingPunctuation(url: string): string {
  let end = url.length;
  while (end > 0 && '.,;'.includes(url[end - 1]!)) end -= 1;
  return url.slice(0, end);
}

/** The addresses in plain text, each with the words just before it on the same line (its label). */
export function linksFromText(text: string): Link[] {
  const out: Link[] = [];
  const address = /https?:\/\/(?=[^\s<>"')\]])/gi;
  const link = /(?:([^\n<>[\]]{0,40})[\s:]*)?<?(https?:\/\/[^\s<>"')\]]+)>?/gi;
  let from = 0;
  for (;;) {
    address.lastIndex = from;
    const next = address.exec(text);
    if (!next) return out;
    // A label is at most 40 characters before the spaces and colons in front of an address. Starting there, rather
    // than trying every earlier position, reads a long run of spaces once.
    let start = text[next.index - 1] === '<' ? next.index - 1 : next.index;
    while (start > from && /[\s:]/.test(text[start - 1]!)) start -= 1;
    link.lastIndex = Math.max(from, start - 40);
    const m = link.exec(text);
    if (!m) return out;
    out.push({ url: withoutTrailingPunctuation(m[2]!), text: (m[1] ?? '').trim() });
    from = link.lastIndex;
  }
}

/** The booking/claim link: an action-worded link first, else the first ordinary link. */
export function pickLink(links: Link[]): string {
  const ok = links.filter((l) => /^https?:\/\//i.test(l.url) && !SKIP_LINK.test(l.url) && !SKIP_LINK.test(l.text));
  return (ok.find((l) => ACTION_TEXT.test(l.text)) ?? ok[0])?.url ?? '';
}

/* ───────────────────────────── Fields ───────────────────────────── */

/** "Use code X", "your code is X", "the code below: X", "code at checkout X". */
const CODE_RE = /\b(?:use|enter|with|apply|quote)?\s*(?:the\s+)?(?:discount|promo(?:tional)?|voucher|offer|exclusive|member|booking)?\s*code(?:\s+(is|below|here|at\s+(?:the\s+)?checkout)\b)?\s*[:\-–]?\s*["“'‘]?([A-Z0-9][A-Z0-9-]{3,23})["”'’]?/gi;

/** A code only when the email calls it a code, and it looks like one (letters and digits, not an ordinary word). */
export function codesIn(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(CODE_RE)) {
    const [, between, code] = m as unknown as [string, string | undefined, string];
    if (!/\d/.test(code)) {
      if (code !== code.toUpperCase()) continue;
      // "THE CODE IS VALID UNTIL …" is a sentence in capitals, not a code.
      if (between && between === between.toUpperCase()) continue;
    }
    if (/^(?:FOR|THE|AND|WHEN|BELOW|ABOVE|HERE|THAT|THIS|WILL|YOUR)$/i.test(code)) continue;
    found.add(code);
  }
  return [...found];
}

export const codeIn = (text: string): string | null => codesIn(text)[0] ?? null;

const RESTRICTION_RE =
  /\b(?:t ?& ?cs?|terms(?: and conditions)?(?: apply)?|subject to availability|excludes?|excluding|not valid|only valid|valid (?:on|for) (?:new|selected|weekdays?|weekends?)|minimum spend|blackout|while stocks last|limited (?:availability|number)|max(?:imum)? (?:of )?\d+ tickets|per (?:member|household|booking)|must (?:be|present|show)|non-?refundable|non-?transferable|cannot be (?:used|combined))\b/i;

function sentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+|\s•\s/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length > 3);
}

export function restrictionsIn(text: string): string {
  const found = new Set<string>();
  let length = 0;
  for (const s of sentences(text)) {
    if (!RESTRICTION_RE.test(s) || found.has(s)) continue;
    found.add(s);
    length += s.length + 1;
    // Only the first 600 characters are kept, so there is no need to look further.
    if (length > 601) break;
  }
  return truncate([...found].join(' '), 600);
}

/** The name before "<address>", without the quotes around it; empty when there is none. */
function displayName(from: string): string {
  const bracket = from.indexOf('<');
  if (bracket < 0) return '';
  let name = from.slice(0, bracket).trim();
  if (name.startsWith('"')) name = name.slice(1);
  if (name.endsWith('"')) name = name.slice(0, -1);
  return name.includes('"') ? '' : name.trim();
}

/** Sender's display name, else its domain ("Example Club <news@club.example>" → "Example Club"). */
export function providerFrom(from: string): string {
  const name = displayName(from);
  if (name) return name;
  const domain = /@([\w.-]+)/.exec(from)?.[1];
  return domain ? domain.replace(/^(?:mail|email|news|info|e|em|marketing|hello)\./i, '') : '';
}

const cleanSubject = (s: string) => s.replace(/^(?:\s*(?:re|fw|fwd)\s*:\s*)+/i, '').replace(/\s+/g, ' ').trim();

/** Ticket release "on sale 10am Friday 12 December": the instant in UTC, when both day and time are given. */
function releaseInstant(text: string, ref: IsoDate, timezone: string): string | null {
  const lead = '(?:tickets? (?:go|goes|are|will be) on (?:general )?sale|on sale|pre-?sale (?:starts|opens|begins)|tickets? released?|release(?:s|d)? (?:on|at)|general sale)';
  const re = new RegExp(`${lead}[^.\\n]{0,40}?${DATE_SOURCE}`, 'i');
  const m = re.exec(text);
  if (!m) return null;
  const day = dateAfter(m[0], lead + '[^.\\n]{0,40}?', ref);
  if (!day) return null;
  const around = text.slice(Math.max(0, m.index), m.index + m[0].length + 25);
  const time = timeIn(around) ?? '09:00';
  // A release with no time is shown from 09:00 local: the email gave the day only.
  return zonedToUtc(timezone, day, time).toISOString();
}

export interface DraftOptions {
  timezone: string;
  today: IsoDate;
}

/** Turn an email into a draft. Missing facts stay empty. */
export function draftFromEmail(raw: string, opts: DraftOptions): OfferDraft {
  const mail = parseEmail(raw);
  const bodyText = mail.text.trim() ? mail.text : htmlToText(mail.html);
  const text = bodyText.replace(/\r/g, '');
  const flat = text.replace(/\s+/g, ' ');
  const ref: IsoDate = mail.date ? mail.date.toISOString().slice(0, 10) : opts.today;
  const subject = cleanSubject(mail.subject);
  const all = `${subject}. ${flat}`;
  const notes: string[] = [];

  const fromSubject = parsePrice(subject);
  const fromBody = parsePrice(flat);
  const discountedPrice = fromSubject.price ?? fromBody.price;
  const standardPrice = (fromSubject.price !== null ? fromSubject.wasPrice : fromBody.wasPrice) ?? null;
  const free = discountedPrice === null && saysFreeOffer(all);
  const pct = percentSaved(standardPrice, discountedPrice) ?? statedPercent(all);
  const pricePer = pricePerFrom(all, groupSizeFrom(all));
  const groupSize = pricePer === 'group' ? groupSizeFrom(all) : null;

  const expiresOn = dateAfter(flat, '(?:offer )?(?:ends?|expires?|expiry(?: date)?|closes?|valid (?:until|till|to|through)|available (?:until|till)|book (?:by|before)|redeem by|use by|claim by|last day(?: to (?:book|buy|claim))?|until)', ref);
  // "Valid 18 Dec to 3 Jan", or a bare "…Lantern Trail, 18 Dec to 3 Jan." with no lead-in at all.
  const range =
    dateRangeAfter(flat, '(?:valid|available|for (?:visits|stays|bookings|travel)|use(?:able)?|redeemable|visit|stay|travel)', ref) ?? dateRangeAfter(flat, '\\b', ref);
  const ballotClosesOn = /\bballot\b|\bprize draw\b/i.test(all)
    ? dateAfter(flat, '(?:ballot|draw|entries) (?:closes?|ends?|deadline)|(?:enter|apply) (?:by|before)|closing date', ref)
    : null;
  const eventStart = dateAfter(flat, '(?:event date|date of (?:the )?event|takes place(?: on)?|happening(?: on)?|join us(?: on)?|member day(?: is)?(?: on)?|when)', ref);
  const releaseAt = releaseInstant(flat, ref, opts.timezone);

  const membershipKey = membershipFromText(`${mail.from} ${all}`);
  // Pasted text often starts "Larkmoor Wildlife Park: members get…": the part before the colon is who it is from.
  const firstSentence = subject || (sentences(text)[0] ?? '');
  const lead = mail.from ? '' : (/^([A-Z][^:.!?]{2,40}):\s/.exec(firstSentence)?.[1]?.trim() ?? '');
  const provider = providerFrom(mail.from) || (membershipKey ? presetByKey(membershipKey)!.name : '') || lead;
  const url = pickLink([...linksFromHtml(mail.html), ...linksFromText(mail.text)]);
  const codes = codesIn(flat);
  const code = codes[0] ?? null;
  const place = placeIn(all);

  if (!discountedPrice && !free) notes.push('No price found in the email.');
  if (standardPrice === null) notes.push('No "was" or standard price in the email, so the saving is not confirmed.');
  if (!expiresOn && !range) notes.push('No closing date found.');
  if (code) notes.push('A code was found. It is kept for grown-ups only and never goes into calendar feeds.');
  if (codes.length > 1) notes.push('More than one code was found. Only the first is kept: check the email for the others.');
  if (!url) notes.push('No booking link found.');

  // The subject (or the first sentence of pasted text) is the title, less any dates at its end ("…Trail, 18 Dec to 3 Jan.").
  const fromText = firstSentence.replace(new RegExp(`[,;–—-]?\\s*(?:from\\s+)?${DATE_SOURCE}(?:\\s*(?:to|until|till|-|–|—)\\s*${DATE_SOURCE})?\\s*[.!]?$`, 'i'), '').replace(/[.!]$/, '');
  const title = truncate(fromText || firstSentence || 'Offer from email', subject ? 160 : 90);
  const hideCode = (s: string) => codes.reduce((out, c) => out.split(c).join('[code]'), s);
  return {
    title: truncate(hideCode(title), 160),
    description: truncate(hideCode(flat), 1200),
    provider: truncate(provider, 80),
    url,
    kinds: classifyOffer(all, { free, price: discountedPrice, hasDiscount: pct !== null || standardPrice !== null }),
    standardPrice,
    discountedPrice: free ? 0 : discountedPrice,
    percentSaved: pct,
    pricePer,
    groupSize,
    priceText: null,
    free,
    expiresOn: expiresOn ?? null,
    bookFrom: range?.[0] ?? null,
    bookUntil: range?.[1] ?? null,
    eventStart,
    eventEnd: null,
    ballotClosesOn,
    releaseAt,
    membershipKey,
    restrictions: hideCode(restrictionsIn(text)),
    code,
    town: place?.name ?? '',
    venue: '',
    notes,
    origin: 'email',
  };
}


