/**
 * Where Ember is allowed to send requests, and the one function that sends them.
 *
 * - The big cloud providers have fixed addresses: an admin cannot point an API key somewhere else.
 * - Local providers (Ollama, LM Studio, a custom server marked local) must be on the household's own
 *   network: loopback, private ranges or Tailscale's 100.64.0.0/10. Link-local addresses (cloud
 *   metadata), multicast and Homewick's own port are refused.
 * - A custom provider marked cloud must be a public https host.
 * - The name is looked up once per request, and the connection goes to the very addresses that were
 *   checked: a name that answers differently a moment later cannot move it (core/outbound.ts).
 * - Requests only go to fixed paths under the configured base URL, never follow redirects, have a
 *   timeout and a size cap, and errors never repeat the key.
 */
import { lookup } from 'node:dns/promises';
import net from 'node:net';
import type { EmberProviderKind, EmberProviderLocation } from '@homewick/shared';
import { outboundRequest, viaEnvProxy } from '../../../core/outbound.js';
import { isPrivateAddress } from '../../discover/safeFetch.js';
import { PROVIDER_CATALOG } from './catalog.js';
import { ProviderError, providerErrorFromStatus } from './types.js';

export class EndpointError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EndpointError';
  }
}

function ipv4(ip: string): number[] | null {
  const parts = ip.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? parts : null;
}

/** Cloud metadata services that sit inside the private ranges below. No home device or Tailscale node has these addresses. */
const METADATA_ADDRESSES: ReadonlySet<string> = new Set(['100.100.100.200', 'fd00:ec2::254', 'fd20:ce::254', 'fd00:c1::a9fe:a9fe']);

/** On the household's own network, and not a special address that must never be reached. */
export function isHouseholdAddress(ip: string): boolean {
  if (METADATA_ADDRESSES.has(ip.toLowerCase().replace(/^::ffff:/, '').replace(/%.*$/, ''))) return false;
  const v4 = ipv4(ip.startsWith('::ffff:') ? ip.slice(7) : ip);
  if (v4) {
    const [a, b] = v4;
    if (a === 127) return true;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // Tailscale / CGNAT
    return false; // 0.0.0.0, 169.254 (metadata), multicast, public…
  }
  if (net.isIP(ip) === 6) {
    const lower = ip.toLowerCase();
    if (lower === '::1') return true;
    if (/^f[cd][0-9a-f]{2}:/.test(lower)) return true; // unique local fc00::/7
    return false; // link-local fe80::, multicast, public…
  }
  return false;
}

export interface EndpointCheck {
  kind: EmberProviderKind;
  location: EmberProviderLocation;
  baseUrl: string;
  /** Homewick's own port, refused on loopback. */
  ownPort?: number;
  /** Test seam for name resolution. */
  resolve?: (host: string) => Promise<string[]>;
}

const defaultResolve = async (host: string): Promise<string[]> => (await lookup(host, { all: true })).map((a) => a.address);

/** The location a provider really has: fixed for the catalogue's cloud providers. */
export function locationFor(kind: EmberProviderKind, requested: EmberProviderLocation | undefined): EmberProviderLocation {
  const info = PROVIDER_CATALOG[kind];
  if (!info.baseUrlEditable) return 'cloud';
  if (kind === 'custom') return requested ?? 'local';
  return 'local';
}

/** The base URL a provider really uses: fixed for the catalogue's cloud providers. Static checks only. */
export function normaliseBaseUrl(kind: EmberProviderKind, location: EmberProviderLocation, raw: string | undefined): string {
  const info = PROVIDER_CATALOG[kind];
  if (!info.baseUrlEditable) return info.defaultBaseUrl;
  const text = (raw ?? '').trim() || info.defaultBaseUrl;
  if (!text) throw new EndpointError('Enter the address of the server, for example http://192.168.1.20:11434/v1');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new EndpointError('That is not a valid address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new EndpointError('Only http and https addresses can be used.');
  if (url.username || url.password) throw new EndpointError('Put the key in the key box, not in the address.');
  if (url.search || url.hash) throw new EndpointError('The address cannot contain ? or #.');
  if (location === 'cloud' && url.protocol !== 'https:') throw new EndpointError('A cloud service must use https, so the key is never sent in the clear.');
  return url.toString().replace(/\/+$/, '');
}

/** Full check, including where the host name points. Run when saving and before every request. */
export async function checkEndpoint(input: EndpointCheck): Promise<URL> {
  return (await resolveEndpoint(input)).url;
}

/** `checkEndpoint`, with the addresses it checked: the only ones the request may connect to. Null for a fixed cloud host. */
async function resolveEndpoint(input: EndpointCheck): Promise<{ url: URL; addresses: string[] | null }> {
  const base = normaliseBaseUrl(input.kind, input.location, input.baseUrl);
  const url = new URL(base);
  const info = PROVIDER_CATALOG[input.kind];
  if (!info.baseUrlEditable) return { url, addresses: null }; // fixed, well-known host
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const resolve = input.resolve ?? defaultResolve;
  let addresses: string[];
  if (net.isIP(host)) addresses = [host];
  else if (host === 'localhost') addresses = ['127.0.0.1', '::1'];
  else {
    try {
      addresses = await resolve(host);
    } catch {
      throw new EndpointError(`Could not find ${host} on the network.`);
    }
    if (!addresses.length) throw new EndpointError(`Could not find ${host} on the network.`);
  }
  if (input.location === 'local') {
    if (!addresses.every(isHouseholdAddress)) {
      throw new EndpointError('A local provider must be on your own network (for example 192.168.x.x, 10.x.x.x or this computer).');
    }
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (input.ownPort && port === input.ownPort && addresses.some((a) => a.startsWith('127.') || a === '::1')) {
      throw new EndpointError('That is Homewick itself, not an AI server.');
    }
  } else if (addresses.some((a) => isPrivateAddress(a))) {
    throw new EndpointError('A cloud provider must be a public address. Mark it as local if it runs on your own network.');
  }
  return { url, addresses };
}

export interface ProviderRequest {
  check: EndpointCheck;
  /** Fixed path under the base URL, e.g. "/chat/completions". */
  path: string;
  method: 'GET' | 'POST';
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  signal?: AbortSignal;
  /** Secrets to scrub from any error text. */
  secrets: string[];
}

/** Largest non-streamed response body read. */
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
/** As much of an error answer as is read, for its message. */
const MAX_ERROR_BYTES = 8 * 1024;

export function scrub(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 4) out = out.split(s).join('[key]');
  return out.replace(/(sk|key|token)[-_][A-Za-z0-9_-]{12,}/gi, '[key]');
}

/** Send one request to a provider. Throws ProviderError (never with the key in it). */
export async function providerFetch(req: ProviderRequest): Promise<Response> {
  let base: URL;
  let addresses: string[] | null;
  try {
    ({ url: base, addresses } = await resolveEndpoint(req.check));
  } catch (err) {
    throw new ProviderError('unsafe_endpoint', err instanceof Error ? err.message : 'That address cannot be used.');
  }
  const url = `${base.toString().replace(/\/+$/, '')}${req.path}`;
  const timeout = AbortSignal.timeout(req.timeoutMs);
  const signal = req.signal ? AbortSignal.any([req.signal, timeout]) : timeout;
  const init = {
    method: req.method,
    headers: { 'content-type': 'application/json', accept: 'application/json', ...req.headers },
    body: req.body === undefined ? undefined : JSON.stringify(req.body),
    signal,
  };
  let res: Response;
  try {
    if (addresses) {
      const checked = addresses.map((address) => ({ address }));
      const local = req.check.location === 'local';
      res = await outboundRequest(new URL(url), {
        ...init,
        // fetch adds one by itself; this path does not, and some firewalls refuse a request without one.
        headers: { 'user-agent': 'Homewick (+https://homewick.app/)', ...init.headers },
        resolver: async () => checked,
        ...(local ? { allowAddress: isHouseholdAddress } : {}),
        // A cloud service may only be reachable through the server's own proxy setting, which then does the connecting.
        ownConnection: local || !viaEnvProxy(),
      });
    } else res = await fetch(url, { ...init, redirect: 'error' });
  } catch (err) {
    if (req.signal?.aborted) throw new ProviderError('aborted', 'Stopped.');
    if (timeout.aborted) throw new ProviderError('timeout', 'The provider took too long to answer.');
    const code = (err as { code?: unknown } | null)?.code;
    const msg = err instanceof Error ? scrub(typeof code === 'string' ? code : err.message, req.secrets) : '';
    throw new ProviderError('unreachable', `Could not reach the provider${msg ? ` (${msg})` : ''}.`);
  }
  // Never followed: the new address has not been checked, and the key would go with it.
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderError('unreachable', 'Could not reach the provider (it sent the request on to another address).');
  }
  if (!res.ok) {
    let detail = '';
    try {
      const text = (await readStart(res, MAX_ERROR_BYTES)).slice(0, 2000);
      const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
      const raw = typeof parsed.error === 'string' ? parsed.error : (parsed.error?.message ?? parsed.message ?? '');
      detail = scrub(String(raw), req.secrets).slice(0, 200);
    } catch {
      /* not JSON */
    }
    throw providerErrorFromStatus(res.status, detail);
  }
  return res;
}

/** The first part of a body. The rest is never read. */
async function readStart(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < max) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    chunks.push(value);
  }
  void reader.cancel().catch(() => undefined);
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}

/** Read a JSON body with a size cap. */
export async function readJson<T>(res: Response, secrets: string[]): Promise<T> {
  const text = await readCapped(res, MAX_RESPONSE_BYTES);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderError('server', scrub('The provider sent an answer Homewick could not read.', secrets));
  }
}

async function readCapped(res: Response, max: number): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw new ProviderError('server', 'The provider sent too much data.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Is this answer one piece of JSON, or a stream? Told from how the body starts, because some servers and proxies label
 * a stream as JSON, or the other way round. The response returned still has its whole body to read.
 */
export async function isWholeJson(res: Response): Promise<{ whole: boolean; res: Response }> {
  if (!res.body) return { whole: false, res };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const seen: Uint8Array[] = [];
  let start = '';
  let size = 0;
  while (!start && size < 64 * 1024) {
    const { done, value } = await reader.read();
    if (done) break;
    seen.push(value);
    size += value.byteLength;
    start = decoder.decode(value, { stream: true }).trimStart();
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(c) {
      const next = seen.shift();
      if (next) return c.enqueue(next);
      const { done, value } = await reader.read();
      if (done) c.close();
      else c.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return { whole: start.startsWith('{'), res: new Response(body, { status: res.status, headers: res.headers }) };
}

/** Server-sent events from a streamed response: yields each `data:` payload. Capped in total size. */
export async function* sseEvents(res: Response, maxBytes = 8 * 1024 * 1024): AsyncGenerator<string> {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  // The event not yet finished, in the pieces it came in, and its last few characters: only new text is searched,
  // so a long event sent in small pieces is not read over and over.
  let pieces: string[] = [];
  let end = '';
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new ProviderError('server', 'The provider sent too much data.');
      const text = decoder.decode(value, { stream: true });
      const probe = end + text;
      pieces.push(text);
      end = probe.slice(-3);
      // The blank line that ends an event is at most four characters, so it cannot reach further back than that.
      if (!/\r?\n\r?\n/.test(probe)) continue;
      let buffer = pieces.join('');
      let index: number;
      while ((index = buffer.search(/\r?\n\r?\n/)) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index).replace(/^\r?\n\r?\n/, '');
        const data = block
          .split(/\r?\n/)
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) yield data;
      }
      pieces = [buffer];
      end = buffer.slice(-3);
    }
    const tail = pieces.join('').trim();
    if (tail.startsWith('data:')) yield tail.slice(5).trim();
  } finally {
    // Left early (an error part-way, or the last event seen): the provider need not go on.
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
