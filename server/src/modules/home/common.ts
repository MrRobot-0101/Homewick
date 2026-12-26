import type { FastifyInstance } from 'fastify';
import { dataFetch } from '../../core/data-proxy.js';
import { isIsoDate } from '../../core/util.js';

/** A provider answered, but not with a 2xx. `status` lets callers treat 404 as "no such thing". */
export class ProviderError extends Error {
  constructor(
    public status: number,
    url: string,
  ) {
    super(`HTTP ${status} from ${new URL(url).host}`);
  }
}

const USER_AGENT = 'Homewick (+https://homewick.app/)';

/**
 * GET (or, given a body, POST for) a JSON document from an external provider. Uses `globalThis.fetch` at
 * call time (so tests can stub it), or the data relay when HOMEWICK_DATA_PROXY
 * is set (core/data-proxy), times out, and throws on any failure — callers
 * decide what the fallback is.
 */
export async function fetchJson(url: string, timeoutMs = 8_000, opts: { userAgent?: string; body?: unknown } = {}): Promise<unknown> {
  const res = await dataFetch(url, {
    headers: { accept: 'application/json', 'user-agent': opts.userAgent ?? USER_AGENT, ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}) },
    // With a body it is a POST (a lookup of many things at once); otherwise a GET.
    ...(opts.body !== undefined ? { method: 'POST', body: JSON.stringify(opts.body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new ProviderError(res.status, url);
  return readJson(res);
}

/** Far more than any of these providers sends, counted after decompression. */
export const MAX_REPLY_BYTES = 2 * 1024 * 1024;

/** A reply's body as text. Null when it is longer than `max` bytes: reading stops there. */
export async function readCapped(res: Response, max: number): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** A provider's JSON reply, read no further than MAX_REPLY_BYTES. */
export async function readJson(res: Response): Promise<unknown> {
  const text = await readCapped(res, MAX_REPLY_BYTES);
  if (text === null) throw new Error('Unexpected reply: too large');
  return JSON.parse(text) as unknown;
}

const tzOk = new Map<string, boolean>();

/** The household timezone, or UTC when the stored value is not a usable IANA name. */
export function safeTimezone(tz: unknown): string {
  if (typeof tz !== 'string' || !tz) return 'UTC';
  let ok = tzOk.get(tz);
  if (ok === undefined) {
    try {
      new Intl.DateTimeFormat('en-GB', { timeZone: tz });
      ok = true;
    } catch {
      ok = false;
    }
    tzOk.set(tz, ok);
  }
  return ok ? tz : 'UTC';
}

/** "YYYY-MM-DD" that is also a real calendar day (rejects 2026-02-30). */
export function isRealDate(value: unknown): value is string {
  if (typeof value !== 'string' || !isIsoDate(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Why a request to an outside service failed, in a fixed vocabulary that says nothing about what was asked for. */
export type FailureKind = 'timeout' | 'offline' | 'refused' | 'throttled' | 'unavailable' | 'rejected' | 'unreadable' | 'unknown';

const causeOf = (err: unknown): { code?: unknown } | undefined => (err instanceof Error ? (err.cause as { code?: unknown } | undefined) : undefined);

/** Sort a failure into a kind: from the HTTP status or the network error code only, never from message text. */
export function failureKind(err: unknown): FailureKind {
  if (err instanceof ProviderError) {
    if (err.status === 429) return 'throttled';
    if (err.status >= 500) return 'unavailable';
    return 'rejected';
  }
  const e = err as { name?: string; code?: unknown } | null;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'timeout';
  if (err instanceof SyntaxError) return 'unreadable';
  const c = causeOf(err)?.code;
  const code = typeof c === 'string' ? c : typeof e?.code === 'string' ? e.code : '';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || code === 'ENETUNREACH' || code === 'EHOSTUNREACH') return 'offline';
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') return 'refused';
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT' || code === 'UND_ERR_HEADERS_TIMEOUT') return 'timeout';
  // Node's fetch says only "fetch failed" when it never got an answer at all.
  if (err instanceof TypeError && /fetch failed/i.test(err.message)) return 'offline';
  if (err instanceof Error && /^(Unexpected|Geocoding provider)/.test(err.message)) return 'unreadable';
  return 'unknown';
}

/**
 * Take out of a piece of text anything that could identify a household before it is logged or shown to an admin:
 * web addresses (which carry the postcode or coordinates), postcodes, coordinates, long numbers (property
 * references) and anything that looks like a key. Plain words stay, so the message is still useful.
 */
export function scrub(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, '[address]')
    .replace(/\b(api[_-]?key|apikey|key|token|secret|password)=\S+/gi, '$1=[hidden]')
    .replace(/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/gi, '[postcode]')
    .replace(/-?\d{1,3}\.\d{3,}/g, '[number]')
    .replace(/\b\d{6,}\b/g, '[number]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[hidden]')
    .slice(0, 160);
}

/**
 * Log a provider hiccup without ever throwing. Only the failing step, the kind of failure and the host's name
 * are logged: never the request address, what was asked for, or what the provider replied.
 */
export function warn(app: FastifyInstance, what: string, err: unknown): void {
  const kind = failureKind(err);
  const code = causeOf(err)?.code;
  const detail = err instanceof ProviderError ? err.message : typeof code === 'string' ? code : kind === 'unknown' && err instanceof Error ? scrub(err.message) : '';
  app.log.warn({ failure: kind, ...(detail ? { detail } : {}) }, what);
}

/** The provider's host and the plain reason (timeout, refused, HTTP 503), for the admin's Integrations page. Never a key, address or reply. */
export function failureReason(err: unknown): string {
  if (err instanceof ProviderError) return err.message;
  switch (failureKind(err)) {
    case 'timeout':
      return 'it took too long to answer';
    case 'offline':
      return "the address couldn't be found (no internet connection?)";
    case 'refused':
      return 'the connection was refused';
    case 'throttled':
      return 'it is asking us to slow down';
    case 'unavailable':
      return 'it is not working just now';
    case 'unreadable':
      return 'it gave an answer Homewick could not read';
    default: {
      const e = err as { message?: string } | null;
      return e?.message ? scrub(String(e.message)) : 'unknown error';
    }
  }
}

/** Tell the Integrations page how an outside service did. Never throws. */
export function reportHealth(app: FastifyInstance, name: string, ok: boolean, message: string | null, detail?: Record<string, string | number | boolean | null>): void {
  try {
    app.services.health?.report(name, { status: ok ? 'ok' : 'error', ok, message, verified: false, detail });
  } catch {
    /* health reporting must never break a request */
  }
}

/** First value of a query-string parameter (Fastify gives an array when it is repeated). */
export function queryString(query: unknown, key: string): string | undefined {
  if (!isRecord(query)) return undefined;
  const v = query[key];
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && typeof v[0] === 'string') return v[0];
  return undefined;
}
