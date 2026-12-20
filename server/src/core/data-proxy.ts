/**
 * The data relay (HOMEWICK_DATA_PROXY): how a household with no direct internet (Homewick Cloud) reaches the public
 * data services its home screen uses: the weather forecast (MET Norway, Open-Meteo), place and postcode search
 * (Open-Meteo geocoding, postcodes.io), bank holidays (GOV.UK) and council bin days (built-in councils and the
 * council helper).
 *
 * The host runs a CONNECT-only proxy that allows port 443 of those services and nothing else, and the engine gives
 * the household `HOMEWICK_DATA_PROXY=http://<gateway>:<port>`. When it is set, those requests are tunnelled through
 * it; when it is not (every self-hosted server), they connect directly exactly as before. Only a plain
 * `http://host:port` address is accepted: anything else is ignored (and logged once), so a mistyped value cannot send
 * requests somewhere unexpected.
 */
import type { FastifyInstance } from 'fastify';
import { networkGuardActive } from './demo.js';
import { outboundRequest } from './outbound.js';

/** The relay's address as `http://host:port`, or null when unset or not exactly that form. */
export function dataProxy(raw: string | undefined = process.env.HOMEWICK_DATA_PROXY): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' || !u.hostname || !u.port || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
    return `http://${u.host}`;
  } catch {
    return null;
  }
}

/** True when the variable is set to something but `dataProxy` would ignore it (so the server can say so). */
export const dataProxyIgnored = (raw: string | undefined = process.env.HOMEWICK_DATA_PROXY): boolean => Boolean(raw?.trim()) && dataProxy(raw) === null;

let warned = false;

/** Say once per process that the variable was set but ignored. */
export function warnIfDataProxyIgnored(app: FastifyInstance): void {
  if (warned || !dataProxyIgnored()) return;
  warned = true;
  app.log.warn('HOMEWICK_DATA_PROXY is not an http://host:port address; weather, postcodes, bank holidays and bin days connect directly');
}

/**
 * The proxy variables for a child process that makes its own requests (the council helper, Python `requests`), or
 * nothing when no relay is set. Only https goes through the relay (it only allows port 443); `no_proxy` keeps local
 * addresses, such as a browser helper on the household's network, direct.
 */
export function dataProxyEnv(noProxyHosts: string[] = []): Record<string, string> {
  const proxy = dataProxy();
  if (!proxy) return {};
  const noProxy = ['localhost', '127.0.0.1', '::1', ...noProxyHosts.filter(Boolean)].join(',');
  return { HTTPS_PROXY: proxy, https_proxy: proxy, NO_PROXY: noProxy, no_proxy: noProxy };
}

const MAX_REDIRECTS = 5;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

function headersOf(init: RequestInit | undefined): Record<string, string> {
  return Object.fromEntries(new Headers(init?.headers ?? {}).entries());
}

function bodyOf(init: RequestInit | undefined, headers: Record<string, string>): string | undefined {
  const body = init?.body;
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) {
    headers['content-type'] ??= 'application/x-www-form-urlencoded;charset=UTF-8';
    return body.toString();
  }
  throw new TypeError('Only text bodies can be sent through the data relay');
}

/**
 * `fetch` for the data services. Without a relay it is `globalThis.fetch`, looked up at call time (so tests and the
 * demo's network guard, which answers these hosts with made-up data, are honoured). With one, the request is
 * tunnelled through it (https only), following up to five redirects, each one sent through the relay again.
 */
export async function dataFetch(input: string | URL, init?: RequestInit): Promise<Response> {
  const proxy = dataProxy();
  if (!proxy || networkGuardActive()) return globalThis.fetch(input, init);
  let url = new URL(String(input));
  let method = (init?.method ?? 'GET').toUpperCase();
  const headers = headersOf(init);
  let body = bodyOf(init, headers);
  for (let hop = 0; ; hop++) {
    const res = await outboundRequest(url, { method, headers: { ...headers }, body, signal: init?.signal ?? undefined, proxy });
    if (!REDIRECTS.has(res.status) || init?.redirect === 'manual') return res;
    await res.body?.cancel().catch(() => undefined);
    const location = res.headers.get('location');
    if (init?.redirect === 'error' || !location) throw new TypeError(`Redirect from ${url.host} not followed`);
    if (hop >= MAX_REDIRECTS) throw new TypeError(`Too many redirects from ${url.host}`);
    url = new URL(location, url);
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
      method = 'GET';
      body = undefined;
      delete headers['content-type'];
    }
  }
}
