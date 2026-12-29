import vm from 'node:vm';
import * as rruleNs from 'rrule';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { Bin, BinCollection, BinOverride, CollectionNote, ID, IsoDate, SearchHit } from '@homewick/shared';
import type { FastifyRequest } from 'fastify';
import type { Actor, AuthContext, Migration } from '../../core/types.js';
import { handleSubject, type SubjectState } from '../../core/notification-subjects.js';
import { whoDid } from '../../core/platform/names.js';
import { addDays, badRequest, httpError, isCalendarDay, localDate, localParts, newId, notFound, nowIso, parse } from '../../core/util.js';
import { expand } from '../calendar/recurrence.js';
import { isRealDate, queryString, safeTimezone, warn } from './common.js';

// `rrule` ships CommonJS: under plain Node ESM its named exports hang off `default`.
const { RRule } = ('RRule' in rruleNs ? rruleNs : (rruleNs as unknown as { default: typeof rruleNs }).default) as typeof rruleNs;

export const binMigrations: Migration[] = [
  {
    id: 'home-002-bins',
    sql: `
      CREATE TABLE home_bins (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        icon TEXT NOT NULL,
        rrule TEXT NOT NULL,
        start_date TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );
      CREATE TABLE home_bin_overrides (
        id TEXT PRIMARY KEY,
        bin_id TEXT NOT NULL REFERENCES home_bins(id) ON DELETE CASCADE,
        original_date TEXT NOT NULL,
        new_date TEXT,
        created_at TEXT NOT NULL,
        UNIQUE (bin_id, original_date)
      );
      CREATE INDEX home_bin_overrides_bin ON home_bin_overrides (bin_id);
    `,
  },
  {
    // Collection dates known one by one rather than from the repeat rule: fetched from the council
    // (see ./council), or kept from it after the connection was removed.
    id: 'home-004-bin-dates',
    sql: `
      CREATE TABLE home_bin_dates (
        bin_id TEXT NOT NULL REFERENCES home_bins(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        PRIMARY KEY (bin_id, date)
      ) WITHOUT ROWID;
      ALTER TABLE home_bins ADD COLUMN council_linked INTEGER NOT NULL DEFAULT 0;
    `,
  },
  {
    // "The bins are out": one row per collection date, whoever put them out. Old rows are pruned as new ones are added.
    id: 'home-007-bins-out',
    sql: `
      CREATE TABLE home_bins_out (
        date TEXT PRIMARY KEY,
        member_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        at TEXT NOT NULL
      );
    `,
  },
];

export const DEFAULT_UPCOMING_DAYS = 30;
export const MAX_UPCOMING_DAYS = 120;
const DEFAULT_COLOR = '#4B5563';
const DEFAULT_ICON = '🗑️';

/* ─────────────────────────────── Recurrence ──────────────────────────────── */

const dayToUtc = (date: IsoDate): Date => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
const utcToDay = (d: Date): IsoDate => d.toISOString().slice(0, 10);

/**
 * rrule walks forward until it finds a match, and some rules never match
 * (BYMONTH=2;BYMONTHDAY=30). A rule being saved is looked at under a hard time
 * limit.
 */
const guardContext = vm.createContext({ run: null });
const guardScript = new vm.Script('run()');
function bounded<T>(fn: () => T, timeoutMs = 250): T {
  guardContext.run = fn;
  try {
    return guardScript.runInContext(guardContext, { timeout: timeoutMs }) as T;
  } finally {
    guardContext.run = null;
  }
}

const ALLOWED_FREQ = new Set([RRule.YEARLY, RRule.MONTHLY, RRule.WEEKLY, RRule.DAILY]);

/** Every INTERVAL in a rule, as written: normally one, or none. */
const intervalsOf = (rule: string): string[] => [...rule.matchAll(/(?:^|;)INTERVAL=([^;]*)/g)].map((m) => m[1]!);
/** Whether a saved rule steps by whole periods. One that does not cannot be worked through, so it has no dates. */
const hasUsableInterval = (rule: string): boolean => intervalsOf(rule).every((v) => Number.isInteger(Number(v)) && Number(v) >= 1);

/** Bin days are whole calendar dates: build the rule in UTC, anchored at midnight on startDate. */
function buildRule(rule: string, startDate: IsoDate) {
  if (!hasUsableInterval(rule)) throw new Error('INTERVAL must be a whole number of 1 or more');
  const options = RRule.parseString(rule);
  if (options.freq === undefined || !ALLOWED_FREQ.has(options.freq)) throw new Error('FREQ must be DAILY, WEEKLY, MONTHLY or YEARLY');
  return new RRule({ ...options, dtstart: dayToUtc(startDate), tzid: undefined });
}

/** Collection dates of a schedule within [from, to] (inclusive), ascending. Throws on an unusable rule. */
export function expandBinDates(rule: string, startDate: IsoDate, from: IsoDate, to: IsoDate): IsoDate[] {
  if (rule === '' || to < from || to < startDate) return []; // '' = no repeat (a bin fed only by the council's dates)
  buildRule(rule, startDate); // refuses a rule that is not a day-or-slower one
  // Jumps to the days asked about, however long ago the bin started, and steps no further than they need.
  return expand(rule, dayToUtc(startDate).getTime(), dayToUtc(from).getTime(), dayToUtc(to).getTime()).map((ms) => utcToDay(new Date(ms)));
}

/**
 * Check and normalise an RRULE value for a bin ("RRULE:" prefix tolerated).
 * Throws a 400 unless it is a day-or-slower rule that yields at least one date.
 */
export function normaliseBinRule(input: string, startDate: IsoDate): string {
  const rule = input
    .trim()
    .replace(/^RRULE:/i, '')
    .replace(/;+$/, '')
    .toUpperCase();
  if (!rule || /[\r\n]/.test(rule) || /(^|;)(DTSTART|TZID|EXDATE|RDATE)\b/.test(rule)) {
    throw badRequest('rrule: expected a single RRULE value such as "FREQ=WEEKLY;BYDAY=TH"');
  }
  if (!/(^|;)FREQ=/.test(rule)) throw badRequest('rrule: FREQ is required, e.g. "FREQ=WEEKLY;BYDAY=TH"');
  if (/(^|;)BY(HOUR|MINUTE|SECOND)=/.test(rule)) throw badRequest('rrule: bin collections repeat by day, not by time');
  const intervals = intervalsOf(rule);
  if (intervals.length > 1 || !intervals.every((v) => /^\d{1,4}$/.test(v) && Number(v) >= 1 && Number(v) <= 1000)) {
    throw badRequest('rrule: INTERVAL must be a whole number from 1 to 1000');
  }
  let first: Date | null;
  try {
    first = bounded(() => buildRule(rule, startDate).after(dayToUtc(startDate), true));
  } catch (err) {
    const timedOut = (err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
    throw badRequest(timedOut ? 'rrule: this schedule never produces a collection date' : 'rrule: not a valid recurrence rule');
  }
  if (!first) throw badRequest('rrule: this schedule never produces a collection date');
  return rule;
}

/* ────────────────────────────────── Storage ────────────────────────────────── */

interface BinRow {
  id: string;
  name: string;
  color: string;
  icon: string;
  rrule: string;
  start_date: string;
  notes: string;
  active: number;
  /** 1 while the household's council connection feeds this bin. */
  council_linked: number;
}
interface OverrideRow {
  id: string;
  bin_id: string;
  original_date: string;
  new_date: string | null;
}

/** `known`: the bin's one-off dates from today onwards, soonest first. The optional keys are left out for ordinary bins. */
const toBin = (r: BinRow, known?: readonly IsoDate[]): Bin => ({
  id: r.id,
  name: r.name,
  color: r.color,
  icon: r.icon,
  rrule: r.rrule,
  startDate: r.start_date,
  notes: r.notes,
  active: r.active === 1,
  ...(r.council_linked === 1 ? { fromCouncil: true } : {}),
  ...(known && known.length > 0 ? { datesUntil: known[known.length - 1], knownDates: [...known] } : {}),
});
const toOverride = (r: OverrideRow): BinOverride => ({ id: r.id, binId: r.bin_id, originalDate: r.original_date, newDate: r.new_date });

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
/** Far more than any household puts out; every one is worked through on each read. */
const MAX_BINS = 50;
const START_DATE_MESSAGE = 'startDate: pick a date between 1900 and 2200';
const binFields = {
  name: z.string().trim().min(1, 'give the bin a name').max(60),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, 'expected a hex colour like #2E7D32'),
  icon: z.string().trim().min(1).max(16),
  rrule: z.string().min(1).max(300),
  startDate: isoDate,
  notes: z.string().trim().max(500),
  active: z.boolean(),
};
const binCreateSchema = z.object({
  name: binFields.name,
  rrule: binFields.rrule,
  startDate: binFields.startDate,
  color: binFields.color.optional(),
  icon: binFields.icon.optional(),
  notes: binFields.notes.optional(),
  active: binFields.active.optional(),
});
// A bin fed by the council may have its repeat rule cleared (''); whether that is allowed is decided in the route.
const binPatchSchema = z.object({ ...binFields, rrule: z.string().max(300) }).partial();
const overrideSchema = z.object({ binId: z.string().min(1), originalDate: isoDate, newDate: isoDate.nullable() });

/**
 * What the council connection lends to the bins: an official notice that may move or question a fetched date, and the
 * council's public page for the household to check. Both only ever apply to bins the council feeds.
 */
export interface CollectionNoticeSource {
  check(date: IsoDate): { kind: 'moved'; to: IsoDate; text: string; url: string; readAt: string } | { kind: 'unclear'; text: string; url: string; readAt: string } | null;
  /** The council's own public page, when Homewick knows one. */
  officialUrl(): string | null;
}

export interface BinsService {
  /** Collections from household-local today through today + `days`, soonest first. */
  upcoming(days: number): BinCollection[];
}

/**
 * What the council connection (./council) needs from the bins: it never
 * touches the bin tables itself. None of these publish — the caller does,
 * once, when its whole change is done.
 */
export interface BinsInternals {
  service: BinsService;
  list(): Bin[];
  find(id: ID): Bin | null;
  /** A new bin with no repeat rule, for a council bin the family did not have yet. */
  create(input: { name: string; color: string; icon: string; startDate: IsoDate }): Bin;
  remove(id: ID): void;
  /** Exactly these bins are fed by the council from now on. */
  setLinked(ids: readonly ID[]): void;
  linkedIds(): ID[];
  /** Replace a bin's one-off dates from `from` onwards (earlier ones are left to age out). */
  setDates(id: ID, dates: readonly IsoDate[], from: IsoDate): void;
  clearDates(id: ID): void;
  /** Drop a bin's changes to collections on or after `from` that no longer fall on a collection day. */
  dropStaleOverrides(id: ID, from: IsoDate): void;
  /** Called (inside the delete) whenever a bin is deleted through the routes. */
  onDeleted(listener: (id: ID) => void): void;
  /** The council connection says how official notices and its public page apply (see CollectionNoticeSource). */
  setNoticeSource(source: CollectionNoticeSource | null): void;
}

export function registerBins(app: FastifyInstance): BinsInternals {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM home_bins ORDER BY created_at, rowid'),
    active: db.prepare('SELECT * FROM home_bins WHERE active = 1 ORDER BY created_at, rowid'),
    get: db.prepare('SELECT * FROM home_bins WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO home_bins (id, name, color, icon, rrule, start_date, notes, active, created_at)
       VALUES (@id, @name, @color, @icon, @rrule, @start_date, @notes, @active, @created_at)`,
    ),
    update: db.prepare(
      `UPDATE home_bins SET name = @name, color = @color, icon = @icon, rrule = @rrule, start_date = @start_date,
       notes = @notes, active = @active WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM home_bins WHERE id = ?'),
    overrides: db.prepare('SELECT * FROM home_bin_overrides ORDER BY original_date, rowid'),
    overridesFor: db.prepare('SELECT * FROM home_bin_overrides WHERE bin_id = ? ORDER BY original_date'),
    overrideById: db.prepare('SELECT * FROM home_bin_overrides WHERE id = ?'),
    overrideAt: db.prepare('SELECT * FROM home_bin_overrides WHERE bin_id = ? AND original_date = ?'),
    overrideMovedTo: db.prepare('SELECT * FROM home_bin_overrides WHERE bin_id = ? AND new_date = ? AND new_date <> original_date'),
    insertOverride: db.prepare('INSERT INTO home_bin_overrides (id, bin_id, original_date, new_date, created_at) VALUES (?, ?, ?, ?, ?)'),
    updateOverride: db.prepare('UPDATE home_bin_overrides SET new_date = ? WHERE id = ?'),
    removeOverride: db.prepare('DELETE FROM home_bin_overrides WHERE id = ?'),
    pruneOverrides: db.prepare('DELETE FROM home_bin_overrides WHERE original_date < @cutoff AND (new_date IS NULL OR new_date < @cutoff)'),
    dates: db.prepare('SELECT bin_id, date FROM home_bin_dates ORDER BY date'),
    datesFor: db.prepare('SELECT date FROM home_bin_dates WHERE bin_id = ? ORDER BY date'),
    insertDate: db.prepare('INSERT OR IGNORE INTO home_bin_dates (bin_id, date) VALUES (?, ?)'),
    removeDatesFrom: db.prepare('DELETE FROM home_bin_dates WHERE bin_id = ? AND date >= ?'),
    removeDatesBefore: db.prepare('DELETE FROM home_bin_dates WHERE bin_id = ? AND date < ?'),
    clearDates: db.prepare('DELETE FROM home_bin_dates WHERE bin_id = ?'),
    unlinkAll: db.prepare('UPDATE home_bins SET council_linked = 0 WHERE council_linked = 1'),
    link: db.prepare('UPDATE home_bins SET council_linked = 1 WHERE id = ?'),
    linked: db.prepare('SELECT id FROM home_bins WHERE council_linked = 1 ORDER BY created_at, rowid'),
    out: db.prepare('SELECT date, member_id, at FROM home_bins_out WHERE date >= ?'),
    putOut: db.prepare('INSERT OR IGNORE INTO home_bins_out (date, member_id, at) VALUES (?, ?, ?)'),
    takeIn: db.prepare('DELETE FROM home_bins_out WHERE date = ?'),
    pruneOut: db.prepare('DELETE FROM home_bins_out WHERE date < ?'),
  };
  const deletedListeners: ((id: ID) => void)[] = [];
  let noticeSource: CollectionNoticeSource | null = null;
  const today = (): IsoDate => localDate(safeTimezone(app.settings.get().timezone));

  const getBin = (id: string): BinRow => {
    const row = q.get.get(id) as BinRow | undefined;
    if (!row) throw notFound('No such bin');
    return row;
  };

  /** Dates from a bin's repeat rule in a range; a rule that somehow cannot be expanded yields none rather than an error. */
  function ruleDates(bin: BinRow, from: IsoDate, to: IsoDate): IsoDate[] {
    try {
      return expandBinDates(bin.rrule, bin.start_date, from, to);
    } catch (err) {
      warn(app, `bins: could not expand the schedule of "${bin.name}"`, err);
      return [];
    }
  }

  /**
   * The repeat rule's dates after the last known one-off date (`horizon`).
   * Where it can, the pattern carries on in step with that date — "every 2
   * weeks" then means two weeks after the last collection the council listed,
   * not whichever alternate week the bin happened to be set up on. That is done
   * only when the last known date is a day the rule could produce (same weekday),
   * the rule has no COUNT, and the rule's own start is not later than that date
   * (a start chosen after the known dates ran out is the family's word and stands).
   */
  function ruleDatesAfter(bin: BinRow, horizon: IsoDate, from: IsoDate, to: IsoDate): IsoDate[] {
    const start = horizon >= from ? addDays(horizon, 1) : from;
    if (bin.rrule !== '' && horizon >= bin.start_date && !/(^|;)COUNT=/.test(bin.rrule)) {
      try {
        if (expandBinDates(bin.rrule, horizon, horizon, horizon).length === 1) return expandBinDates(bin.rrule, horizon, start, to);
      } catch {
        /* fall back to the rule as it stands */
      }
    }
    return ruleDates(bin, start, to);
  }

  /**
   * A bin's collection dates in a range, before any overrides.
   *
   * One-off dates (fetched from the council, or kept from it) are the truth for
   * as long as they reach: up to the last of them the repeat rule is not
   * consulted at all. After it, the rule carries on if the bin has one — for a
   * bin the council still feeds those dates are only a guess (`estimated`).
   * A bin with no one-off dates is its repeat rule and nothing else.
   */
  function scheduled(bin: BinRow, from: IsoDate, to: IsoDate, known?: readonly IsoDate[]): { date: IsoDate; estimated: boolean }[] {
    const fixed = known ?? (q.datesFor.all(bin.id) as { date: string }[]).map((r) => r.date);
    const out = fixed.filter((d) => d >= from && d <= to).map((date) => ({ date, estimated: false }));
    const horizon = fixed.length ? fixed[fixed.length - 1] : null;
    const after = horizon === null ? ruleDates(bin, from, to) : ruleDatesAfter(bin, horizon, from, to);
    for (const date of after) out.push({ date, estimated: bin.council_linked === 1 });
    return out;
  }
  const isScheduled = (bin: BinRow, date: IsoDate): boolean => scheduled(bin, date, date).length === 1;

  function upcoming(daysInput: number): BinCollection[] {
    const days = Number.isFinite(daysInput) ? Math.min(MAX_UPCOMING_DAYS, Math.max(0, Math.floor(daysInput))) : DEFAULT_UPCOMING_DAYS;
    const from = today();
    const to = addDays(from, days);

    const overridesByBin = new Map<ID, OverrideRow[]>();
    for (const o of q.overrides.all() as OverrideRow[]) {
      const rows = overridesByBin.get(o.bin_id);
      if (rows) rows.push(o);
      else overridesByBin.set(o.bin_id, [o]);
    }
    const datesByBin = new Map<ID, IsoDate[]>();
    for (const d of q.dates.all() as { bin_id: string; date: string }[]) {
      const rows = datesByBin.get(d.bin_id);
      if (rows) rows.push(d.date);
      else datesByBin.set(d.bin_id, [d.date]);
    }

    const byDate = new Map<IsoDate, { bins: Map<ID, BinCollection['bins'][number]>; moved: boolean; estimated: boolean; notes: CollectionNote[]; council: boolean }>();
    const add = (date: IsoDate, bin: BinRow, moved: boolean, estimated: boolean, note?: CollectionNote) => {
      let slot = byDate.get(date);
      if (!slot) byDate.set(date, (slot = { bins: new Map(), moved: false, estimated: false, notes: [], council: false }));
      if (slot.bins.has(bin.id)) return;
      slot.bins.set(bin.id, { id: bin.id, name: bin.name, color: bin.color, icon: bin.icon, ...(moved ? { moved: true } : {}) });
      if (moved) slot.moved = true;
      if (estimated) slot.estimated = true;
      if (bin.council_linked === 1) slot.council = true;
      if (note) {
        const same = slot.notes.find((n) => n.kind === note.kind && n.text === note.text);
        if (same) same.binNames = [...(same.binNames ?? []), bin.name];
        else slot.notes.push({ ...note, binNames: [bin.name] });
      }
    };

    // An official council notice may move a council-fed bin's fetched date by a few days either way, so look a little beyond the range.
    const scanFrom = addDays(from, -7);
    const scanTo = addDays(to, 7);

    // Bins come out in creation order, so a date's bins are listed in that order too.
    for (const bin of q.active.all() as BinRow[]) {
      const known = datesByBin.get(bin.id) ?? [];
      const overrides = overridesByBin.get(bin.id) ?? [];
      const displaced = new Set(overrides.filter((o) => o.new_date !== o.original_date).map((o) => o.original_date));
      const official = bin.council_linked === 1 ? noticeSource : null;
      for (const c of scheduled(bin, official ? scanFrom : from, official ? scanTo : to, known)) {
        if (displaced.has(c.date)) continue; // the family's own change wins
        const verdict = official && !c.estimated ? official.check(c.date) : null;
        if (verdict?.kind === 'moved' && verdict.to >= from) {
          if (verdict.to <= to) {
            add(verdict.to, bin, false, false, { kind: 'council_moved', text: verdict.text, url: verdict.url, originalDate: c.date, readAt: verdict.readAt });
          }
          continue;
        }
        if (c.date < from || c.date > to) continue;
        if (verdict) add(c.date, bin, false, c.estimated, { kind: 'council_unclear', text: verdict.text, url: verdict.url, readAt: verdict.readAt });
        else add(c.date, bin, false, c.estimated);
      }
      for (const o of overrides) {
        if (o.new_date === null || o.new_date === o.original_date || o.new_date < from || o.new_date > to) continue;
        // Ignore overrides left behind by a schedule change: only a real collection can move.
        const original = scheduled(bin, o.original_date, o.original_date, known)[0];
        if (original) add(o.new_date, bin, true, original.estimated);
      }
    }

    // A bank holiday is only ever a caution: no date is moved because of one. No saved bank holiday data → nothing said.
    const bank = new Map<IsoDate, string>();
    for (const h of app.services.holidays?.bankHolidaysSaved?.(from, to) ?? []) if (!bank.has(h.date)) bank.set(h.date, h.name);
    const officialUrl = noticeSource?.officialUrl() ?? null;

    const out = new Map((q.out.all(from) as { date: string; member_id: string | null; at: string }[]).map((r) => [r.date, { by: r.member_id, at: r.at }]));
    return [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, slot]) => {
        const notes = [...slot.notes];
        const holiday = bank.get(date);
        if (holiday) {
          const url = slot.council ? officialUrl : null;
          notes.push({
            kind: 'bank_holiday',
            text: `${holiday} is a bank holiday. Councils often collect on a different day around bank holidays, so check ${url ? "the council's page" : "your council's website"}.`,
            url,
          });
        }
        return { date, bins: [...slot.bins.values()], moved: slot.moved, ...(slot.estimated ? { estimated: true } : {}), ...(notes.length ? { notes } : {}), ...(out.has(date) ? { putOut: out.get(date)! } : {}) };
      });
  }

  /** Every bin with its optional council facts filled in. */
  function listBins(): Bin[] {
    const from = today();
    const known = new Map<ID, IsoDate[]>();
    for (const d of q.dates.all() as { bin_id: string; date: string }[]) {
      if (d.date < from) continue;
      const list = known.get(d.bin_id);
      if (list) list.push(d.date);
      else known.set(d.bin_id, [d.date]);
    }
    return (q.all.all() as BinRow[]).map((r) => toBin(r, known.get(r.id)));
  }
  function describe(row: BinRow): Bin {
    const from = today();
    return toBin(
      row,
      (q.datesFor.all(row.id) as { date: string }[]).map((r) => r.date).filter((d) => d >= from),
    );
  }
  const hasDates = (id: ID): boolean => (q.datesFor.all(id) as unknown[]).length > 0;

  function dropStaleOverrides(bin: BinRow, from?: IsoDate): void {
    // Without a repeat that can be read, nobody can tell which changes are out of date: keep them all.
    if (!hasUsableInterval(bin.rrule)) return;
    for (const o of q.overridesFor.all(bin.id) as OverrideRow[]) {
      if (from !== undefined && o.original_date < from) continue;
      if (!isScheduled(bin, o.original_date)) q.removeOverride.run(o.id);
    }
  }

  /* ─────────────────────────────── Bin routes ─────────────────────────────── */

  // A bin's notes (where it is kept, a gate code) are not for a wall display: visitors may be near it.
  app.get('/api/bins', async (req): Promise<Bin[]> => (req.auth?.role === 'display' ? listBins().map((b) => ({ ...b, notes: '' })) : listBins()));

  app.post('/api/bins', { config: { adult: true } }, async (req): Promise<Bin> => {
    const input = parse(binCreateSchema, req.body);
    if (!isCalendarDay(input.startDate)) throw badRequest(START_DATE_MESSAGE);
    if (q.all.all().length >= MAX_BINS) throw badRequest(`You can have up to ${MAX_BINS} bins. Delete one you no longer use first`);
    const row: BinRow & { created_at: string } = {
      id: newId(),
      name: input.name,
      color: (input.color ?? DEFAULT_COLOR).toUpperCase(),
      icon: input.icon ?? DEFAULT_ICON,
      rrule: normaliseBinRule(input.rrule, input.startDate),
      start_date: input.startDate,
      notes: input.notes ?? '',
      active: input.active === false ? 0 : 1,
      council_linked: 0,
      created_at: nowIso(),
    };
    q.insert.run(row);
    app.bus.publish('bins');
    return toBin(row);
  });

  app.patch('/api/bins/:id', { config: { adult: true } }, async (req): Promise<Bin> => {
    const current = getBin((req.params as { id: string }).id);
    const patch = parse(binPatchSchema, req.body);
    const startDate = patch.startDate ?? current.start_date;
    // Only a new date is checked, so any saved bin can be renamed.
    if (startDate !== current.start_date && !isCalendarDay(startDate)) throw badRequest(START_DATE_MESSAGE);
    const scheduleChanged = patch.rrule !== undefined || patch.startDate !== undefined;
    const wanted = patch.rrule ?? current.rrule;
    // "No repeat" is only for a bin that gets its dates another way: from the council, or kept from it.
    const noRepeat = wanted.trim() === '' && (current.council_linked === 1 || current.rrule === '' || hasDates(current.id));
    const next: BinRow = {
      id: current.id,
      name: patch.name ?? current.name,
      color: patch.color?.toUpperCase() ?? current.color,
      icon: patch.icon ?? current.icon,
      rrule: !scheduleChanged ? current.rrule : noRepeat ? '' : normaliseBinRule(wanted, startDate),
      start_date: startDate,
      notes: patch.notes ?? current.notes,
      active: patch.active === undefined ? current.active : patch.active ? 1 : 0,
      council_linked: current.council_linked,
    };
    db.transaction(() => {
      q.update.run(next);
      // A moved or cancelled collection only makes sense while that date is still a collection day.
      if (next.rrule !== current.rrule || next.start_date !== current.start_date) dropStaleOverrides(next);
    })();
    app.bus.publish('bins');
    return describe(next);
  });

  app.delete('/api/bins/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const bin = getBin((req.params as { id: string }).id);
    db.transaction(() => {
      q.remove.run(bin.id); // overrides and one-off dates go with it (ON DELETE CASCADE)
      for (const listener of deletedListeners) listener(bin.id);
    })();
    app.bus.publish('bins');
    return { ok: true };
  });

  /* ───────────────────────────── Upcoming & overrides ─────────────────────── */

  app.get('/api/bins/upcoming', async (req): Promise<BinCollection[]> => {
    const raw = queryString(req.query, 'days');
    let days = DEFAULT_UPCOMING_DAYS;
    if (raw !== undefined && raw.trim() !== '') {
      days = Number(raw);
      if (!Number.isInteger(days) || days < 0) throw badRequest('days: expected a whole number of days');
    }
    return upcoming(days);
  });

  /** "Tue 15 Dec". */
  const shortDay = (date: IsoDate): string =>
    new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`));

  /** Bin day changes go in the Activity log, like changes everywhere else. */
  const logChange = (actor: Actor, summary: string, recordId: string) =>
    app.services.activity?.record({ module: 'bins', action: 'updated', recordType: 'bins.collection', recordId, summary, url: '/settings/bins', actor });

  /* Search: "bin", "bins", "recycling" or a bin's own name finds the bins and their next collection. */
  const BIN_WORDS = /^(bins?|bin days?|bin night|collections?|rubbish|refuse|waste|dustbins?|wheelie bins?)$/i;
  app.services.search?.provider('bins', (query) => {
    const q2 = query.trim().toLowerCase();
    const bins = (q.active.all() as BinRow[]).filter((b) => BIN_WORDS.test(q2) || b.name.toLowerCase().includes(q2));
    if (!bins.length) return [];
    const next = upcoming(60);
    return bins.map((b): SearchHit => {
      const due = next.find((c) => c.bins.some((x) => x.id === b.id));
      return {
        module: 'bins',
        type: 'bin',
        id: b.id,
        title: `${b.name} bin`.replace(/\bbin bin$/i, 'bin'),
        subtitle: due ? `Next out ${shortDay(due.date)}` : 'Bin day',
        url: '/settings/bins',
        date: due?.date ?? null,
      };
    });
  });

  app.get('/api/bins/overrides', async (): Promise<BinOverride[]> => (q.overrides.all() as OverrideRow[]).map(toOverride));

  app.post('/api/bins/overrides', { config: { adult: true } }, async (req): Promise<BinOverride> => {
    const input = parse(overrideSchema, req.body);
    const bin = getBin(input.binId);

    let existing = q.overrideAt.get(bin.id, input.originalDate) as OverrideRow | undefined;
    if (!existing && !isScheduled(bin, input.originalDate)) {
      // Moving a collection that has already been moved: the caller only knows the date it now shows on.
      existing = q.overrideMovedTo.get(bin.id, input.originalDate) as OverrideRow | undefined;
      if (!existing) throw badRequest(`originalDate: ${bin.name} is not due for collection on ${input.originalDate}`);
    }

    let row: OverrideRow;
    if (existing) {
      q.updateOverride.run(input.newDate, existing.id);
      row = { ...existing, new_date: input.newDate };
    } else {
      row = { id: newId(), bin_id: bin.id, original_date: input.originalDate, new_date: input.newDate };
      q.insertOverride.run(row.id, row.bin_id, row.original_date, row.new_date, nowIso());
    }
    // Overrides for collections long gone are of no further use.
    q.pruneOverrides.run({ cutoff: addDays(today(), -90) });
    forgetOut(input.originalDate, input.newDate, existing?.new_date);
    app.bus.publish('bins');
    logChange(
      req,
      input.newDate ? `${whoDid(app, req)} moved the ${bin.name} collection from ${shortDay(input.originalDate)} to ${shortDay(input.newDate)}` : `${whoDid(app, req)} marked the ${bin.name} collection on ${shortDay(input.originalDate)} as not happening`,
      row.id,
    );
    return toOverride(row);
  });

  app.delete('/api/bins/overrides/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = q.overrideById.get((req.params as { id: string }).id) as OverrideRow | undefined;
    if (!row) throw notFound('No such change to a collection');
    q.removeOverride.run(row.id);
    forgetOut(row.original_date, row.new_date);
    app.bus.publish('bins');
    const bin = q.get.get(row.bin_id) as BinRow | undefined;
    if (bin) logChange(req, `${whoDid(app, req)} put the ${bin.name} collection on ${shortDay(row.original_date)} back to its usual day`, row.id);
    return { ok: true };
  });

  /* ──────────────────────────────── Put out ──────────────────────────────── */

  const outSchema = z.object({ date: isoDate });

  /** The collection on `date`, if it is a real one today or tomorrow: those are the only ones the bins can be out for. */
  function collectionToPutOut(date: IsoDate): BinCollection {
    const now = today();
    if (date !== now && date !== addDays(now, 1)) throw badRequest('date: bins can only be put out for a collection today or tomorrow');
    const collection = upcoming(1).find((c) => c.date === date);
    if (!collection) throw badRequest(`date: no bins are collected on ${date}`);
    return collection;
  }

  /** Say the bins are out (or, with `out` false, that they are not after all). Saying the same again changes nothing. Shared with the reminder's button. */
  function setPutOut(req: FastifyRequest, date: IsoDate, out: boolean): BinCollection {
    collectionToPutOut(date);
    let changed: boolean;
    if (out) {
      changed = q.putOut.run(date, (req.auth as AuthContext | undefined)?.memberId ?? null, nowIso()).changes > 0;
      q.pruneOut.run(addDays(today(), -7));
    } else changed = q.takeIn.run(date).changes > 0;
    if (changed) app.bus.publish('bins');
    return collectionToPutOut(date);
  }

  app.post('/api/bins/out', { config: { displayWritable: true } }, async (req): Promise<BinCollection> => setPutOut(req, parse(outSchema, req.body).date, true));
  app.delete('/api/bins/out', { config: { displayWritable: true } }, async (req): Promise<BinCollection> => setPutOut(req, parse(outSchema, req.query).date, false));

  /** A moved or cancelled collection is a different day's job: what was said about those dates no longer holds. */
  const forgetOut = (...dates: (IsoDate | null | undefined)[]) => {
    for (const d of dates) if (d) q.takeIn.run(d);
  };

  // "Bins tonight" has one button: they are out. It goes for everyone once somebody says so, or the collection moves or is cancelled.
  handleSubject(app, 'bins-out', {
    topics: ['bins'],
    state(about, memberId, cache): SubjectState {
      const date = about.date;
      if (!date || !isRealDate(date)) return { open: false, how: 'gone' };
      const now = today();
      if (date < now) return { open: false, how: 'expired' };
      const key = 'bins-out';
      const list = (cache.get(key) as BinCollection[] | undefined) ?? upcoming(2);
      cache.set(key, list);
      const collection = list.find((c) => c.date === date);
      if (!collection || !app.listMembers().some((m) => m.id === memberId)) return { open: false, how: 'gone' };
      if (collection.putOut) return { open: false, how: 'done', by: collection.putOut.by };
      // Noon on the day is when the lorry has been: after that the reminder has run out.
      if (date === now && localParts(safeTimezone(app.settings.get().timezone), new Date()).hour >= 12) return { open: false, how: 'expired' };
      return { open: true, actions: date === now || date === addDays(now, 1) ? ['done'] : [] };
    },
    act(req, about) {
      if (!about.date) throw httpError(409, 'out_of_date', 'That reminder is out of date. Open Homewick to see where things are');
      setPutOut(req, about.date, true);
    },
  });

  const service: BinsService = { upcoming };
  app.services.bins = service;

  return {
    service,
    list: listBins,
    find(id) {
      const row = q.get.get(id) as BinRow | undefined;
      return row ? describe(row) : null;
    },
    create(input) {
      const row: BinRow & { created_at: string } = {
        id: newId(),
        name: input.name.trim().slice(0, 60) || 'Bin',
        color: /^#[0-9a-fA-F]{6}$/.test(input.color) ? input.color.toUpperCase() : DEFAULT_COLOR,
        icon: input.icon.trim().slice(0, 16) || DEFAULT_ICON,
        rrule: '',
        start_date: input.startDate,
        notes: '',
        active: 1,
        council_linked: 0,
        created_at: nowIso(),
      };
      q.insert.run(row);
      return toBin(row);
    },
    remove(id) {
      q.remove.run(id);
    },
    setLinked(ids) {
      q.unlinkAll.run();
      for (const id of ids) q.link.run(id);
    },
    linkedIds: () => (q.linked.all() as { id: string }[]).map((r) => r.id),
    setDates(id, dates, from) {
      q.removeDatesFrom.run(id, from);
      q.removeDatesBefore.run(id, addDays(from, -14)); // long past: of no further use
      for (const date of dates) if (isRealDate(date) && date >= from) q.insertDate.run(id, date);
    },
    clearDates(id) {
      q.clearDates.run(id);
    },
    dropStaleOverrides(id, from) {
      const row = q.get.get(id) as BinRow | undefined;
      if (row) dropStaleOverrides(row, from);
    },
    onDeleted(listener) {
      deletedListeners.push(listener);
    },
    setNoticeSource(source) {
      noticeSource = source;
    },
  };
}
