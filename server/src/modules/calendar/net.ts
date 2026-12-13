/**
 * Fetching a subscribed calendar from the open internet — and only from there.
 *
 * A feed URL is typed in by a family member, and the server fetches it on a
 * timer, so it must never be usable to reach things on the home network or
 * the machine itself (SSRF): only http(s), no local/private hosts (checked on
 * the name, on what it resolves to, and again on every redirect), a time
 * limit and a size cap.
 */
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import { badRequest } from '../../core/util.js';

export const MAX_FEED_BYTES = 10 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // protocol assignments
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, broadcast
] as const) {
  blocked.addSubnet(address, prefix, 'ipv4');
}
for (const [address, prefix] of [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['64:ff9b:1::', 48], // local-use NAT64
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
] as const) {
  blocked.addSubnet(address, prefix, 'ipv6');
}

/** True for loopback, private, link-local and other non-public addresses (IPv4-mapped IPv6 included). */
export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) return blocked.check(address, 'ipv6');
  return true; // not an address at all: refuse
}

const LOCAL_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa', '.localdomain'];

/** Hostname of a URL without IPv6 brackets or a trailing dot. */
const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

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
  url.hash = '';
  return url.toString();
}

/** Refuse (by throwing) a URL whose host is, or resolves to, a non-public address. */
async function assertPublic(url: URL): Promise<void> {
  const why = refusal(url);
  if (why) throw new Error(why);
  const host = hostOf(url);
  if (net.isIP(host)) return;
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new Error(`Could not find ${host}`);
  }
  if (addresses.length === 0) throw new Error(`Could not find ${host}`);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new Error('Calendars on this device or the home network cannot be subscribed to');
  }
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

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublic(url);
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
      // Redirects are followed by hand so each hop's host is vetted too.
      res = (await fetch(target, { redirect: 'manual', headers, signal })) as ResponseLike;
    } catch (err) {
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
      if (res.status === 404 || res.status === 410) throw new Error('No calendar was found at that address');
      throw new Error(`The calendar server answered with an error (${res.status})`);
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
