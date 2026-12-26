/**
 * What is in the freezer, fridge and cupboards: quick to add, quick to use up, sorted by what
 * needs eating first. Dates feed the household agenda, which sends the reminders.
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { AgendaItem, DateKind, ExpiryState, ID, InventoryItem, IsoDate, StorageSuggestion, StorePlace } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { addDays, badRequest, httpError, isIsoDate, newId, notFound, nowIso, parse } from '../../core/util.js';
import { storageLife } from './data.js';
import { isDisplay, quietStock } from './prefs.js';
import type { MealsState } from './state.js';
import { canonUnit, toBase } from './units.js';

export const inventoryMigrations: Migration[] = [
  {
    id: 'meals-005-inventory',
    sql: `
      CREATE TABLE meals_inventory (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        place TEXT NOT NULL DEFAULT 'cupboard',
        spot TEXT NOT NULL DEFAULT '',
        quantity REAL,
        unit TEXT NOT NULL DEFAULT '',
        added_on TEXT NOT NULL,
        date_kind TEXT,
        expires_on TEXT,
        date_suggested INTEGER NOT NULL DEFAULT 0,
        opened_on TEXT,
        notes TEXT NOT NULL DEFAULT '',
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX meals_inventory_by_date ON meals_inventory (expires_on);
    `,
  },
];

interface ItemRow {
  id: string;
  name: string;
  place: string;
  spot: string;
  quantity: number | null;
  unit: string;
  added_on: string;
  date_kind: string | null;
  expires_on: string | null;
  date_suggested: number;
  opened_on: string | null;
  notes: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const PLACES: StorePlace[] = ['freezer', 'fridge', 'cupboard'];
export const PLACE_LABEL: Record<StorePlace, string> = { freezer: 'Freezer', fridge: 'Fridge', cupboard: 'Cupboard' };
const PLACE_ICON: Record<StorePlace, string> = { freezer: '🧊', fridge: '🥛', cupboard: '🥫' };

export const dayDiff = (from: IsoDate, to: IsoDate): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

const isRealDate = (s: string): boolean => isIsoDate(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** How urgent a date is. Use-by dates are about safety; best-before dates are about quality. */
export function expiryState(kind: DateKind | null, daysLeft: number | null): ExpiryState {
  if (daysLeft === null) return 'none';
  const useBy = kind !== 'best-before';
  if (daysLeft < 0) return useBy ? 'expired' : 'past-best';
  if (daysLeft === 0) return 'today';
  if (daysLeft <= (useBy ? 3 : 7)) return 'soon';
  return 'ok';
}

/**
 * Days before the date to remind: use-by → 2 days before and on the day; best-before → a week before
 * (the day before for short-lived things). A date Homewick only SUGGESTED for long-life or freezer food
 * ("peas keep about 8 months") is a rough guide, not worth a notification: none.
 */
export function expiryReminders(kind: DateKind | null, addedOn: IsoDate, expiresOn: IsoDate, opts: { suggested?: boolean; place?: StorePlace } = {}): number[] {
  if (opts.suggested && (opts.place === 'freezer' || dayDiff(addedOn, expiresOn) > 30)) return [];
  if (kind !== 'best-before') return [2, 0];
  return dayDiff(addedOn, expiresOn) > 14 ? [7] : [1];
}

/** More than this many things running out on the same day become one agenda item, so the family gets one notification. */
export const GROUP_OVER = 3;

const STATE_RANK: Record<ExpiryState, number> = { expired: 0, today: 1, soon: 2, 'past-best': 3, ok: 4, none: 5 };

/** What needs using first: past or imminent use-by dates, then by date, opened things before unopened, dateless last. */
export function byUrgency(a: InventoryItem, b: InventoryItem): number {
  return (
    STATE_RANK[a.state] - STATE_RANK[b.state] ||
    (a.expiresOn ?? '9999').localeCompare(b.expiresOn ?? '9999') ||
    Number(b.openedOn !== null) - Number(a.openedOn !== null) ||
    a.addedOn.localeCompare(b.addedOn) ||
    a.name.localeCompare(b.name)
  );
}

/** Far more than a kitchen holds; the whole list is read for the kitchen page, shopping and reminders. */
export const MAX_ITEMS = 2000;

const date = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const fields = {
  name: z.string().trim().min(1, 'say what it is').max(80),
  place: z.enum(['freezer', 'fridge', 'cupboard']),
  spot: z.string().trim().max(40),
  quantity: z.number().finite().min(0).max(100_000).nullable(),
  unit: z.string().trim().max(20),
  addedOn: date,
  dateKind: z.enum(['use-by', 'best-before']).nullable(),
  expiresOn: date.nullable(),
  openedOn: date.nullable(),
  notes: z.string().trim().max(500),
};
const createSchema = z.object(fields).partial().required({ name: true }).extend({ suggestDate: z.boolean().optional(), dateSuggested: z.boolean().optional() });
const patchSchema = z.object(fields).partial();

export interface InventoryStore {
  /** Everything, most urgent first. */
  all(): InventoryItem[];
  /** Agenda items for dates inside [from, to]. */
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
}

export function registerInventory(app: FastifyInstance, state: MealsState): InventoryStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM meals_inventory'),
    dated: db.prepare('SELECT * FROM meals_inventory WHERE expires_on IS NOT NULL AND expires_on >= ? AND expires_on <= ?'),
    get: db.prepare('SELECT * FROM meals_inventory WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO meals_inventory (id, name, place, spot, quantity, unit, added_on, date_kind, expires_on, date_suggested, opened_on, notes, created_by, created_at, updated_at)
       VALUES (@id, @name, @place, @spot, @quantity, @unit, @added_on, @date_kind, @expires_on, @date_suggested, @opened_on, @notes, @created_by, @created_at, @updated_at)`,
    ),
    update: db.prepare(
      `UPDATE meals_inventory SET name = @name, place = @place, spot = @spot, quantity = @quantity, unit = @unit, added_on = @added_on,
         date_kind = @date_kind, expires_on = @expires_on, date_suggested = @date_suggested, opened_on = @opened_on, notes = @notes, updated_at = @updated_at
       WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM meals_inventory WHERE id = ?'),
    count: db.prepare('SELECT COUNT(*) AS n FROM meals_inventory'),
  };

  const toItem = (r: ItemRow, today: IsoDate): InventoryItem => {
    const place = (PLACES as string[]).includes(r.place) ? (r.place as StorePlace) : 'cupboard';
    const dateKind: DateKind | null = r.expires_on ? (r.date_kind === 'best-before' ? 'best-before' : 'use-by') : null;
    const daysLeft = r.expires_on ? dayDiff(today, r.expires_on) : null;
    return {
      id: r.id,
      name: r.name,
      place,
      spot: r.spot,
      quantity: r.quantity,
      unit: r.unit,
      addedOn: r.added_on,
      dateKind,
      expiresOn: r.expires_on,
      dateSuggested: r.date_suggested === 1 && r.expires_on !== null,
      openedOn: r.opened_on,
      notes: r.notes,
      daysLeft,
      state: expiryState(dateKind, daysLeft),
      updatedAt: r.updated_at,
    };
  };

  const all = (): InventoryItem[] => {
    const today = state.today();
    return (q.all.all() as ItemRow[]).map((r) => toItem(r, today)).sort(byUrgency);
  };
  const needRow = (id: ID): ItemRow => {
    const row = q.get.get(id) as ItemRow | undefined;
    if (!row) throw notFound('That is not in the inventory any more');
    return row;
  };
  const changed = () => {
    app.bus.publish('meals');
    app.bus.publish('agenda');
  };

  const suggestion = (name: string, place: StorePlace, from: IsoDate, defrosted = false): StorageSuggestion | null => {
    const life = storageLife(name, place, { defrosted });
    return life ? { label: life.label, days: life.days, date: addDays(from, life.days), dateKind: life.dateKind, text: life.text } : null;
  };

  const store: InventoryStore = {
    all,
    agenda(from, to) {
      const today = state.today();
      const adults = app
        .listMembers()
        .filter((m) => m.role === 'admin' || m.role === 'adult')
        .map((m) => m.id);
      const base = {
        module: 'meals',
        endDate: null,
        time: null,
        url: '/meals/inventory',
        // Anyone can see it; the reminders go to the grown-ups, who do the cooking and shopping.
        memberIds: adults,
        adultOnly: false,
        hiddenFrom: [],
        notifyKind: 'meal' as const,
      };
      const byDay = new Map<IsoDate, InventoryItem[]>();
      for (const row of q.dated.all(from, to) as ItemRow[]) {
        const item = toItem(row, today);
        const day = byDay.get(item.expiresOn!);
        if (day) day.push(item);
        else byDay.set(item.expiresOn!, [item]);
      }
      const out: AgendaItem[] = [];
      for (const [date, items] of [...byDay].sort(([a], [b]) => a.localeCompare(b))) {
        const reminders = (item: InventoryItem) => expiryReminders(item.dateKind, item.addedOn, date, { suggested: item.dateSuggested, place: item.place });
        if (items.length > GROUP_OVER) {
          // "5 things to use up: …" — one item, one notification, whatever the freezer had in it.
          const names = items.map((i) => i.name);
          const shown = names.slice(0, 6).join(', ') + (names.length > 6 ? ` and ${names.length - 6} more` : '');
          const places = [...new Set(items.map((i) => PLACE_LABEL[i.place]))].join(', ');
          out.push({
            ...base,
            id: `expiry-day-${date}`,
            date,
            title: `${items.length} things to use up`,
            detail: `${shown} · ${places}`,
            icon: '🍽️',
            remindDaysBefore: [...new Set(items.flatMap(reminders))].sort((a, b) => b - a),
          } satisfies AgendaItem);
          continue;
        }
        for (const item of items) {
          const useBy = item.dateKind === 'use-by';
          const where = [PLACE_LABEL[item.place], item.spot].filter(Boolean).join(', ');
          out.push({
            ...base,
            id: `expiry-${item.id}`,
            date,
            // Neutral, because the same text is sent days before the date as well as on it.
            title: `${item.name} — ${useBy ? 'use by' : item.dateSuggested ? 'best used by about' : 'best before'}`,
            detail: `${useBy ? 'Use by' : item.dateSuggested ? 'Best used by about' : 'Best before'} this date · ${where}`,
            icon: PLACE_ICON[item.place],
            remindDaysBefore: reminders(item),
          } satisfies AgendaItem);
        }
      }
      return out;
    },
  };

  /* ───────── Routes ───────── */

  app.get('/api/meals/inventory', async (req): Promise<InventoryItem[]> => {
    const { place } = req.query as { place?: string };
    if (place && !(PLACES as string[]).includes(place)) throw badRequest('place must be freezer, fridge or cupboard');
    const found = all().filter((i) => !place || i.place === place);
    return isDisplay(req) ? found.map(quietStock) : found;
  });

  app.get('/api/meals/inventory/suggest-date', async (req): Promise<StorageSuggestion | null> => {
    const { name = '', place = 'freezer' } = req.query as { name?: string; place?: string };
    if (!(PLACES as string[]).includes(place)) throw badRequest('place must be freezer, fridge or cupboard');
    if (!name.trim()) return null;
    return suggestion(name, place as StorePlace, state.today());
  });

  app.post('/api/meals/inventory', async (req): Promise<InventoryItem> => {
    const body = parse(createSchema, req.body);
    if ((q.count.get() as { n: number }).n >= MAX_ITEMS) throw httpError(409, 'inventory_full', `The kitchen list is full (${MAX_ITEMS} things). Remove some you no longer have first.`);
    const today = state.today();
    const now = nowIso();
    const place = body.place ?? 'cupboard';
    const addedOn = body.addedOn ?? today;
    let expiresOn = body.expiresOn ?? null;
    let dateKind: DateKind | null = expiresOn ? (body.dateKind ?? (place === 'freezer' ? 'best-before' : 'use-by')) : null;
    // Putting something back (undo "used up") keeps its date marked as a suggestion if it was one.
    let suggested = Boolean(expiresOn && body.dateSuggested);
    if (!expiresOn && body.suggestDate) {
      const s = suggestion(body.name, place, addedOn);
      if (s) {
        expiresOn = s.date;
        dateKind = s.dateKind;
        suggested = true;
      }
    }
    const row: ItemRow = {
      id: newId(),
      name: body.name,
      place,
      spot: body.spot ?? '',
      quantity: body.quantity || null,
      unit: canonUnit(body.unit ?? ''),
      added_on: addedOn,
      date_kind: dateKind,
      expires_on: expiresOn,
      date_suggested: suggested ? 1 : 0,
      opened_on: body.openedOn ?? null,
      notes: body.notes ?? '',
      created_by: req.auth!.memberId,
      created_at: now,
      updated_at: now,
    };
    q.insert.run(row);
    changed();
    return toItem(row, today);
  });

  app.patch('/api/meals/inventory/:id', async (req): Promise<InventoryItem> => {
    const row = needRow((req.params as { id: string }).id);
    const body = parse(patchSchema, req.body);
    const expiresOn = body.expiresOn === undefined ? row.expires_on : body.expiresOn;
    const next: ItemRow = {
      ...row,
      name: body.name ?? row.name,
      place: body.place ?? row.place,
      spot: body.spot ?? row.spot,
      quantity: body.quantity === undefined ? row.quantity : body.quantity || null,
      unit: body.unit === undefined ? row.unit : canonUnit(body.unit),
      added_on: body.addedOn ?? row.added_on,
      expires_on: expiresOn,
      date_kind: expiresOn ? (body.dateKind ?? row.date_kind ?? 'use-by') : null,
      // A date someone typed is theirs, not a suggestion.
      date_suggested: body.expiresOn === undefined && body.dateKind === undefined ? row.date_suggested : 0,
      opened_on: body.openedOn === undefined ? row.opened_on : body.openedOn,
      notes: body.notes ?? row.notes,
      updated_at: nowIso(),
    };
    q.update.run(next);
    changed();
    return toItem(next, state.today());
  });

  app.delete('/api/meals/inventory/:id', async (req) => {
    const { id } = req.params as { id: string };
    if (!q.remove.run(id).changes) throw notFound('That is not in the inventory any more');
    changed();
    return { ok: true };
  });

  /** "Used it" (no amount) removes it; "used some" takes an amount off and removes it at nothing. */
  app.post('/api/meals/inventory/:id/use', async (req): Promise<{ item: InventoryItem | null }> => {
    const row = needRow((req.params as { id: string }).id);
    const body = parse(z.object({ amount: z.number().finite().positive('say how much was used').max(100_000).optional(), unit: z.string().trim().max(20).optional() }), req.body ?? {});
    let left: number | null = null;
    if (body.amount !== undefined && row.quantity !== null) {
      // "Used 250 g" of a 1 kg bag: compare in the same family, answer in the item's own unit.
      const have = toBase(row.quantity, row.unit);
      const used = toBase(body.amount, body.unit ?? row.unit);
      if (have.family !== used.family || have.unit !== used.unit) throw badRequest(`This is counted in ${row.unit || 'items'}, so say how much was used that way`);
      left = Math.round(((have.amount - used.amount) / (have.amount / row.quantity)) * 1000) / 1000;
    }
    if (left === null || left <= 0.0005) {
      q.remove.run(row.id);
      changed();
      return { item: null };
    }
    const today = state.today();
    // Using some of it means it is open now.
    const next: ItemRow = { ...row, quantity: left, opened_on: row.opened_on ?? today, updated_at: nowIso() };
    q.update.run(next);
    changed();
    return { item: toItem(next, today) };
  });

  /** Move between places. Out of the freezer starts the defrosting clock; into the freezer suggests a typical freezer life. */
  app.post('/api/meals/inventory/:id/move', async (req): Promise<InventoryItem> => {
    const row = needRow((req.params as { id: string }).id);
    const body = parse(z.object({ place: z.enum(['freezer', 'fridge', 'cupboard']), spot: z.string().trim().max(40).optional() }), req.body);
    const today = state.today();
    const next: ItemRow = { ...row, place: body.place, spot: body.spot ?? (body.place === row.place ? row.spot : ''), updated_at: nowIso() };
    if (body.place !== row.place) {
      const s = suggestion(row.name, body.place, today, row.place === 'freezer');
      if (row.place === 'freezer' || body.place === 'freezer') {
        // The old date belonged to the old place.
        next.expires_on = s?.date ?? null;
        next.date_kind = s?.dateKind ?? null;
        next.date_suggested = s ? 1 : 0;
      }
    }
    q.update.run(next);
    changed();
    return toItem(next, today);
  });

  return store;
}
