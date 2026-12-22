import type { ApiError } from '@homewick/shared';
import { noteAnswer, savedAtOf } from './freshness';

export class ApiRequestError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    /** The whole error body, for errors that carry more than a message (e.g. `conflict` on a 409 edit_conflict). */
    public data?: unknown,
  ) {
    super(message);
  }
}

/** Extra options for the offline outbox (lib/outbox): its request id header, and a time limit. */
export interface RequestOptions {
  headers?: Record<string, string>;
  /** Give up after this long (the request then counts as "no connection"). */
  timeoutMs?: number;
}

/**
 * Lays changes still waiting in the outbox over what the server (or the offline cache) answered, so they
 * stay on screen until they are sent. Set by lib/outbox; reads only.
 */
let responseOverlay: ((path: string, data: unknown) => unknown) | null = null;
export function setResponseOverlay(fn: ((path: string, data: unknown) => unknown) | null): void {
  responseOverlay = fn;
}

async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: { ...opts.headers } };
  if (body instanceof FormData) {
    init.body = body;
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  const timer = opts.timeoutMs ? new AbortController() : null;
  const stop = timer ? setTimeout(() => timer.abort(), opts.timeoutMs) : undefined;
  if (timer) init.signal = timer.signal;
  let res: Response;
  try {
    res = await fetch(path, init);
  } catch {
    clearTimeout(stop);
    // Changes that are not kept for later (anything to do with money, PINs, devices, settings, uploads or
    // deleting things) say plainly that they need a connection, and that nothing changed.
    if (method !== 'GET') throw new ApiRequestError(0, 'offline', 'You’re offline. Nothing was changed.');
    throw new ApiRequestError(0, 'offline', "Can't reach Homewick — check your connection");
  }
  clearTimeout(stop);
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = undefined;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    const err = data as ApiError | undefined;
    if (res.status === 401 && err?.error === 'unauthenticated') window.dispatchEvent(new Event('homewick:unauthenticated'));
    throw new ApiRequestError(res.status, err?.error ?? 'error', err?.message ?? `Request failed (${res.status})`, data);
  }
  if (method === 'GET' && data !== undefined) noteAnswer(path, savedAtOf(res.headers));
  if (method === 'GET' && responseOverlay) return responseOverlay(path, data) as T;
  return data as T;
}

/** Any request, with extra headers or a time limit. Used by the outbox; features use `api`. */
export const apiRequest = <T>(method: string, path: string, body?: unknown, opts?: RequestOptions) => request<T>(method, path, body, opts);

/** Same-origin JSON client. Paths start with "/api/…". Throws ApiRequestError with a human `message`. */
export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  patch: <T>(path: string, body?: unknown) => request<T>('PATCH', path, body ?? {}),
  put: <T>(path: string, body?: unknown) => request<T>('PUT', path, body ?? {}),
  delete: <T = { ok: true }>(path: string) => request<T>('DELETE', path),
  /** multipart upload */
  upload: <T>(path: string, form: FormData) => request<T>('POST', path, form),
};

/** Build a query string, skipping null/undefined. */
export function qs(params: Record<string, string | number | boolean | null | undefined>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== '') p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
}
