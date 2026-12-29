/**
 * Opening hours for planning: the common subset of OpenStreetMap's `opening_hours` syntax.
 *
 *   "Mo-Su 10:00-16:00"            "Mo-Fr 09:00-17:00; Sa 10:00-14:00; Su off"
 *   "Tu-Su 11:00-15:00"            "Mar-Oct Mo-Su 10:00-16:00"   "24/7"
 *   "Mo-Sa 09:00-12:30,13:30-17:00; PH off"
 *   "Mo-Fr 09:00-17:00, Sa 10:00-16:00"   "Apr-Sep: Tu,Th 09:00-17:00"   "10:00+" (closing time not given)
 *
 * Later rules override earlier ones for the days they name (the OSM rule). Anything outside the subset gives
 * `known: false`: the planner then keeps the place but says the hours must be checked. Unknown hours never
 * mean "always open". On a bank holiday with no `PH` rule the normal hours are used and flagged as uncertain.
 */
import { weekday } from '../../../core/util.js';

export interface DayHours {
  /** The rule could be read. */
  known: boolean;
  /** Open intervals, minutes after local midnight. Empty when closed. */
  intervals: [number, number][];
  /** Bank holiday with no holiday rule: normal hours shown, may differ. */
  holidayUncertain: boolean;
  /**
   * An open-ended span ("10:00+"): it opens at a known time, the closing time is not given. The interval runs to
   * midnight here; planning treats it as open in the daytime only (`daytimeHours`), never into the evening.
   */
  closeUnknown?: boolean;
  /** How long past midnight the latest opening runs, in minutes. The intervals themselves stop at midnight. */
  pastMidnight?: number;
}

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const toMinutes = (hhmm: string, end = false): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  // A closing time may run past midnight ("17:30-24:30"); an opening time may not.
  if (min > 59 || (end ? h > 47 : h > 24 || (h === 24 && min > 0))) return null;
  return h * 60 + min;
};

export const clock = (minutes: number): string => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

export const minutesOf = (hhmm: string): number => toMinutes(hhmm) ?? 0;

interface Rule {
  months: Set<number> | null;
  days: Set<number> | null;
  holiday: boolean;
  intervals: [number, number][] | null;
  /** Joined to the rule before by a comma: adds to the day's hours instead of replacing them (the OSM rule). */
  additional?: boolean;
  closeUnknown?: boolean;
  pastMidnight?: number;
}

function expand<T>(list: T[], token: string, index: (s: string) => number, wrap: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of token.split(',')) {
    const [a, b] = part.split('-');
    const i = index(a!);
    if (i < 0) return null;
    if (b === undefined) out.add(i);
    else {
      const j = index(b);
      if (j < 0) return null;
      for (let k = i; ; k = (k + 1) % wrap) {
        out.add(k);
        if (k === j) break;
      }
    }
  }
  void list;
  return out;
}

function parseRule(raw: string): Rule | null {
  let rest = raw.trim();
  if (!rest) return null;
  const rule: Rule = { months: null, days: null, holiday: false, intervals: null };
  if (rest === '24/7') return { ...rule, intervals: [[0, 1440]] };

  const monthToken = /^([A-Z][a-z]{2}(?:-[A-Z][a-z]{2})?(?:,[A-Z][a-z]{2}(?:-[A-Z][a-z]{2})?)*):?\s+/.exec(rest);
  if (monthToken && MONTHS.includes(monthToken[1]!.slice(0, 3))) {
    const months = expand(MONTHS, monthToken[1]!, (s) => MONTHS.indexOf(s), 12);
    if (!months) return null;
    rule.months = new Set([...months].map((m) => m + 1));
    rest = rest.slice(monthToken[0].length);
  }

  const dayToken = /^((?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?(?:,(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:-(?:Mo|Tu|We|Th|Fr|Sa|Su))?)*)(?:\s+|$)/.exec(rest);
  if (dayToken) {
    const parts = dayToken[1]!.split(',');
    rule.holiday = parts.includes('PH');
    const dayParts = parts.filter((p) => p !== 'PH');
    if (dayParts.length) {
      const days = expand(DAYS, dayParts.join(','), (s) => DAYS.indexOf(s), 7);
      if (!days) return null;
      rule.days = days;
    } else rule.days = new Set();
    rest = rest.slice(dayToken[0].length);
  }

  rest = rest.trim();
  if (rest === '' && (rule.days || rule.months)) return null; // "Mo-Fr" with no times: not in our subset
  if (/^(off|closed)$/i.test(rest)) return { ...rule, intervals: [] };
  const intervals: [number, number][] = [];
  for (const span of rest.split(',')) {
    // "10:00+": opens at ten, closing time not given.
    const open = /^(\d{1,2}:\d{2})\+$/.exec(span.trim());
    if (open) {
      const a = toMinutes(open[1]!);
      if (a === null) return null;
      intervals.push([a, 1440]);
      rule.closeUnknown = true;
      continue;
    }
    const m = /^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/.exec(span.trim());
    if (!m) return null;
    const a = toMinutes(m[1]!);
    let b = toMinutes(m[2]!, true);
    if (a === null || b === null) return null;
    if (b <= a) b += 1440; // past midnight
    if (b > 1440) rule.pastMidnight = Math.max(rule.pastMidnight ?? 0, b - 1440);
    intervals.push([a, Math.min(b, 1440)]);
  }
  return { ...rule, intervals };
}

const DAY_WORD = '(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)';

/**
 * Rules in the order given, each marked when it was joined to the one before by a comma ("Mo-Fr 09:00-17:00,
 * Sa 10:00-16:00"). Spaces inside a list of days ("Mo, We-Su") are tidied first, and a trailing quoted comment
 * ("… \"summer only\"") is dropped. Null when any part is outside the subset.
 */
function parseRules(spec: string): Rule[] | null {
  let text = spec.replace(/\s+"[^"]*"\s*$/, '').trim();
  if (!text || text.startsWith('"')) return null;
  text = text.replace(new RegExp(`(${DAY_WORD}),\\s+(?=${DAY_WORD}\\b)`, 'g'), '$1,');
  const rules: Rule[] = [];
  for (const part of text.split(';')) {
    if (!part.trim()) continue;
    // A comma after a time and before a day starts another rule that adds to the first.
    const pieces = part.split(new RegExp(`(?<=\\d|\\+)\\s*,\\s*(?=${DAY_WORD}\\b)`));
    for (const [i, piece] of pieces.entries()) {
      const r = parseRule(piece);
      if (!r) return null;
      if (i > 0) r.additional = true;
      rules.push(r);
    }
  }
  return rules;
}

/** Hours on a household-local date. */
export function hoursOn(spec: string | null | undefined, date: string, isBankHoliday = false): DayHours {
  if (!spec || !spec.trim()) return { known: false, intervals: [], holidayUncertain: false };
  const rules = parseRules(spec);
  if (!rules) return { known: false, intervals: [], holidayUncertain: false };
  const day = weekday(date);
  const month = Number(date.slice(5, 7));
  let intervals: [number, number][] = [];
  let closeUnknown = false;
  let pastMidnight = 0;
  let holidayRule = false;
  const apply = (r: Rule) => {
    if (r.additional) intervals = [...intervals, ...(r.intervals ?? [])].sort((a, b) => a[0] - b[0]);
    else {
      intervals = r.intervals ?? [];
      closeUnknown = false;
      pastMidnight = 0;
    }
    pastMidnight = Math.max(pastMidnight, r.pastMidnight ?? 0);
    if (r.closeUnknown) closeUnknown = true;
  };
  for (const r of rules) {
    // A month-limited rule out of season does not apply; with no other rule for the day, the day stays closed.
    if (r.months && !r.months.has(month)) continue;
    const matchesDay = r.days === null || r.days.has(day);
    if (r.holiday && isBankHoliday) {
      apply(r);
      holidayRule = true;
      continue;
    }
    if (matchesDay && !(holidayRule && isBankHoliday)) apply(r);
  }
  return { known: true, intervals, holidayUncertain: isBankHoliday && !holidayRule, ...(closeUnknown && intervals.length ? { closeUnknown: true } : {}), ...(pastMidnight ? { pastMidnight } : {}) };
}

/**
 * The latest a place whose hours are not known (or whose closing time is not given) is planned to stay, minutes after
 * midnight: never the evening. Outdoors it is roughly the end of daylight for the month (UK); indoors, five o'clock.
 * A planning assumption, always shown with "check opening times".
 */
export function daytimeEnd(date: string, outdoors: boolean): number {
  const month = Number(date.slice(5, 7));
  const dusk = [0, 16 * 60, 17 * 60, 18 * 60, 19 * 60, 19 * 60, 19 * 60, 19 * 60, 19 * 60, 18 * 60, 17 * 60, 16 * 60, 16 * 60][month] ?? 17 * 60;
  return outdoors ? Math.min(dusk, 17 * 60) : 17 * 60;
}
/** Planned daytime opening when hours are not known. */
export const DAYTIME_START = 9 * 60 + 30;

/**
 * Hours to plan with: the source's hours when they are fully known; otherwise the daytime only (from the opening time
 * when that is known, else 09:30, until `daytimeEnd`). `assumed` says the planner, not the source, set the limits.
 */
export function planningHours(h: DayHours, date: string, outdoors: boolean, latest?: number): DayHours & { assumed: boolean } {
  if (h.known && !h.closeUnknown) return { ...h, assumed: false };
  const end = latest ?? daytimeEnd(date, outdoors);
  if (h.known) {
    const intervals = h.intervals.map(([a, b]): [number, number] => [a, Math.min(b, Math.max(a, end))]).filter(([a, b]) => b > a);
    return { known: true, intervals, holidayUncertain: h.holidayUncertain, assumed: true };
  }
  return { known: true, intervals: end > DAYTIME_START ? [[DAYTIME_START, end]] : [], holidayUncertain: false, assumed: true };
}

/** Plain words for a stop's card: "Open 10:00–16:00", "Closed on Saturdays", "Hours not known". */
export function hoursNote(h: DayHours, dayName: string): string {
  if (!h.known) return 'Hours not known: check before you go';
  if (!h.intervals.length) return `Closed on ${dayName}`;
  if (h.closeUnknown) return `Opens ${h.intervals.map(([a]) => clock(a)).join(', ')} on ${dayName} (closing time not listed: check before you go)`;
  const spans = h.intervals.map(([a, b]) => `${clock(a)}–${b >= 1440 ? '24:00' : clock(b)}`).join(', ');
  return `Open ${spans} on ${dayName}${h.holidayUncertain ? ' (bank holiday hours may differ)' : ''}`;
}

/**
 * Is a place open at a local time on a local date ("open now", "open at 19:00 on Friday")? Null when its hours are not
 * known: unknown hours never mean open.
 */
export function openAt(spec: string | null | undefined, date: string, minutes: number, isBankHoliday = false): boolean | null {
  const h = hoursOn(spec, date, isBankHoliday);
  if (!h.known) return null;
  if (h.closeUnknown) {
    // Before opening: closed. After it, open only as far as we know (the closing time is not given).
    if (h.intervals.every(([a]) => minutes < a)) return false;
    return minutes < daytimeEnd(date, false) ? true : null;
  }
  return h.intervals.some(([a, b]) => a <= minutes && minutes < b);
}

/** Is [from, to] (minutes) inside one open interval? Unknown hours answer null. */
export function openThrough(h: DayHours, from: number, to: number): boolean | null {
  if (!h.known) return null;
  return h.intervals.some(([a, b]) => a <= from && to <= b);
}

/** The latest start inside an open interval that still allows `minutes`, at or after `from`. */
export function fitWithin(h: DayHours, from: number, minutes: number): { start: number; end: number } | null {
  if (!h.known) return { start: from, end: from + minutes };
  for (const [a, b] of h.intervals) {
    const start = Math.max(a, from);
    if (start + minutes <= b) return { start, end: start + minutes };
  }
  return null;
}
