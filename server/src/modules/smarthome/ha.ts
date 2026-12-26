/**
 * The Home Assistant client: one long-lived connection from the Homewick server to the
 * family's Home Assistant, holding a live copy of every state in memory.
 *
 *  - WebSocket (`/api/websocket`) for instant changes and the area/device/entity registries.
 *  - REST for service calls, the first contact test, and as a fallback: while the socket is
 *    down (or cannot be used at all) `GET /api/states` is polled and compared with the cache,
 *    so listeners still hear about every change — just a little later.
 *  - The socket is retried with backoff for ever (the backoff only starts again from the
 *    beginning once a connection has stayed up for a minute). A refused token (401, or
 *    `auth_invalid`) stops all traffic apart from one try every twenty minutes, because Home
 *    Assistant bans addresses that keep failing to sign in. A 403 is treated as "not
 *    reachable" (it usually comes from a proxy in front of Home Assistant, not from it).
 *  - https certificates are always checked. One this computer does not trust is reported as
 *    such, so the family is not told "could not reach that address".
 *
 * The token is only ever placed in the Authorization header and the socket's auth message.
 * It is never logged and never part of an error message.
 */
import { readCapped, ResponseTooLargeError } from '../discover/safeFetch.js';

export interface HaState {
  entity_id: string;
  state: string;
  attributes: Record<string, unknown>;
  last_changed: string;
  last_updated: string;
  /** When the device last reported, even without a change (Home Assistant 2024.3 and later). */
  last_reported?: string;
}

export interface HaArea {
  area_id: string;
  name: string;
}

export interface HaDevice {
  id: string;
  area_id: string | null;
  name: string | null;
  name_by_user: string | null;
}

export interface HaEntityEntry {
  entity_id: string;
  area_id: string | null;
  device_id: string | null;
  disabled_by: string | null;
  hidden_by: string | null;
  entity_category: string | null;
  name: string | null;
  original_name?: string | null;
}

export interface HaConfig {
  locationName: string | null;
  version: string | null;
  /** "°C" or "°F". */
  temperatureUnit: string;
}

export type HaLinkState = 'connecting' | 'connected' | 'unreachable' | 'bad_token';

export type HaFailure = 'unreachable' | 'bad_token' | 'not_home_assistant' | 'refused' | 'untrusted_certificate';

export class HaError extends Error {
  constructor(
    /** 'timeout': the request went out but no answer came in time (a slow device, usually). */
    public kind: HaFailure | 'timeout',
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

/** Node's names for "the certificate is not one this computer trusts" (never worked around: only reported). */
const TLS_CODES = new Set([
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_UNTRUSTED',
  'CERT_REJECTED',
  'CERT_SIGNATURE_FAILURE',
  'INVALID_CA',
  'ERR_TLS_CERT_ALTNAME_INVALID',
]);

/** A certificate that is too old or weak to accept has no name of its own in Node (the code is "UNSPECIFIED"), only OpenSSL's words. */
const WEAK_CERTIFICATE = /\b(certificate key|signature digest algorithm) too weak\b/i;

/** Whether a failed fetch failed because of the server's certificate (looks through `cause`). */
export function isCertificateError(err: unknown): boolean {
  for (let e = err, depth = 0; e && typeof e === 'object' && depth < 5; e = (e as { cause?: unknown }).cause, depth++) {
    const { code, message } = e as { code?: unknown; message?: unknown };
    if (typeof code === 'string' && TLS_CODES.has(code)) return true;
    if (code === 'UNSPECIFIED' && typeof message === 'string' && WEAK_CERTIFICATE.test(message)) return true;
  }
  return false;
}

const isTimeout = (err: unknown): boolean => Boolean(err) && typeof err === 'object' && ((err as { name?: unknown }).name === 'TimeoutError' || (err as { name?: unknown }).name === 'AbortError');

/** The subset of the browser WebSocket API the client needs (Node 22's global satisfies it). */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
}
export type SocketFactory = (url: string) => SocketLike;

export interface HaClientOptions {
  url: string;
  token: string;
  fetchImpl?: typeof fetch;
  /** null = never use the socket (polling only). Default: the global WebSocket when there is one. */
  socketFactory?: SocketFactory | null;
  /** How often to poll while the socket is down. */
  pollMs?: number;
  /** Waits between socket attempts; the last one repeats. */
  backoffMs?: number[];
  /** How long a socket must stay up before the backoff starts again from the shortest wait. */
  stableMs?: number;
  /** After a refused token: how long until one more try. */
  badTokenRetryMs?: number;
  requestTimeoutMs?: number;
  /** A state changed (or appeared: prev null; or went: next null). Also fired once per entity on first load. */
  onChange?: (entityId: string, next: HaState | null, prev: HaState | null) => void;
  /** Connection state, registries or config changed. */
  onStatus?: () => void;
  log?: (message: string) => void;
}

export const DEFAULT_BACKOFF = [1_000, 2_000, 5_000, 10_000, 30_000, 60_000];
export const STABLE_MS = 60_000;
export const BAD_TOKEN_RETRY_MS = 20 * 60_000;

/**
 * Tidy what someone typed into "address": add http:// when missing (https:// on Homewick Cloud)
 * and keep only the origin (scheme, host and port). Any path, query or fragment is dropped —
 * Home Assistant's API is always at the root of its address.
 */
export function normaliseHaUrl(input: string, scheme: 'http' | 'https' = 'http'): string | null {
  let text = input.trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `${scheme}://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname || url.username || url.password) return null;
  return url.origin;
}

export function websocketUrl(baseUrl: string): string {
  return `${baseUrl.replace(/^http/i, 'ws')}/api/websocket`;
}

const defaultSocketFactory = (): SocketFactory | null => {
  const Ctor = (globalThis as { WebSocket?: new (url: string) => unknown }).WebSocket;
  return Ctor ? (url) => new Ctor(url) as unknown as SocketLike : null;
};

/** The most that is read of one answer: far more than a very large house needs. */
export const MAX_ANSWER_BYTES = 32 * 1024 * 1024;

/** The answer as text; '' when it broke off part way. Longer than the limit is an error. */
async function answerText(res: Response): Promise<string> {
  try {
    return new TextDecoder().decode(await readCapped(res, MAX_ANSWER_BYTES));
  } catch (err) {
    if (!(err instanceof ResponseTooLargeError)) return '';
    await res.body?.cancel().catch(() => undefined);
    throw new HaError('refused', 'Home Assistant’s answer was too large to read');
  }
}

async function request(fetchImpl: typeof fetch, baseUrl: string, token: string, path: string, init: { method?: string; body?: unknown; timeoutMs: number }): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchImpl(`${baseUrl}${path}`, {
      method: init.method ?? 'GET',
      headers: { Authorization: `Bearer ${token}`, ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs),
      redirect: 'error',
    });
  } catch (err) {
    if (isCertificateError(err)) throw new HaError('untrusted_certificate', 'Home Assistant’s certificate is not trusted');
    if (isTimeout(err)) throw new HaError('timeout', 'Home Assistant did not answer in time');
    throw new HaError('unreachable', 'Home Assistant is not answering');
  }
  if (res.status === 401) throw new HaError('bad_token', 'Home Assistant did not accept the access token', res.status);
  // Home Assistant itself answers a bad token with 401; a 403 is nearly always a proxy in the way.
  if (res.status === 403) throw new HaError('unreachable', 'Something in front of Home Assistant refused the request', res.status);
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new HaError(res.status === 404 ? 'not_home_assistant' : 'refused', `Home Assistant answered with an error (${res.status})`, res.status);
  }
  const text = await answerText(res);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** First contact: is this Home Assistant, and does it accept the token? Never throws. */
export async function testHaConnection(
  url: string,
  token: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 8_000,
): Promise<{ ok: true; config: HaConfig } | { ok: false; failure: HaFailure }> {
  try {
    const ping = (await request(fetchImpl, url, token, '/api/', { timeoutMs })) as { message?: unknown } | null;
    if (!ping || typeof ping !== 'object' || typeof ping.message !== 'string') return { ok: false, failure: 'not_home_assistant' };
    const config = await request(fetchImpl, url, token, '/api/config', { timeoutMs }).catch(() => null);
    return { ok: true, config: parseConfig(config) };
  } catch (err) {
    return { ok: false, failure: err instanceof HaError && err.kind !== 'timeout' ? err.kind : 'unreachable' };
  }
}

function parseConfig(raw: unknown): HaConfig {
  const c = (raw && typeof raw === 'object' ? raw : {}) as { location_name?: unknown; version?: unknown; unit_system?: { temperature?: unknown } };
  const unit = typeof c.unit_system?.temperature === 'string' ? c.unit_system.temperature : '°C';
  return {
    locationName: typeof c.location_name === 'string' && c.location_name ? c.location_name : null,
    version: typeof c.version === 'string' ? c.version : null,
    temperatureUnit: unit.includes('F') ? '°F' : '°C',
  };
}

function isState(x: unknown): x is HaState {
  return Boolean(x) && typeof x === 'object' && typeof (x as HaState).entity_id === 'string' && typeof (x as HaState).state === 'string';
}

function cleanState(x: HaState): HaState {
  return {
    entity_id: x.entity_id,
    state: x.state,
    attributes: x.attributes && typeof x.attributes === 'object' ? x.attributes : {},
    last_changed: typeof x.last_changed === 'string' ? x.last_changed : new Date().toISOString(),
    last_updated: typeof x.last_updated === 'string' ? x.last_updated : new Date().toISOString(),
    ...(typeof x.last_reported === 'string' ? { last_reported: x.last_reported } : {}),
  };
}

/** When a state was last heard from its device (ms), or null. */
export function reportedAt(s: HaState | null | undefined): number | null {
  if (!s) return null;
  const times = [s.last_reported, s.last_updated].map((t) => (t ? Date.parse(t) : NaN)).filter((t) => Number.isFinite(t));
  return times.length ? Math.max(...times) : null;
}

/** The Jinja template used to read areas over REST when the socket cannot be used. */
export const AREA_TEMPLATE =
  "{% set ns = namespace(a=[]) %}{% for a in areas() %}{% set ns.a = ns.a + [{'id': a, 'name': area_name(a), 'entities': area_entities(a)}] %}{% endfor %}{{ ns.a | to_json }}";

export class HaClient {
  readonly url: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;
  private readonly socketFactory: SocketFactory | null;
  private readonly pollMs: number;
  private readonly backoff: number[];
  private readonly stableMs: number;
  private readonly badTokenRetryMs: number;
  private readonly timeoutMs: number;
  private readonly opts: HaClientOptions;

  readonly states = new Map<string, HaState>();
  areas: HaArea[] = [];
  private devices = new Map<string, HaDevice>();
  private entries = new Map<string, HaEntityEntry>();
  /** Area by entity, from the REST template fallback. */
  private templateAreas = new Map<string, string>();
  registriesLoaded = false;
  /** Which room each thing is in has been read in full, so "no room" really means none. */
  areasKnown = false;
  config: HaConfig | null = null;

  linkState: HaLinkState = 'connecting';
  /** True while the socket is signed in (changes arrive instantly). */
  live = false;
  lastHeard: number | null = null;
  /** How many times a socket has been opened (tests). */
  socketAttempts = 0;
  polls = 0;
  /** Why the last request failed (cleared by a success); lets the status explain a certificate problem. */
  lastFailure: HaError['kind'] | null = null;

  private socket: SocketLike | null = null;
  private socketAuthed = false;
  private nextId = 1;
  private pending = new Map<number, (msg: { success?: boolean; result?: unknown }) => void>();
  private attempt = 0;
  private stopped = true;
  private loadedOnce = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private quickPoll: NodeJS.Timeout | null = null;
  private stableTimer: NodeJS.Timeout | null = null;
  private badTokenTimer: NodeJS.Timeout | null = null;
  private polling = false;

  constructor(opts: HaClientOptions) {
    this.opts = opts;
    this.url = opts.url;
    this.token = opts.token;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.socketFactory = opts.socketFactory === undefined ? defaultSocketFactory() : opts.socketFactory;
    this.pollMs = opts.pollMs ?? 20_000;
    this.backoff = opts.backoffMs?.length ? opts.backoffMs : DEFAULT_BACKOFF;
    this.stableMs = opts.stableMs ?? STABLE_MS;
    this.badTokenRetryMs = opts.badTokenRetryMs ?? BAD_TOKEN_RETRY_MS;
    this.timeoutMs = opts.requestTimeoutMs ?? 8_000;
  }

  get connected(): boolean {
    return this.linkState === 'connected';
  }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.linkState = 'connecting';
    this.pollTimer = setInterval(() => {
      if (!this.socketAuthed) void this.poll();
    }, this.pollMs);
    this.pollTimer.unref();
    this.pingTimer = setInterval(() => this.keepAlive(), 30_000);
    this.pingTimer.unref();
    void this.loadConfig();
    if (this.socketFactory) this.openSocket();
    else void this.poll();
  }

  stop(): void {
    this.stopped = true;
    for (const t of [this.reconnectTimer, this.pollTimer, this.pingTimer, this.quickPoll, this.badTokenTimer]) if (t) clearTimeout(t);
    this.reconnectTimer = this.pollTimer = this.pingTimer = this.quickPoll = this.badTokenTimer = null;
    this.dropSocket();
    this.live = false;
  }

  /* ───────────── Registry lookups ───────────── */

  entry(entityId: string): HaEntityEntry | null {
    return this.entries.get(entityId) ?? null;
  }

  /** The area an entity is in: its own, or its device's. */
  areaOf(entityId: string): string | null {
    const e = this.entries.get(entityId);
    if (e?.area_id) return e.area_id;
    const device = e?.device_id ? this.devices.get(e.device_id) : undefined;
    if (device?.area_id) return device.area_id;
    return this.templateAreas.get(entityId) ?? null;
  }

  deviceName(entityId: string): string | null {
    const e = this.entries.get(entityId);
    const device = e?.device_id ? this.devices.get(e.device_id) : undefined;
    return device ? device.name_by_user || device.name : null;
  }

  /* ───────────── REST ───────────── */

  private rest(path: string, method = 'GET', body?: unknown): Promise<unknown> {
    return request(this.fetchImpl, this.url, this.token, path, { method, body, timeoutMs: this.timeoutMs });
  }

  /**
   * Call a Home Assistant service. Throws HaError. Home Assistant only answers once the device
   * has, so a slow one ends in a 'timeout' error even though the instruction went out.
   */
  async callService(domain: string, service: string, data: Record<string, unknown>): Promise<void> {
    try {
      await this.rest(`/api/services/${encodeURIComponent(domain)}/${encodeURIComponent(service)}`, 'POST', data);
    } catch (err) {
      if (err instanceof HaError && err.kind === 'bad_token') this.setBadToken();
      if (!(err instanceof HaError && err.kind === 'timeout')) throw err;
      this.lookAgainSoon();
      throw err;
    }
    this.lookAgainSoon();
  }

  /**
   * Read one state again over REST (used to settle a command whose result is pending). Reports a
   * change like any other. Never throws; resolves false when it could not be read.
   */
  async refreshState(entityId: string): Promise<boolean> {
    if (this.stopped || this.linkState === 'bad_token') return false;
    try {
      const raw = await this.rest(`/api/states/${encodeURIComponent(entityId)}`);
      if (this.stopped || !isState(raw) || raw.entity_id !== entityId) return false;
      const next = cleanState(raw);
      const prev = this.states.get(entityId) ?? null;
      this.heard();
      if (prev && prev.state === next.state && prev.last_updated === next.last_updated) return true;
      this.states.set(entityId, next);
      this.emitChange(entityId, next, prev);
      return true;
    } catch (err) {
      if (err instanceof HaError && err.kind === 'bad_token') this.setBadToken();
      return false;
    }
  }

  /** Without the socket nothing would tell us the result of a call, so look again shortly. */
  private lookAgainSoon(): void {
    if (!this.socketAuthed && !this.stopped) {
      if (this.quickPoll) clearTimeout(this.quickPoll);
      this.quickPoll = setTimeout(() => void this.poll(), 400);
      this.quickPoll.unref();
    }
  }

  /** Tell the runtime the status changed. Its errors (a database hiccup) must never escape a socket handler or timer. */
  private emitStatus(): void {
    try {
      this.opts.onStatus?.();
    } catch (err) {
      this.opts.log?.(`smarthome: could not record a status change (${err instanceof Error ? err.name : 'error'})`);
    }
  }

  private emitChange(entityId: string, next: HaState | null, prev: HaState | null): void {
    try {
      this.opts.onChange?.(entityId, next, prev);
    } catch (err) {
      this.opts.log?.(`smarthome: could not handle a change (${err instanceof Error ? err.name : 'error'})`);
    }
  }

  private async loadConfig(): Promise<void> {
    try {
      this.config = parseConfig(await this.rest('/api/config'));
      this.emitStatus();
    } catch {
      /* the name of the house is a nicety */
    }
  }

  /** Read every state over REST and report what changed. Never throws. */
  async poll(): Promise<boolean> {
    if (this.stopped || this.polling || this.linkState === 'bad_token') return false;
    this.polling = true;
    this.polls++;
    try {
      const list = await this.rest('/api/states');
      if (this.stopped) return false;
      if (!Array.isArray(list)) throw new HaError('not_home_assistant', 'Unexpected answer');
      this.applySnapshot(list.filter(isState).map(cleanState));
      this.heard();
      if (!this.registriesLoaded) await this.loadAreasByTemplate();
      if (!this.config) void this.loadConfig();
      this.lastFailure = null;
      this.setLink('connected');
      return true;
    } catch (err) {
      if (this.stopped) return false;
      this.lastFailure = err instanceof HaError ? err.kind : 'unreachable';
      if (err instanceof HaError && err.kind === 'bad_token') this.setBadToken();
      else if (!this.socketAuthed) this.setLink('unreachable');
      return false;
    } finally {
      this.polling = false;
    }
  }

  /** Areas without the socket: one template call. Best effort. */
  private async loadAreasByTemplate(): Promise<void> {
    try {
      const raw = await this.rest('/api/template', 'POST', { template: AREA_TEMPLATE });
      const list = typeof raw === 'string' ? (JSON.parse(raw) as unknown) : raw;
      if (!Array.isArray(list)) return;
      const areas: HaArea[] = [];
      const byEntity = new Map<string, string>();
      for (const a of list as { id?: unknown; name?: unknown; entities?: unknown }[]) {
        if (typeof a?.id !== 'string') continue;
        areas.push({ area_id: a.id, name: typeof a.name === 'string' && a.name ? a.name : a.id });
        if (Array.isArray(a.entities)) for (const e of a.entities) if (typeof e === 'string') byEntity.set(e, a.id);
      }
      this.areas = areas;
      this.templateAreas = byEntity;
      this.registriesLoaded = true;
      this.areasKnown = true;
      this.emitStatus();
    } catch {
      /* rooms simply stay unknown until the socket works */
    }
  }

  private applySnapshot(list: HaState[]): void {
    const seen = new Set<string>();
    for (const next of list) {
      seen.add(next.entity_id);
      const prev = this.states.get(next.entity_id) ?? null;
      if (prev && prev.state === next.state && prev.last_updated === next.last_updated) {
        // Nothing changed, but the device has been heard from since: keep that, quietly (stale readings).
        if (next.last_reported && next.last_reported !== prev.last_reported) this.states.set(next.entity_id, { ...prev, last_reported: next.last_reported });
        continue;
      }
      this.states.set(next.entity_id, next);
      this.emitChange(next.entity_id, next, prev);
    }
    for (const [id, prev] of this.states) {
      if (seen.has(id)) continue;
      this.states.delete(id);
      this.emitChange(id, null, prev);
    }
    this.loadedOnce = true;
  }

  /* ───────────── Socket ───────────── */

  private openSocket(): void {
    if (this.stopped || !this.socketFactory || this.linkState === 'bad_token') return;
    this.socketAttempts++;
    let socket: SocketLike;
    try {
      socket = this.socketFactory(websocketUrl(this.url));
    } catch {
      this.socketDown(null);
      return;
    }
    this.socket = socket;
    socket.onmessage = (ev) => {
      if (this.socket !== socket) return;
      let msg: unknown;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : String(ev.data));
      } catch {
        return;
      }
      try {
        for (const m of Array.isArray(msg) ? msg : [msg]) this.onMessage(m as Record<string, unknown>);
      } catch (err) {
        this.opts.log?.(`smarthome: could not handle a message from Home Assistant (${err instanceof Error ? err.name : 'error'})`);
      }
    };
    socket.onclose = () => this.socketDown(socket);
    socket.onerror = () => this.socketDown(socket);
  }

  private dropSocket(): void {
    const s = this.socket;
    this.socket = null;
    this.socketAuthed = false;
    // Whatever was waiting for an answer on this socket is told it failed, so nothing waits for ever.
    for (const settle of this.pending.values()) {
      try {
        settle({ success: false });
      } catch {
        /* the waiting code handles its own failure */
      }
    }
    this.pending.clear();
    if (this.stableTimer) clearTimeout(this.stableTimer);
    this.stableTimer = null;
    if (!s) return;
    s.onmessage = s.onclose = s.onerror = s.onopen = null;
    try {
      s.close();
    } catch {
      /* already gone */
    }
  }

  private socketDown(socket: SocketLike | null): void {
    if (socket && this.socket !== socket) return;
    const wasLive = this.socketAuthed;
    this.dropSocket();
    this.live = false;
    if (this.stopped || this.linkState === 'bad_token') return;
    if (wasLive) this.emitStatus();
    // Keep the picture fresh over REST while the socket is away, and try the socket again later.
    void this.poll();
    const wait = this.backoff[Math.min(this.attempt, this.backoff.length - 1)];
    this.attempt++;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.openSocket(), wait);
    this.reconnectTimer.unref();
  }

  private send(payload: Record<string, unknown>): void {
    try {
      this.socket?.send(JSON.stringify(payload));
    } catch {
      this.socketDown(this.socket);
    }
  }

  private command(type: string, extra: Record<string, unknown> = {}): Promise<unknown> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, (msg) => (msg.success === false ? reject(new Error('refused')) : resolve(msg.result)));
      this.send({ id, type, ...extra });
    });
  }

  private onMessage(msg: Record<string, unknown>): void {
    this.heard();
    switch (msg.type) {
      case 'auth_required':
        this.send({ type: 'auth', access_token: this.token });
        return;
      case 'auth_invalid':
        this.setBadToken();
        return;
      case 'auth_ok': {
        this.socketAuthed = true;
        // Only a connection that stays up earns a quick retry next time: a Home Assistant that
        // signs in and then drops straight away would otherwise be hammered about once a second.
        if (this.stableTimer) clearTimeout(this.stableTimer);
        const socket = this.socket;
        this.stableTimer = setTimeout(() => {
          if (this.socket === socket && this.socketAuthed) this.attempt = 0;
        }, this.stableMs);
        this.stableTimer.unref();
        void this.afterAuth();
        return;
      }
      case 'event': {
        const event = msg.event as { event_type?: string; data?: { entity_id?: unknown; new_state?: unknown; old_state?: unknown } } | undefined;
        if (event?.event_type !== 'state_changed' || typeof event.data?.entity_id !== 'string') return;
        const id = event.data.entity_id;
        const prev = this.states.get(id) ?? null;
        if (isState(event.data.new_state)) {
          const next = cleanState(event.data.new_state);
          this.states.set(id, next);
          this.emitChange(id, next, prev);
        } else if (prev) {
          this.states.delete(id);
          this.emitChange(id, null, prev);
        }
        return;
      }
      case 'result': {
        const done = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined;
        if (done) {
          this.pending.delete(msg.id as number);
          done(msg as { success?: boolean; result?: unknown });
        }
        return;
      }
      default:
        return; // pong and anything newer than this client
    }
  }

  private async afterAuth(): Promise<void> {
    const socket = this.socket;
    try {
      // Subscribe first so nothing is missed between the snapshot and the first event.
      await this.command('subscribe_events', { event_type: 'state_changed' });
      const states = await this.command('get_states');
      if (this.socket !== socket) return;
      if (Array.isArray(states)) this.applySnapshot(states.filter(isState).map(cleanState));
      this.live = true;
      this.lastFailure = null;
      this.setLink('connected', true);
    } catch {
      if (this.socket === socket) this.socketDown(socket);
      return;
    }
    // The registries are a nicety (rooms); an older or locked-down Home Assistant may refuse them.
    const [areas, entities, devices] = await Promise.all([
      this.command('config/area_registry/list').catch(() => null),
      this.command('config/entity_registry/list').catch(() => null),
      this.command('config/device_registry/list').catch(() => null),
    ]);
    if (this.socket !== socket) return;
    if (Array.isArray(areas)) {
      this.areas = (areas as Partial<HaArea>[]).filter((a) => typeof a?.area_id === 'string').map((a) => ({ area_id: a.area_id!, name: typeof a.name === 'string' && a.name ? a.name : a.area_id! }));
    }
    if (Array.isArray(devices)) {
      this.devices = new Map(
        (devices as Partial<HaDevice>[]).filter((d) => typeof d?.id === 'string').map((d) => [d.id!, { id: d.id!, area_id: d.area_id ?? null, name: d.name ?? null, name_by_user: d.name_by_user ?? null }]),
      );
    }
    if (Array.isArray(entities)) {
      this.entries = new Map(
        (entities as Partial<HaEntityEntry>[])
          .filter((e) => typeof e?.entity_id === 'string')
          .map((e) => [
            e.entity_id!,
            {
              entity_id: e.entity_id!,
              area_id: e.area_id ?? null,
              device_id: e.device_id ?? null,
              disabled_by: e.disabled_by ?? null,
              hidden_by: e.hidden_by ?? null,
              entity_category: e.entity_category ?? null,
              name: e.name ?? null,
              original_name: e.original_name ?? null,
            },
          ]),
      );
    }
    // A thing's room is its own or its device's, so both lists are needed.
    if (Array.isArray(entities) && Array.isArray(devices)) this.areasKnown = true;
    if (Array.isArray(areas) || Array.isArray(entities)) {
      this.registriesLoaded = true;
      this.emitStatus();
    }
    if (!this.config) void this.loadConfig();
  }

  private keepAlive(): void {
    if (!this.socket || !this.socketAuthed) return;
    // Silence for well over two pings means the connection has quietly died.
    if (this.lastHeard && Date.now() - this.lastHeard > 75_000) {
      this.socketDown(this.socket);
      return;
    }
    this.send({ id: this.nextId++, type: 'ping' });
  }

  /* ───────────── Status ───────────── */

  private heard(): void {
    this.lastHeard = Date.now();
  }

  private setLink(state: HaLinkState, force = false): void {
    if (this.linkState === state && !force) return;
    this.linkState = state;
    this.emitStatus();
  }

  private setBadToken(): void {
    this.linkState = 'bad_token';
    this.lastFailure = 'bad_token';
    this.live = false;
    this.dropSocket();
    for (const t of [this.reconnectTimer, this.quickPoll, this.badTokenTimer]) if (t) clearTimeout(t);
    this.reconnectTimer = this.quickPoll = null;
    // One quiet try every twenty minutes: the "refusal" may have been a hiccup, or the token
    // may have been put right in Home Assistant. Never more often (Home Assistant bans addresses).
    this.badTokenTimer = this.stopped ? null : setTimeout(() => this.retryAfterBadToken(), this.badTokenRetryMs);
    this.badTokenTimer?.unref();
    this.emitStatus();
  }

  private retryAfterBadToken(): void {
    this.badTokenTimer = null;
    if (this.stopped || this.linkState !== 'bad_token') return;
    this.linkState = 'connecting';
    this.attempt = 0;
    if (this.socketFactory) this.openSocket();
    else void this.poll();
  }

  /** True once a full set of states has been read at least once. */
  get hasLoaded(): boolean {
    return this.loadedOnce;
  }
}
