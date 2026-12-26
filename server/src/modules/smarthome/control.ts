/**
 * The control routes — the only way anything in the house is changed through Homewick.
 *
 * Every request goes through the same gates, in this order:
 *   1. the smart home is set up and reviewed                       (409 otherwise)
 *   2. this person or display may control this group of things     (403)
 *   3. the thing exists, is of the expected kind, is included, and
 *      is one this viewer may use at all                            (404 — never "exists but hidden")
 *      (plain plugs, routines and scenes that change more than lights do not exist for
 *      children or wall displays, whatever they are allowed; and children and displays only
 *      have the things a grown-up put on their allow-list)
 *   4. on a wall display, anything beyond ordinary lights needs a person's PIN (step-up), and on
 *      a look-only one lights do too; that person must be allowed it (403 step_up_required)
 *   5. the value is valid for this particular device, and heating stays inside the family's
 *      safe range                                                   (400)
 *   6. nobody else is changing the same thing at this moment       (409 busy; the very same
 *      request at the same moment shares the first one's outcome)
 * and then `runtime.call`, which only knows a fixed list of services and fields.
 * There is no route that takes a Home Assistant identifier, service or free-form data.
 *
 * A command Home Assistant did not answer in time is never reported as done: it comes back
 * `outcome: 'pending'` with a `commandId`, and `GET /api/smarthome/commands/:id` says how it
 * settled once Homewick has seen the device's real state (see commands.ts).
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ID, SmartCommandResult, SmartCommandStatus, SmartHomeCan } from '@homewick/shared';
import type { AuthContext } from '../../core/types.js';
import { requireStepUp } from '../../core/auth.js';
import { badRequest, forbidden, httpError, notFound, parse } from '../../core/util.js';
import { boostBlocked, heatingRange } from './access.js';
import type { Expectation } from './commands.js';
import type { HaState } from './ha.js';
import { whoOf, type Log, type Who } from './log.js';
import { hvacModeFor, isAvailable, readHeating, readLight } from './read.js';
import { BOOST_MINUTES, type Runtime } from './runtime.js';
import type { Thing } from './store.js';

const lightCommand = z
  .object({
    on: z.boolean().optional(),
    brightness: z.number().int().min(1).max(100).optional(),
    colourTemp: z.number().min(1000).max(12000).optional(),
  })
  .strict()
  .refine((b) => b.on !== undefined || b.brightness !== undefined || b.colourTemp !== undefined, 'Say what to change');

const allOff = z.object({ roomId: z.string().min(1).max(40).nullable().optional() }).strict();

const heatingCommand = z
  .object({
    target: z.number().finite().optional(),
    on: z.boolean().optional(),
    mode: z.enum(['off', 'heat', 'auto']).optional(),
    boost: z.boolean().optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Say what to change')
  .refine((b) => b.on === undefined || b.mode === undefined, 'Send either on or mode, not both');

const hotWaterCommand = z.object({ on: z.boolean() }).strict();

/** What heating is set to when it is turned on without saying what temperature it is at, kept inside the safe range. */
const COMFORT = { '°C': 20, '°F': 68 } as const;

/* ───────────── What "it worked" looks like, for each command ───────────── */

const SLACK_MS = 5_000;
const pctOf = (s: HaState) => (typeof s.attributes.brightness === 'number' ? Math.round((s.attributes.brightness / 255) * 100) : null);
const near = (a: unknown, b: number, within: number) => typeof a === 'number' && Math.abs(a - b) <= within;
const after = (iso: unknown, since: number) => typeof iso === 'string' && Date.parse(iso) >= since - SLACK_MS;

function expect(thing: Thing, what: string, met: (s: HaState) => boolean): Expectation {
  return { thingId: thing.id, entityId: thing.entityId, name: thing.name, what, met: (s) => isAvailable(s) && met(s) };
}

export function registerControl(app: FastifyInstance, rt: Runtime, log: Log): void {
  const store = rt.store;

  /** Gates 1 and 2. */
  function ready(): void {
    if (!rt.configured() || !rt.setupDone()) throw httpError(409, 'not_set_up', 'The smart home is not set up yet');
  }
  function allow(auth: AuthContext, group: keyof Omit<SmartHomeCan, 'setup'>, message: string): void {
    ready();
    if (!rt.groupCan(auth)[group]) throw forbidden(message);
  }

  /** Gate 3. */
  function thingOf(auth: AuthContext, id: string, kinds: Thing['kind'][], what: string): Thing {
    const thing = store.thing(id);
    if (!thing || !kinds.includes(thing.kind) || !rt.mayUse(auth, thing)) throw notFound(`No such ${what}`);
    return thing;
  }

  /**
   * Gate 4. On a wall display, ordinary lights on its list need nothing more (unless it is set to
   * look only); anything else needs someone to say who they are with their PIN, and they must be
   * allowed to use it themselves. `person` is who gave their PIN.
   */
  function actorFor(req: FastifyRequest, thing: Thing | null, ordinaryLights = false): { who: Who; person: AuthContext | null } {
    const auth = req.auth!;
    const lookOnly = req.homewickDisplay?.config.allowTicks === false;
    const nothingMore = !lookOnly && (ordinaryLights || Boolean(thing && rt.lightLike(thing)));
    if (auth.role !== 'display' || nothingMore) return { who: whoOf(app, req), person: null };
    const person = requireStepUp(req);
    const as: AuthContext = { sessionId: auth.sessionId, role: person.role, memberId: person.memberId };
    if (thing && !rt.mayUse(as, thing)) throw forbidden(`${person.name} is not allowed to use ${thing.name}`);
    return { who: whoOf(app, req, person), person: as };
  }

  const responding = (thing: Thing) => {
    const s = rt.stateOf(thing);
    if (!isAvailable(s)) throw httpError(409, 'unavailable', `${thing.name} is not responding at the moment`);
    return s;
  };

  /* ───────────── One change at a time per thing ───────────── */

  const inFlight = new Map<ID, { sig: string; done: Promise<SmartCommandResult> }>();

  /**
   * Two people changing the same thing at the same moment get one sensible outcome: the very same
   * request shares the first one's result (one call to Home Assistant); a different one is turned
   * away until the first has finished, rather than racing it.
   */
  async function exclusive(req: FastifyRequest, things: Thing[], sig: string, run: () => Promise<SmartCommandResult>): Promise<SmartCommandResult> {
    const busy = things.map((t) => inFlight.get(t.id)).filter((x): x is { sig: string; done: Promise<SmartCommandResult> } => Boolean(x));
    if (busy.length) {
      if (busy.length === things.length && busy.every((b) => b.sig === sig && b.done === busy[0].done)) {
        const shared = await busy[0].done;
        if (shared.commandId) rt.commands.share(shared.commandId, req.auth!.sessionId);
        return shared;
      }
      const name = things.length === 1 ? things[0].name : 'one of those';
      throw httpError(409, 'busy', `Someone else is changing ${name} right now. Try again in a moment.`);
    }
    // Earlier unconfirmed commands for these things can no longer be judged once a new one goes out.
    rt.commands.supersede(things.map((t) => t.id));
    const done = run();
    for (const t of things) inFlight.set(t.id, { sig, done });
    try {
      return await done;
    } finally {
      for (const t of things) if (inFlight.get(t.id)?.done === done) inFlight.delete(t.id);
    }
  }

  /** Turn "Home Assistant answered" / "it timed out" into the result the browser sees. */
  function result(req: FastifyRequest, changed: number, confirmed: boolean, expectations: Expectation[]): SmartCommandResult {
    if (confirmed || !expectations.length) return { ok: true, changed, confirmed: true, outcome: 'confirmed', commandId: null };
    const t = rt.commands.follow(req.auth!.sessionId, expectations);
    const done = t.outcome === 'confirmed';
    return { ok: true, changed, confirmed: done, outcome: done ? 'confirmed' : 'pending', commandId: done ? null : t.id };
  }

  const pendingNote = (r: SmartCommandResult) => (r.outcome === 'pending' ? ' (waiting for Home Assistant to confirm)' : '');

  /* ───────────── How a command turned out ───────────── */

  app.get<{ Params: { id: string } }>('/api/smarthome/commands/:id', async (req): Promise<SmartCommandStatus> => {
    const status = rt.commands.status(req.params.id, req.auth!.sessionId);
    if (!status) throw notFound('No such command');
    return status;
  });

  /* ───────────── Lights, lamps on plugs, and plain plugs ───────────── */

  app.post('/api/smarthome/lights/all-off', { config: { displayWritable: true } }, async (req): Promise<SmartCommandResult> => {
    const auth = req.auth!;
    allow(auth, 'lights', 'You are not allowed to control the lights');
    const body = parse(allOff, req.body ?? {});
    if (body.roomId) {
      const room = store.room(body.roomId);
      if (!room || room.hidden) throw notFound('No such room');
    }
    // Lights and lamps only: "all off" must never switch off a plug with the freezer on it. Children
    // and displays only switch off the ones on their own list.
    const listed = store.things().filter((t) => rt.lightLike(t) && rt.mayUse(auth, t) && (!body.roomId || t.roomId === body.roomId) && rt.stateOf(t)?.state === 'on');
    const { who, person } = actorFor(req, null, true);
    if (person && !rt.groupCan(person).lights) throw forbidden('You are not allowed to control the lights');
    const on = person ? listed.filter((t) => rt.mayUse(person, t)) : listed;
    if (!on.length) return { ok: true, changed: 0, confirmed: true, outcome: 'confirmed', commandId: null };
    const res = await exclusive(req, on, `all-off:${on.map((t) => t.id).sort().join(',')}`, async () => {
      const lights = on.filter((t) => t.kind === 'light');
      const lamps = on.filter((t) => t.kind === 'switch');
      let confirmed = true;
      if (lights.length) confirmed = (await rt.call(lights, 'turn_off')) && confirmed;
      if (lamps.length) confirmed = (await rt.call(lamps, 'turn_off')) && confirmed;
      return result(req, on.length, confirmed, on.map((t) => expect(t, 'turn off', (s) => s.state === 'off')));
    });
    const where = body.roomId ? ` in ${store.room(body.roomId)?.name ?? 'a room'}` : '';
    log(who, { action: 'updated', recordType: 'smarthome.lights', recordId: body.roomId ?? null, summary: `turned off ${on.length === 1 ? on[0].name : `${on.length} lights`}${where}${pendingNote(res)}` });
    return res;
  });

  app.post<{ Params: { id: string } }>('/api/smarthome/lights/:id', { config: { displayWritable: true } }, async (req): Promise<SmartCommandResult> => {
    const auth = req.auth!;
    ready();
    const can = rt.groupCan(auth);
    if (!can.lights && !can.plugs) throw forbidden('You are not allowed to control the lights');
    // A plain plug is for grown-ups; to anyone else it does not exist.
    const thing = thingOf(auth, req.params.id, ['light', 'switch'], 'light');
    const body = parse(lightCommand, req.body);
    const { who } = actorFor(req, thing);
    const light = readLight(thing, responding(thing));

    let service: 'turn_on' | 'turn_off';
    const data: Record<string, unknown> = {};
    let what = 'turn on';
    let summary = `turned on ${thing.name}`;
    if (body.on === false) {
      if (body.brightness !== undefined || body.colourTemp !== undefined) throw badRequest('Turning it off cannot also set how bright it is');
      service = 'turn_off';
      what = 'turn off';
      summary = `turned off ${thing.name}`;
    } else {
      service = 'turn_on';
      if (body.brightness !== undefined) {
        if (!light.dimmable) throw badRequest(`${thing.name} cannot be dimmed`);
        data.brightness_pct = body.brightness;
        what = `change to ${body.brightness}%`;
        summary = `set ${thing.name} to ${body.brightness}%`;
      }
      if (body.colourTemp !== undefined) {
        if (!light.colourTemp) throw badRequest(`${thing.name} cannot change between warm and cool white`);
        if (body.colourTemp < light.colourTemp.min || body.colourTemp > light.colourTemp.max) throw badRequest('That is outside what this light can do');
        data.color_temp_kelvin = Math.round(body.colourTemp);
        if (body.brightness === undefined) {
          what = 'change colour';
          summary = `changed the colour of ${thing.name}`;
        }
      }
    }
    const res = await exclusive(req, [thing], `light:${thing.id}:${service}:${JSON.stringify(data)}`, async () => {
      const confirmed = await rt.call([thing], service, data);
      const check = expect(thing, what, (s) => {
        if (service === 'turn_off') return s.state === 'off';
        if (s.state !== 'on') return false;
        if (data.brightness_pct !== undefined && thing.kind === 'light' && !near(pctOf(s), data.brightness_pct as number, 2)) return false;
        if (data.color_temp_kelvin !== undefined && !near(s.attributes.color_temp_kelvin, data.color_temp_kelvin as number, 100)) return false;
        return true;
      });
      return result(req, 1, confirmed, [check]);
    });
    log(who, { action: 'updated', recordType: 'smarthome.device', recordId: thing.id, summary: `${summary}${pendingNote(res)}`, dedupeKey: `${thing.id}:${service}:${data.brightness_pct !== undefined ? 'level' : data.color_temp_kelvin !== undefined ? 'colour' : 'switch'}` });
    return res;
  });

  /* ───────────── Scenes (and routines the family opted in) ───────────── */

  app.post<{ Params: { id: string } }>('/api/smarthome/scenes/:id/activate', { config: { displayWritable: true } }, async (req): Promise<SmartCommandResult> => {
    const auth = req.auth!;
    ready();
    if (!rt.groupCan(auth).scenes) throw forbidden('You are not allowed to use scenes');
    // Routines, and scenes that change more than lights, are for grown-ups; to anyone else they
    // do not exist. What a scene changes is read again now, not trusted from when it was set up.
    const thing = thingOf(auth, req.params.id, ['scene', 'script'], 'scene');
    parse(z.object({}).strict(), req.body ?? {});
    if (!rt.stateOf(thing) || rt.stateOf(thing)?.state === 'unavailable') throw httpError(409, 'unavailable', `${thing.name} is not available at the moment`);
    const { who } = actorFor(req, thing);
    const res = await exclusive(req, [thing], `scene:${thing.id}`, async () => {
      const sentAt = Date.now();
      const confirmed = await rt.call([thing], 'turn_on');
      // A scene's state is when it was last used; a routine says when it last ran.
      const check = expect(thing, 'run', (s) => (thing.kind === 'scene' ? after(s.state, sentAt) : s.state === 'on' || after(s.attributes.last_triggered, sentAt)));
      return result(req, 1, confirmed, [check]);
    });
    log(who, { action: 'updated', recordType: 'smarthome.device', recordId: thing.id, summary: `ran ${thing.name}${pendingNote(res)}` });
    return res;
  });

  /* ───────────── Heating and hot water ───────────── */

  app.post<{ Params: { id: string } }>('/api/smarthome/heating/:id', async (req): Promise<SmartCommandResult> => {
    const auth = req.auth!;
    allow(auth, 'heating', 'You are not allowed to control the heating');
    const thing = thingOf(auth, req.params.id, ['heating'], 'heating zone');
    const body = parse(heatingCommand, req.body);
    const s = responding(thing);
    const zone = readHeating(thing, s, rt.client?.config?.temperatureUnit ?? '°C', rt.boosts()[thing.id]);
    const range = heatingRange(rt, thing, zone);
    const who = whoOf(app, req);

    // Validate everything before changing anything.
    let target: number | null = null;
    if (body.target !== undefined) {
      if (body.target < range.min || body.target > range.max) {
        throw badRequest(range.safe ? `Choose a temperature between ${range.min}° and ${range.max}° — the family’s safe range for ${thing.name}` : `Choose a temperature between ${zone.min}° and ${zone.max}°`);
      }
      target = Math.round(body.target / zone.step) * zone.step;
    }
    let hvac: string | null = null;
    let onOff: 'turn_on' | 'turn_off' | null = null;
    if (body.mode !== undefined) {
      hvac = hvacModeFor(s, body.mode);
      if (!hvac) throw badRequest(`${thing.name} does not have that setting`);
    } else if (body.on === true && !zone.on) {
      hvac = hvacModeFor(s, 'heat') ?? hvacModeFor(s, 'auto');
      if (!hvac) onOff = 'turn_on';
    } else if (body.on === false && zone.on) {
      hvac = hvacModeFor(s, 'off');
      if (!hvac) onOff = 'turn_off';
    }
    if (body.boost === true && !zone.boost.available) throw badRequest(`${thing.name} does not have a boost`);
    // A boost heats past any temperature set here, so it is not for a child where the family has set a highest one.
    if (body.boost === true && boostBlocked(rt, auth, thing)) throw forbidden(`Ask a grown-up to boost ${thing.name}. The family has set a highest temperature for it.`);
    const turningOn = (hvac !== null && hvac !== 'off') || onOff === 'turn_on';
    if (range.unmet && auth.role === 'child' && (target !== null || turningOn)) {
      throw forbidden(`Ask a grown-up to change ${thing.name}. The family’s safe range no longer fits this thermostat.`);
    }
    // Turning it on with a target outside the safe range (set before the range was, or by Home
    // Assistant itself) brings the target inside it too. A thermostat that gives no target while off
    // may remember any temperature, so it is given one. (A schedule or two-temperature mode takes none.)
    if (target === null && turningOn && range.safe) {
      const inside = (t: number) => Math.min(range.max, Math.max(range.min, t));
      if (zone.target !== null) {
        if (inside(zone.target) !== zone.target) target = inside(zone.target);
      } else if (hvac === 'heat' || onOff === 'turn_on') {
        target = inside(zone.unit === '°F' ? COMFORT['°F'] : COMFORT['°C']);
      }
    }

    const sig = `heating:${thing.id}:${JSON.stringify({ target, hvac, onOff, boost: body.boost ?? null })}`;
    const res = await exclusive(req, [thing], sig, async () => {
      let changed = 0;
      let confirmed = true;
      const checks: Expectation[] = [];
      const call = async (service: string, data: Record<string, unknown> | undefined, check: Expectation) => {
        const ok = await rt.call([thing], service, data);
        confirmed = ok && confirmed;
        if (!ok) checks.push(check);
        changed++;
      };
      if (hvac) await call('set_hvac_mode', { hvac_mode: hvac }, expect(thing, hvac === 'off' ? 'turn off' : 'turn on', (x) => x.state === hvac));
      if (onOff) await call(onOff, undefined, expect(thing, onOff === 'turn_on' ? 'turn on' : 'turn off', (x) => (onOff === 'turn_on' ? x.state !== 'off' : x.state === 'off')));
      if (target !== null) {
        const t = target;
        await call('set_temperature', { temperature: t }, expect(thing, `change to ${t}°`, (x) => near(x.attributes.temperature, t, 0.05)));
      }
      if (body.boost !== undefined) {
        const record = rt.boosts()[thing.id];
        const current = typeof s.attributes.preset_mode === 'string' ? s.attributes.preset_mode : 'none';
        const presets = Array.isArray(s.attributes.preset_modes) ? s.attributes.preset_modes.filter((p): p is string => typeof p === 'string') : [];
        const fallback = presets.includes('none') ? 'none' : (presets.find((p) => p !== 'boost') ?? 'none');
        if (body.boost) {
          const previous = current === 'boost' ? (record?.previous ?? fallback) : current;
          // Recorded first, so the hour is counted even when the device is slow to confirm.
          rt.setBoost(thing.id, { until: rt.now().getTime() + BOOST_MINUTES * 60_000, previous });
          try {
            await call('set_preset_mode', { preset_mode: 'boost' }, expect(thing, 'start boosting', (x) => x.attributes.preset_mode === 'boost'));
          } catch (err) {
            if (record) rt.setBoost(thing.id, record);
            else rt.setBoost(thing.id, null);
            throw err;
          }
        } else if (current === 'boost') {
          const previous = record?.previous && presets.includes(record.previous) ? record.previous : fallback;
          await call('set_preset_mode', { preset_mode: previous }, expect(thing, 'stop boosting', (x) => x.attributes.preset_mode !== 'boost'));
          rt.setBoost(thing.id, null);
        } else if (record) {
          rt.setBoost(thing.id, null);
        }
      }
      rt.publishSoon();
      return result(req, changed, confirmed, checks);
    });

    const bits: string[] = [];
    const changes: { field: string; from: string | null; to: string | null }[] = [];
    if (hvac || onOff) {
      const to = hvac === 'off' || onOff === 'turn_off' ? 'off' : hvac === 'auto' || hvac === 'heat_cool' ? 'on its schedule' : 'on';
      bits.push(`turned ${thing.name} heating ${to === 'on its schedule' ? 'back to its schedule' : to}`);
      changes.push({ field: 'Heating', from: zone.on ? (zone.mode === 'auto' ? 'on its schedule' : 'on') : 'off', to });
    }
    if (target !== null) {
      bits.push(`set ${thing.name} to ${target}°`);
      changes.push({ field: 'Target', from: zone.target === null ? null : `${zone.target}°`, to: `${target}°` });
    }
    if (body.boost !== undefined) bits.push(body.boost ? `boosted ${thing.name} for an hour` : `stopped the boost in ${thing.name}`);
    if (bits.length) log(who, { action: 'updated', recordType: 'smarthome.device', recordId: thing.id, summary: `${bits.join(' and ')}${pendingNote(res)}`, changes, dedupeKey: `${thing.id}:${sig}` });
    return res;
  });

  app.post<{ Params: { id: string } }>('/api/smarthome/hot-water/:id', async (req): Promise<SmartCommandResult> => {
    const auth = req.auth!;
    allow(auth, 'heating', 'You are not allowed to control the hot water');
    const thing = thingOf(auth, req.params.id, ['hot_water'], 'hot water');
    const body = parse(hotWaterCommand, req.body);
    responding(thing);
    const who = whoOf(app, req);
    const res = await exclusive(req, [thing], `water:${thing.id}:${body.on}`, async () => {
      const confirmed = await rt.call([thing], body.on ? 'turn_on' : 'turn_off');
      return result(req, 1, confirmed, [expect(thing, body.on ? 'turn on' : 'turn off', (s) => (body.on ? s.state !== 'off' : s.state === 'off'))]);
    });
    log(who, { action: 'updated', recordType: 'smarthome.device', recordId: thing.id, summary: `turned ${body.on ? 'on' : 'off'} ${thing.name}${pendingNote(res)}` });
    return res;
  });
}
