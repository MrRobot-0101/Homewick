/**
 * Official council notices about collection changes (festive and bank holiday weeks).
 *
 * Why this exists: a council's page for one property can lag behind the council's own public notice (Wyre's page
 * for an address showed one change from its festive table but not another). Homewick shows what the property page
 * says unless a reviewed council's public notice CLEARLY overrides it, and says so in words. Where the notice and
 * the property page cannot be reconciled, nothing is moved: the household is warned and pointed at the council.
 *
 * Rules (see `evaluateNotice`), for a collection on property date D:
 *  - the notice lists D as a normal day that moves to a different day R, and D is not itself the scheduled day of
 *    another row                         → shown on R, original date kept, explanation + link;
 *  - D is both a normal day that moves and the scheduled day of another row, or the notice is "unclear" and D
 *    falls inside the period it talks about, or several rows disagree about D → date unchanged, warning + link;
 *  - D appears only as a scheduled day (already adjusted), or not at all   → nothing.
 * A bank holiday alone never changes anything (see bins.ts: that is a caution, not a move).
 *
 * Adding a council: a public notice URL with no address in it, a strict parser (a function `(html, today) =>
 * ParsedNotice`), a fixture of the real markup, and one human look at the live page. Then add it to NOTICE_SOURCES.
 *
 * Privacy: the only request is the fixed notice URL (no address, postcode or identifier is sent). Logs carry the
 * kind of failure only.
 */
import type { FastifyInstance } from 'fastify';
import type { IsoDate } from '@homewick/shared';
import type { Migration } from '../../../core/types.js';
import { networkGuardActive } from '../../../core/demo.js';
import { localDate, nowIso } from '../../../core/util.js';
import { failureKind, isRealDate, safeTimezone } from '../common.js';
import type { FetchFn } from './types.js';

export const noticeMigrations: Migration[] = [
  {
    id: 'home-006-council-notice',
    sql: `
      CREATE TABLE home_council_notice (
        council_id TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        rows TEXT NOT NULL DEFAULT '[]',
        unreadable INTEGER NOT NULL DEFAULT 0,
        period_from TEXT,
        period_to TEXT,
        url TEXT NOT NULL,
        read_at TEXT NOT NULL,
        last_attempt_at TEXT NOT NULL
      );
    `,
  },
];

/* ───────────────────────────────── Types ───────────────────────────────── */

export interface NoticeRow {
  /** The usual collection day. */
  normal: IsoDate;
  /** The day the notice says it will be made. */
  scheduled: IsoDate;
}

/** What a parser makes of a page. `none`: no festive table at all (or only for another time of year): nothing to apply. */
export type ParsedNotice =
  | { status: 'none' }
  | { status: 'ok'; rows: NoticeRow[]; unreadable: number; periodFrom: IsoDate; periodTo: IsoDate }
  | { status: 'unclear'; rows: NoticeRow[]; unreadable: number; periodFrom: IsoDate | null; periodTo: IsoDate | null };

export interface NoticeSource {
  /** The council's id in Homewick (the helper's name for it). */
  councilId: string;
  /** How the council's name reads in a sentence: "Wyre". */
  shortName: string;
  /** The one public page that is ever requested. */
  url: string;
  parse(html: string, today: IsoDate): ParsedNotice;
}

export type NoticeVerdict =
  | { kind: 'moved'; to: IsoDate; text: string; url: string; readAt: string }
  | { kind: 'unclear'; text: string; url: string; readAt: string };

/* ─────────────────────────────── Date helpers ─────────────────────────────── */

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WINDOW_DAYS = 45;
const pad = (n: number) => String(n).padStart(2, '0');
const weekdayOf = (iso: IsoDate): number => new Date(`${iso}T00:00:00Z`).getUTCDay();
const daysBetween = (a: IsoDate, b: IsoDate): number => Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000);

/** "Friday 25 December": for sentences. */
export const longDate = (iso: IsoDate): string =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

const ordinal = (n: number): string => {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
};
const dayOfMonth = (iso: IsoDate): number => Number(iso.slice(8, 10));

type DayText = { kind: 'date'; date: IsoDate } | { kind: 'outside' } | { kind: 'bad' };

/**
 * "Friday 25th Dec" → a date. The year is not on the page: it is the one, within a year either side of today, for
 * which the weekday matches AND the date lies within about 45 days of today. A weekday that matches no nearby year
 * is a typo ('bad'); one that matches only a faraway year is simply not about now ('outside').
 */
export function readDayText(text: string, today: IsoDate): DayText {
  const m = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?$/i.exec(text.trim());
  if (!m) return { kind: 'bad' };
  const weekday = DAYS.indexOf(m[1].toLowerCase());
  const day = Number(m[2]);
  const month = MONTHS.indexOf(m[3].toLowerCase()) + 1;
  const thisYear = Number(today.slice(0, 4));
  let best: IsoDate | null = null;
  let anyMatch = false;
  for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
    const iso = `${year}-${pad(month)}-${pad(day)}`;
    if (!isRealDate(iso) || weekdayOf(iso) !== weekday) continue;
    anyMatch = true;
    if (Math.abs(daysBetween(iso, today)) <= WINDOW_DAYS && (best === null || Math.abs(daysBetween(iso, today)) < Math.abs(daysBetween(best, today)))) best = iso;
  }
  if (best) return { kind: 'date', date: best };
  return anyMatch ? { kind: 'outside' } : { kind: 'bad' };
}

/** A day and month in free text ("25th Dec"), in the year that puts it nearest today (within the window), with no weekday check: only to learn which period a doubtful notice talks about. */
function looseDate(text: string, today: IsoDate): IsoDate | null {
  const m = /(\d{1,2})(?:st|nd|rd|th)?\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.exec(text);
  if (!m) return null;
  const thisYear = Number(today.slice(0, 4));
  let best: IsoDate | null = null;
  for (const year of [thisYear - 1, thisYear, thisYear + 1]) {
    const iso = `${year}-${pad(MONTHS.indexOf(m[2].toLowerCase()) + 1)}-${pad(Number(m[1]))}`;
    if (isRealDate(iso) && Math.abs(daysBetween(iso, today)) <= WINDOW_DAYS && (best === null || Math.abs(daysBetween(iso, today)) < Math.abs(daysBetween(best, today)))) best = iso;
  }
  return best;
}

/** The first and last day any row of a table mentions: the period a doubtful notice is about. */
function periodOf(table: string[][], today: IsoDate): { from: IsoDate | null; to: IsoDate | null } {
  const days = table
    .slice(1)
    .flatMap((cells) => cells.slice(0, 2).map((c) => looseDate(c, today)))
    .filter((d): d is IsoDate => d !== null)
    .sort();
  return { from: days[0] ?? null, to: days[days.length - 1] ?? null };
}

/* ─────────────────────────────── Reading HTML ──────────────────────────────── */

const ENTITIES: Record<string, string> = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'", '#160': ' ', ndash: '-', mdash: '-' };
const cellText = (html: string): string =>
  html
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#?\w+);/g, (all, name: string) => ENTITIES[name] ?? (/^#x?\d+$/.test(name) ? ' ' : all))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Every table on a page as rows of cell texts. Plain regular expressions: the pages are simple and nothing is executed. */
export function tablesOf(html: string): string[][][] {
  const out: string[][][] = [];
  for (const t of html.match(/<table\b[\s\S]*?<\/table>/gi) ?? []) {
    const rows: string[][] = [];
    for (const r of t.match(/<tr\b[\s\S]*?<\/tr>/gi) ?? []) {
      rows.push((r.match(/<t[dh]\b[\s\S]*?<\/t[dh]>/gi) ?? []).map(cellText));
    }
    out.push(rows);
  }
  return out;
}

/* ──────────────────────────────────── Wyre ─────────────────────────────────── */

export const WYRE_NOTICE_URL = 'https://www.wyre.gov.uk/bincollectionsearch';
const WYRE_HEADER = ['normal collection day', 'scheduled day', 'changes'];
/** More than a quarter of the rows unreadable and the notice is not trusted. */
const MAX_UNREADABLE_SHARE = 0.25;

export function parseWyreNotice(html: string, today: IsoDate): ParsedNotice {
  const candidates = tablesOf(html).filter((t) => t.length > 0 && t[0].some((c) => /collection day|scheduled day/i.test(c)));
  if (candidates.length === 0) return { status: 'none' };
  const table = candidates[0];
  const header = table[0].map((c) => c.toLowerCase());
  if (header.length !== 3 || header.some((c, i) => c !== WYRE_HEADER[i])) {
    const p = periodOf(table, today);
    return { status: 'unclear', rows: [], unreadable: 0, periodFrom: p.from, periodTo: p.to };
  }

  const rows: NoticeRow[] = [];
  let unreadable = 0;
  let outside = 0;
  for (const cells of table.slice(1)) {
    if (cells.length === 0 || cells.every((c) => c === '')) continue;
    if (cells.length !== 3) {
      unreadable++;
      continue;
    }
    const normal = readDayText(cells[0], today);
    const scheduled = readDayText(cells[1], today);
    if (normal.kind === 'bad' || scheduled.kind === 'bad') unreadable++;
    else if (normal.kind === 'outside' && scheduled.kind === 'outside') outside++;
    else if (normal.kind === 'outside' || scheduled.kind === 'outside') unreadable++;
    else if (normal.kind === 'date' && scheduled.kind === 'date') {
      // The third column must say the same thing, or the row is not trusted.
      const change = cells[2];
      const noChange = /^no change\b/i.test(change);
      const changeTo = /^change to\s+(.+)$/i.exec(change);
      const agrees = noChange ? normal.date === scheduled.date : changeTo !== null && ((): boolean => {
        const said = readDayText(changeTo[1], today);
        return said.kind === 'date' && said.date === scheduled.date && normal.date !== scheduled.date;
      })();
      if (!agrees) unreadable++;
      else rows.push({ normal: normal.date, scheduled: scheduled.date });
    }
  }
  if (rows.length === 0 && (unreadable === 0 || outside > 0)) return { status: 'none' }; // a table about another time of year
  const dates = rows.flatMap((r) => [r.normal, r.scheduled]).sort();
  const total = rows.length + unreadable;
  if (rows.length === 0 || unreadable > total * MAX_UNREADABLE_SHARE) {
    const p = periodOf(table, today);
    return { status: 'unclear', rows: [], unreadable, periodFrom: p.from ?? dates[0] ?? null, periodTo: p.to ?? dates[dates.length - 1] ?? null };
  }
  return { status: 'ok', rows, unreadable, periodFrom: dates[0], periodTo: dates[dates.length - 1] };
}

/** The reviewed councils. Add one here with its parser and a fixture test. */
export const NOTICE_SOURCES: readonly NoticeSource[] = [{ councilId: 'WyreCouncil', shortName: 'Wyre', url: WYRE_NOTICE_URL, parse: parseWyreNotice }];

export const noticeSourceFor = (councilId: string): NoticeSource | null => NOTICE_SOURCES.find((s) => s.councilId === councilId) ?? null;

/* ─────────────────────────────── The rules ─────────────────────────────── */

export interface StoredNotice {
  councilId: string;
  status: 'ok' | 'unclear';
  rows: NoticeRow[];
  periodFrom: IsoDate | null;
  periodTo: IsoDate | null;
  url: string;
  readAt: string;
}

/**
 * What the notice means for a collection the property page puts on `date`. Pure: no clock, no network.
 * `moved` carries the new day; `unclear` means "do not move, warn"; null means nothing to say.
 */
export function evaluateNotice(notice: StoredNotice, date: IsoDate): { kind: 'moved'; to: IsoDate } | { kind: 'unclear' } | null {
  if (notice.status === 'unclear') {
    const from = notice.periodFrom ?? null;
    const to = notice.periodTo ?? null;
    return from && to && date >= from && date <= to ? { kind: 'unclear' } : null;
  }
  const changes = notice.rows.filter((r) => r.normal !== r.scheduled);
  const leaving = changes.filter((r) => r.normal === date);
  if (leaving.length === 0) return null; // only a scheduled day (already adjusted), or not mentioned
  if (new Set(leaving.map((r) => r.scheduled)).size > 1) return { kind: 'unclear' };
  if (changes.some((r) => r.scheduled === date && r.normal !== date)) return { kind: 'unclear' }; // already moved here, or about to move on?
  return { kind: 'moved', to: leaving[0].scheduled };
}

/** The sentence a household reads. */
export function describeVerdict(src: Pick<NoticeSource, 'shortName'>, date: IsoDate, verdict: { kind: 'moved'; to: IsoDate } | { kind: 'unclear' }): string {
  if (verdict.kind === 'moved') {
    return `${src.shortName}'s notice of changed collection days says collections due on ${longDate(date)} will be made on ${longDate(verdict.to)}. ${src.shortName}'s page for your address still shows the ${ordinal(dayOfMonth(date))}.`;
  }
  return `${src.shortName} has published changes around these dates and Homewick can't tell which applies to you. Check ${src.shortName}'s notice before you put bins out.`;
}

/* ─────────────────────────────── The service ─────────────────────────────── */

export const NOTICE_MIN_GAP_MS = 20 * 3_600_000;
const NOTICE_TIMEOUT_MS = 10_000;
export const NOTICE_MAX_BYTES = 1_500_000;

export interface NoticeService {
  /** Fetch the notice for the connected council when it is due (once a day at most). Never rejects. */
  refreshIfDue(): Promise<void>;
  /** The verdict for a collection on `date`, or null. Only for the connected council with a reviewed notice. */
  check(date: IsoDate): NoticeVerdict | null;
}

interface Row {
  council_id: string;
  status: string;
  rows: string;
  unreadable: number;
  period_from: string | null;
  period_to: string | null;
  url: string;
  read_at: string;
  last_attempt_at: string;
}

async function readCapped(res: Response, cap: number): Promise<string | null> {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function registerNotices(
  app: FastifyInstance,
  deps: { fetch: () => FetchFn; now: () => Date; connectedCouncilId: () => string | null },
): NoticeService {
  const db = app.db;
  const q = {
    get: db.prepare('SELECT * FROM home_council_notice WHERE council_id = ?'),
    put: db.prepare(
      `INSERT INTO home_council_notice (council_id, status, rows, unreadable, period_from, period_to, url, read_at, last_attempt_at)
       VALUES (@council_id, @status, @rows, @unreadable, @period_from, @period_to, @url, @read_at, @last_attempt_at)
       ON CONFLICT(council_id) DO UPDATE SET status = excluded.status, rows = excluded.rows, unreadable = excluded.unreadable,
         period_from = excluded.period_from, period_to = excluded.period_to, url = excluded.url, read_at = excluded.read_at, last_attempt_at = excluded.last_attempt_at`,
    ),
    attempt: db.prepare('UPDATE home_council_notice SET last_attempt_at = ? WHERE council_id = ?'),
    remove: db.prepare('DELETE FROM home_council_notice WHERE council_id = ?'),
  };
  const attempts = new Map<string, number>(); // when nothing is stored yet
  const timezone = () => safeTimezone(app.settings.get().timezone);
  const today = (): IsoDate => localDate(timezone(), deps.now());

  const stored = (id: string): StoredNotice | null => {
    const r = q.get.get(id) as Row | undefined;
    if (!r) return null;
    let rows: NoticeRow[] = [];
    try {
      const parsed = JSON.parse(r.rows) as unknown;
      if (Array.isArray(parsed)) rows = parsed.filter((x): x is NoticeRow => !!x && isRealDate((x as NoticeRow).normal) && isRealDate((x as NoticeRow).scheduled));
    } catch {
      /* unreadable copy: treated as no rows */
    }
    return {
      councilId: r.council_id,
      status: r.status === 'ok' ? 'ok' : 'unclear',
      rows,
      periodFrom: r.period_from,
      periodTo: r.period_to,
      url: r.url,
      readAt: r.read_at,
    };
  };

  /** A good notice is worth keeping while any of its days is still to come. */
  const stillAhead = (n: StoredNotice | null): boolean => n !== null && n.status === 'ok' && (n.periodTo ?? '') >= today();

  async function fetchPage(src: NoticeSource): Promise<string> {
    // `redirect: 'manual'` so that no address but the fixed one is ever requested.
    const res = await deps.fetch()(src.url, {
      method: 'GET',
      redirect: 'manual',
      headers: { accept: 'text/html', 'user-agent': app.providers.userAgent() },
      signal: AbortSignal.timeout(NOTICE_TIMEOUT_MS),
    });
    if (res.status !== 200) {
      await res.body?.cancel().catch(() => undefined);
      throw Object.assign(new Error('notice status'), { notice: 'status' });
    }
    const text = await readCapped(res, NOTICE_MAX_BYTES);
    if (text === null) throw Object.assign(new Error('notice size'), { notice: 'size' });
    return text;
  }

  async function refreshIfDue(): Promise<void> {
    const id = deps.connectedCouncilId();
    const src = id ? noticeSourceFor(id) : null;
    if (!id || !src) return;
    if (networkGuardActive()) return; // the demo household never goes outside
    const now = deps.now().getTime();
    const row = q.get.get(id) as Row | undefined;
    const last = row ? Date.parse(row.last_attempt_at) : (attempts.get(id) ?? 0);
    if (Number.isFinite(last) && now - last < NOTICE_MIN_GAP_MS) return;
    attempts.set(id, now);
    if (row) q.attempt.run(nowIso(), id);
    try {
      const parsed = src.parse(await fetchPage(src), today());
      const good = stillAhead(stored(id));
      if (parsed.status === 'none') {
        if (!good) q.remove.run(id); // nothing published (or only for another time of year), and nothing worth keeping
        return;
      }
      // An unclear page never replaces a good notice whose days are still ahead.
      if (parsed.status === 'unclear' && good) return;
      q.put.run({
        council_id: id,
        status: parsed.status,
        rows: JSON.stringify(parsed.rows),
        unreadable: parsed.unreadable,
        period_from: parsed.periodFrom,
        period_to: parsed.periodTo,
        url: src.url,
        read_at: nowIso(),
        last_attempt_at: nowIso(),
      });
      app.bus.publish('bins');
    } catch (err) {
      // The kind of failure only: never the address, a reply, or the error's own words.
      app.log.warn({ failure: failureKind(err), notice: (err as { notice?: string }).notice ?? undefined }, 'council notice could not be read');
    }
  }

  function check(date: IsoDate): NoticeVerdict | null {
    const id = deps.connectedCouncilId();
    const src = id ? noticeSourceFor(id) : null;
    if (!id || !src) return null;
    const notice = stored(id);
    if (!notice) return null;
    const verdict = evaluateNotice(notice, date);
    if (!verdict) return null;
    const td = today();
    // A collection cannot be moved to a day that has already gone: warn instead.
    if (verdict.kind === 'moved' && verdict.to < td) {
      const u: { kind: 'unclear' } = { kind: 'unclear' };
      return { kind: 'unclear', text: describeVerdict(src, date, u), url: notice.url, readAt: notice.readAt };
    }
    return verdict.kind === 'moved'
      ? { kind: 'moved', to: verdict.to, text: describeVerdict(src, date, verdict), url: notice.url, readAt: notice.readAt }
      : { kind: 'unclear', text: describeVerdict(src, date, verdict), url: notice.url, readAt: notice.readAt };
  }

  return { refreshIfDue, check };
}
