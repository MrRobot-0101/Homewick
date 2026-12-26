/**
 * Dates as UK offers write them: "Sunday 20th September", "20 Sept 2026", "20/09/2026", "2026-09-20",
 * "September 20, 2026". A date without a year is the next one on or after `ref` (the email's date).
 * Deterministic; returns null rather than guess.
 */
import type { IsoDate } from '@homewick/shared';

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11,
  dec: 12, december: 12,
};

const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const DAYNAME = '(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\\s+)?';

/** One date expression, as a regex source with groups consumed by `dateFromMatch`. Order matters. */
export const DATE_SOURCE =
  `(?:${DAYNAME}(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+of)?\\s+${MONTH}\\.?(?:,?\\s+(\\d{4}))?` + // 1 day, 2 month, 3 year
  `|${DAYNAME}${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?` + // 4 month, 5 day, 6 year
  `|(\\d{1,2})[/.](\\d{1,2})[/.](\\d{2,4})` + // 7 d, 8 m, 9 y
  `|(\\d{4})-(\\d{2})-(\\d{2}))`; // 10 y, 11 m, 12 d

const pad = (n: number) => String(n).padStart(2, '0');

function valid(y: number, m: number, d: number): IsoDate | null {
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= 31 && y >= 2000 && y <= 2100)) return null;
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

function withYear(m: number, d: number, year: number | null, ref: IsoDate): IsoDate | null {
  if (year) return valid(year, m, d);
  const refYear = Number(ref.slice(0, 4));
  const same = valid(refYear, m, d);
  if (same && same >= ref) return same;
  return valid(refYear + 1, m, d);
}

/** Read the groups of a `DATE_SOURCE` match starting at `offset`. */
export function dateFromGroups(g: (string | undefined)[], offset: number, ref: IsoDate): IsoDate | null {
  const at = (i: number) => g[offset + i];
  if (at(0) && at(1)) return withYear(MONTHS[at(1)!.toLowerCase().replace(/\.$/, '')]!, Number(at(0)), at(2) ? Number(at(2)) : null, ref);
  if (at(3) && at(4)) return withYear(MONTHS[at(3)!.toLowerCase()]!, Number(at(4)), at(5) ? Number(at(5)) : null, ref);
  if (at(6) && at(7) && at(8)) {
    const y = at(8)!.length === 2 ? 2000 + Number(at(8)) : Number(at(8));
    return valid(y, Number(at(7)), Number(at(6))); // UK order: day/month/year
  }
  if (at(9) && at(10) && at(11)) return valid(Number(at(9)), Number(at(10)), Number(at(11)));
  return null;
}

const DATE_RE = new RegExp(DATE_SOURCE, 'i');
/** Groups in DATE_SOURCE. */
export const DATE_GROUPS = 12;

/** The first date in the text. */
export function firstDate(text: string, ref: IsoDate): IsoDate | null {
  const m = DATE_RE.exec(text);
  return m ? dateFromGroups(m.slice(1), 0, ref) : null;
}

/** The first date that follows one of the lead-in phrases (e.g. "ends", "valid until"). */
export function dateAfter(text: string, leadIn: string, ref: IsoDate): IsoDate | null {
  const re = new RegExp(`(?:${leadIn})\\s*:?\\s*(?:on\\s+|at\\s+midnight\\s+(?:on\\s+)?|midnight\\s+(?:on\\s+)?|the\\s+)?${DATE_SOURCE}`, 'i');
  const m = re.exec(text);
  return m ? dateFromGroups(m.slice(1), 0, ref) : null;
}

/** "valid from 1 March to 30 April", "between 6 Jan and 31 Mar 2027": [from, to]. */
export function dateRangeAfter(text: string, leadIn: string, ref: IsoDate): [IsoDate, IsoDate] | null {
  const re = new RegExp(`(?:${leadIn})\\s*:?\\s*(?:from\\s+|between\\s+)?${DATE_SOURCE}\\s*(?:to|until|till|and|-|–|—)\\s*${DATE_SOURCE}`, 'i');
  const m = re.exec(text);
  if (!m) return null;
  const g = m.slice(1);
  // Whether the first date says its year (every all-figures date does).
  const fromHasYear = Boolean(g[2] || g[5] || g[8] || g[9]);
  let from = dateFromGroups(g, 0, ref);
  // An end without a year follows a start that has one: "20 Dec 2026 to 3 Jan".
  const to = dateFromGroups(g, DATE_GROUPS, fromHasYear && from ? from : ref);
  if (from && to && !fromHasYear) {
    // A start without a year is the last such day on or before the end: "1 March to 30 April 2027", "18 Dec to 3 Jan".
    const [month, day] = [Number(from.slice(5, 7)), Number(from.slice(8, 10))];
    const year = Number(to.slice(0, 4));
    from = [valid(year, month, day), valid(year - 1, month, day)].find((d) => d !== null && d <= to) ?? null;
  }
  return from && to && from <= to ? [from, to] : null;
}

/** "10am", "9:30am", "19:00" after a date: local "HH:mm". */
export function timeIn(text: string): string | null {
  const m = /\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b|\b([01]?\d|2[0-3]):([0-5]\d)\b/i.exec(text);
  if (!m) return null;
  if (m[3]) {
    let h = Number(m[1]) % 12;
    if (m[3].toLowerCase() === 'pm') h += 12;
    return `${pad(h)}:${m[2] ?? '00'}`;
  }
  return `${pad(Number(m[4]))}:${m[5]}`;
}
