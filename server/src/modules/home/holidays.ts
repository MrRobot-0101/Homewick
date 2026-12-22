import type { FastifyInstance } from 'fastify';
import type { Holiday, HouseholdSettings, IsoDate } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { addDays, badRequest, localDate, nowIso } from '../../core/util.js';
import { failureReason, fetchJson, isRealDate, isRecord, queryString, reportHealth, safeTimezone, warn } from './common.js';

export const holidayMigrations: Migration[] = [
  {
    id: 'home-003-bank-holidays',
    sql: `
      CREATE TABLE home_bank_holidays (
        division TEXT NOT NULL,
        date TEXT NOT NULL,
        title TEXT NOT NULL,
        PRIMARY KEY (division, date, title)
      );
      CREATE TABLE home_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `,
  },
];

export const BANK_HOLIDAYS_URL = 'https://www.gov.uk/bank-holidays.json';
export const BANK_HOLIDAYS_MAX_AGE_MS = 7 * 24 * 3_600_000;
/** After a failed fetch, wait this long before trying again. */
export const BANK_HOLIDAYS_RETRY_MS = 30 * 60_000;
const FETCHED_AT_KEY = 'bank_holidays_fetched_at';

const DIVISIONS = ['england-and-wales', 'scotland', 'northern-ireland'] as const;
type Division = (typeof DIVISIONS)[number];

export interface BankHolidayRow {
  division: Division;
  date: IsoDate;
  title: string;
}

/** Flatten the gov.uk document `{ "<division>": { division, events: [{ title, date, notes, bunting }] } }`. */
export function parseBankHolidays(raw: unknown): BankHolidayRow[] {
  if (!isRecord(raw)) throw new Error('Unexpected bank holiday response');
  const rows: BankHolidayRow[] = [];
  for (const division of DIVISIONS) {
    const block = raw[division];
    if (!isRecord(block) || !Array.isArray(block.events)) continue;
    for (const event of block.events) {
      if (!isRecord(event) || !isRealDate(event.date) || typeof event.title !== 'string' || !event.title.trim()) continue;
      rows.push({ division, date: event.date, title: event.title.trim() });
    }
  }
  if (rows.length === 0) throw new Error('Bank holiday response held no events');
  return rows;
}

/** gov.uk bank holidays only apply to UK households. */
const isUk = (s: HouseholdSettings): boolean => ['', 'GB', 'UK'].includes((s.country ?? '').trim().toUpperCase());

const divisionOf = (s: HouseholdSettings): Division =>
  (DIVISIONS as readonly string[]).includes(s.bankHolidayRegion) ? s.bankHolidayRegion : 'england-and-wales';

export interface HolidaysService {
  /** Bank + school holidays overlapping [from, to], sorted by date. Never rejects. */
  between(from: IsoDate, to: IsoDate): Promise<Holiday[]>;
  /** Fetch gov.uk now. Resolves true when the stored bank holidays changed. */
  refresh(): Promise<boolean>;
  /** Bank holidays for the household's region from the saved copy only. [] when there is none (never a guess). */
  bankHolidaysSaved(from: IsoDate, to: IsoDate): { date: IsoDate; name: string }[];
  /** The last day the saved copy can speak for: gov.uk lists whole years. Null when there is no copy. Outside the UK: always. */
  bankHolidaysKnownTo(): IsoDate | null;
  /** Refresh when the cache is missing or older than a week. */
  refreshIfDue(): Promise<boolean>;
}

export function createHolidaysService(app: FastifyInstance): HolidaysService {
  const db = app.db;
  const q = {
    range: db.prepare('SELECT date, title FROM home_bank_holidays WHERE division = ? AND date >= ? AND date <= ? ORDER BY date, title'),
    last: db.prepare('SELECT MAX(date) AS date FROM home_bank_holidays WHERE division = ?'),
    all: db.prepare('SELECT division, date, title FROM home_bank_holidays ORDER BY division, date, title'),
    insert: db.prepare('INSERT OR IGNORE INTO home_bank_holidays (division, date, title) VALUES (?, ?, ?)'),
    // gov.uk drops old years over time; only replace the window the new document covers and keep older history.
    clearFrom: db.prepare('DELETE FROM home_bank_holidays WHERE division = ? AND date >= ?'),
    meta: db.prepare('SELECT value FROM home_meta WHERE key = ?'),
    setMeta: db.prepare('INSERT INTO home_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'),
  };

  let inflight: Promise<boolean> | null = null;
  let failedAt = -Infinity;

  const fetchedAt = (): number | null => {
    const row = q.meta.get(FETCHED_AT_KEY) as { value: string } | undefined;
    const t = row ? Date.parse(row.value) : NaN;
    return Number.isFinite(t) ? t : null;
  };

  function store(rows: BankHolidayRow[]): boolean {
    const before = JSON.stringify(q.all.all());
    db.transaction(() => {
      for (const division of DIVISIONS) {
        const dates = rows.filter((r) => r.division === division).map((r) => r.date);
        if (dates.length) q.clearFrom.run(division, dates.reduce((a, b) => (a < b ? a : b)));
      }
      for (const r of rows) q.insert.run(r.division, r.date, r.title);
      q.setMeta.run(FETCHED_AT_KEY, nowIso());
    })();
    return JSON.stringify(q.all.all()) !== before;
  }

  function refresh(): Promise<boolean> {
    // Licence first (core/providers): OGL, allowed everywhere, but still switchable off by an admin.
    if (!app.providers.permits('gov-uk-bank-holidays')) return Promise.resolve(false);
    inflight ??= (async () => {
      try {
        const changed = store(parseBankHolidays(await fetchJson(BANK_HOLIDAYS_URL, 8_000, { userAgent: app.providers.userAgent() })));
        failedAt = -Infinity;
        reportHealth(app, 'bank-holidays', true, 'Bank holidays updated');
        return changed;
      } catch (err) {
        failedAt = Date.now();
        warn(app, 'holidays: bank holiday fetch failed', err);
        reportHealth(app, 'bank-holidays', false, `Bank holidays couldn't be fetched: ${failureReason(err)}. The saved dates are still used.`);
        return false;
      } finally {
        inflight = null;
      }
    })();
    return inflight;
  }

  /** null = nothing to do; otherwise the refresh in progress. */
  function refreshWhenDue(): { promise: Promise<boolean>; neverFetched: boolean } | null {
    if (!isUk(app.settings.get())) return null;
    const last = fetchedAt();
    const now = Date.now();
    if (last !== null && now - last < BANK_HOLIDAYS_MAX_AGE_MS) return null;
    if (!inflight && now - failedAt < BANK_HOLIDAYS_RETRY_MS) return null;
    return { promise: refresh(), neverFetched: last === null };
  }

  function schoolHolidays(s: HouseholdSettings, from: IsoDate, to: IsoDate): Holiday[] {
    const out: Holiday[] = [];
    for (const h of Array.isArray(s.schoolHolidays) ? s.schoolHolidays : []) {
      if (!isRecord(h) || !isRealDate(h.start) || !isRealDate(h.end) || h.end < h.start) continue;
      if (h.start > to || h.end < from) continue;
      const name = typeof h.name === 'string' && h.name.trim() ? h.name.trim() : 'School holiday';
      out.push({ date: h.start, endDate: h.end, name, type: 'school' });
    }
    return out;
  }

  return {
    refresh,
    async refreshIfDue() {
      const due = refreshWhenDue();
      return due ? due.promise : false;
    },
    bankHolidaysSaved(from, to) {
      try {
        const s = app.settings.get();
        if (!isUk(s) || !isRealDate(from) || !isRealDate(to) || to < from) return [];
        return (q.range.all(divisionOf(s), from, to) as { date: string; title: string }[]).map((r) => ({ date: r.date, name: r.title }));
      } catch {
        return [];
      }
    },
    bankHolidaysKnownTo() {
      try {
        const s = app.settings.get();
        if (!isUk(s)) return '9999-12-31';
        const { date } = q.last.get(divisionOf(s)) as { date: string | null };
        return date ? `${date.slice(0, 4)}-12-31` : null;
      } catch {
        return null;
      }
    },
    async between(fromInput, toInput) {
      const from = String(fromInput ?? '').slice(0, 10);
      const to = String(toInput ?? '').slice(0, 10);
      if (!isRealDate(from) || !isRealDate(to) || to < from) return [];
      const s = app.settings.get();
      const out = schoolHolidays(s, from, to);
      try {
        const due = refreshWhenDue();
        if (due) {
          // First ever fetch: wait for it. Otherwise answer from the cache now and tell clients if it changes.
          if (due.neverFetched) await due.promise;
          else void due.promise.then((changed) => changed && app.bus.publish('holidays'));
        }
        if (isUk(s)) {
          for (const row of q.range.all(divisionOf(s), from, to) as { date: string; title: string }[]) {
            out.push({ date: row.date, endDate: row.date, name: row.title, type: 'bank' });
          }
        }
      } catch (err) {
        warn(app, 'holidays: could not read bank holidays', err);
      }
      const rank = (h: Holiday) => (h.type === 'bank' ? 0 : 1);
      return out.sort((a, b) => a.date.localeCompare(b.date) || rank(a) - rank(b) || a.name.localeCompare(b.name));
    },
  };
}

export function registerHolidays(app: FastifyInstance): HolidaysService {
  const service = createHolidaysService(app);

  app.get('/api/holidays', async (req): Promise<Holiday[]> => {
    const today = localDate(safeTimezone(app.settings.get().timezone));
    const from = queryString(req.query, 'from')?.trim() || today;
    if (!isRealDate(from)) throw badRequest('from: expected a date like 2026-12-06');
    const to = queryString(req.query, 'to')?.trim() || addDays(from, 365);
    if (!isRealDate(to)) throw badRequest('to: expected a date like 2026-12-06');
    if (to < from) throw badRequest('to: must not be before from');
    return service.between(from, to);
  });

  app.services.holidays = { between: (from, to) => service.between(from, to), bankHolidaysSaved: (from, to) => service.bankHolidaysSaved(from, to), bankHolidaysKnownTo: () => service.bankHolidaysKnownTo() };

  // Checked daily, fetched weekly: a missed run (server asleep, no network) is retried the next day.
  app.scheduler.every(
    'home-bank-holidays',
    24 * 3_600_000,
    async () => {
      if (await service.refreshIfDue()) app.bus.publish('holidays');
    },
    { runAtStart: true },
  );

  return service;
}
