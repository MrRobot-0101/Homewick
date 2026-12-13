/**
 * Home inventory: appliances, electronics, furniture, tools and valuables, with serial numbers,
 * what they cost and when the warranty ends. Receipts, warranties, manuals and photos are
 * attachments on "house.item".
 */
import { z } from 'zod';
import type { AgendaItem, HouseInventory, HouseItem, HouseItemCategory, HouseValueGroup, HouseWarrantyStatus, IsoDate } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { badRequest, newId, notFound, nowIso, parse } from '../../core/util.js';
import { ADULT, agendaItem, daysBetween, idParam, inRange, insertRow, longDate, money, parseQuery, toColumns, updateRow, zDate, zMoney, zName, zText, type HouseCtx } from './common.js';
import type { SettingsStore } from './settings.js';
import { changesOf, keepDeleted, logActivity, removeFiles, removeFilesLater, text } from './platform.js';

export const inventoryMigrations: Migration[] = [
  {
    id: 'house-003-items',
    sql: `
      CREATE TABLE house_items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        room TEXT,
        category TEXT NOT NULL DEFAULT 'other',
        brand TEXT NOT NULL DEFAULT '',
        model TEXT NOT NULL DEFAULT '',
        serial_number TEXT NOT NULL DEFAULT '',
        purchase_date TEXT,
        price REAL,
        retailer TEXT NOT NULL DEFAULT '',
        warranty_ends TEXT,
        manual_location TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX house_items_by_warranty ON house_items (warranty_ends);
    `,
  },
];

export const ITEM_CATEGORIES = ['appliance', 'electronics', 'furniture', 'tool', 'valuables', 'other'] as const;
/** A warranty counts as "ending" from this many days out. */
export const WARRANTY_SOON_DAYS = 30;

interface ItemRow {
  id: string;
  name: string;
  room: string | null;
  category: string;
  brand: string;
  model: string;
  serial_number: string;
  purchase_date: string | null;
  price: number | null;
  retailer: string;
  warranty_ends: string | null;
  manual_location: string;
  notes: string;
  created_at: string;
  updated_at: string;
}

const COLUMNS = {
  name: 'name',
  room: 'room',
  category: 'category',
  brand: 'brand',
  model: 'model',
  serialNumber: 'serial_number',
  purchaseDate: 'purchase_date',
  price: 'price',
  retailer: 'retailer',
  warrantyEnds: 'warranty_ends',
  manualLocation: 'manual_location',
  notes: 'notes',
};

const fields = {
  name: zName(120),
  room: z.string().trim().max(40).nullable(),
  category: z.enum(ITEM_CATEGORIES),
  brand: zText(80),
  model: zText(80),
  serialNumber: zText(80),
  purchaseDate: zDate.nullable(),
  price: zMoney.nullable(),
  retailer: zText(80),
  warrantyEnds: zDate.nullable(),
  manualLocation: zText(300),
  notes: zText(2000),
};
const createSchema = z.object(fields).partial().required({ name: true });
const patchSchema = z.object(fields).partial();

/** A warranty cannot run out before the thing was bought: almost always a mistyped year. */
function checkWarranty(purchaseDate: IsoDate | null, warrantyEnds: IsoDate | null): void {
  if (purchaseDate && warrantyEnds && warrantyEnds < purchaseDate) throw badRequest('The warranty ends before the day it was bought. Check the years.');
}

export function warrantyStatus(warrantyEnds: IsoDate | null, today: IsoDate): { status: HouseWarrantyStatus; daysLeft: number | null } {
  if (!warrantyEnds) return { status: 'none', daysLeft: null };
  const daysLeft = daysBetween(today, warrantyEnds);
  return { status: daysLeft < 0 ? 'expired' : daysLeft <= WARRANTY_SOON_DAYS ? 'ending' : 'active', daysLeft };
}

function toItem(r: ItemRow, today: IsoDate): HouseItem {
  const w = warrantyStatus(r.warranty_ends, today);
  return {
    id: r.id,
    name: r.name,
    room: r.room || null,
    category: (ITEM_CATEGORIES as readonly string[]).includes(r.category) ? (r.category as HouseItemCategory) : 'other',
    brand: r.brand,
    model: r.model,
    serialNumber: r.serial_number,
    purchaseDate: r.purchase_date,
    price: r.price,
    retailer: r.retailer,
    warrantyEnds: r.warranty_ends,
    manualLocation: r.manual_location,
    notes: r.notes,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    warrantyStatus: w.status,
    warrantyDaysLeft: w.daysLeft,
  };
}

/** Count and value per group, biggest value first (then by name; "no room" last). */
export function groupValues(items: Pick<HouseItem, 'price'>[], keyOf: (item: never) => string | null): HouseValueGroup[] {
  const groups = new Map<string | null, HouseValueGroup>();
  for (const item of items) {
    const key = keyOf(item as never);
    const g = groups.get(key) ?? { key, count: 0, value: 0 };
    g.count += 1;
    g.value = money(g.value + (item.price ?? 0));
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.value - a.value || (a.key === null ? 1 : b.key === null ? -1 : a.key.localeCompare(b.key)));
}

export interface InventoryStore {
  all(): HouseItem[];
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
}

export function registerInventory(ctx: HouseCtx, settings: SettingsStore): InventoryStore {
  const { app, db } = ctx;

  const all = (): HouseItem[] => {
    const today = ctx.today();
    return (db.prepare('SELECT * FROM house_items ORDER BY name COLLATE NOCASE, created_at').all() as ItemRow[]).map((r) => toItem(r, today));
  };
  const getRow = (id: string): ItemRow => {
    const row = db.prepare('SELECT * FROM house_items WHERE id = ?').get(id) as ItemRow | undefined;
    if (!row) throw notFound('No such item');
    return row;
  };
  const one = (id: string): HouseItem => toItem(getRow(id), ctx.today());

  app.get('/api/house/items', ADULT, async (req): Promise<HouseInventory> => {
    const q = parseQuery(req.query, ['room', 'category', 'q']);
    const items = all();
    const search = (q.q ?? '').trim().toLowerCase();
    const filtered = items.filter((item) => {
      // "none" asks for things that have no room yet.
      if (q.room && (q.room === 'none' ? item.room !== null : item.room !== q.room)) return false;
      if (q.category && item.category !== q.category) return false;
      if (search && ![item.name, item.brand, item.model, item.serialNumber].some((v) => v.toLowerCase().includes(search))) return false;
      return true;
    });
    // Rooms still in use stay pickable even after being taken off the family's list.
    const rooms = [...settings.get().rooms];
    for (const item of items) if (item.room && !rooms.includes(item.room)) rooms.push(item.room);
    return {
      items: filtered,
      totals: {
        count: items.length,
        priced: items.filter((i) => i.price !== null).length,
        value: money(items.reduce((sum, i) => sum + (i.price ?? 0), 0)),
        byRoom: groupValues(items, (i: HouseItem) => i.room),
        byCategory: groupValues(items, (i: HouseItem) => i.category),
      },
      rooms,
    };
  });

  app.post('/api/house/items', ADULT, async (req): Promise<HouseItem> => {
    const input = parse(createSchema, req.body);
    checkWarranty(input.purchaseDate ?? null, input.warrantyEnds ?? null);
    const at = nowIso();
    const id = newId();
    insertRow(db, 'house_items', {
      ...toColumns({ ...input, room: input.room || null, price: input.price == null ? null : money(input.price) }, COLUMNS),
      id,
      created_at: at,
      updated_at: at,
    });
    logActivity(ctx, req, { action: 'created', recordType: 'house.item', recordId: id, summary: `added “${input.name}” to the home inventory`, url: `/house/inventory?item=${id}` });
    app.bus.publish('house');
    if (input.warrantyEnds) app.bus.publish('agenda');
    return one(id);
  });

  app.get('/api/house/items/:id', ADULT, async (req): Promise<HouseItem> => one(idParam(req)));

  app.patch('/api/house/items/:id', ADULT, async (req): Promise<HouseItem> => {
    const current = getRow(idParam(req));
    const patch = parse(patchSchema, req.body);
    checkWarranty(patch.purchaseDate === undefined ? current.purchase_date : patch.purchaseDate, patch.warrantyEnds === undefined ? current.warranty_ends : patch.warrantyEnds);
    const cols = toColumns({ ...patch, room: patch.room === undefined ? undefined : patch.room || null, price: patch.price == null ? patch.price : money(patch.price) }, COLUMNS);
    const before = one(current.id);
    updateRow(db, 'house_items', current.id, { ...cols, updated_at: nowIso() });
    const after = one(current.id);
    // What it cost is left out of the log on purpose.
    const changes = changesOf(before, after, { name: ['Name', text], room: ['Room', text], category: ['Kind', text], warrantyEnds: ['Warranty ends', text] });
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.item', recordId: current.id, summary: `updated “${after.name}” in the home inventory`, changes, url: `/house/inventory?item=${current.id}` });
    app.bus.publish('house');
    if (patch.warrantyEnds !== undefined || patch.name !== undefined) app.bus.publish('agenda');
    return after;
  });

  app.delete('/api/house/items/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = getRow(idParam(req));
    db.prepare('DELETE FROM house_items WHERE id = ?').run(row.id);
    const kept = keepDeleted(ctx, req, { recordType: 'house.item', recordId: row.id, title: row.name, snapshot: { item: row } });
    removeFilesLater(ctx, kept, 'house.item', [row.id]);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.item', recordId: row.id, summary: `removed “${row.name}” from the home inventory`, url: '/house/inventory' });
    app.bus.publish('house');
    if (row.warranty_ends) app.bus.publish('agenda');
    return { ok: true };
  });

  app.services.trash?.handler('house.item', {
    module: 'house',
    restore(snapshot) {
      const { item } = snapshot as { item: ItemRow };
      insertRow(db, 'house_items', item as unknown as Record<string, string | number | null>);
      app.bus.publish('house');
      if (item.warranty_ends) app.bus.publish('agenda');
    },
    purge(snapshot) {
      removeFiles(ctx, 'house.item', [(snapshot as { item: ItemRow }).item.id]);
    },
  });

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const rows = db.prepare('SELECT * FROM house_items WHERE warranty_ends BETWEEN ? AND ?').all(from, to) as ItemRow[];
    return rows
      .filter((r) => inRange(r.warranty_ends, from, to))
      .map((r) =>
        agendaItem({
          id: `warranty:${r.id}`,
          date: r.warranty_ends!,
          title: `${r.name} warranty ends`,
          detail: [[r.brand, r.model].filter(Boolean).join(' '), r.retailer && `bought from ${r.retailer}`, `covered until ${longDate(r.warranty_ends!)}`].filter(Boolean).join(' · '),
          icon: '🛡️',
          url: `/house/inventory?item=${r.id}`,
          remindDaysBefore: [30, 0],
        }),
      );
  }

  return { all, agenda };
}
