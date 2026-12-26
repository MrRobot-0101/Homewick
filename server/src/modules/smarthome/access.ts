/**
 * Who may use what: per-child and per-wall-display allow-lists, the family's safe heating ranges,
 * and the household-wide groups of controls children and displays may have at all.
 *
 * Grown-ups (admins and adults) choose these. Children and wall displays can only ever control the
 * things chosen for them, and only within the groups in `permissions` — plain plugs, routines and
 * scenes that change more than lights are never on offer to them. An empty list means nothing.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ID, SmartAccess, SmartAccessChoice, SmartHeatingLimit, SmartPermissions } from '@homewick/shared';
import type { AuthContext } from '../../core/types.js';
import { badRequest, notFound, parse } from '../../core/util.js';
import { readHeating } from './read.js';
import type { Runtime } from './runtime.js';
import type { AccessSubject, Thing } from './store.js';
import { whoOf, type Log } from './log.js';

/* ───────────── Which display is asking ───────────── */

const linkBySession = new Map<string, string | null>();

/**
 * The display link a wall display's session belongs to, or null. Uses core's `displayLinkId` on
 * the request's auth when core provides it, otherwise the session's row.
 */
export function displayLinkOf(app: FastifyInstance, auth: AuthContext): string | null {
  if (auth.role !== 'display') return null;
  const given = (auth as AuthContext & { displayLinkId?: unknown }).displayLinkId;
  if (typeof given === 'string' && given) return given;
  if (linkBySession.has(auth.sessionId)) return linkBySession.get(auth.sessionId) ?? null;
  let id: string | null = null;
  try {
    const row = app.db.prepare('SELECT display_link_id AS id FROM sessions WHERE id = ?').get(auth.sessionId) as { id: string | null } | undefined;
    id = row?.id ?? null;
  } catch {
    id = null;
  }
  if (linkBySession.size > 500) linkBySession.clear();
  linkBySession.set(auth.sessionId, id);
  return id;
}

/** Every display link (id and name). Empty if the table cannot be read. */
export function displayLinks(app: FastifyInstance): { id: string; name: string }[] {
  try {
    return app.db.prepare('SELECT id, name FROM display_links ORDER BY created_at').all() as { id: string; name: string }[];
  } catch {
    return [];
  }
}

/** The allow-list that applies to this viewer, or null for grown-ups (who are not restricted by one). */
export function subjectOf(app: FastifyInstance, auth: AuthContext): AccessSubject | null {
  if (auth.role === 'child' && auth.memberId) return `member:${auth.memberId}`;
  if (auth.role === 'display') {
    const link = displayLinkOf(app, auth);
    return link ? `display:${link}` : null;
  }
  return null;
}

/* ───────────── What may be offered ───────────── */

/** Something a child may be given: lights and lamps, light-only scenes, heating and hot water. */
export function forChildren(rt: Runtime, t: Thing): boolean {
  if (!rt.visible(t)) return false;
  if (rt.lightLike(t) || t.kind === 'heating' || t.kind === 'hot_water') return true;
  return t.kind === 'scene' && !rt.sceneScope(t).grownUpsOnly;
}

/** Something a wall display may be given: lights and lamps, and light-only scenes. Never heating, plugs or routines. */
export function forDisplays(rt: Runtime, t: Thing): boolean {
  if (!rt.visible(t)) return false;
  if (rt.lightLike(t)) return true;
  return t.kind === 'scene' && !rt.sceneScope(t).grownUpsOnly;
}

/**
 * The temperatures a heating zone may be set to: the device's limits, narrowed by the family's safe range.
 * `unmet`: the device's limits no longer reach that range, so children may only turn the zone off.
 */
export function heatingRange(rt: Runtime, thing: Thing, device: { min: number; max: number }): { min: number; max: number; safe: { min: number; max: number } | null; unmet?: true } {
  const limit = rt.store.heatingLimits()[thing.id];
  if (!limit || (limit.min === null && limit.max === null)) return { min: device.min, max: device.max, safe: null };
  const min = Math.max(device.min, limit.min ?? device.min);
  const max = Math.min(device.max, limit.max ?? device.max);
  // A range the device has since narrowed past: grown-ups get the device's own.
  if (min > max) return { min: device.min, max: device.max, safe: null, unmet: true };
  return { min, max, safe: { min, max } };
}

/** A child cannot start a boost in a zone where the family has set a highest safe temperature. */
export function boostBlocked(rt: Runtime, auth: AuthContext, thing: Thing): boolean {
  return auth.role === 'child' && (rt.store.heatingLimits()[thing.id]?.max ?? null) !== null;
}

/* ───────────── Routes (grown-ups) ───────────── */

const ids = z.object({ thingIds: z.array(z.string().min(1).max(40)).max(500) }).strict();
const limitInput = z.object({ min: z.number().finite().nullable(), max: z.number().finite().nullable() }).strict();
// Only the one that was changed is sent: a page's copy of the other may be out of date.
const permissionsInput = z.object({ children: z.enum(['none', 'lights', 'lights_heating']), display: z.enum(['view', 'lights_scenes']) }).strict().partial();

const CHILD_WORDS: Record<SmartPermissions['children'], string> = { none: 'nothing', lights: 'lights and light-only scenes', lights_heating: 'lights, light-only scenes and heating' };
const DISPLAY_WORDS: Record<SmartPermissions['display'], string> = { view: 'only show things', lights_scenes: 'control lights and light-only scenes' };

export function registerAccess(app: FastifyInstance, rt: Runtime, log: Log): void {
  const store = rt.store;
  const nameOf = (id: ID) => store.thing(id)?.name ?? 'something no longer in Homewick';
  const listText = (set: Iterable<ID>) => {
    const names = [...set].map(nameOf).sort((a, b) => a.localeCompare(b));
    return names.length ? names.join(', ') : 'nothing';
  };

  function build(): SmartAccess {
    const unit = rt.client?.config?.temperatureUnit ?? '°C';
    const rooms = new Map(store.rooms().map((r) => [r.id, r.name]));
    const choices: SmartAccessChoice[] = store
      .things()
      .filter((t) => forChildren(rt, t))
      .map((t) => ({
        id: t.id,
        name: t.name,
        kind: rt.lightLike(t) ? 'light' : (t.kind as SmartAccessChoice['kind']),
        roomName: t.roomId ? (rooms.get(t.roomId) ?? null) : null,
        forChildren: true,
        forDisplays: forDisplays(rt, t),
      }));
    const offered = new Set(choices.map((c) => c.id));
    const lists = store.allowLists();
    const pick = (subject: AccessSubject) => [...(lists.get(subject) ?? [])].filter((id) => offered.has(id));
    const limits = store.heatingLimits();
    const heating: SmartHeatingLimit[] = store
      .things()
      .filter((t) => t.kind === 'heating' && rt.visible(t))
      .map((t) => {
        const zone = readHeating(t, rt.stateOf(t), unit, undefined);
        return { id: t.id, name: t.name, min: limits[t.id]?.min ?? null, max: limits[t.id]?.max ?? null, deviceMin: zone.min, deviceMax: zone.max, step: zone.step, unit };
      });
    return {
      permissions: store.permissions(),
      children: rt
        .members()
        .filter((m) => m.role === 'child')
        .map((m) => ({ memberId: m.id, name: m.name, thingIds: pick(`member:${m.id}`) })),
      displays: displayLinks(app).map((d) => ({ displayId: d.id, name: d.name, thingIds: pick(`display:${d.id}`) })),
      choices,
      heating,
    };
  }

  app.get('/api/smarthome/access', { config: { adult: true } }, async (): Promise<SmartAccess> => build());

  // Any grown-up, like the rest of this screen (what each child and each display may use). The copy of this
  // choice in the first-time set-up is the admin's, with the rest of set-up.
  app.put('/api/smarthome/access/permissions', { config: { adult: true } }, async (req): Promise<SmartPermissions> => {
    const before = store.permissions();
    const body = { ...before, ...parse(permissionsInput, req.body) };
    store.setKv('permissions', body);
    const changes = [
      ...(before.children !== body.children ? [{ field: 'Children can control', from: CHILD_WORDS[before.children], to: CHILD_WORDS[body.children] }] : []),
      ...(before.display !== body.display ? [{ field: 'Wall displays can', from: DISPLAY_WORDS[before.display], to: DISPLAY_WORDS[body.display] }] : []),
    ];
    if (changes.length) log(whoOf(app, req), { action: 'updated', recordType: 'smarthome.permissions', recordId: null, summary: 'changed what children and wall displays may control in the smart home', changes });
    rt.publishNow();
    return body;
  });

  app.put<{ Params: { memberId: string } }>('/api/smarthome/access/members/:memberId', { config: { adult: true } }, async (req) => {
    const member = rt.members().find((m) => m.id === req.params.memberId);
    if (!member) throw notFound('No such family member');
    if (member.role !== 'child') throw badRequest('Grown-ups can already use everything that is included');
    const body = parse(ids, req.body);
    for (const id of body.thingIds) {
      const t = store.thing(id);
      if (!t || !forChildren(rt, t)) throw badRequest('Children can only be given lights, lamps, light-only scenes, heating and hot water that are included');
    }
    const subject: AccessSubject = `member:${member.id}`;
    const before = store.allowList(subject);
    store.setAllowList(subject, body.thingIds);
    const after = store.allowList(subject);
    log(whoOf(app, req), {
      action: 'updated',
      recordType: 'smarthome.access',
      recordId: member.id,
      summary: `changed what ${member.name} can use in the smart home`,
      changes: [{ field: `${member.name} can use`, from: listText(before), to: listText(after) }],
    });
    rt.publishNow();
    return { thingIds: [...after] };
  });

  app.put<{ Params: { displayId: string } }>('/api/smarthome/access/displays/:displayId', { config: { adult: true } }, async (req) => {
    const display = displayLinks(app).find((d) => d.id === req.params.displayId);
    if (!display) throw notFound('No such wall display');
    const body = parse(ids, req.body);
    for (const id of body.thingIds) {
      const t = store.thing(id);
      if (!t || !forDisplays(rt, t)) throw badRequest('A wall display can only be given lights, lamps and light-only scenes that are included');
    }
    const subject: AccessSubject = `display:${display.id}`;
    const before = store.allowList(subject);
    store.setAllowList(subject, body.thingIds);
    const after = store.allowList(subject);
    log(whoOf(app, req), {
      action: 'updated',
      recordType: 'smarthome.access',
      recordId: display.id,
      summary: `changed what the “${display.name}” wall display can use in the smart home`,
      changes: [{ field: `${display.name} can use`, from: listText(before), to: listText(after) }],
    });
    rt.publishNow();
    return { thingIds: [...after] };
  });

  app.put<{ Params: { id: string } }>('/api/smarthome/access/heating/:id', { config: { adult: true } }, async (req) => {
    const thing = store.thing(req.params.id);
    if (!thing || thing.kind !== 'heating' || !rt.visible(thing)) throw notFound('No such heating zone');
    const body = parse(limitInput, req.body);
    const unit = rt.client?.config?.temperatureUnit ?? '°C';
    const zone = readHeating(thing, rt.stateOf(thing), unit, undefined);
    for (const v of [body.min, body.max]) {
      if (v !== null && (v < zone.min || v > zone.max)) throw badRequest(`${thing.name} can only be set between ${zone.min}° and ${zone.max}°`);
    }
    if (body.min !== null && body.max !== null && body.min > body.max) throw badRequest('The lowest temperature must not be above the highest');
    const round = (v: number | null) => (v === null ? null : Math.round(v / zone.step) * zone.step);
    const next = { min: round(body.min), max: round(body.max) };
    const all = { ...store.heatingLimits() };
    const before = all[thing.id] ?? { min: null, max: null };
    if (next.min === null && next.max === null) delete all[thing.id];
    else all[thing.id] = next;
    store.setKv('heatingLimits', all);
    const text = (l: { min: number | null; max: number | null }) => (l.min === null && l.max === null ? 'no limit' : `${l.min ?? zone.min}°–${l.max ?? zone.max}°`);
    log(whoOf(app, req), {
      action: 'updated',
      recordType: 'smarthome.heating-range',
      recordId: thing.id,
      summary: `set the safe range for ${thing.name} heating to ${text(next)}`,
      changes: [{ field: 'Safe range', from: text(before), to: text(next) }],
    });
    rt.publishNow();
    return next;
  });
}
