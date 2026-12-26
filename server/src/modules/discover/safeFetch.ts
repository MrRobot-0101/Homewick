import net from 'node:net';
import { isPrivateAddress, OutboundBlockedError, outboundRequest } from '../../core/outbound.js';

/**
 * Fetching URLs that a household member typed in (deal feeds) from the server
 * is a classic SSRF hole: the "feed" could point at the router's admin page or
 * a cloud metadata endpoint. Everything here exists to make sure we only ever
 * talk to public http(s) hosts, with a hard size cap and a timeout.
 * The address check and the connection live in `core/outbound.ts`.
 */

export { isPrivateAddress };

export class UnsafeUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnsafeUrlError';
  }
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

export class ResponseTooLargeError extends Error {
  constructor() {
    super('Response is too large');
  }
}

/** The body of an answer, counted as it arrives (after any decompression) and given up on past `maxBytes`. */
export async function readCapped(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) throw new ResponseTooLargeError();
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new ResponseTooLargeError();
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
      throw new ResponseTooLargeError();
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
 * GET a public URL. Redirects are followed by hand so every hop goes
 * through the same checks as the original URL, and each hop connects to the
 * address that was checked (see `outboundRequest`, which also documents the
 * one limit: a deployment that sends traffic through an environment proxy).
 */
/** One guarded hop, with this module's wording for a refused or unknown host. */
async function requestHop(url: URL, signal: AbortSignal, headers: Record<string, string>): Promise<Response> {
  try {
    return await outboundRequest(url, { method: 'GET', headers, signal });
  } catch (err) {
    if (err instanceof OutboundBlockedError) {
      if (err.kind === 'private') throw new UnsafeUrlError('That host resolves to a private or local network address');
      throw new Error(`Could not resolve ${err.host}`);
    }
    throw err;
  }
}

export async function safeRequest(rawUrl: string, opts: SafeRequestOptions): Promise<SafeResponse> {
  const maxRedirects = opts.maxRedirects ?? 4;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs);
  try {
    let url = parsePublicUrl(rawUrl);
    for (let hop = 0; ; hop++) {
      const res = await requestHop(url, controller.signal, { accept: opts.accept ?? '*/*', ...(opts.headers ?? {}), 'user-agent': opts.userAgent ?? USER_AGENT });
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
