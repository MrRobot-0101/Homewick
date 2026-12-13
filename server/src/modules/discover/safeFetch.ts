import { lookup } from 'node:dns/promises';
import net from 'node:net';

/**
 * Fetching URLs that a household member typed in (deal feeds) from the server
 * is a classic SSRF hole: the "feed" could point at the router's admin page or
 * a cloud metadata endpoint. Everything here exists to make sure we only ever
 * talk to public http(s) hosts, with a hard size cap and a timeout.
 */

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
}

function ipv4Octets(ip: string): number[] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? nums : null;
}

function isPrivateV4(ip: string): boolean {
  const o = ipv4Octets(ip);
  if (!o) return true; // unparseable → refuse
  const [a, b, c] = o;
  if (a === 0) return true; // "this network"
  if (a === 10) return true; // RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

/** Expand an IPv6 literal into its eight 16-bit groups. Null when malformed. */
function ipv6Groups(input: string): number[] | null {
  let ip = input.split('%')[0]; // drop zone id
  // Trailing dotted quad ("::ffff:10.0.0.1") → two hex groups.
  const lastColon = ip.lastIndexOf(':');
  const tail = ip.slice(lastColon + 1);
  if (tail.includes('.')) {
    const o = ipv4Octets(tail);
    if (!o) return null;
    ip = `${ip.slice(0, lastColon + 1)}${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const halves = ip.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const groups = side.split(':').map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
    return groups.every((g) => !Number.isNaN(g)) ? groups : null;
  };
  const head = parseSide(halves[0]);
  const rest = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!head || !rest) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...rest];
}

function isPrivateV6(ip: string): boolean {
  const g = ipv6Groups(ip);
  if (!g) return true;
  const embeddedV4 = () => `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
  const leadingZeros = g.slice(0, 5).every((x) => x === 0);
  if (leadingZeros && g[5] === 0 && g[6] === 0 && (g[7] === 0 || g[7] === 1)) return true; // :: and ::1
  if (leadingZeros && g[5] === 0xffff) return isPrivateV4(embeddedV4()); // IPv4-mapped
  if (leadingZeros && g[5] === 0) return isPrivateV4(embeddedV4()); // deprecated IPv4-compatible
  if (g[0] === 0x64 && g[1] === 0xff9b) return isPrivateV4(embeddedV4()); // NAT64
  if (g[0] === 0x2002) return isPrivateV4(`${g[1] >> 8}.${g[1] & 0xff}.${g[2] >> 8}.${g[2] & 0xff}`); // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g[0] & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g[0] & 0xffc0) === 0xfec0) return true; // deprecated site-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  return false;
}

/** True for loopback, private-network, link-local, multicast and otherwise non-routable addresses. */
export function isPrivateAddress(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateV4(ip);
  if (family === 6) return isPrivateV6(ip);
  return true;
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.home.arpa', '.corp', '.localdomain'];

/**
 * Parse and statically validate a user-supplied URL: http/https only, no
 * embedded credentials, and no obviously local host names or private IP
 * literals. (WHATWG URL parsing already normalises tricks such as
 * `http://2130706433/` or `http://0x7f.1/` into dotted quads.)
 */
export function parsePublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new UnsafeUrlError('Not a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new UnsafeUrlError('Only http and https URLs are allowed');
  if (url.username || url.password) throw new UnsafeUrlError('URLs with embedded credentials are not allowed');
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host) throw new UnsafeUrlError('URL has no host');
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new UnsafeUrlError('Private and local network addresses are not allowed');
    return url;
  }
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new UnsafeUrlError('Local host names are not allowed');
  }
  if (!host.includes('.')) throw new UnsafeUrlError('Single-label host names are not allowed');
  return url;
}

/** Resolve the host and refuse it when ANY of its addresses is private. */
export async function assertPublicHost(url: URL): Promise<void> {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) throw new UnsafeUrlError('Private and local network addresses are not allowed');
    return;
  }
  let addresses: { address: string }[];
  try {
    addresses = await lookup(host, { all: true });
  } catch {
    throw new Error(`Could not resolve ${host}`);
  }
  if (!addresses.length) throw new Error(`Could not resolve ${host}`);
  if (addresses.some((a) => isPrivateAddress(a.address))) {
    throw new UnsafeUrlError('That host resolves to a private or local network address');
  }
}

export interface SafeFetchOptions {
  /** Hard cap on the response body. */
  maxBytes: number;
  timeoutMs: number;
  accept?: string;
  maxRedirects?: number;
}

export interface SafeFetchResult {
  text: string;
  finalUrl: string;
  contentType: string;
}

/** How Homewick introduces itself to every site and API it reads. */
export const USER_AGENT = 'Homewick/1.0 (+https://homewick.app/)';

function pickCharset(contentType: string, head: Uint8Array): string {
  const fromHeader = /charset\s*=\s*"?([\w-]+)"?/i.exec(contentType)?.[1];
  if (fromHeader) return fromHeader;
  const prolog = new TextDecoder('latin1').decode(head.subarray(0, 200));
  return /<\?xml[^>]*encoding\s*=\s*["']([\w-]+)["']/i.exec(prolog)?.[1] ?? 'utf-8';
}

function decodeBody(bytes: Uint8Array, contentType: string): string {
  const charset = pickCharset(contentType, bytes);
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error('Response is too large');
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error('Response is too large');
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Response is too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export interface SafeRequestOptions extends SafeFetchOptions {
  /** Extra request headers (an API key header, `if-none-match`, `if-modified-since`). Never logged. */
  headers?: Record<string, string>;
  /** Identifies Homewick and its operator to the provider (core/providers `userAgent()`). */
  userAgent?: string;
}

export interface SafeResponse extends SafeFetchResult {
  /** 200-299, or 304 when a conditional request found nothing new (then `text` is ''). */
  status: number;
  etag: string | null;
  lastModified: string | null;
}

/**
 * Some installs (and this project's build sandbox) can only reach the internet through an HTTPS proxy
 * that resolves names itself, so a local DNS lookup fails for every host. When Node has been told to use
 * that proxy (`NODE_USE_ENV_PROXY=1` plus `HTTPS_PROXY`), a failed lookup is not fatal: the static checks
 * on the URL (scheme, literal private addresses, local names) still apply, and the proxy, which sits
 * outside the household network, makes the connection. A lookup that succeeds is always checked.
 */
function viaEnvProxy(): boolean {
  return process.env.NODE_USE_ENV_PROXY === '1' && Boolean(process.env.HTTPS_PROXY || process.env.https_proxy);
}

async function checkHost(url: URL): Promise<void> {
  try {
    await assertPublicHost(url);
  } catch (err) {
    if (err instanceof UnsafeUrlError || !viaEnvProxy()) throw err;
  }
}

/**
 * GET a public URL. Redirects are followed by hand so every hop goes
 * through the same checks as the original URL.
 *
 * Known limit: the host is resolved here and again by `fetch`, so a DNS record
 * that flips between the two lookups could still slip through; closing that
 * fully needs a pinned-address dispatcher, which the built-in fetch does not
 * expose. Combined with GET-only, no credentials and a response that is only
 * ever parsed as data, the residual risk is small.
 */
export async function safeRequest(rawUrl: string, opts: SafeRequestOptions): Promise<SafeResponse> {
  const maxRedirects = opts.maxRedirects ?? 4;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    let url = parsePublicUrl(rawUrl);
    for (let hop = 0; ; hop++) {
      await checkHost(url);
      const res = await fetch(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: { accept: opts.accept ?? '*/*', ...(opts.headers ?? {}), 'user-agent': opts.userAgent ?? USER_AGENT },
      });
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        await res.body?.cancel().catch(() => undefined);
        if (!location) throw new Error(`Redirect (${res.status}) without a location`);
        if (hop >= maxRedirects) throw new Error('Too many redirects');
        let next: URL;
        try {
          next = new URL(location, url);
        } catch {
          throw new UnsafeUrlError('Redirected to an invalid URL');
        }
        url = parsePublicUrl(next.toString());
        continue;
      }
      const contentType = res.headers.get('content-type') ?? '';
      const etag = res.headers.get('etag');
      const lastModified = res.headers.get('last-modified');
      if (res.status === 304) {
        await res.body?.cancel().catch(() => undefined);
        return { status: 304, text: '', finalUrl: url.toString(), contentType, etag, lastModified };
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        throw new HttpStatusError(res.status, res.headers.get('retry-after'));
      }
      const bytes = await readCapped(res, opts.maxBytes);
      return { status: res.status, text: decodeBody(bytes, contentType), finalUrl: url.toString(), contentType, etag, lastModified };
    }
  } catch (err) {
    if (controller.signal.aborted) throw new Error('Timed out');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** A non-2xx answer. `status` lets callers tell "bad key" (401/403) and "slow down" (429) from the rest. */
export class HttpStatusError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfter: string | null = null,
  ) {
    super(`Responded with HTTP ${status}`);
    this.name = 'HttpStatusError';
  }
}

/** GET a public URL as text (see `safeRequest`). */
export async function safeFetchText(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const { text, finalUrl, contentType } = await safeRequest(rawUrl, opts);
  return { text, finalUrl, contentType };
}
