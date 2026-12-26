/**
 * Shared parts of the council address-list resolvers: a bounded, strict fetch and the checks every list must pass.
 * A resolver only ever asks its own council's host; nothing it learns is logged (no postcode, address, number or reply).
 */
import { readCapped } from '../../common.js';
import { LookupFailure, type FetchFn } from '../types.js';

export const RESOLVER_TIMEOUT_MS = 10_000;
/** More text than any council's list of one postcode's addresses. */
export const MAX_REPLY_CHARS = 400_000;
export const MAX_ADDRESSES = 300;
export const MAX_LABEL = 160;

export interface ListRequest {
  /** Must be https on exactly this host: a resolver refuses to ask anywhere else. */
  host: string;
  url: string;
  method: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

/** One request, one answer: no retries, a timeout, and a bounded body. Failures are `LookupFailure`s with no text from the council. */
export async function fetchCouncilText(fetch: FetchFn, req: ListRequest): Promise<string> {
  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    throw new LookupFailure('changed', 'bad address');
  }
  if (url.protocol !== 'https:' || url.hostname !== req.host) throw new LookupFailure('changed', 'wrong host');
  let res: Response;
  try {
    res = await fetch(url.href, {
      method: req.method,
      headers: { 'user-agent': 'Homewick (+https://homewick.app/)', ...req.headers },
      ...(req.body === undefined ? {} : { body: req.body }),
      redirect: 'error',
      signal: AbortSignal.timeout(RESOLVER_TIMEOUT_MS),
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    throw new LookupFailure(name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'site', name || 'network');
  }
  if (!res.ok) throw new LookupFailure(res.status === 429 ? 'rate_limit' : res.status === 400 || res.status === 404 ? 'address' : 'site', `HTTP ${res.status}`);
  let text: string | null;
  try {
    // At most three bytes of UTF-8 to a character, so anything within the limit below is read whole.
    text = await readCapped(res, MAX_REPLY_CHARS * 3);
  } catch {
    throw new LookupFailure('site', 'unreadable');
  }
  if (text === null || text.length > MAX_REPLY_CHARS) throw new LookupFailure('changed', 'reply too large');
  return text;
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new LookupFailure('changed', 'not json');
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A label that is a short, single, printable line; null when it is anything else. */
export function singleLine(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  // eslint-disable-next-line no-control-regex
  if (s === '' || s.length > MAX_LABEL || /[\u0000-\u001f\u007f\u2028\u2029]/.test(s)) return null;
  return s;
}
