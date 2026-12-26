/**
 * A fake Home Assistant for tests and for looking at the Smart home pages without a real
 * house: the REST and WebSocket subset Homewick uses, with the same shapes and the same
 * sign-in rules, serving the house in `house.ts`.
 *
 *   const ha = await startFakeHomeAssistant({ token: 'secret' });
 *   ha.set('binary_sensor.front_door', 'on');      // → a state_changed event
 *   ha.calls                                        // every service call received
 *   await ha.stop();
 *
 * It is not a simulator: service calls change the obvious state and nothing else.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { AREA_TEMPLATE, type HaState } from '../ha.js';
import { createFakeHouse, type FakeHouse } from './house.js';
import { acceptWebSocket, type WsConnection } from './ws.js';

export interface FakeServiceCall {
  domain: string;
  service: string;
  data: Record<string, unknown>;
}

export interface FakeHomeAssistant {
  url: string;
  port: number;
  token: string;
  house: FakeHouse;
  /** The latest service calls received, oldest first. */
  calls: FakeServiceCall[];
  /** The latest REST request paths received (to prove nothing unexpected is asked for). */
  requests: string[];
  /** Tokens presented (to prove only the right one is ever sent). */
  socketCount(): number;
  get(entityId: string): HaState | undefined;
  /** Change a state (and/or attributes) and tell every subscriber. */
  set(entityId: string, state: string, attributes?: Record<string, unknown>): void;
  remove(entityId: string): void;
  /** Refuse (true) or accept WebSocket upgrades. Existing sockets are cut when refusing. */
  refuseSockets(refuse: boolean): void;
  /** Cut every open socket (Home Assistant restarting). */
  dropSockets(): void;
  /** Answer REST with 503 while true. */
  setDown(down: boolean): void;
  /** Refuse the `config/*_registry/list` commands (locked-down or very old installs). */
  refuseRegistries(refuse: boolean): void;
  /**
   * Answer service calls only after this long (a real Home Assistant waits for the device: "all off"
   * over twenty Zigbee lights can take many seconds). The call still takes effect straight away.
   */
  slowServices(ms: number): void;
  /** Answer every service call with this status and do nothing (400 = "that device does not support this"); null = normal. */
  failServices(status: number | null): void;
  /** Answer REST with this status (e.g. 403 from a proxy in front of Home Assistant); null = normal. */
  answerRestWith(status: number | null): void;
  /** Accept service calls (and answer as usual) but change nothing: a device that never responds. */
  ignoreServices(ignore: boolean): void;
  /** Answer the next `count` service calls with this status and do nothing (a passing hiccup). */
  failNextServices(count: number, status: number): void;
  stop(): Promise<void>;
}

/** The demo runs for days: only the latest calls and requests are kept. */
export const RECORD_MAX = 1000;
const record = <T>(list: T[], entry: T): void => {
  list.push(entry);
  if (list.length > RECORD_MAX) list.splice(0, list.length - RECORD_MAX);
};

const clampNumber = (n: unknown, min: number, max: number): number | null => (typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : null);

export async function startFakeHomeAssistant(opts: { token?: string; port?: number; host?: string; signInMs?: number } = {}): Promise<FakeHomeAssistant> {
  const token = opts.token ?? 'fake-long-lived-token';
  const house = createFakeHouse();
  const states = new Map(house.states.map((s) => [s.entity_id, s]));
  const calls: FakeServiceCall[] = [];
  const requests: string[] = [];
  const sockets = new Set<{ conn: WsConnection; authed: boolean; subscription: number | null }>();
  let socketsRefused = false;
  let down = false;
  let registriesRefused = false;
  let serviceDelayMs = 0;
  let serviceFailure: number | null = null;
  let restStatus: number | null = null;
  let servicesIgnored = false;
  let failNext = { count: 0, status: 502 };

  function set(entityId: string, state: string, attributes?: Record<string, unknown>): void {
    const old = states.get(entityId);
    const now = new Date().toISOString();
    const next: HaState = {
      entity_id: entityId,
      state,
      attributes: { ...(old?.attributes ?? { friendly_name: entityId }), ...attributes },
      last_changed: old && old.state === state ? old.last_changed : now,
      last_updated: now,
    };
    states.set(entityId, next);
    for (const s of sockets) {
      if (!s.authed || s.subscription === null) continue;
      s.conn.send(
        JSON.stringify({
          id: s.subscription,
          type: 'event',
          event: { event_type: 'state_changed', data: { entity_id: entityId, new_state: next, old_state: old ?? null }, origin: 'LOCAL', time_fired: now },
        }),
      );
    }
  }

  function remove(entityId: string): void {
    const old = states.get(entityId);
    if (!old) return;
    states.delete(entityId);
    for (const s of sockets) {
      if (!s.authed || s.subscription === null) continue;
      s.conn.send(JSON.stringify({ id: s.subscription, type: 'event', event: { event_type: 'state_changed', data: { entity_id: entityId, new_state: null, old_state: old } } }));
    }
  }

  /** What a service call does to the house. Unknown services are accepted and ignored, like a no-op. */
  function applyService(domain: string, service: string, data: Record<string, unknown>): void {
    const ids = ([] as unknown[]).concat(data.entity_id ?? []).filter((x): x is string => typeof x === 'string');
    for (const id of ids) {
      const cur = states.get(id);
      if (!cur || !id.startsWith(`${domain}.`)) continue;
      const a = cur.attributes;
      if (domain === 'light') {
        if (service === 'turn_off') set(id, 'off', { brightness: null });
        if (service === 'turn_on') {
          const pct = clampNumber(data.brightness_pct, 1, 100);
          const kelvin = clampNumber(data.color_temp_kelvin, 1000, 10000);
          const dimmable = Array.isArray(a.supported_color_modes) && !a.supported_color_modes.includes('onoff');
          set(id, 'on', {
            ...(dimmable ? { brightness: pct !== null ? Math.round((pct / 100) * 255) : ((a.brightness as number | null) ?? 255) } : {}),
            ...(kelvin !== null ? { color_temp_kelvin: kelvin } : {}),
          });
        }
      } else if (domain === 'switch') {
        if (service === 'turn_on') set(id, 'on');
        if (service === 'turn_off') set(id, 'off');
      } else if (domain === 'climate') {
        if (service === 'set_temperature' && typeof data.temperature === 'number') {
          const current = a.current_temperature as number;
          set(id, cur.state, { temperature: data.temperature, hvac_action: cur.state === 'off' ? 'off' : current < data.temperature ? 'heating' : 'idle' });
        }
        if (service === 'set_hvac_mode' && typeof data.hvac_mode === 'string') {
          set(id, data.hvac_mode, { hvac_action: data.hvac_mode === 'off' ? 'off' : (a.current_temperature as number) < (a.temperature as number) ? 'heating' : 'idle' });
        }
        if (service === 'turn_off') set(id, 'off', { hvac_action: 'off' });
        if (service === 'turn_on') set(id, 'heat', { hvac_action: 'idle' });
        if (service === 'set_preset_mode' && typeof data.preset_mode === 'string') set(id, cur.state, { preset_mode: data.preset_mode });
      } else if (domain === 'water_heater') {
        if (service === 'turn_off') set(id, 'off', { operation_mode: 'off' });
        if (service === 'turn_on') set(id, 'eco', { operation_mode: 'eco' });
        if (service === 'set_operation_mode' && typeof data.operation_mode === 'string') set(id, data.operation_mode, { operation_mode: data.operation_mode });
      } else if (domain === 'scene' && service === 'turn_on') {
        set(id, new Date().toISOString());
        if (id === 'scene.movie_night') {
          set('light.living_room_ceiling', 'on', { brightness: 51 });
          set('light.reading_lamp', 'off');
        }
      } else if (domain === 'script' && service === 'turn_on') {
        set(id, 'off', { last_triggered: new Date().toISOString() });
      }
    }
  }

  const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    res.writeHead(status, { 'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json', 'Content-Length': Buffer.byteLength(text) });
    res.end(text);
  };

  const readBody = (req: http.IncomingMessage): Promise<Record<string, unknown>> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
          resolve(parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {});
        } catch {
          resolve({});
        }
      });
    });

  const server = http.createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    record(requests, `${req.method} ${path}`);
    if (!path.startsWith('/api')) return sendJson(res, 404, '404: Not Found');
    if (down) return sendJson(res, 503, 'Service Unavailable');
    if (restStatus !== null) return sendJson(res, restStatus, `${restStatus}: Forbidden`);
    if (req.headers.authorization !== `Bearer ${token}`) return sendJson(res, 401, '401: Unauthorized');

    if (req.method === 'GET' && (path === '/api/' || path === '/api')) return sendJson(res, 200, { message: 'API running.' });
    if (req.method === 'GET' && path === '/api/config') {
      return sendJson(res, 200, { location_name: 'Hazel Cottage', version: '2026.11.2', time_zone: 'Europe/London', unit_system: { temperature: '°C', length: 'km' }, state: 'RUNNING' });
    }
    if (req.method === 'GET' && path === '/api/states') return sendJson(res, 200, [...states.values()]);
    if (req.method === 'GET' && path.startsWith('/api/states/')) {
      const s = states.get(decodeURIComponent(path.slice('/api/states/'.length)));
      return s ? sendJson(res, 200, s) : sendJson(res, 404, { message: 'Entity not found.' });
    }
    if (req.method === 'POST' && path === '/api/template') {
      const body = await readBody(req);
      if (body.template !== AREA_TEMPLATE) return sendJson(res, 400, { message: 'The fake only renders the area template' });
      const areaOf = (entityId: string): string | null => {
        const e = house.entries.find((x) => x.entity_id === entityId);
        return e?.area_id ?? house.devices.find((d) => d.id === e?.device_id)?.area_id ?? null;
      };
      return sendJson(
        res,
        200,
        JSON.stringify(house.areas.map((a) => ({ id: a.area_id, name: a.name, entities: house.entries.filter((e) => !e.disabled_by && areaOf(e.entity_id) === a.area_id).map((e) => e.entity_id) }))),
      );
    }
    const svc = /^\/api\/services\/([a-z_]+)\/([a-z_]+)$/.exec(path);
    if (req.method === 'POST' && svc) {
      const data = await readBody(req);
      record(calls, { domain: svc[1], service: svc[2], data });
      if (serviceFailure !== null) return sendJson(res, serviceFailure, { message: 'extra keys not allowed' });
      if (failNext.count > 0) {
        failNext.count--;
        return sendJson(res, failNext.status, { message: 'Temporarily unavailable' });
      }
      if (!servicesIgnored) applyService(svc[1], svc[2], data);
      if (serviceDelayMs > 0) await new Promise((r) => setTimeout(r, serviceDelayMs));
      return sendJson(res, 200, []);
    }
    return sendJson(res, 404, '404: Not Found');
  });

  server.on('upgrade', (req, socket) => {
    // Node leaves an upgraded socket with no error listener: a connection reset must not end the process.
    socket.on('error', () => socket.destroy());
    if (socketsRefused || (req.url ?? '').split('?')[0] !== '/api/websocket') {
      socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
      return;
    }
    const conn = acceptWebSocket(req, socket);
    if (!conn) return;
    const entry = { conn, authed: false, subscription: null as number | null };
    sockets.add(entry);
    // Home Assistant gives a new connection only a few seconds to sign in.
    const signIn = setTimeout(() => {
      if (!entry.authed) conn.destroy();
    }, opts.signInMs ?? 10_000);
    signIn.unref();
    conn.onClose = () => {
      clearTimeout(signIn);
      sockets.delete(entry);
    };
    conn.send(JSON.stringify({ type: 'auth_required', ha_version: '2026.11.2' }));
    conn.onText = (text) => {
      let msg: { id?: number; type?: string; access_token?: string; event_type?: string };
      try {
        msg = JSON.parse(text);
      } catch {
        return;
      }
      // `null` and other bare values are valid JSON but not a command.
      if (!msg || typeof msg !== 'object') return;
      if (!entry.authed) {
        if (msg.type === 'auth' && msg.access_token === token) {
          entry.authed = true;
          conn.send(JSON.stringify({ type: 'auth_ok', ha_version: '2026.11.2' }));
        } else {
          conn.send(JSON.stringify({ type: 'auth_invalid', message: 'Invalid access token or password' }));
          conn.close();
        }
        return;
      }
      const reply = (result: unknown, success = true) => conn.send(JSON.stringify({ id: msg.id, type: 'result', success, ...(success ? { result } : { error: { code: 'unknown_command', message: 'Unknown command.' } }) }));
      switch (msg.type) {
        case 'subscribe_events':
          if (msg.event_type === 'state_changed') entry.subscription = msg.id ?? null;
          return reply(null);
        case 'get_states':
          return reply([...states.values()]);
        case 'config/area_registry/list':
          return registriesRefused ? reply(null, false) : reply(house.areas);
        case 'config/entity_registry/list':
          return registriesRefused ? reply(null, false) : reply(house.entries);
        case 'config/device_registry/list':
          return registriesRefused ? reply(null, false) : reply(house.devices);
        case 'ping':
          return void conn.send(JSON.stringify({ id: msg.id, type: 'pong' }));
        default:
          return reply(null, false);
      }
    };
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port ?? 0, opts.host ?? '127.0.0.1', resolve);
  });
  const port = (server.address() as AddressInfo).port;

  const dropSockets = () => {
    for (const s of sockets) s.conn.destroy();
    sockets.clear();
  };

  return {
    url: `http://127.0.0.1:${port}`,
    port,
    token,
    house,
    calls,
    requests,
    socketCount: () => [...sockets].filter((s) => s.authed).length,
    get: (id) => states.get(id),
    set,
    remove,
    refuseSockets(refuse) {
      socketsRefused = refuse;
      if (refuse) dropSockets();
    },
    dropSockets,
    setDown(value) {
      down = value;
    },
    refuseRegistries(refuse) {
      registriesRefused = refuse;
    },
    slowServices(ms) {
      serviceDelayMs = ms;
    },
    failServices(status) {
      serviceFailure = status;
    },
    answerRestWith(status) {
      restStatus = status;
    },
    ignoreServices(ignore) {
      servicesIgnored = ignore;
    },
    failNextServices(count, status) {
      failNext = { count, status };
    },
    async stop() {
      dropSockets();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
