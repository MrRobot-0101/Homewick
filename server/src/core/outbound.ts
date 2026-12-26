/**
 * Every request the server makes to an address someone typed in goes through here.
 *
 * Two things live in this file so that no module has to write them again:
 *
 *  - ONE address classifier (`isPrivateAddress`): the single answer to "may the server connect to this
 *    address?". Only ordinary public addresses pass. Loopback, private, link-local, carrier-grade NAT,
 *    cloud metadata, multicast and reserved ranges are refused, and so are the IPv6 forms that hide an
 *    IPv4 address (mapped, compatible, NAT64, 6to4, Teredo).
 *
 *  - ONE guarded request (`outboundRequest`): it resolves the name once, checks every address it got and
 *    then connects to exactly those addresses. The socket is never allowed to look the name up again, so a
 *    DNS server that answers differently the second time cannot move the connection somewhere private.
 *
 * Callers keep their own rules (which schemes, which ports, how many redirects, how big a body) and call
 * `outboundRequest` once per hop, so every redirect is checked from scratch.
 */
import type dns from 'node:dns';
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import { PassThrough, Readable, pipeline } from 'node:stream';
import zlib from 'node:zlib';
import { DemoNetworkBlockedError, networkGuardActive } from './demo.js';

/* ───────────────────────────── The classifier ───────────────────────────── */

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map((x) => (/^\d{1,3}$/.test(x) ? Number(x) : NaN));
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  return (
    a === 0 || // "this network"
    a === 10 || // private
    a === 127 || // loopback
    (a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
    (a === 169 && b === 254) || // link-local, cloud metadata
    (a === 172 && b >= 16 && b <= 31) || // private
    (a === 192 && b === 168) || // private
    (a === 192 && b === 0) || // protocol assignments and documentation
    (a === 192 && b === 88 && c === 99) || // 6to4 relay
    (a === 198 && (b === 18 || b === 19)) || // benchmarking
    (a === 198 && b === 51 && c === 100) || // documentation
    (a === 203 && b === 0 && c === 113) || // documentation
    a >= 224 // multicast, reserved, broadcast
  );
}

/** The eight 16-bit groups of an IPv6 address in any spelling ("::", embedded IPv4, leading zeros); null when it is not one. */
export function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/%.*$/, '');
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const p = v4.slice(1).map(Number);
    if (p.some((n) => n > 255)) return null;
    text = `${text.slice(0, v4.index)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const part = (h: string) => (h ? h.split(':') : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/** True for any address that is not an ordinary public internet address. Anything that is not an address at all counts as private. */
export function isPrivateAddress(address: string): boolean {
  const ip = String(address).replace(/^\[|\]$/g, '').toLowerCase();
  const kind = net.isIP(ip.replace(/%.*$/, ''));
  if (kind === 4) return ipv4Private(ip);
  if (kind !== 6) return true;
  const g = ipv6Groups(ip);
  if (!g) return true;
  // Only global unicast (2000::/3) is public. That alone shuts out ::/96 and ::ffff:0:0/96 (IPv4 inside
  // IPv6, however it is written), 64:ff9b::/96 (NAT64), fc00::/7, fe80::/10, fec0::/10, multicast, :: and ::1.
  if ((g[0] & 0xe000) !== 0x2000) return true;
  if (g[0] === 0x2002) return true; // 6to4: an IPv4 address in disguise
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return true; // documentation, Teredo
  if (g[0] === 0x3fff && g[1] <= 0x0fff) return true; // documentation (3fff::/20)
  return false;
}

/** The host of a URL without IPv6 brackets or a trailing dot, lower case. */
export const hostOf = (url: URL): string => url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '').toLowerCase();

/* ───────────────────────────── Refusals ───────────────────────────── */

export type OutboundBlock = 'private' | 'unresolved';

/** The address is not one the server may connect to (`private`), or the name did not resolve (`unresolved`). */
export class OutboundBlockedError extends Error {
  constructor(
    readonly kind: OutboundBlock,
    readonly host: string,
  ) {
    super(kind === 'private' ? 'That host is, or resolves to, a private or local network address' : `Could not resolve ${host}`);
    this.name = 'OutboundBlockedError';
  }
}

/**
 * Some installs (and this project's build sandbox) can only reach the internet through an HTTPS proxy
 * that resolves names itself, so a local DNS lookup fails for every host. When Node has been told to use
 * that proxy (`NODE_USE_ENV_PROXY=1` plus `HTTPS_PROXY`), a failed lookup is not fatal.
 */
export function viaEnvProxy(): boolean {
  return process.env.NODE_USE_ENV_PROXY === '1' && Boolean(process.env.HTTPS_PROXY || process.env.https_proxy);
}

/**
 * Would the environment proxy carry this request? Node sends https: through `HTTPS_PROXY` and http: through
 * `HTTP_PROXY`, and connects directly to what `NO_PROXY` names (a port on an entry is not looked at).
 */
function proxiedByEnv(url: URL): boolean {
  const env = process.env;
  if (!viaEnvProxy() || (url.protocol === 'http:' && !(env.http_proxy || env.HTTP_PROXY))) return false;
  const host = hostOf(url);
  return !(env.no_proxy || env.NO_PROXY || '')
    .split(/[,\s]+/)
    .filter(Boolean)
    .some((entry) => {
      const name = entry.toLowerCase().replace(/:\d+$/, '').replace(/^\*?\./, '');
      return name === '*' || host === name || host.endsWith(`.${name}`);
    });
}

/* ───────────────────────────── Resolving and pinning ───────────────────────────── */

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (host: string) => Promise<{ address: string; family?: number }[]>;

const defaultResolver: Resolver = (host) => dnsLookup(host, { all: true, verbatim: true });

/**
 * Resolve `host` once and refuse it when ANY answer is non-public (unless private addresses are allowed, or the
 * caller's own `allowAddress` rule decides). A literal address needs no lookup. Throws `OutboundBlockedError`.
 */
export async function resolveChecked(host: string, opts: { allowPrivate?: boolean; allowAddress?: (address: string) => boolean; resolver?: Resolver } = {}): Promise<ResolvedAddress[]> {
  const refused = (address: string): boolean => (opts.allowAddress ? !opts.allowAddress(address) : !opts.allowPrivate && isPrivateAddress(address));
  const bare = host.replace(/^\[|\]$/g, '');
  const literal = net.isIP(bare);
  if (literal) {
    if (refused(bare)) throw new OutboundBlockedError('private', bare);
    return [{ address: bare, family: literal as 4 | 6 }];
  }
  let answers: { address: string; family?: number }[];
  try {
    answers = await (opts.resolver ?? defaultResolver)(bare);
  } catch {
    throw new OutboundBlockedError('unresolved', bare);
  }
  if (!answers.length) throw new OutboundBlockedError('unresolved', bare);
  if (answers.some((a) => refused(a.address))) throw new OutboundBlockedError('private', bare);
  return answers.map((a) => ({ address: a.address, family: (net.isIP(a.address) === 6 ? 6 : 4) as 4 | 6 }));
}

type LookupCallback = (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void;

/** A socket resolver that only ever answers with the addresses already checked. It never asks DNS. */
export function pinnedLookup(addresses: ResolvedAddress[]): (hostname: string, options: dns.LookupOptions | number | undefined, callback: LookupCallback) => void {
  return (_hostname, options, callback) => {
    const asked = typeof options === 'object' && options ? options.family : options;
    const want = asked === 'IPv4' ? 4 : asked === 'IPv6' ? 6 : Number(asked) || 0;
    const all = typeof options === 'object' && options ? Boolean(options.all) : false;
    const usable = want ? addresses.filter((a) => a.family === want) : addresses;
    const list = usable.length ? usable : addresses;
    if (all) return callback(null, list.map((a) => ({ address: a.address, family: a.family })));
    callback(null, list[0].address, list[0].family);
  };
}

/**
 * A socket resolver for code that opens its own connections (a library given an `https.Agent`): it resolves the
 * name once, refuses it when any answer is non-public, and hands the connection those same answers.
 */
export function guardedLookup(hostname: string, options: dns.LookupOptions | number | undefined, callback: LookupCallback): void {
  resolveChecked(hostname).then(
    (addresses) => pinnedLookup(addresses)(hostname, options, callback),
    (err: unknown) => callback(Object.assign(new Error(err instanceof Error ? err.message : 'address is not public'), { code: 'EHOMEWICKBLOCKED' })),
  );
}

/* ───────────────────────────── The request ───────────────────────────── */

export interface OutboundInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /**
   * Allow loopback and private addresses. Only for a target an admin chose on purpose on their own server
   * (Home Assistant on the home network). Never set it for an address a visitor or a feed can influence.
   */
  allowPrivate?: boolean;
  /**
   * The caller's own rule for which addresses may be reached, used instead of "public only" (and of `allowPrivate`).
   * Every answer must pass, and the connection only goes to those answers. For a target that must be on the home
   * network but never a link-local or cloud metadata address (a local AI server).
   */
  allowAddress?: (address: string) => boolean;
  /**
   * Open a new connection straight to the checked addresses. Without it, a connection another caller left open to
   * the same name (checked by that caller's rule, not this one) can be used again, and an environment proxy is honoured.
   */
  ownConnection?: boolean;
  /** Answers name lookups (tests). Defaults to the system resolver. */
  resolver?: Resolver;
  /**
   * Reach an https:// host through a CONNECT proxy (`http://host:port`) instead of directly, for a household with
   * no direct internet (Homewick Cloud's relays, e.g. `HOMEWICK_DATA_PROXY`). The proxy resolves the name itself, so
   * only the address as written can be checked here (literal private addresses and local names are refused) and the
   * proxy must apply its own egress rules, as with `viaEnvProxy`. The proxy address comes from the operator, never from a visitor.
   */
  proxy?: string;
}

/** What actually sends one request to the checked addresses. Replaced in tests. */
export type Transport = (url: URL, init: OutboundInit, pinned: ResolvedAddress[] | null) => Promise<Response>;

const NO_BODY = new Set([204, 205, 304]);

/** An answer with a status that no web answer has: the request failed. */
const badStatus = (status: number): boolean => !(status >= 200 && status <= 599);
const unusable = (status: number) => new Error(`The other server gave an answer that can't be used (HTTP ${status})`);

function toWebResponse(res: http.IncomingMessage, controller: AbortController): Response {
  const headers = new Headers();
  for (const [name, value] of Object.entries(res.headers)) {
    if (value === undefined) continue;
    try {
      if (Array.isArray(value)) for (const v of value) headers.append(name, v);
      else headers.set(name, value);
    } catch {
      // A header the Headers class refuses is not one we read.
    }
  }
  const status = res.statusCode ?? 0;
  if (badStatus(status)) throw unusable(status);
  let source: Readable = res;
  const encoding = String(res.headers['content-encoding'] ?? '').toLowerCase();
  if (encoding === 'gzip' || encoding === 'x-gzip' || encoding === 'deflate' || encoding === 'br') {
    const inflate = encoding === 'br' ? zlib.createBrotliDecompress() : encoding === 'deflate' ? zlib.createInflate() : zlib.createGunzip();
    const out = new PassThrough();
    pipeline(res, inflate, out, () => undefined);
    source = out;
    headers.delete('content-encoding');
    headers.delete('content-length'); // the length of the compressed body, not of what is read
  }
  if (NO_BODY.has(status)) {
    res.resume();
    return new Response(null, { status, headers });
  }
  source.on('error', () => undefined);
  const body = Readable.toWeb(source) as ReadableStream<Uint8Array>;
  const response = new Response(body, { status, headers });
  res.once('close', () => controller.abort());
  return response;
}

/**
 * Settle a request from its events. Any problem with the answer rejects the request.
 */
function settleFrom(req: http.ClientRequest, controller: AbortController, done: (res: Response) => void, fail: (err: unknown) => void): void {
  req.on('response', (res) => {
    try {
      done(toWebResponse(res, controller));
    } catch (err) {
      res.destroy();
      fail(err);
    }
  });
  // "Switching protocols", which nothing here asks for, fails the request.
  req.on('upgrade', (res, socket) => {
    socket.destroy();
    fail(unusable(res.statusCode ?? 0));
  });
  req.on('error', fail);
}

/** A local-looking name (no dot, "localhost", ".local", ".internal", ".lan"…): refused when a proxy would be the one to resolve it. */
export const isLocalName = (host: string): boolean => !host.includes('.') || /(^|\.)(localhost|local|internal|lan|home|localdomain|home\.arpa)$/.test(host);

/** An https request tunnelled through a CONNECT proxy. The TLS session is with the real host (certificate checked). */
function viaConnectProxy(url: URL, init: OutboundInit): Promise<Response> {
  const proxy = new URL(init.proxy as string);
  const host = hostOf(url);
  const port = Number(url.port || 443);
  return new Promise<Response>((done, fail) => {
    const controller = new AbortController();
    const connect = http.request({ host: proxy.hostname, port: Number(proxy.port), method: 'CONNECT', path: `${host.includes(':') ? `[${host}]` : host}:${port}`, headers: { host: `${host}:${port}` } });
    const abortAll = (err: Error) => {
      connect.destroy();
      fail(err);
    };
    // Listen for errors before anything can end the request.
    connect.on('error', fail);
    if (init.signal) {
      if (init.signal.aborted) return abortAll(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      init.signal.addEventListener('abort', () => abortAll(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    }
    connect.once('connect', (res, socket) => {
      socket.on('error', fail);
      if (res.statusCode !== 200) {
        socket.destroy();
        return fail(new Error(`The proxy refused the connection (HTTP ${res.statusCode ?? 0})`));
      }
      try {
        const secure = tls.connect({ socket, servername: net.isIP(host) ? undefined : host });
        secure.on('error', fail);
        const req = https.request(url, {
          method: init.method ?? 'GET',
          // No `agent` here, on purpose: given one (even `false`, which makes a fresh agent), Node ignores
          // `createConnection`, looks the host up itself and connects directly, bypassing the tunnel.
          createConnection: () => secure,
          headers: { 'accept-encoding': 'gzip, deflate, br', ...(init.headers ?? {}), ...(init.body !== undefined ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) },
        });
        settleFrom(req, controller, done, fail);
        if (init.signal) init.signal.addEventListener('abort', () => req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
        req.end(init.body);
      } catch (err) {
        socket.destroy();
        fail(err);
      }
    });
    connect.end();
  });
}

const realTransport: Transport = async (url, init, pinned) => {
  if (init.proxy) return viaConnectProxy(url, init);
  // No pinned addresses means a proxy is doing the resolving (see `outboundRequest`): fetch honours it.
  if (!pinned) {
    const res = await fetch(url.toString(), { method: init.method ?? 'GET', headers: init.headers, body: init.body, redirect: 'manual', signal: init.signal });
    if (!badStatus(res.status)) return res;
    await res.body?.cancel().catch(() => undefined);
    throw unusable(res.status);
  }
  const lib = url.protocol === 'https:' ? https : http;
  return new Promise<Response>((done, fail) => {
    const controller = new AbortController();
    const req = lib.request(url, {
      method: init.method ?? 'GET',
      // The socket asks for the host's address here: it is given the checked ones and nothing else.
      lookup: pinnedLookup(pinned) as never,
      ...(init.ownConnection ? { agent: false as const } : {}),
      headers: { 'accept-encoding': 'gzip, deflate, br', ...(init.headers ?? {}), ...(init.body !== undefined ? { 'content-length': String(Buffer.byteLength(init.body)) } : {}) },
    });
    settleFrom(req, controller, done, fail);
    const abort = () => req.destroy(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (init.signal) {
      if (init.signal.aborted) return abort();
      init.signal.addEventListener('abort', abort, { once: true });
      req.once('close', () => init.signal?.removeEventListener('abort', abort));
    }
    req.end(init.body);
  });
};

let transport: Transport = realTransport;

/** Tests only: send requests somewhere other than the network. Pass null to go back to the real thing. */
export function setOutboundTransport(next: Transport | null): void {
  transport = next ?? realTransport;
}

/** `work`, or an `AbortError` as soon as `signal` aborts. A name lookup cannot be cancelled: its answer is then ignored. */
function unlessAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise<T>((done, fail) => {
    const abort = () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    work.then(done, fail).finally(() => signal.removeEventListener('abort', abort));
  });
}

/**
 * Send ONE request (no redirects are followed) to a host that has been checked: the name is resolved here, every
 * answer must be public, and the connection goes to those very answers. Rejects with `OutboundBlockedError`
 * when the address is refused, `DemoNetworkBlockedError` in the demo (which never contacts anything).
 *
 * With an environment proxy (`NODE_USE_ENV_PROXY=1` with `HTTPS_PROXY`): when the proxy would carry the request
 * (`proxiedByEnv`) and the local lookup of a name fails, the request goes to the proxy with the address checked as
 * written (callers refuse literal addresses and local names). The proxy then resolves the name and applies its own
 * egress rules. A lookup that succeeds is always checked and pinned.
 */
export async function outboundRequest(url: URL, init: OutboundInit = {}): Promise<Response> {
  if (networkGuardActive()) throw new DemoNetworkBlockedError(hostOf(url));
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new OutboundBlockedError('private', url.protocol);
  const host = hostOf(url);
  if (init.proxy) {
    // The proxy resolves the name, so refuse what can be refused from the text alone, and only ever tunnel https.
    if (url.protocol !== 'https:' || (net.isIP(host) ? isPrivateAddress(host) : isLocalName(host))) throw new OutboundBlockedError('private', host);
    return transport(url, init, null);
  }
  let pinned: ResolvedAddress[] | null;
  try {
    pinned = await unlessAborted(resolveChecked(host, { allowPrivate: init.allowPrivate, allowAddress: init.allowAddress, resolver: init.resolver }), init.signal);
  } catch (err) {
    if (err instanceof OutboundBlockedError && err.kind === 'unresolved' && !init.allowPrivate && proxiedByEnv(url)) pinned = null;
    else throw err;
  }
  return transport(url, init, pinned);
}
