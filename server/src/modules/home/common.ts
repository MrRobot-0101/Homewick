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
 * GET a JSON document from an external provider. Uses `globalThis.fetch` at
 * call time (so tests can stub it), or the data relay when HOMEWICK_DATA_PROXY
 * is set (core/data-proxy), times out, and throws on any failure — callers
 * decide what the fallback is.
 */
export async function fetchJson(url: string, timeoutMs = 8_000, opts: { userAgent?: string } = {}): Promise<unknown> {
  const res = await dataFetch(url, {
    headers: { accept: 'application/json', 'user-agent': opts.userAgent ?? USER_AGENT },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new ProviderError(res.status, url);
  return (await res.json()) as unknown;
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

/** Log a provider hiccup without ever throwing. */
export function warn(app: FastifyInstance, what: string, err: unknown): void {
  let detail = err instanceof Error ? err.message : String(err);
  // Node's fetch hides the real reason (ENOTFOUND, ECONNREFUSED…) in `cause`.
  const cause = err instanceof Error ? (err.cause as { code?: unknown; message?: unknown } | undefined) : undefined;
  if (cause && (typeof cause.code === 'string' || typeof cause.message === 'string')) detail += ` (${String(cause.code ?? cause.message)})`;
  app.log.warn({ err: detail }, what);
}

/** The provider's host and the plain reason (timeout, refused, HTTP 503), for the admin's Integrations page. Never a key. */
export function failureReason(err: unknown): string {
  if (err instanceof ProviderError) return err.message;
  const e = err as { name?: string; message?: string; cause?: { code?: unknown } } | null;
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return 'it took too long to answer';
  const code = e?.cause && typeof e.cause.code === 'string' ? e.cause.code : null;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return "the address couldn't be found (no internet connection?)";
  if (code === 'ECONNREFUSED' || code === 'ECONNRESET') return 'the connection was refused';
  return e?.message ? String(e.message).slice(0, 160) : 'unknown error';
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
