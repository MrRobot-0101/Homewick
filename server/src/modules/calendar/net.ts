/**
 * Fetching a subscribed calendar from the open internet — and only from there.
 *
 * A feed URL is typed in by a family member, and the server fetches it on a
 * timer, so it must never be usable to reach things on the home network or
 * the machine itself (SSRF): only http(s), no local/private hosts (checked on
 * the name, on what it resolves to, and again on every redirect, with the
 * connection made to the address that was checked), a time
 * limit and a size cap.
 */
import net from 'node:net';
import { badRequest } from '../../core/util.js';
import { hostOf, isPrivateAddress, OutboundBlockedError, outboundRequest } from '../../core/outbound.js';

export { isPrivateAddress };

/** A calendar is text and a few thousand events: 2 MB is far more than a real family or work calendar. Parsing is synchronous, so the cap also bounds how long it can hold up the server. */
export const MAX_FEED_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

const HTTPS_NEEDED = 'This address has a password in it, so Homewick only reads it over https, and that did not work. Ask the calendar’s owner for an https address.';

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa', '.localdomain'];

/** Reason a URL may not be fetched, judged from the URL alone; null when it looks public. */
function refusal(url: URL): string | null {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'Only http and https calendar addresses can be subscribed to';
  const host = hostOf(url);
  if (!host) return 'That calendar address has no host name';
  if (net.isIP(host)) return isPrivateAddress(host) ? 'Calendars on this device or the home network cannot be subscribed to' : null;
  if (host === 'localhost' || !host.includes('.') || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return 'Calendars on this device or the home network cannot be subscribed to';
  }
  return null;
}

/**
 * Tidy and vet a feed address as typed: `webcal://` becomes `https://`, and
 * anything that is not a public http(s) URL is refused with a 400.
 */
export function normaliseFeedUrl(input: string): string {
  const trimmed = input.trim().replace(/^webcals?:\/\//i, 'https://');
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw badRequest('That does not look like a web address');
  }
  const why = refusal(url);
  if (why) throw badRequest(why);
  if (url.protocol === 'http:' && (url.username || url.password)) url.protocol = 'https:';
  url.hash = '';
  return url.toString();
}

interface ResponseLike {
  status: number;
  ok?: boolean;
  headers?: { get?(name: string): string | null };
  body?: { getReader?(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> }; cancel?(): Promise<void> } | null;
  text?(): Promise<string>;
}

async function readCapped(res: ResponseLike): Promise<string> {
  const declared = Number(res.headers?.get?.('content-length') ?? 0);
  if (declared > MAX_FEED_BYTES) throw new Error('That calendar is too large to import');
  const reader = res.body?.getReader?.();
  if (!reader) {
    const body = (await res.text?.()) ?? '';
    if (Buffer.byteLength(body) > MAX_FEED_BYTES) throw new Error('That calendar is too large to import');
    return body.replace(/^﻿/, '');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > MAX_FEED_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new Error('That calendar is too large to import');
    }
    chunks.push(value);
  }
  return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
}

/**
 * Download the text of a calendar feed. Rejects with an Error whose message
 * can be shown to the family (stored as the feed's `lastError`).
 */
export async function fetchCalendarText(address: string): Promise<string> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new Error('That does not look like a web address');
  }
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);

  let secure = false;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    // A user name and password never go over plain http, and an https address is never followed down to it.
    const forPassword = url.protocol === 'http:' && Boolean(url.username || url.password);
    if (url.protocol === 'http:' && (secure || forPassword)) url.protocol = 'https:';
    secure ||= url.protocol === 'https:';
    const why = refusal(url);
    if (why) throw new Error(why);
    const headers: Record<string, string> = {
      accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5',
      'user-agent': 'Homewick/1.0 (calendar subscription)',
    };
    // fetch() refuses URLs with embedded credentials; pass them as Basic auth instead.
    const target = new URL(url);
    if (target.username || target.password) {
      const pair = `${decodeURIComponent(target.username)}:${decodeURIComponent(target.password)}`;
      headers.authorization = `Basic ${Buffer.from(pair).toString('base64')}`;
      target.username = '';
      target.password = '';
    }

    let res: ResponseLike;
    try {
      // Redirects are followed by hand so each hop's host is vetted too, and the connection goes to the address that was checked.
      res = (await outboundRequest(target, { headers, signal })) as ResponseLike;
    } catch (err) {
      if (err instanceof OutboundBlockedError) {
        throw new Error(err.kind === 'private' ? 'Calendars on this device or the home network cannot be subscribed to' : `Could not find ${err.host}`);
      }
      if (forPassword) throw new Error(HTTPS_NEEDED);
      const name = (err as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new Error('The calendar took too long to answer');
      throw new Error(`Could not reach ${hostOf(url)}`);
    }

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const location = res.headers?.get?.('location');
      await res.body?.cancel?.().catch(() => undefined);
      if (!location) throw new Error('The calendar address redirects nowhere');
      try {
        url = new URL(location, url);
      } catch {
        throw new Error('The calendar address redirects somewhere invalid');
      }
      continue;
    }
    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel?.().catch(() => undefined);
      if (res.status === 401 || res.status === 403) throw new Error('The calendar refused access — check the address is a public or secret link');
      if (forPassword) throw new Error(HTTPS_NEEDED);
      if (res.status === 404 || res.status === 410) throw new Error('No calendar was found at that address');
      throw new Error('The calendar’s website had a problem. Homewick will try again');
    }
    try {
      return await readCapped(res);
    } catch (err) {
      const name = (err as { name?: string } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new Error('The calendar took too long to answer');
      throw err;
    }
  }
  throw new Error('The calendar address redirects too many times');
}
