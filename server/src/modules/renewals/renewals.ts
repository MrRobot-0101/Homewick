import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, IsoDate, Renewal, RenewalHistoryEntry, RenewalView } from '@homewick/shared';
import type { Migration, RenewedElsewhere } from '../../core/types.js';
import { pickSameBill } from '../../core/same-bill.js';
import { handleSubject } from '../../core/notification-subjects.js';
import { addDays, badRequest, forbidden, localDate, newId, notFound, nowIso, parse } from '../../core/util.js';
import { dayOfMonth, daysBetween, defaultReminders, isRealDate, rollForward, stageFor, tidyReminders, tipFor } from './advice.js';
import { SUBJECT_BY_KIND, renewalsChanged, renewalsHooks } from './costs.js';
import { KINDS, RENEWAL_KINDS } from './data.js';
import { renewalsState, safeTimezone } from './state.js';

export const renewalMigrations: Migration[] = [
  {
    id: 'renewals-001-init',
    sql: `
      CREATE TABLE renewals (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        renewal_date TEXT NOT NULL,
        -- The day of the month it really falls on, so 31 Jan → 28 Feb → 31 Mar.
        anchor_day INTEGER NOT NULL,
        repeat_months INTEGER,
        price REAL,
        price_period TEXT NOT NULL DEFAULT 'year',
        currency TEXT NOT NULL DEFAULT 'GBP',
        auto_renews INTEGER NOT NULL DEFAULT 0,
        remind_days_before TEXT NOT NULL DEFAULT '[]',
        member_ids TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        archived INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE INDEX renewals_by_date ON renewals (archived, renewal_date);
      CREATE TABLE renewals_history (
        id TEXT PRIMARY KEY,
        renewal_id TEXT NOT NULL REFERENCES renewals(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        provider TEXT NOT NULL DEFAULT '',
        price REAL,
        saving REAL,
        recorded_at TEXT NOT NULL
      );
      CREATE INDEX renewals_history_by_renewal ON renewals_history (renewal_id, date);
    `,
  },
];

/* ────────────────────────────────── Storage ────────────────────────────────── */

interface RenewalRow {
  id: string;
  kind: string;
  title: string;
  provider: string;
  renewal_date: string;
  anchor_day: number;
  repeat_months: number | null;
  price: number | null;
  price_period: string;
  currency: string;
  auto_renews: number;
  remind_days_before: string;
  member_ids: string;
  notes: string;
  archived: number;
  created_at: string;
}
interface HistoryRow {
  id: string;
  renewal_id: string;
  date: string;
  provider: string;
  price: number | null;
  saving: number | null;
  recorded_at: string;
}

function jsonArray<T>(text: string, keep: (v: unknown) => v is T): T[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter(keep) : [];
  } catch {
    return [];
  }
}
const isString = (v: unknown): v is string => typeof v === 'string';
const isDayCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0;

const toHistory = (r: HistoryRow): RenewalHistoryEntry => ({
  id: r.id,
  date: r.date,
  provider: r.provider,
  price: r.price,
  saving: r.saving,
  recordedAt: r.recorded_at,
});

const money = (n: number): number => Math.round(n * 100) / 100;
const pence = (n: number): number => Math.round(n * 100);
/** "£1,234.56" (whole pounds without pence). */
const gbp = (n: number): string => `£${n.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

/* ───────────────────────────────── Validation ──────────────────────────────── */

const isoDate = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const fields = {
  kind: z.enum(RENEWAL_KINDS),
  title: z.string().trim().min(1, 'give it a name').max(120),
  provider: z.string().trim().max(80),
  renewalDate: isoDate,
  repeatMonths: z.number().int('expected a whole number of months').min(1).max(120).nullable(),
  price: z.number().finite().min(0, 'cannot be negative').max(1_000_000).nullable(),
  pricePeriod: z.enum(['year', 'month']),
  currency: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{3}$/, 'expected a currency code like GBP'),
  autoRenews: z.boolean(),
  remindDaysBefore: z.array(z.number().int().min(1, 'reminders are a number of days before, from 1').max(365)).max(8),
  memberIds: z.array(z.string().min(1)).max(30),
  notes: z.string().trim().max(2000),
  archived: z.boolean(),
};
const createSchema = z.object({
  kind: fields.kind,
  title: fields.title,
  renewalDate: fields.renewalDate,
  provider: fields.provider.optional(),
  repeatMonths: fields.repeatMonths.optional(),
  price: fields.price.optional(),
  pricePeriod: fields.pricePeriod.optional(),
  currency: fields.currency.optional(),
  autoRenews: fields.autoRenews.optional(),
  remindDaysBefore: fields.remindDaysBefore.optional(),
  memberIds: fields.memberIds.optional(),
  notes: fields.notes.optional(),
  archived: fields.archived.optional(),
});
const patchSchema = z.object(fields).partial();
const renewedSchema = z.object({
  provider: fields.provider.optional(),
  price: fields.price.optional(),
  nextRenewalDate: isoDate.optional(),
  renewing: isoDate.optional(),
});

/* ────────────────────────────────── Service ────────────────────────────────── */

export interface RenewalsStore {
  /** Household-local today. */
  today(): IsoDate;
  /** Every renewal as a view, soonest first (archived ones last). */
  list(includeArchived: boolean): RenewalView[];
  upcoming(days: number, memberId?: ID | null): RenewalView[];
  /** Ids of the adults (admins included) in the household. */
  adultIds(): ID[];
  /** The same bill was renewed in Vehicles or Our home: roll the matching renewal on to the same date. */
  followRenewal(e: RenewedElsewhere): boolean;
}

const isAdult = (req: FastifyRequest): boolean => req.auth?.role === 'admin' || req.auth?.role === 'adult';

export function registerRenewals(app: FastifyInstance): RenewalsStore {
  const db = app.db;
  const state = renewalsState(app);
  const q = {
    all: db.prepare('SELECT * FROM renewals ORDER BY archived, renewal_date, created_at, rowid'),
    active: db.prepare('SELECT * FROM renewals WHERE archived = 0 ORDER BY renewal_date, created_at, rowid'),
    get: db.prepare('SELECT * FROM renewals WHERE id = ?'),
    insert: db.prepare(
      `INSERT INTO renewals (id, kind, title, provider, renewal_date, anchor_day, repeat_months, price, price_period, currency,
         auto_renews, remind_days_before, member_ids, notes, archived, created_at)
       VALUES (@id, @kind, @title, @provider, @renewal_date, @anchor_day, @repeat_months, @price, @price_period, @currency,
         @auto_renews, @remind_days_before, @member_ids, @notes, @archived, @created_at)`,
    ),
    update: db.prepare(
      `UPDATE renewals SET kind = @kind, title = @title, provider = @provider, renewal_date = @renewal_date, anchor_day = @anchor_day,
         repeat_months = @repeat_months, price = @price, price_period = @price_period, currency = @currency, auto_renews = @auto_renews,
         remind_days_before = @remind_days_before, member_ids = @member_ids, notes = @notes, archived = @archived
       WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM renewals WHERE id = ?'),
    history: db.prepare('SELECT * FROM renewals_history ORDER BY date DESC, recorded_at DESC, rowid DESC'),
    historyFor: db.prepare('SELECT * FROM renewals_history WHERE renewal_id = ? ORDER BY date DESC, recorded_at DESC, rowid DESC'),
    insertHistory: db.prepare(
      'INSERT INTO renewals_history (id, renewal_id, date, provider, price, saving, recorded_at) VALUES (@id, @renewal_id, @date, @provider, @price, @saving, @recorded_at)',
    ),
  };

  const today = (): IsoDate => localDate(safeTimezone(app.settings.get().timezone), state.now());
  const adultIds = (): ID[] =>
    app
      .listMembers()
      .filter((m) => m.role === 'admin' || m.role === 'adult')
      .map((m) => m.id);

  function toView(row: RenewalRow, history: HistoryRow[], on: IsoDate, known: Set<ID>): RenewalView {
    const kind = (RENEWAL_KINDS as readonly string[]).includes(row.kind) ? (row.kind as Renewal['kind']) : 'other';
    const daysLeft = daysBetween(on, row.renewal_date);
    const stage = stageFor(kind, daysLeft);
    const autoRenews = row.auto_renews === 1;
    return {
      id: row.id,
      kind,
      title: row.title,
      provider: row.provider,
      renewalDate: row.renewal_date,
      repeatMonths: row.repeat_months,
      price: row.price,
      pricePeriod: row.price_period === 'month' ? 'month' : 'year',
      currency: row.currency,
      autoRenews,
      remindDaysBefore: tidyReminders(jsonArray(row.remind_days_before, isDayCount)),
      // Someone who has since left the household no longer looks after it.
      memberIds: jsonArray(row.member_ids, isString).filter((id) => known.has(id)),
      notes: row.notes,
      archived: row.archived === 1,
      createdAt: row.created_at,
      daysLeft,
      stage,
      tip: tipFor(kind, stage, { autoRenews }),
      compareLinks: KINDS[kind].links.map((l) => ({ ...l })),
      history: history.map(toHistory),
    };
  }

  function views(rows: RenewalRow[]): RenewalView[] {
    if (rows.length === 0) return [];
    const byRenewal = new Map<ID, HistoryRow[]>();
    for (const h of q.history.all() as HistoryRow[]) {
      const list = byRenewal.get(h.renewal_id);
      if (list) list.push(h);
      else byRenewal.set(h.renewal_id, [h]);
    }
    const on = today();
    const known = new Set(app.listMembers().map((m) => m.id));
    return rows.map((row) => toView(row, byRenewal.get(row.id) ?? [], on, known));
  }

  const getRow = (id: string): RenewalRow => {
    const row = q.get.get(id) as RenewalRow | undefined;
    if (!row) throw notFound('No such renewal');
    return row;
  };
  const viewOf = (id: string): RenewalView => {
    const row = getRow(id);
    return toView(row, q.historyFor.all(id) as HistoryRow[], today(), new Set(app.listMembers().map((m) => m.id)));
  };

  /** Only grown-ups can look after a renewal (children are never reminded about bills). */
  function checkMembers(ids: ID[]): ID[] {
    const adults = new Set(adultIds());
    const unique = [...new Set(ids)];
    for (const id of unique) {
      if (!adults.has(id)) throw badRequest('memberIds: only grown-ups in this household can look after a renewal');
    }
    return unique;
  }

  const list = (includeArchived: boolean): RenewalView[] => views((includeArchived ? q.all.all() : q.active.all()) as RenewalRow[]);

  function upcoming(days: number, memberId?: ID | null): RenewalView[] {
    return list(false).filter((r) => r.daysLeft <= days && (!memberId || r.memberIds.length === 0 || r.memberIds.includes(memberId)));
  }

  /* ───────────────────────────────── Routes ───────────────────────────────── */

  /* ─────────────────── Activity log, Recently deleted and search (grown-ups only) ─────────────────── */

  const nameOf = (req: FastifyRequest): string => app.listMembers().find((m) => m.id === req.auth?.memberId)?.name ?? 'Someone';
  function log(req: FastifyRequest, action: string, id: ID, summary: string, changes?: { field: string; from: string | null; to: string | null }[]): void {
    try {
      app.services.activity?.record({
        module: 'renewals',
        action,
        recordType: 'renewals.renewal',
        recordId: id,
        summary,
        changes: changes?.filter((c) => c.from !== c.to),
        url: action === 'deleted' ? '/renewals' : `/renewals/${id}`,
        actor: req,
        adultOnly: true,
      });
    } catch (err) {
      app.log.warn({ err }, 'renewals: could not write to the activity log');
    }
  }
  const priceText = (r: Pick<RenewalRow, 'price' | 'price_period'>): string | null => (r.price === null ? null : `${gbp(r.price)} a ${r.price_period === 'month' ? 'month' : 'year'}`);

  // Put back exactly as it was (same id, so never twice), with its history and what Money kept against it.
  app.services.trash?.handler('renewals.renewal', {
    module: 'renewals',
    restore(snapshot) {
      const snap = snapshot as { renewal: RenewalRow; history: HistoryRow[]; kept?: Record<string, unknown> };
      q.insert.run(snap.renewal);
      for (const h of snap.history ?? []) q.insertHistory.run(h);
      renewalsHooks(app).restore(snap.renewal.id, snap.kept ?? {});
      renewalsChanged(app);
    },
    purge(snapshot) {
      const id = (snapshot as { renewal?: { id?: string } } | null)?.renewal?.id;
      if (id) app.services.attachments?.removeFor('renewals.renewal', id);
    },
  });

  app.services.search?.provider('renewals', (text, viewer) => {
    if (viewer.role !== 'admin' && viewer.role !== 'adult') return [];
    const needle = text.trim().toLowerCase();
    if (needle.length < 2) return [];
    return list(true)
      .filter((r) => r.title.toLowerCase().includes(needle) || r.provider.toLowerCase().includes(needle))
      .slice(0, 20)
      .map((r) => ({
        module: 'renewals',
        type: 'renewal',
        id: r.id,
        title: r.title,
        subtitle: [r.provider || null, r.archived ? 'Archived' : `Due ${r.renewalDate.split('-').reverse().join('/')}`].filter(Boolean).join(' · '),
        url: `/renewals/${r.id}`,
        date: r.renewalDate,
        adultOnly: true,
      }));
  });

  // Grown-ups only: children and wall displays are refused (the web never asks for them).
  app.get('/api/renewals', { config: { adult: true } }, async (req): Promise<RenewalView[]> => {
    const flag = (req.query as { includeArchived?: unknown }).includeArchived;
    return list(flag === '1' || flag === 'true');
  });

  app.post('/api/renewals', { config: { adult: true } }, async (req): Promise<RenewalView> => {
    const input = parse(createSchema, req.body);
    const row: RenewalRow = {
      id: newId(),
      kind: input.kind,
      title: input.title,
      provider: input.provider ?? '',
      renewal_date: input.renewalDate,
      anchor_day: dayOfMonth(input.renewalDate),
      // Most things come round once a year; pass null for a one-off.
      repeat_months: input.repeatMonths === undefined ? (KINDS[input.kind].repeatMonths ?? 12) : input.repeatMonths,
      price: input.price === undefined || input.price === null ? null : money(input.price),
      price_period: input.pricePeriod ?? 'year',
      currency: (input.currency ?? 'GBP').toUpperCase(),
      auto_renews: input.autoRenews ? 1 : 0,
      remind_days_before: JSON.stringify(tidyReminders(input.remindDaysBefore ?? defaultReminders(input.kind))),
      member_ids: JSON.stringify(checkMembers(input.memberIds ?? [])),
      notes: input.notes ?? '',
      archived: input.archived ? 1 : 0,
      created_at: nowIso(),
    };
    q.insert.run(row);
    log(req, 'created', row.id, `${nameOf(req)} added ${row.title}${priceText(row) ? ` (${priceText(row)})` : ''}`);
    renewalsChanged(app);
    return viewOf(row.id);
  });

  app.get('/api/renewals/:id', { config: { adult: true } }, async (req): Promise<RenewalView> => viewOf((req.params as { id: string }).id));

  app.patch('/api/renewals/:id', { config: { adult: true } }, async (req): Promise<RenewalView> => {
    const current = getRow((req.params as { id: string }).id);
    const patch = parse(patchSchema, req.body);
    const dateChanged = patch.renewalDate !== undefined && patch.renewalDate !== current.renewal_date;
    const next: RenewalRow = {
      ...current,
      kind: patch.kind ?? current.kind,
      title: patch.title ?? current.title,
      provider: patch.provider ?? current.provider,
      renewal_date: patch.renewalDate ?? current.renewal_date,
      anchor_day: dateChanged ? dayOfMonth(patch.renewalDate!) : current.anchor_day,
      repeat_months: patch.repeatMonths === undefined ? current.repeat_months : patch.repeatMonths,
      price: patch.price === undefined ? current.price : patch.price === null ? null : money(patch.price),
      price_period: patch.pricePeriod ?? current.price_period,
      currency: patch.currency?.toUpperCase() ?? current.currency,
      auto_renews: patch.autoRenews === undefined ? current.auto_renews : patch.autoRenews ? 1 : 0,
      remind_days_before: patch.remindDaysBefore === undefined ? current.remind_days_before : JSON.stringify(tidyReminders(patch.remindDaysBefore)),
      member_ids: patch.memberIds === undefined ? current.member_ids : JSON.stringify(checkMembers(patch.memberIds)),
      notes: patch.notes ?? current.notes,
      archived: patch.archived === undefined ? current.archived : patch.archived ? 1 : 0,
    };
    q.update.run(next);
    // A price typed in here is the price now: a change Money was still waiting to apply would overwrite it later.
    if (next.price !== current.price || next.price_period !== current.price_period) renewalsHooks(app).priceSet(next.id);
    log(
      req,
      next.archived !== current.archived ? (next.archived ? 'archived' : 'restored') : 'updated',
      next.id,
      `${nameOf(req)} ${next.archived !== current.archived ? (next.archived ? 'archived' : 'brought back') : 'changed'} ${next.title}`,
      [
        { field: 'Name', from: current.title, to: next.title },
        { field: 'Provider', from: current.provider || null, to: next.provider || null },
        { field: 'Date', from: current.renewal_date, to: next.renewal_date },
        { field: 'Price', from: priceText(current), to: priceText(next) },
      ],
    );
    renewalsChanged(app);
    return viewOf(next.id);
  });

  app.delete('/api/renewals/:id', { config: { adult: true } }, async (req): Promise<{ ok: true }> => {
    const row = getRow((req.params as { id: string }).id);
    const history = q.historyFor.all(row.id) as HistoryRow[];
    // What Money keeps against it, so that putting it back restores that too (and never counts the bill twice).
    const kept = renewalsHooks(app).capture(row.id);
    q.remove.run(row.id); // its history goes with it (ON DELETE CASCADE)
    if (app.services.trash) {
      try {
        app.services.trash.put({ recordType: 'renewals.renewal', recordId: row.id, title: row.title, snapshot: { renewal: row, history, kept }, actor: req, adultOnly: true });
      } catch (err) {
        app.log.warn({ err }, 'renewals: could not keep the deleted renewal');
      }
    } else app.services.attachments?.removeFor('renewals.renewal', row.id);
    // Money keeps price changes and notes against renewals: let it tidy up.
    renewalsHooks(app).deleted(row.id);
    log(req, 'deleted', row.id, `${nameOf(req)} deleted ${row.title}`);
    renewalsChanged(app);
    return { ok: true };
  });

  /**
   * The last day a price change kept in Money can be dated and still belong to the term just started (or an earlier
   * one). With a term of a year or more that is any day before the next renewal. A shorter term leaves later rises to
   * come, so only those up to the date just renewed, or today when that is later.
   */
  function spentUpTo(row: RenewalRow, next: IsoDate): IsoDate {
    if (row.repeat_months === null || row.repeat_months >= 12) return addDays(next, -1);
    return row.renewal_date > today() ? row.renewal_date : today();
  }

  /** "Done it": keep what was paid, then move on to the next date (or archive a one-off). */
  function markRenewed(req: FastifyRequest, id: string, input: z.infer<typeof renewedSchema>): RenewalView {
    const current = getRow(id);
    // A second "renewed" for a term that has already been rolled on (a double tap, two adults at once, a retry)
    // changes nothing. Opt-in: only a caller that says which term it meant can be told apart from a deliberate
    // second renewal.
    if (input.renewing !== undefined && input.renewing !== current.renewal_date) return { ...viewOf(current.id), alreadyRenewed: true };
    if (current.archived === 1) throw badRequest('This one is archived — restore it before marking it renewed');
    if (input.nextRenewalDate !== undefined && input.nextRenewalDate <= current.renewal_date) {
      throw badRequest('nextRenewalDate: the next date must be after the one just renewed');
    }

    const provider = input.provider ?? current.provider;
    const priceGiven = input.price !== undefined;
    const price = priceGiven ? (input.price === null ? null : money(input.price!)) : current.price;
    // A saving is only claimed when the new price was actually stated and there is an old one to hold it against.
    // Worked out in whole pence, so £540.10 → £499.99 saves exactly £40.11.
    const saving = priceGiven && price !== null && current.price !== null ? (pence(current.price) - pence(price)) / 100 : null;

    let renewalDate = current.renewal_date;
    let anchorDay = current.anchor_day;
    let archived = current.archived;
    if (input.nextRenewalDate !== undefined) {
      renewalDate = input.nextRenewalDate;
      anchorDay = dayOfMonth(renewalDate);
    } else if (current.repeat_months !== null) {
      renewalDate = rollForward(current.renewal_date, current.repeat_months, current.anchor_day, today());
    } else {
      archived = 1;
    }

    db.transaction(() => {
      q.insertHistory.run({
        id: newId(),
        renewal_id: current.id,
        date: current.renewal_date,
        provider,
        price,
        saving,
        recorded_at: nowIso(),
      });
      q.update.run({ ...current, provider, price, renewal_date: renewalDate, anchor_day: anchorDay, archived });
    })();
    // A new term has started at a known price: quotes and rises tracked in Money for the old one are spent.
    renewalsHooks(app).priceSet(current.id, archived ? undefined : spentUpTo(current, renewalDate));
    log(req, archived ? 'completed' : 'renewed', current.id, `${nameOf(req)} marked ${current.title} ${archived ? 'done' : 'renewed'}${price !== null ? ` at ${gbp(price)}` : ''}`, [
      { field: 'Next date', from: current.renewal_date, to: archived ? null : renewalDate },
    ]);
    renewalsChanged(app);
    // The same bill kept in Vehicles or Our home (the car insurance, the MOT, the boiler service) moves on too.
    const subject = SUBJECT_BY_KIND[current.kind as Renewal['kind']];
    if (!archived && subject) {
      const otherDates = (q.active.all() as RenewalRow[]).filter((r) => r.id !== current.id && SUBJECT_BY_KIND[r.kind as Renewal['kind']] === subject).map((r) => r.renewal_date);
      const e: RenewedElsewhere = { subject, from: current.renewal_date, to: renewalDate, price: price !== null && current.price_period !== 'month' ? price : null, hint: current.title, otherDates };
      app.services.vehicles?.followRenewal(e);
      app.services.house?.followRenewal(e);
    }
    return viewOf(current.id);
  }

  app.post('/api/renewals/:id/renewed', { config: { adult: true } }, async (req): Promise<RenewalView> =>
    markRenewed(req, (req.params as { id: string }).id, parse(renewedSchema, req.body ?? {})),
  );

  /**
   * Countdown notices ("Car insurance renews in 28 days") are about a renewal on one date. They end when that date is
   * rolled on (here, in Vehicles or Our home), the renewal is archived or deleted, and the button is offered from 30 days
   * out to the grown-ups who were told. It names the exact date, so a second tap can never roll the next one.
   */
  handleSubject(app, 'renewal', {
    topics: ['renewals'],
    state(about, memberId) {
      const row = q.get.get(about.id) as RenewalRow | undefined;
      if (!row || row.archived === 1) return { open: false, how: 'gone' };
      if (!about.date) return { open: true };
      if (row.renewal_date !== about.date) return { open: false, how: 'gone' };
      // The same people the daily job told: those named on it who are grown-ups, else every grown-up.
      const adults = adultIds();
      const named = jsonArray(row.member_ids, isString).filter((m) => adults.includes(m));
      if (!(named.length ? named : adults).includes(memberId)) return { open: false, how: 'gone' };
      return { open: true, actions: daysBetween(today(), row.renewal_date) <= 30 ? ['renewed'] : [] };
    },
    act(req, about, action) {
      if (action !== 'renewed' || !about.date) throw badRequest('That cannot be done from here');
      if (!isAdult(req)) throw forbidden('Only a grown-up can do that');
      return markRenewed(req, about.id, { renewing: about.date });
    },
  });



  function followRenewal(e: RenewedElsewhere): boolean {
    const kinds = Object.entries(SUBJECT_BY_KIND)
      .filter(([, s]) => s === e.subject)
      .map(([kind]) => kind);
    const rows = (q.active.all() as RenewalRow[]).filter((r) => kinds.includes(r.kind) && r.repeat_months !== null);
    const current = pickSameBill(rows, e, (r) => r.renewal_date, (r) => r.title);
    if (!current) return false;
    const price = e.price !== null && current.price_period !== 'month' ? money(e.price) : current.price;
    db.transaction(() => {
      q.insertHistory.run({ id: newId(), renewal_id: current.id, date: current.renewal_date, provider: current.provider, price, saving: null, recorded_at: nowIso() });
      q.update.run({ ...current, price, renewal_date: e.to, anchor_day: dayOfMonth(e.to) });
    })();
    if (price !== current.price) renewalsHooks(app).priceSet(current.id, spentUpTo(current, e.to));
    renewalsChanged(app);
    return true;
  }

  return { today, list, upcoming, adultIds, followRenewal };
}

/** Guard for routes that answer children and displays with a plain "no" rather than through route config. */
export function requireAdult(req: FastifyRequest): void {
  if (!isAdult(req)) throw forbidden('Only a grown-up can do that');
}
export { isAdult };
