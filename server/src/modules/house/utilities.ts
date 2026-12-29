/**
 * Utility providers (energy, water, broadband, council tax, TV licence, insurance, phone) and
 * meters with a log of readings. A reading can carry a photo: attachments on "house.reading".
 */
import { z } from 'zod';
import type {
  AgendaItem,
  CostCategory,
  CostItem,
  HouseMeter,
  HouseMeterKind,
  HouseReading,
  HouseReadingKind,
  HouseReadingSource,
  HouseUtility,
  HouseUtilityKind,
  IsoDate,
} from '@homewick/shared';
import type { FastifyRequest } from 'fastify';
import type { Migration } from '../../core/types.js';
import { badRequest, httpError, newId, notFound, nowIso, parse, zonedToUtc } from '../../core/util.js';
import {
  ADULT,
  agendaItem,
  daysBetween,
  idParam,
  inRange,
  insertRow,
  memberOf,
  money,
  nextDayOfMonth,
  toColumns,
  updateRow,
  zDate,
  zDayOfMonth,
  zMoney,
  zText,
  type HouseCtx,
} from './common.js';
import type { SettingsStore } from './settings.js';
import { changesOf, gbp, keepDeleted, logActivity, removeFiles, removeFilesLater, text, yesNo } from './platform.js';

export const utilitiesMigrations: Migration[] = [
  {
    id: 'house-006-utilities',
    sql: `
      CREATE TABLE house_utilities (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        supplier TEXT NOT NULL DEFAULT '',
        account_number TEXT NOT NULL DEFAULT '',
        tariff TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        website TEXT NOT NULL DEFAULT '',
        payment_method TEXT,
        cost REAL,
        cost_period TEXT NOT NULL DEFAULT 'month',
        payment_day INTEGER,
        contract_ends TEXT,
        in_budget INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_meters (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        serial TEXT NOT NULL DEFAULT '',
        supply_number TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        unit TEXT NOT NULL DEFAULT 'kWh',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE TABLE house_readings (
        id TEXT PRIMARY KEY,
        meter_id TEXT NOT NULL REFERENCES house_meters(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        value REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        UNIQUE (meter_id, date)
      );
    `,
  },
  {
    // Readings with a time of day, where they came from, and corrections that keep the original. The old
    // one-a-day table is left exactly as it was (nothing dropped); every reading is copied across with the
    // same id (so its photos stay attached), read at 12:00 and typed in by hand.
    id: 'house-010-meter-readings',
    sql: `
      CREATE TABLE house_meter_readings (
        id TEXT PRIMARY KEY,
        meter_id TEXT NOT NULL REFERENCES house_meters(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        time TEXT NOT NULL DEFAULT '12:00',
        value REAL NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'manual',
        kind TEXT NOT NULL DEFAULT 'reading',
        serial TEXT NOT NULL DEFAULT '',
        corrects_id TEXT,
        corrected_at TEXT,
        corrected_by TEXT,
        corrected_by_reading TEXT,
        created_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX house_meter_readings_by_meter ON house_meter_readings (meter_id, date, time);
      INSERT INTO house_meter_readings (id, meter_id, date, time, value, note, source, kind, serial, created_at)
        SELECT id, meter_id, date, '12:00', value, note, 'manual', 'reading', '', created_at FROM house_readings;
    `,
  },
];

export const UTILITY_KINDS = ['energy', 'electricity', 'gas', 'water', 'broadband', 'council-tax', 'tv-licence', 'home-insurance', 'phone', 'other'] as const;
export const METER_KINDS = ['electricity', 'gas', 'water'] as const;
export const READING_SOURCES = ['manual', 'photo', 'smart-meter', 'supplier', 'estimate'] as const;
export const READING_KINDS = ['reading', 'meter-change', 'correction'] as const;
/** The same number for the same meter this close to a saved reading is the same reading, saved twice. */
export const DUPLICATE_MINUTES = 30;
const PAYMENT_METHODS = ['direct-debit', 'card', 'standing-order', 'on-bill', 'prepay', 'other'] as const;

/**
 * `subject` is the real-world bill, in the words core uses for it (see CostItem.subject), so Money
 * can spot the same bill recorded here and in Renewals and count it once. None for "other".
 */
export const UTILITY_META: Record<HouseUtilityKind, { label: string; icon: string; category: CostCategory; subject: string | null }> = {
  energy: { label: 'Gas and electricity', icon: '⚡', category: 'utilities', subject: 'energy' },
  electricity: { label: 'Electricity', icon: '⚡', category: 'utilities', subject: 'energy' },
  gas: { label: 'Gas', icon: '🔥', category: 'utilities', subject: 'energy' },
  water: { label: 'Water', icon: '🚰', category: 'utilities', subject: 'water' },
  broadband: { label: 'Broadband', icon: '🌐', category: 'utilities', subject: 'broadband' },
  'council-tax': { label: 'Council tax', icon: '🏛️', category: 'housing', subject: 'council-tax' },
  'tv-licence': { label: 'TV licence', icon: '📺', category: 'utilities', subject: 'tv-licence' },
  'home-insurance': { label: 'Home insurance', icon: '🛡️', category: 'insurance', subject: 'home-insurance' },
  phone: { label: 'Phone', icon: '📞', category: 'utilities', subject: 'mobile' },
  other: { label: 'Other bill', icon: '🧾', category: 'utilities', subject: null },
};
const DEFAULT_UNIT: Record<HouseMeterKind, string> = { electricity: 'kWh', gas: 'm³', water: 'm³' };
const METER_LABEL: Record<HouseMeterKind, string> = { electricity: 'Electricity', gas: 'Gas', water: 'Water' };

/** Rough kWh in one unit of gas as the meter counts it (calorific value 39.5, correction 1.02264). */
const GAS_KWH_PER_M3 = 11.22;
const GAS_KWH_PER_100FT3 = 31.77;

/* ───────────────────────────── Usage maths (pure) ───────────────────────────── */

/** What the usage maths needs from a reading; everything else is carried through. */
type RawReading = { saveOrder?: number } & Pick<HouseReading, 'id' | 'date' | 'value'> & Partial<Omit<HouseReading, 'usage' | 'days' | 'perDay'>>;

/**
 * "YYYY-MM-DD HH:mm": readings sort by when they were read, then by when they were saved. A correction that
 * keeps the day and time keeps the place of the reading it corrects (`sortAt`).
 */
const whenOf = (r: RawReading): string => `${r.date} ${r.time ?? '12:00'}`;
const placeOf = (r: RawReading): string => r.sortAt ?? r.createdAt ?? '';
const byWhen = (a: RawReading, b: RawReading): number => whenOf(a).localeCompare(whenOf(b)) || placeOf(a).localeCompare(placeOf(b)) ||
  (a.saveOrder ?? 0) - (b.saveOrder ?? 0) || a.id.localeCompare(b.id);

/** Give each correction the place of the first reading it stands for. Takes all of a meter's readings, corrected ones too. */
export function inPlace(readings: RawReading[]): RawReading[] {
  // SQL supplies insertion order. A correction inherits that position even if saved timestamps tie.
  const ordered = readings.map((r, saveOrder) => ({ ...r, saveOrder }));
  const byId = new Map(ordered.map((r) => [r.id, r]));
  return ordered.map((r) => {
    let first = r;
    const seen = new Set([r.id]);
    for (;;) {
      const prev = first.corrects ? byId.get(first.corrects) : undefined;
      if (!prev || seen.has(prev.id) || whenOf(prev) !== whenOf(r)) break;
      seen.add(prev.id);
      first = prev;
    }
    return first === r ? r : { ...r, sortAt: first.createdAt, saveOrder: first.saveOrder };
  });
}

/** Minutes between two household-local times (ignores the hour the clocks go back or forward: fine for "a few minutes"). */
export function minutesBetween(a: { date: IsoDate; time: string }, b: { date: IsoDate; time: string }): number {
  const at = (x: { date: IsoDate; time: string }) => Date.parse(`${x.date}T${x.time}:00Z`);
  return Math.abs(at(a) - at(b)) / 60_000;
}

const fullReading = ({ saveOrder: _saveOrder, ...r }: RawReading): Omit<HouseReading, 'usage' | 'days' | 'perDay'> => ({
  note: '',
  time: '12:00',
  source: 'manual',
  kind: 'reading',
  serial: '',
  corrects: null,
  correctedAt: null,
  correctedBy: null,
  correctedByReading: null,
  createdBy: null,
  createdAt: '',
  ...r,
});

/**
 * Work out what was used between readings. Takes readings in any order (corrected ones already left out);
 * returns them newest first. A meter change starts again from its own number. A number that goes down
 * without being marked (readings from before that could be said) is also taken as a new meter: that step
 * has no usage rather than a negative one. Several readings on one day count towards the total, with 0 days.
 */
export function withUsage(readings: RawReading[]): HouseReading[] {
  const oldestFirst = [...readings].sort(byWhen);
  const out: HouseReading[] = oldestFirst.map((raw, i) => {
    const r = fullReading(raw);
    const prev = i > 0 ? oldestFirst[i - 1] : null;
    if (!prev) return { ...r, usage: null, days: null, perDay: null };
    const days = daysBetween(prev.date, r.date);
    const used = r.value - prev.value;
    if (r.kind === 'meter-change' || used < 0 || days < 0) return { ...r, usage: null, days, perDay: null };
    return { ...r, usage: round(used), days, perDay: days > 0 ? round(used / days) : null };
  });
  return out.reverse();
}

/** Average use a day over the readings of the last `windowDays` before the newest one. */
export function averagePerDay(readings: HouseReading[], windowDays = 365): number | null {
  if (!readings.length) return null;
  const newest = readings[0].date;
  let used = 0;
  let days = 0;
  for (const r of readings) {
    if (r.usage === null || r.days === null) continue;
    if (daysBetween(r.date, newest) >= windowDays) continue;
    used += r.usage;
    days += r.days;
  }
  return days > 0 ? round(used / days) : null;
}

const round = (n: number): number => Math.round(n * 1000) / 1000;

/* ─────────────────────────────────── Storage ────────────────────────────────── */

interface UtilityRow {
  id: string;
  kind: string;
  supplier: string;
  account_number: string;
  tariff: string;
  phone: string;
  website: string;
  payment_method: string | null;
  cost: number | null;
  cost_period: string;
  payment_day: number | null;
  contract_ends: string | null;
  in_budget: number;
  notes: string;
  created_at: string;
}
interface MeterRow {
  id: string;
  kind: string;
  name: string;
  serial: string;
  supply_number: string;
  location: string;
  unit: string;
  notes: string;
  created_at: string;
}
interface ReadingRow {
  id: string;
  meter_id: string;
  date: string;
  time: string;
  value: number;
  note: string;
  source: string;
  kind: string;
  serial: string;
  corrects_id: string | null;
  corrected_at: string | null;
  corrected_by: string | null;
  corrected_by_reading: string | null;
  created_by: string | null;
  created_at: string;
}

const toRaw = (x: ReadingRow): RawReading => ({
  id: x.id,
  date: x.date,
  time: x.time || '12:00',
  value: x.value,
  note: x.note,
  source: (READING_SOURCES as readonly string[]).includes(x.source) ? (x.source as HouseReadingSource) : 'manual',
  kind: (READING_KINDS as readonly string[]).includes(x.kind) ? (x.kind as HouseReadingKind) : 'reading',
  serial: x.serial,
  corrects: x.corrects_id,
  correctedAt: x.corrected_at,
  correctedBy: x.corrected_by,
  correctedByReading: x.corrected_by_reading,
  createdBy: x.created_by,
  createdAt: x.created_at,
});

const UTILITY_COLUMNS = {
  kind: 'kind',
  supplier: 'supplier',
  accountNumber: 'account_number',
  tariff: 'tariff',
  phone: 'phone',
  website: 'website',
  paymentMethod: 'payment_method',
  cost: 'cost',
  costPeriod: 'cost_period',
  paymentDay: 'payment_day',
  contractEnds: 'contract_ends',
  inBudget: 'in_budget',
  notes: 'notes',
};
const METER_COLUMNS = { kind: 'kind', name: 'name', serial: 'serial', supplyNumber: 'supply_number', location: 'location', unit: 'unit', notes: 'notes' };

const utilityFields = {
  kind: z.enum(UTILITY_KINDS),
  supplier: zText(80),
  accountNumber: zText(60),
  tariff: zText(80),
  phone: zText(40),
  website: zText(200),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable(),
  cost: zMoney.nullable(),
  costPeriod: z.enum(['month', 'year']),
  paymentDay: zDayOfMonth.nullable(),
  contractEnds: zDate.nullable(),
  inBudget: z.boolean(),
  notes: zText(2000),
};
const utilityCreate = z.object(utilityFields).partial().required({ kind: true });
const utilityPatch = z.object(utilityFields).partial();

const meterFields = {
  kind: z.enum(METER_KINDS),
  name: zText(60),
  serial: zText(60),
  supplyNumber: zText(60),
  location: zText(200),
  unit: z.string().trim().min(1).max(12),
  notes: zText(1000),
};
const meterCreate = z.object(meterFields).partial().required({ kind: true });
const meterPatch = z.object(meterFields).partial();
const zReading = z.number().finite().min(0, 'cannot be negative').max(999_999_999);
const zTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 08:30');
const readingCreate = z.object({
  date: zDate.optional(),
  time: zTime.optional(),
  value: zReading,
  note: zText(200).optional(),
  source: z.enum(READING_SOURCES).optional(),
  kind: z.enum(READING_KINDS).optional(),
  corrects: z.string().min(1).max(40).optional(),
  newSerial: zText(60).optional(),
});
const readingPatch = z.object({ date: zDate, time: zTime, value: zReading, note: zText(200), source: z.enum(READING_SOURCES) }).partial();

/** "12,345.6" */
const num = (n: number): string => n.toLocaleString('en-GB', { maximumFractionDigits: 3 });
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Mon 7 Dec" */
export function shortDay(date: IsoDate): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${d} ${MONTH_NAMES[m - 1]}`;
}

export interface UtilitiesStore {
  utilities(): HouseUtility[];
  meters(): HouseMeter[];
  agenda(from: IsoDate, to: IsoDate): AgendaItem[];
  costs(): CostItem[];
}

export const utilityLabel = (kind: HouseUtilityKind): string => UTILITY_META[kind].label;

export function registerUtilities(ctx: HouseCtx, settings: SettingsStore): UtilitiesStore {
  const { app, db } = ctx;

  function toUtility(r: UtilityRow, today: IsoDate): HouseUtility {
    const kind = (UTILITY_KINDS as readonly string[]).includes(r.kind) ? (r.kind as HouseUtilityKind) : 'other';
    const costPeriod = r.cost_period === 'year' ? 'year' : 'month';
    return {
      id: r.id,
      kind,
      supplier: r.supplier,
      accountNumber: r.account_number,
      tariff: r.tariff,
      phone: r.phone,
      website: r.website,
      paymentMethod: (PAYMENT_METHODS as readonly string[]).includes(r.payment_method ?? '') ? (r.payment_method as HouseUtility['paymentMethod']) : null,
      cost: r.cost,
      costPeriod,
      paymentDay: r.payment_day,
      contractEnds: r.contract_ends,
      inBudget: r.in_budget === 1,
      subject: UTILITY_META[kind].subject,
      notes: r.notes,
      createdAt: r.created_at,
      contractDaysLeft: r.contract_ends ? daysBetween(today, r.contract_ends) : null,
      monthlyCost: r.cost === null ? null : costPeriod === 'year' ? money(r.cost / 12) : r.cost,
    };
  }

  const utilityRows = (): UtilityRow[] => db.prepare('SELECT * FROM house_utilities ORDER BY created_at, rowid').all() as UtilityRow[];
  /** In the order the kinds are listed (energy first), then as added. */
  function utilities(): HouseUtility[] {
    const today = ctx.today();
    const order = (k: string) => UTILITY_KINDS.indexOf(k as HouseUtilityKind);
    return utilityRows()
      .map((r) => toUtility(r, today))
      .sort((a, b) => order(a.kind) - order(b.kind));
  }
  const utilityRow = (id: string): UtilityRow => {
    const row = db.prepare('SELECT * FROM house_utilities WHERE id = ?').get(id) as UtilityRow | undefined;
    if (!row) throw notFound('No such provider');
    return row;
  };

  /** Pounds a day for the units used, at the tariff Renewals knows about. Standing charges are not included. */
  function costPerDay(kind: HouseMeterKind, unit: string, perDay: number | null): number | null {
    if (perDay === null) return null;
    const u = unit.toLowerCase().replace('3', '³');
    if (kind === 'electricity') {
      const rate = app.services.energy?.electricityUnitRate() ?? null;
      return rate === null || u !== 'kwh' ? null : money((perDay * rate) / 100);
    }
    if (kind === 'gas') {
      const rate = app.services.energy?.gasUnitRate() ?? null;
      const kwh = u === 'kwh' ? 1 : u === 'm³' ? GAS_KWH_PER_M3 : u === 'ft³' ? GAS_KWH_PER_100FT3 : null;
      return rate === null || kwh === null ? null : money((perDay * kwh * rate) / 100);
    }
    return null;
  }

  function toMeter(r: MeterRow, readingRows: ReadingRow[], today: IsoDate): HouseMeter {
    const kind = (METER_KINDS as readonly string[]).includes(r.kind) ? (r.kind as HouseMeterKind) : 'electricity';
    const raw = inPlace(readingRows.map(toRaw));
    const readings = withUsage(raw.filter((x) => !x.correctedAt));
    const corrected = withUsage(raw.filter((x) => x.correctedAt)).map((x) => ({ ...x, usage: null, days: null, perDay: null }));
    const average = averagePerDay(readings);
    let estimatedCostPerDay: number | null = null;
    try {
      estimatedCostPerDay = costPerDay(kind, r.unit, average);
    } catch {
      /* the tariff is a nicety; never let it break the meters */
    }
    return {
      id: r.id,
      kind,
      name: r.name,
      serial: r.serial,
      supplyNumber: r.supply_number,
      location: r.location,
      unit: r.unit,
      notes: r.notes,
      createdAt: r.created_at,
      readings,
      corrected,
      latest: readings[0] ?? null,
      averagePerDay: average,
      estimatedCostPerDay,
      daysSinceReading: readings[0] ? daysBetween(readings[0].date, today) : null,
    };
  }

  const readingsOf = (meterId: string): ReadingRow[] => db.prepare('SELECT * FROM house_meter_readings WHERE meter_id = ? ORDER BY rowid').all(meterId) as ReadingRow[];

  function meters(): HouseMeter[] {
    const rows = db.prepare('SELECT * FROM house_meters ORDER BY created_at, rowid').all() as MeterRow[];
    if (!rows.length) return [];
    const byMeter = new Map<string, ReadingRow[]>();
    for (const r of db.prepare('SELECT * FROM house_meter_readings ORDER BY rowid').all() as ReadingRow[]) {
      const list = byMeter.get(r.meter_id);
      if (list) list.push(r);
      else byMeter.set(r.meter_id, [r]);
    }
    const today = ctx.today();
    const order = (k: string) => METER_KINDS.indexOf(k as HouseMeterKind);
    return rows.map((r) => toMeter(r, byMeter.get(r.id) ?? [], today)).sort((a, b) => order(a.kind) - order(b.kind));
  }
  const meterRow = (id: string): MeterRow => {
    const row = db.prepare('SELECT * FROM house_meters WHERE id = ?').get(id) as MeterRow | undefined;
    if (!row) throw notFound('No such meter');
    return row;
  };
  const meter = (id: string): HouseMeter => toMeter(meterRow(id), readingsOf(id), ctx.today());
  const meterName = (m: MeterRow): string => `${METER_LABEL[(METER_KINDS as readonly string[]).includes(m.kind) ? (m.kind as HouseMeterKind) : 'electricity'].toLowerCase()} meter${m.name ? ` (${m.name})` : ''}`;

  const changed = (dated: boolean) => {
    app.bus.publish('house');
    if (dated) app.bus.publish('agenda');
  };

  /* ───────── Providers ───────── */

  app.get('/api/house/utilities', ADULT, async (): Promise<HouseUtility[]> => utilities());

  const utilityName = (r: Pick<UtilityRow, 'kind' | 'supplier'>): string =>
    [UTILITY_META[(UTILITY_KINDS as readonly string[]).includes(r.kind) ? (r.kind as HouseUtilityKind) : 'other'].label, r.supplier].filter(Boolean).join(' — ');
  const UTILITY_CHANGES = {
    supplier: ['Supplier', text],
    tariff: ['Tariff', text],
    cost: ['Cost', gbp],
    costPeriod: ['Paid per', text],
    paymentDay: ['Payment day', text],
    contractEnds: ['Contract ends', text],
    inBudget: ['In the budget', yesNo],
  } as const;

  app.post('/api/house/utilities', ADULT, async (req): Promise<HouseUtility> => {
    const input = parse(utilityCreate, req.body);
    const id = newId();
    insertRow(db, 'house_utilities', { ...toColumns({ ...input, cost: input.cost == null ? null : money(input.cost) }, UTILITY_COLUMNS), id, created_at: nowIso() });
    const created = toUtility(utilityRow(id), ctx.today());
    logActivity(ctx, req, { action: 'created', recordType: 'house.utility', recordId: id, summary: `added ${utilityName(utilityRow(id))} to the bills`, url: `/house/utilities?provider=${id}` });
    changed(Boolean(input.contractEnds));
    ctx.costsChanged();
    return created;
  });

  app.patch('/api/house/utilities/:id', ADULT, async (req): Promise<HouseUtility> => {
    const current = utilityRow(idParam(req));
    const before = toUtility(current, ctx.today());
    const patch = parse(utilityPatch, req.body);
    updateRow(db, 'house_utilities', current.id, toColumns({ ...patch, cost: patch.cost == null ? patch.cost : money(patch.cost) }, UTILITY_COLUMNS));
    const after = toUtility(utilityRow(current.id), ctx.today());
    const changes = changesOf(before, after, UTILITY_CHANGES);
    if (changes.length) logActivity(ctx, req, { action: 'updated', recordType: 'house.utility', recordId: current.id, summary: `updated ${utilityName(utilityRow(current.id))}`, changes, url: `/house/utilities?provider=${current.id}` });
    changed(true);
    ctx.costsChanged();
    return after;
  });

  app.delete('/api/house/utilities/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = utilityRow(idParam(req));
    db.prepare('DELETE FROM house_utilities WHERE id = ?').run(row.id);
    const kept = keepDeleted(ctx, req, { recordType: 'house.utility', recordId: row.id, title: utilityName(row), snapshot: { utility: row } });
    removeFilesLater(ctx, kept, 'house.utility', [row.id]);
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.utility', recordId: row.id, summary: `removed ${utilityName(row)} from the bills`, url: '/house/utilities' });
    changed(true);
    ctx.costsChanged();
    return { ok: true };
  });

  /* Recently deleted: a bill, or a meter with all its readings, can be put back as it was. */
  app.services.trash?.handler('house.utility', {
    module: 'house',
    restore(snapshot) {
      const { utility } = snapshot as { utility: UtilityRow };
      insertRow(db, 'house_utilities', utility as unknown as Record<string, string | number | null>);
      changed(true);
      ctx.costsChanged();
    },
    purge(snapshot) {
      removeFiles(ctx, 'house.utility', [(snapshot as { utility: UtilityRow }).utility.id]);
    },
  });
  app.services.trash?.handler('house.meter', {
    module: 'house',
    restore(snapshot) {
      const { meter: row, readings } = snapshot as { meter: MeterRow; readings: ReadingRow[] };
      insertRow(db, 'house_meters', row as unknown as Record<string, string | number | null>);
      for (const r of readings) insertRow(db, 'house_meter_readings', r as unknown as Record<string, string | number | null>);
      changed(true);
    },
    purge(snapshot) {
      removeFiles(ctx, 'house.reading', (snapshot as { readings: ReadingRow[] }).readings.map((r) => r.id));
    },
  });

  /* ───────── Meters and readings ───────── */

  app.get('/api/house/meters', ADULT, async (): Promise<HouseMeter[]> => meters());

  app.post('/api/house/meters', ADULT, async (req): Promise<HouseMeter> => {
    const input = parse(meterCreate, req.body);
    const id = newId();
    insertRow(db, 'house_meters', { ...toColumns({ ...input, unit: input.unit ?? DEFAULT_UNIT[input.kind] }, METER_COLUMNS), id, created_at: ctx.now().toISOString() });
    changed(true);
    return meter(id);
  });

  app.get('/api/house/meters/:id', ADULT, async (req): Promise<HouseMeter> => meter(idParam(req)));

  app.patch('/api/house/meters/:id', ADULT, async (req): Promise<HouseMeter> => {
    const current = meterRow(idParam(req));
    updateRow(db, 'house_meters', current.id, toColumns(parse(meterPatch, req.body), METER_COLUMNS));
    changed(false);
    return meter(current.id);
  });

  app.delete('/api/house/meters/:id', ADULT, async (req): Promise<{ ok: true }> => {
    const row = meterRow(idParam(req));
    const readings = readingsOf(row.id);
    db.prepare('DELETE FROM house_meters WHERE id = ?').run(row.id); // readings go with it
    const kept = keepDeleted(ctx, req, { recordType: 'house.meter', recordId: row.id, title: `${METER_LABEL[toMeter(row, [], ctx.today()).kind]} meter${row.name ? ` (${row.name})` : ''}`, snapshot: { meter: row, readings } });
    removeFilesLater(ctx, kept, 'house.reading', readings.map((r) => r.id));
    logActivity(ctx, req, { action: 'deleted', recordType: 'house.meter', recordId: row.id, summary: `removed the ${meterName(row)}`, url: '/house/utilities?tab=meters' });
    changed(true);
    return { ok: true };
  });

  app.post('/api/house/meters/:id/readings', ADULT, async (req): Promise<HouseMeter> => {
    const m = meterRow(idParam(req));
    const input = parse(readingCreate, req.body);
    const today = ctx.today();
    const now = ctx.time();
    const kind: HouseReadingKind = input.kind ?? 'reading';
    const by = memberOf(req);

    // Check and save in one go, so two people saving the same reading at once end up with one.
    const result = db.transaction((): { duplicate: true } | { duplicate: false; id: string; corrected: RawReading | null } => {
      const standing = inPlace(readingsOf(m.id).map(toRaw)).filter((r) => !r.correctedAt).sort(byWhen);
      let target: RawReading | null = null;
      if (kind === 'correction') {
        target = input.corrects ? (standing.find((r) => r.id === input.corrects) ?? null) : (standing[standing.length - 1] ?? null);
        if (input.corrects && !target) throw notFound('No such reading to correct (it may have been corrected already)');
        if (!target) throw badRequest('There is no reading to correct yet');
      }
      // A correction takes the place of the reading it corrects, unless a different day or time is given.
      const date = input.date ?? target?.date ?? today;
      const time = input.time ?? (target && date === target.date ? (target.time ?? '12:00') : date === today ? now : '12:00');
      if (date > today) throw badRequest('date: a reading cannot be dated in the future');
      if (date === today && time > now && minutesBetween({ date, time }, { date, time: now }) > 5) throw badRequest('time: a reading cannot be in the future');

      const when = whenOf({ id: '', date, time, value: 0 });
      const duplicate = standing.find((r) => r.value === input.value && minutesBetween({ date, time }, { date: r.date, time: r.time ?? '12:00' }) <= DUPLICATE_MINUTES);
      if (duplicate) return { duplicate: true };

      const others = target ? standing.filter((r) => r.id !== target!.id) : standing;
      const before = [...others].reverse().find((r) => whenOf(r) <= when) ?? null;
      const after = others.find((r) => whenOf(r) > when) ?? null;
      if (kind === 'reading') {
        if (before && input.value < before.value) {
          throw httpError(
            400,
            'lower_than_before',
            `That is lower than the reading before it (${num(before.value)} on ${shortDay(before.date)}). Check the number. If the meter was changed, or that reading was wrong, say so and it will be saved.`,
          );
        }
        if (after && after.kind !== 'meter-change' && input.value > after.value) {
          throw httpError(
            400,
            'higher_than_after',
            `That is higher than the reading after it (${num(after.value)} on ${shortDay(after.date)}), so the meter would seem to go backwards. Check the number, or correct the later reading.`,
          );
        }
      }
      const id = newId();
      const serial = kind === 'meter-change' && input.newSerial ? input.newSerial : m.serial;
      insertRow(db, 'house_meter_readings', {
        id,
        meter_id: m.id,
        date,
        time,
        value: input.value,
        note: input.note ?? '',
        source: input.source ?? 'manual',
        kind,
        serial,
        corrects_id: target?.id ?? null,
        created_by: by,
        created_at: nowIso(),
      });
      if (target) db.prepare('UPDATE house_meter_readings SET corrected_at = ?, corrected_by = ?, corrected_by_reading = ? WHERE id = ?').run(nowIso(), by, id, target.id);
      if (kind === 'meter-change' && input.newSerial) db.prepare('UPDATE house_meters SET serial = ? WHERE id = ?').run(input.newSerial, m.id);
      return { duplicate: false, id, corrected: target };
    })();

    if (result.duplicate) return { ...meter(m.id), alreadySaved: true };
    const unit = m.unit ? ` ${m.unit}` : '';
    logActivity(ctx, req, {
      action: kind === 'correction' ? 'updated' : 'created',
      recordType: 'house.reading',
      recordId: result.id,
      summary:
        kind === 'correction'
          ? `corrected a ${meterName(m)} reading`
          : kind === 'meter-change'
            ? `noted a new ${meterName(m)}, starting at ${num(input.value)}${unit}`
            : `logged a ${meterName(m)} reading of ${num(input.value)}${unit}`,
      changes: result.corrected ? [{ field: 'Reading', from: `${num(result.corrected.value)}${unit}`, to: `${num(input.value)}${unit}` }] : undefined,
      url: '/house/utilities?tab=meters',
    });
    changed(true);
    return meter(m.id);
  });

  app.patch('/api/house/meters/:id/readings/:readingId', ADULT, async (req): Promise<HouseMeter> => {
    const m = meterRow(idParam(req));
    const readingId = idParam(req, 'readingId');
    const patch = parse(readingPatch, req.body);
    const by = memberOf(req);
    const today = ctx.today();
    const outcome = db.transaction((): { from: number; to: number } | null => {
      const row = db.prepare('SELECT * FROM house_meter_readings WHERE id = ? AND meter_id = ?').get(readingId, m.id) as ReadingRow | undefined;
      if (!row) throw notFound('No such reading');
      if (row.corrected_at) throw httpError(409, 'already_corrected', 'That reading has already been corrected — change the newer one instead.');
      const date = patch.date ?? row.date;
      const time = patch.time ?? row.time;
      if (date > today) throw badRequest('date: a reading cannot be dated in the future');
      if (date === today && time > ctx.time() && minutesBetween({ date, time }, { date, time: ctx.time() }) > 5) throw badRequest('time: a reading cannot be in the future');
      const value = patch.value ?? row.value;
      const source = patch.source ?? row.source;
      // Only the note changing: no need for a correction.
      if (value === row.value && date === row.date && time === row.time && source === row.source) {
        if (patch.note !== undefined && patch.note !== row.note) db.prepare('UPDATE house_meter_readings SET note = ? WHERE id = ?').run(patch.note, row.id);
        return null;
      }
      // Anything else is a correction: the original stays, marked as corrected by whom and when.
      const id = newId();
      insertRow(db, 'house_meter_readings', {
        id,
        meter_id: m.id,
        date,
        time,
        value,
        note: patch.note ?? row.note,
        source,
        // A corrected meter change is still the first reading of the new meter.
        kind: row.kind === 'meter-change' ? 'meter-change' : 'correction',
        serial: row.serial,
        corrects_id: row.id,
        created_by: by,
        created_at: nowIso(),
      });
      db.prepare('UPDATE house_meter_readings SET corrected_at = ?, corrected_by = ?, corrected_by_reading = ? WHERE id = ?').run(nowIso(), by, id, row.id);
      return { from: row.value, to: value };
    })();
    if (outcome) {
      const unit = m.unit ? ` ${m.unit}` : '';
      logActivity(ctx, req, {
        action: 'updated',
        recordType: 'house.reading',
        recordId: readingId,
        summary: `corrected a ${meterName(m)} reading`,
        changes: outcome.from !== outcome.to ? [{ field: 'Reading', from: `${num(outcome.from)}${unit}`, to: `${num(outcome.to)}${unit}` }] : undefined,
        url: '/house/utilities?tab=meters',
      });
    }
    changed(true);
    return meter(m.id);
  });

  app.delete('/api/house/meters/:id/readings/:readingId', ADULT, async (req): Promise<HouseMeter> => {
    const m = meterRow(idParam(req));
    const readingId = idParam(req, 'readingId');
    const gone = db.transaction(() => {
      const row = db.prepare('SELECT * FROM house_meter_readings WHERE id = ? AND meter_id = ?').get(readingId, m.id) as ReadingRow | undefined;
      if (!row) return null;
      db.prepare('DELETE FROM house_meter_readings WHERE id = ?').run(row.id);
      // Taking a correction away puts back the reading it had replaced.
      db.prepare('UPDATE house_meter_readings SET corrected_at = NULL, corrected_by = NULL, corrected_by_reading = NULL WHERE corrected_by_reading = ?').run(row.id);
      return row;
    })();
    if (!gone) throw notFound('No such reading');
    app.services.attachments?.removeFor('house.reading', readingId);
    logActivity(ctx, req, {
      action: 'deleted',
      recordType: 'house.reading',
      recordId: readingId,
      summary: `removed a ${meterName(m)} reading (${num(gone.value)}${m.unit ? ` ${m.unit}` : ''} on ${shortDay(gone.date)})`,
      url: '/house/utilities?tab=meters',
    });
    changed(true);
    return meter(m.id);
  });

  /* ───────── Registry ───────── */

  function agenda(from: IsoDate, to: IsoDate): AgendaItem[] {
    const out: AgendaItem[] = [];
    for (const r of utilityRows()) {
      if (!inRange(r.contract_ends, from, to)) continue;
      const meta = UTILITY_META[(UTILITY_KINDS as readonly string[]).includes(r.kind) ? (r.kind as HouseUtilityKind) : 'other'];
      out.push(
        agendaItem({
          id: `contract:${r.id}`,
          date: r.contract_ends,
          title: `${meta.label} ${r.kind === 'home-insurance' ? 'renewal' : 'contract ends'}`,
          detail: [r.supplier, r.tariff, 'worth comparing prices before it rolls over'].filter(Boolean).join(' · '),
          icon: meta.icon,
          url: `/house/utilities?provider=${r.id}`,
          subject: meta.subject,
          remindDaysBefore: [30, 7],
        }),
      );
    }

    // The monthly "take your meter readings" nudge — only when there are meters, and not for a
    // month in which every meter has already been read.
    const s = settings.get();
    if (s.meterReminder) {
      const all = meters();
      if (all.length) {
        const kinds = [...new Set(all.map((m) => METER_LABEL[m.kind].toLowerCase()))];
        // Nothing to read before the first meter was added here.
        const since = all.map((m) => m.createdAt.slice(0, 10)).sort()[0];
        // At most MAX_AGENDA_MONTHS months are walked.
        for (let month = from.slice(0, 7), walked = 0; month <= to.slice(0, 7) && walked < MAX_AGENDA_MONTHS; month = nextMonth(month), walked++) {
          const date = meterReminderDate(month, s.meterReminderDay);
          if (!inRange(date, from, to) || date < since) continue;
          if (!meterReadingsWanted(all.map((m) => m.readings.map((r) => r.date)), date)) continue;
          out.push(
            agendaItem({
              id: `meter-readings:${month}`,
              date,
              title: 'Take your meter readings',
              detail: `${kinds.join(', ')} — a photo of each is handy if a bill is ever queried`,
              icon: '🔢',
              url: '/house/utilities?tab=meters',
              remindDaysBefore: [0],
            }),
          );
        }
      }
    }
    return out;
  }

  function costs(): CostItem[] {
    const today = ctx.today();
    return utilities()
      .filter((u) => u.inBudget && u.cost !== null && u.cost > 0)
      .map((u): CostItem => {
        const yearly = u.costPeriod === 'year';
        return {
          id: `utility:${u.id}`,
          module: 'house',
          label: [UTILITY_META[u.kind].label, u.supplier].filter(Boolean).join(' — '),
          category: UTILITY_META[u.kind].category,
          amount: u.cost!,
          frequency: yearly ? 'yearly' : 'monthly',
          // A yearly bill falls due when it renews, when that date is known and still to come.
          nextDue: yearly ? (u.contractEnds && u.contractEnds >= today ? u.contractEnds : null) : u.paymentDay ? nextDayOfMonth(today, u.paymentDay) : null,
          endsOn: null,
          url: `/house/utilities?provider=${u.id}`,
          estimated: false,
          kind: 'committed',
          subject: u.subject,
        };
      });
  }

  return { utilities, meters, agenda, costs };
}

/** More months than the longest stretch of agenda anyone can ask for (800 days). */
const MAX_AGENDA_MONTHS = 36;

/** How close to the reminder a reading still counts as "just done". */
export const METER_RECENT_DAYS = 10;

/** The reminder's date in a month ("2026-02", 31 → the 28th: short months use their last day). */
export function meterReminderDate(month: string, day: number): IsoDate {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

/**
 * Is the monthly nudge on `date` still wanted? Not when every meter has already been read that
 * month, nor when every meter was read in the ten days before it (a reading on the 30th covers
 * the reminder on the 1st). `readingDates` holds each meter's reading dates.
 */
export function meterReadingsWanted(readingDates: IsoDate[][], date: IsoDate): boolean {
  if (!readingDates.length) return false;
  const month = date.slice(0, 7);
  const covered = (dates: IsoDate[]) =>
    dates.some((d) => d.startsWith(month) || (d <= date && daysBetween(d, date) <= METER_RECENT_DAYS));
  return !readingDates.every(covered);
}

/** "2026-12" → "2027-01". */
function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
