/**
 * House settings (rooms, the meter-reading reminder) and the "Getting settled" checklist
 * for a new home.
 */
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { HouseChecklistItem, HouseSettings } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { badRequest, httpError, newId, notFound, nowIso, parse } from '../../core/util.js';
import { ADULT, addMonths, idParam, zDate, zName, type HouseCtx } from './common.js';
import { changesOf, keepDeleted, logActivity, text, yesNo } from './platform.js';

export const settingsMigrations: Migration[] = [
  {
    id: 'house-002-checklist',
    sql: `
      CREATE TABLE house_checklist (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        custom INTEGER NOT NULL DEFAULT 0,
        done_at TEXT,
        created_at TEXT NOT NULL
      );
    `,
  },
];

export const DEFAULT_ROOMS = [
  'Kitchen',
  'Living room',
  'Dining room',
  'Hallway',
  'Main bedroom',
  'Bedroom 2',
  'Bedroom 3',
  'Bathroom',
  'Downstairs loo',
  'Utility room',
  'Study',
  'Loft',
  'Garage',
  'Garden',
  'Shed',
];

/** Set once the family has put "Getting settled" away or brought it back themselves. */
const CHECKLIST_CHOSEN = 'checklist-chosen';

const DEFAULTS: HouseSettings = { rooms: DEFAULT_ROOMS, movedInOn: null, meterReminder: true, meterReminderDay: 1, checklistDismissed: false, displayAddress: 'hidden' };
export const DISPLAY_ADDRESS = ['hidden', 'street', 'postcode', 'full'] as const;
const DISPLAY_ADDRESS_WORDS: Record<HouseSettings['displayAddress'], string> = { hidden: 'hidden', street: 'street only', postcode: 'postcode only', full: 'full address' };

/** The starter checklist for a first home in the UK. Ids are stable: ticks are stored against them. */
export const CHECKLIST: { id: string; title: string; hint: string; url: string | null }[] = [
  { id: 'stopcock', title: 'Find the stopcock', hint: 'The tap that shuts off the water, often under the kitchen sink. Check it turns, and note where it is.', url: '/house/emergency' },
  { id: 'fuse-box', title: 'Find the fuse box', hint: 'Also called the consumer unit. Label the switches if nobody has.', url: '/house/emergency' },
  { id: 'gas-valve', title: 'Find the gas shut-off valve', hint: 'The lever by the gas meter. Worth knowing before you ever need it.', url: '/house/emergency' },
  { id: 'meter-readings', title: 'Take meter readings on moving day', hint: 'Gas, electricity and water. A photo of each is the best proof of where you started.', url: '/house/utilities?tab=meters' },
  { id: 'suppliers', title: 'Tell the energy and water suppliers you have moved in', hint: 'Find out who supplies the house and give them your opening readings.', url: '/house/utilities' },
  { id: 'insurance', title: 'Buildings insurance in place', hint: 'You are responsible from exchange of contracts, and your lender expects it. Add contents cover from moving day.', url: '/house/utilities' },
  { id: 'locks', title: 'Change the locks', hint: 'You cannot know who still has a key.', url: '/house/contacts' },
  { id: 'alarms', title: 'Test the smoke and carbon monoxide alarms', hint: 'Press the test button on each one. Then switch on the monthly reminder.', url: '/house/maintenance' },
  { id: 'council-tax', title: 'Set up council tax', hint: 'Register with your council and choose how to pay.', url: '/house/utilities' },
  { id: 'tv-licence', title: 'Sort out the TV licence', hint: 'Move your licence to the new address, or buy one if you watch live TV or iPlayer.', url: '/house/utilities' },
  { id: 'broadband', title: 'Arrange broadband', hint: 'It can take a couple of weeks to go live, so book early.', url: '/house/utilities' },
  { id: 'redirect-post', title: 'Redirect your post', hint: 'Royal Mail redirection covers the gaps while you change your address everywhere.', url: null },
  { id: 'address', title: 'Update your address', hint: 'Bank, work, GP and dentist, DVLA (licence and V5C), the electoral roll, HMRC.', url: null },
  { id: 'boiler', title: 'Find out when the boiler was last serviced', hint: 'Then switch on the yearly service reminder.', url: '/house/maintenance' },
  { id: 'appliances', title: 'Register your appliances', hint: 'Add them to the inventory with their serial numbers, and register with the maker for the full warranty.', url: '/house/inventory' },
  { id: 'mortgage', title: 'Add your mortgage details', hint: 'Above all the date the fixed rate ends.', url: '/house/mortgage' },
  { id: 'bins', title: 'Note the bin days', hint: 'Add them in Settings so everyone knows what goes out when.', url: '/settings' },
  { id: 'spare-keys', title: 'Decide where the spare keys live', hint: 'And who else has a set.', url: '/house/emergency' },
  { id: 'neighbours', title: 'Say hello to the neighbours', hint: 'They know which day the bins really go, and who the good plumber is.', url: null },
];

const MAX_ROOMS = 60;
const zRoom = z.string().trim().min(1).max(40);

const settingsSchema = z
  .object({
    rooms: z.array(zRoom).max(MAX_ROOMS),
    movedInOn: zDate.nullable(),
    meterReminder: z.boolean(),
    meterReminderDay: z.number().int().min(1).max(28),
    checklistDismissed: z.boolean(),
    displayAddress: z.enum(DISPLAY_ADDRESS),
  })
  .partial();

interface ChecklistRow {
  id: string;
  title: string;
  custom: number;
  done_at: string | null;
  created_at: string;
}

export interface SettingsStore {
  get(): HouseSettings;
  checklist(): HouseChecklistItem[];
  /** Tick or untick a "Getting settled" line (built-in or the family's own). False when there is no such line. */
  tick(id: string, done: boolean): boolean;
  /** When a line was ticked, or null. */
  tickedAt(id: string): string | null;
}

const uniqueRooms = (rooms: string[]): string[] => {
  const seen = new Set<string>();
  return rooms.filter((r) => {
    const key = r.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export function registerSettings(ctx: HouseCtx): SettingsStore {
  const { app, db } = ctx;

  const get = (): HouseSettings => {
    const stored = ctx.kvGet<Partial<HouseSettings>>('settings') ?? {};
    const displayAddress = (DISPLAY_ADDRESS as readonly string[]).includes(stored.displayAddress ?? '') ? stored.displayAddress! : DEFAULTS.displayAddress;
    // "Getting settled" is for a new home: a family that moved in more than six months ago, and never put the checklist
    // away or brought it back themselves, does not get it at the top of Our home.
    const settledLongAgo = !stored.checklistDismissed && !ctx.kvGet<boolean>(CHECKLIST_CHOSEN) && !!stored.movedInOn && stored.movedInOn < addMonths(ctx.today(), -6);
    return {
      ...DEFAULTS,
      ...stored,
      rooms: Array.isArray(stored.rooms) ? stored.rooms : DEFAULT_ROOMS,
      displayAddress,
      ...(settledLongAgo ? { checklistDismissed: true } : {}),
    };
  };

  function checklist(): HouseChecklistItem[] {
    const rows = db.prepare('SELECT * FROM house_checklist ORDER BY created_at, rowid').all() as ChecklistRow[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    const builtIn: HouseChecklistItem[] = CHECKLIST.map((c) => {
      const row = byId.get(c.id);
      return { ...c, done: Boolean(row?.done_at), doneAt: row?.done_at ?? null, custom: false };
    });
    const custom: HouseChecklistItem[] = rows
      .filter((r) => r.custom === 1)
      .map((r) => ({ id: r.id, title: r.title, hint: '', url: null, done: Boolean(r.done_at), doneAt: r.done_at, custom: true }));
    return [...builtIn, ...custom];
  }

  /** A room taken off the list can be put back from Recently deleted, in the same place. */
  function logRooms(req: FastifyRequest, before: string[], next: string[]): void {
    const kept = new Set(next.map((r) => r.toLowerCase()));
    before.forEach((room, index) => {
      if (kept.has(room.toLowerCase())) return;
      keepDeleted(ctx, req, { recordType: 'house.room', recordId: `room:${room.toLowerCase()}`, title: `${room} (room)`, snapshot: { room, index } });
      logActivity(ctx, req, { action: 'deleted', recordType: 'house.room', recordId: null, summary: `took ${room} off the list of rooms`, url: '/house/inventory' });
    });
    for (const room of next) {
      if (!before.some((r) => r.toLowerCase() === room.toLowerCase())) logActivity(ctx, req, { action: 'created', recordType: 'house.room', recordId: null, summary: `added ${room} to the list of rooms`, url: '/house/inventory' });
    }
  }

  /** Change one room on the list as it stands now, so two changes made close together both stick. */
  function changeRooms(req: FastifyRequest, change: (rooms: string[]) => string[]): HouseSettings {
    const before = get();
    const rooms = uniqueRooms(change(before.rooms));
    if (rooms.length > MAX_ROOMS) throw badRequest(`The list can hold up to ${MAX_ROOMS} rooms. Take one off first.`);
    const next = { ...before, rooms };
    ctx.kvSet('settings', next);
    logRooms(req, before.rooms, rooms);
    app.bus.publish('house');
    return next;
  }

  app.get('/api/house/settings', ADULT, async (): Promise<HouseSettings> => get());

  app.post('/api/house/rooms', ADULT, async (req): Promise<HouseSettings> => {
    const { name } = parse(z.object({ name: zRoom }), req.body);
    return changeRooms(req, (rooms) => [...rooms, name]);
  });

  app.post('/api/house/rooms/remove', ADULT, async (req): Promise<HouseSettings> => {
    const { name } = parse(z.object({ name: zRoom }), req.body);
    return changeRooms(req, (rooms) => rooms.filter((r) => r.toLowerCase() !== name.toLowerCase()));
  });

  app.patch('/api/house/settings', ADULT, async (req): Promise<HouseSettings> => {
    const patch = parse(settingsSchema, req.body);
    const before = get();
    const next = { ...before, ...patch };
    next.rooms = uniqueRooms(next.rooms);
    ctx.kvSet('settings', next);
    if (patch.checklistDismissed !== undefined) ctx.kvSet(CHECKLIST_CHOSEN, true);
    if (patch.rooms) logRooms(req, before.rooms, next.rooms);
    const changes = changesOf(before, next, {
      meterReminder: ['Meter reading reminder', yesNo],
      meterReminderDay: ['Reminder day', text],
      movedInOn: ['Moved in', text],
      displayAddress: ['Address on the wall display', (v) => DISPLAY_ADDRESS_WORDS[v as HouseSettings['displayAddress']] ?? null],
    });
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.settings', recordId: null, summary: 'changed the Our home settings', changes, url: '/house' });
    app.bus.publish('house');
    if (patch.meterReminder !== undefined || patch.meterReminderDay !== undefined) app.bus.publish('agenda');
    return next;
  });

  app.services.trash?.handler('house.room', {
    module: 'house',
    restore(snapshot) {
      const { room, index } = snapshot as { room: string; index: number };
      const current = get();
      if (current.rooms.some((r) => r.toLowerCase() === room.toLowerCase())) throw httpError(409, 'already_exists', `There is already a room called ${room}`);
      const rooms = [...current.rooms];
      rooms.splice(Math.max(0, Math.min(index, rooms.length)), 0, room);
      ctx.kvSet('settings', { ...current, rooms });
      app.bus.publish('house');
    },
  });

  /** Rename a room everywhere it is used (the list, inventory items, projects). */
  app.post('/api/house/rooms/rename', ADULT, async (req): Promise<HouseSettings> => {
    const { from, to } = parse(z.object({ from: z.string().trim().min(1).max(40), to: z.string().trim().min(1).max(40) }), req.body);
    const current = get();
    if (from !== to && current.rooms.some((r) => r.toLowerCase() === to.toLowerCase() && r.toLowerCase() !== from.toLowerCase())) {
      throw badRequest('There is already a room with that name');
    }
    const next = { ...current, rooms: uniqueRooms(current.rooms.map((r) => (r === from ? to : r))) };
    db.transaction(() => {
      ctx.kvSet('settings', next);
      db.prepare('UPDATE house_items SET room = ? WHERE room = ?').run(to, from);
      db.prepare('UPDATE house_projects SET room = ? WHERE room = ?').run(to, from);
    })();
    app.bus.publish('house');
    return next;
  });

  app.get('/api/house/checklist', ADULT, async (): Promise<HouseChecklistItem[]> => checklist());

  app.post('/api/house/checklist', ADULT, async (req): Promise<HouseChecklistItem> => {
    const { title } = parse(z.object({ title: zName(160) }), req.body);
    const id = newId();
    db.prepare('INSERT INTO house_checklist (id, title, custom, done_at, created_at) VALUES (?, ?, 1, NULL, ?)').run(id, title, nowIso());
    app.bus.publish('house');
    return { id, title, hint: '', url: null, done: false, doneAt: null, custom: true };
  });

  function tick(id: string, done: boolean): boolean {
    const builtIn = CHECKLIST.some((c) => c.id === id);
    const row = db.prepare('SELECT id FROM house_checklist WHERE id = ?').get(id);
    if (!builtIn && !row) return false;
    const at = done ? nowIso() : null;
    if (row) db.prepare('UPDATE house_checklist SET done_at = ? WHERE id = ?').run(at, id);
    else db.prepare('INSERT INTO house_checklist (id, title, custom, done_at, created_at) VALUES (?, ?, 0, ?, ?)').run(id, '', at, nowIso());
    return true;
  }
  const tickedAt = (id: string): string | null => (db.prepare('SELECT done_at FROM house_checklist WHERE id = ?').get(id) as { done_at: string | null } | undefined)?.done_at ?? null;

  app.patch('/api/house/checklist/:id', ADULT, async (req): Promise<HouseChecklistItem> => {
    const id = idParam(req);
    const { done } = parse(z.object({ done: z.boolean() }), req.body);
    if (!tick(id, done)) throw notFound('No such checklist line');
    app.bus.publish('house');
    // A line a move's step shares its tick with: the agenda leaves out what is done.
    app.bus.publish('agenda');
    return checklist().find((c) => c.id === id)!;
  });

  app.delete('/api/house/checklist/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const id = idParam(req);
    const row = db.prepare('SELECT custom FROM house_checklist WHERE id = ?').get(id) as { custom: number } | undefined;
    if (!row || row.custom !== 1) throw notFound('Only lines you added yourselves can be removed');
    db.prepare('DELETE FROM house_checklist WHERE id = ?').run(id);
    app.bus.publish('house');
    return { ok: true };
  });

  return { get, checklist, tick, tickedAt };
}
