/**
 * Quick add: a small, forgiving parser for lines like "Dentist for Sam Tue 3pm at the health centre",
 * "Swimming tomorrow 16:30-17:15", "Half term 15 Feb to 19 Feb", "Parents' evening next Thursday at 6"
 * or "Football every Saturday 10am".
 *
 * It is plain rules running on this device: no AI, and the line is not sent anywhere. The result only fills in the
 * event form, and saves nothing. Where a phrase has two readings it takes the likelier one and adds a note, and
 * anything it does not recognise stays in the title or is listed as not understood.
 *
 * Dates are UK dates: 3/4 is 3 April. All times are wall-clock times, and `now` is the household's wall clock (see homeTime.ts).
 */
import { addDays, differenceInCalendarDays, startOfDay, startOfWeek } from 'date-fns';
import { dayKey, type WeekStart } from './dates';
import { findPeople, takePlace, type QuickPerson } from './quickAddPeople';

export type { QuickPerson } from './quickAddPeople';

export interface QuickAddResult {
  /** What is left once date and time words are removed. */
  title: string;
  /** IsoDate, or null when no day was mentioned. */
  date: string | null;
  /** IsoDate of the last day of an event over several days ("15 Feb to 19 Feb"); null for one day. */
  endDate: string | null;
  /** "HH:mm", or null when no time was mentioned. */
  time: string | null;
  endTime: string | null;
  /** True when the text says "all day", or names a day but no time ("Nan's birthday 4 March"). */
  allDay: boolean;
  /** "every Monday", "weekly", "every weekday"… — null when it happens once. */
  repeat: QuickRepeat | null;
  /** IsoDate of the last day of a repeating series ("until 12 February"), or null when none was given. */
  until: string | null;
  /** How many times a repeating series happens ("10 times"), or null. */
  count: number | null;
  /** Household members named as going ("for Sam"). */
  memberIds: string[];
  /** "for everyone" */
  everyone: boolean;
  /** "at the Leisure Centre" → "the Leisure Centre"; empty when no place was given. */
  location: string;
  /** Parts of the text that were understood as words but not as something the form can hold. */
  unrecognised: QuickUnrecognised[];
  /** Readings that could have gone another way, so the person can check them. */
  notes: QuickNote[];
}

/** A phrase quick add could not turn into a setting, with why (shown to the person so they can fix it by hand). */
export interface QuickUnrecognised {
  text: string;
  reason: 'exclusion' | 'end' | 'end-before-start' | 'end-without-repeat' | 'repeat' | 'date' | 'weekday' | 'span-time' | 'all-day' | 'time' | 'maybe-time' | 'duration' | 'name';
  /** The form field to open, or "notes" to add the phrase to the notes. */
  field: 'end' | 'notes' | 'repeat' | 'start' | 'last-day' | 'time' | 'people';
}

export interface QuickNote {
  kind:
    | 'half-day' // "3:30" with no am or pm
    | 'evening' // "tonight" with no time
    | 'no-time' // "Tuesday morning" with no time
    | 'midnight'
    | 'early' // "tomorrow night at 2"
    | 'overnight' // the end is on the next day
    | 'next' // "next Friday" when there is a nearer Friday
    | 'weeks-from' // "2 weeks from Saturday"
    | 'today' // "Tuesday", typed on a Tuesday
    | 'other-day' // "Monday club Tuesday"
    | 'day-first' // 3/4
    | 'next-year' // a date that has just gone
    | 'moved' // "every Monday from 5 January" when the 5th is not a Monday
    | 'with' // "with Sam"
    | 'mentioned'; // a name that was not taken as going
  text: string;
  date?: string;
  time?: string;
}

/**
 * A repeat quick add understood. `weekday` (rrule numbering, 0 = Monday) is set for "every Monday";
 * `weekdays` as well when there are several ("every Monday and Wednesday").
 */
export interface QuickRepeat {
  freq: 'daily' | 'weekdays' | 'weekly' | 'fortnightly' | 'monthly' | 'yearly';
  weekday?: number;
  weekdays?: number[];
}

/** Who the line may name. */
export interface QuickContext {
  people?: QuickPerson[];
  /** The id of the person typing, for "for me". */
  me?: string | null;
}

/** Longer lines are cut here: this is one event, not a letter. */
export const QUICK_ADD_MAX = 300;

/* ───────── Words ───────── */

const DAYS: Record<string, number> = {
  sunday: 0, sun: 0,
  monday: 1, mon: 1,
  tuesday: 2, tues: 2, tue: 2,
  wednesday: 3, weds: 3, wed: 3,
  thursday: 4, thurs: 4, thur: 4, thu: 4,
  friday: 5, fri: 5,
  saturday: 6, sat: 6,
};
const MONTHS: Record<string, number> = {
  january: 0, jan: 0,
  february: 1, feb: 1,
  march: 2, mar: 2,
  april: 3, apr: 3,
  may: 4,
  june: 5, jun: 5,
  july: 6, jul: 6,
  august: 7, aug: 7,
  september: 8, sept: 8, sep: 8,
  october: 9, oct: 9,
  november: 10, nov: 10,
  december: 11, dec: 11,
};
const DAY_RE = Object.keys(DAYS).join('|');
const FULL_DAYS = Object.keys(DAYS).filter((d) => d.endsWith('day')).join('|');
const MONTH_RE = Object.keys(MONTHS).join('|');
const NUMBERS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const NUMBER_RE = `${Object.keys(NUMBERS).join('|')}|\\d{1,3}`;
const HOUR_RE = `${Object.keys(NUMBERS).join('|')}|\\d{1,2}`;
const ORD = '(?:st|nd|rd|th)';
const numberOf = (word: string) => NUMBERS[word.toLowerCase()] ?? Number(word);
const dayOf = (word: string) => DAYS[word.toLowerCase()];

/* What a removed phrase leaves behind. All three count as white space, so the patterns below read past them, but they
 * keep apart words that were never next to each other and show what stood there. */
const DATE_GAP = '\v';
const TIME_GAP = '\u2028';
const GAP = '\f';
const GAPS = DATE_GAP + TIME_GAP + GAP;
const tidy = (text: string) => text.replace(/\s+/g, ' ').trim();

const pad = (n: number) => String(n).padStart(2, '0');
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const clock = (total: number) => `${pad(Math.floor((((total % 1440) + 1440) % 1440) / 60))}:${pad((((total % 1440) + 1440) % 1440) % 60)}`;

/* ───────── Times ───────── */

type PartOfDay = 'morning' | 'afternoon' | 'evening' | 'night';
/** Up to this time, "at night" is after midnight. */
const NIGHT_ENDS = 5 * 60;
/** Whether a time is one people would call by that part of the day. */
const FITS: Record<PartOfDay, (m: number) => boolean> = {
  morning: (m) => m < 720,
  afternoon: (m) => m >= 720 && m < 1080,
  evening: (m) => m >= 1020,
  night: (m) => m >= 1080 || m < NIGHT_ENDS,
};

/**
 * Resolve an hour with an optional am/pm. Bare hours lean towards the daytime: "at 3" is 15:00, "at 9" is 09:00.
 * "in the morning" or "tonight" settles it. At night, 12 is midnight and 1 to 4 are the early hours.
 */
function toTime(hourText: string, minuteText: string | undefined, meridiem: string | undefined, bare = false, part: PartOfDay | null = null): string | null {
  let h = numberOf(hourText);
  const m = minuteText ? Number(minuteText) : 0;
  if (!Number.isInteger(h) || m > 59) return null;
  const mer = meridiem?.toLowerCase();
  if (mer) {
    if (h < 1 || h > 12) return null;
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
  } else {
    if (h > 23) return null;
    // "at 3" or "3:30" with no am/pm almost always means the afternoon; a leading zero ("03:30") is taken literally.
    if (bare && part === 'night' && (h === 12 || (h >= 1 && h * 60 < NIGHT_ENDS))) h %= 12;
    else if (bare && h >= 1 && h <= 11 && !hourText.startsWith('0') && (part ? part !== 'morning' : h <= 7)) h += 12;
  }
  return `${pad(h)}:${pad(m)}`;
}

/** An hour that could be morning or afternoon as typed. */
const eitherHalf = (hourText: string) => !hourText.startsWith('0') && numberOf(hourText) >= 1 && numberOf(hourText) <= 12;

/** The end of "7pm to 9": the first 9 o'clock after the start. */
function endAfter(start: string, hourText: string, minuteText: string | undefined): string | null {
  const end = toTime(hourText, minuteText, undefined);
  if (!end || !eitherHalf(hourText)) return end;
  const base = minutes(end) % 720;
  const wait = (base - (minutes(start) % 720) + 720) % 720 || 720;
  return clock(minutes(start) + wait);
}

const SPOKEN = `(?:(half|quarter|five|ten|twenty|twenty[- ]five)\\s+(past|to)|half)\\s+(${HOUR_RE})(?:\\s*(am|pm))?\\b`;

/** "half past two", "half two", "quarter to 8am": the named hour is settled first, so a quarter to noon is still in the morning. */
function spokenTime(m: (string | undefined)[], part: PartOfDay | null): string | null {
  const word = (m[0] ?? 'half').toLowerCase().replace('-', ' ');
  const away = word === 'half' ? 30 : word === 'quarter' ? 15 : word === 'twenty five' ? 25 : NUMBERS[word] ?? 20;
  const hour = numberOf(m[2]!);
  if (!Number.isInteger(hour) || hour < 1 || hour > 12) return null;
  const target = toTime(m[2]!, undefined, m[3], true, part);
  return target && clock(minutes(target) + (m[1]?.toLowerCase() === 'to' ? -away : away));
}

/* ───────── Days ───────── */

/** A day as typed, before it is worked out against today. */
type DayRef =
  | { kind: 'date'; day: number; /** null in "15" of "15-19 Feb" */ month: number | null; year?: string; weekday?: number; slash?: boolean; monthFirst?: boolean }
  | { kind: 'weekday'; weekday: number; which?: string }
  | { kind: 'offset'; days: number };
type DateRef = Extract<DayRef, { kind: 'date' }>;

const YEAR = '(?:19|20)\\d{2}';

/** "Fri 12th of January 2027", "Jan 12", "2027-01-12", "12/1/27", "12.01.2027", "12/1". Always day before month. */
const DATE_TEXT =
  `(?:(?:(?:next|this)\\s+)?(?<wd>${DAY_RE})\\b\\.?,?\\s+(?:the\\s+)?)?(?:` +
  [
    `(?<d1>\\d{1,2})${ORD}?\\s+(?:of\\s+)?(?<m1>${MONTH_RE})\\b\\.?(?:,?\\s+(?<y1>${YEAR})\\b(?!\\s*h(?:ou)?rs?\\b))?`,
    `(?<m2>${MONTH_RE})\\.?\\s+(?<d2>\\d{1,2})${ORD}?\\b(?!\\s*[:.]\\d)(?!\\s*[ap]m)(?:,?\\s+(?<y2>${YEAR})\\b)?`,
    `(?<y3>${YEAR})-(?<m3>\\d{2})-(?<d3>\\d{2})\\b`,
    `(?<d4>\\d{1,2})\\/(?<m4>\\d{1,2})(?:\\/(?<y4>${YEAR}|\\d{2}))?\\b(?!\\s*(?:hours?|terms?|price|size|day)\\b)`,
    `(?<d5>\\d{1,2})-(?<m5>\\d{1,2})-(?<y5>${YEAR})\\b`,
    `(?<d6>\\d{1,2})\\.(?<m6>\\d{1,2})\\.(?<y6>${YEAR})\\b`,
  ].join('|') +
  ')';

function readDate(m: RegExpExecArray): DateRef {
  const g = m.groups!;
  const weekday = g.wd ? dayOf(g.wd) : undefined;
  if (g.m1) return { kind: 'date', weekday, day: Number(g.d1), month: MONTHS[g.m1.toLowerCase()], year: g.y1 };
  if (g.m2) return { kind: 'date', weekday, day: Number(g.d2), month: MONTHS[g.m2.toLowerCase()], year: g.y2, monthFirst: true };
  if (g.m4) return { kind: 'date', weekday, day: Number(g.d4), month: Number(g.m4) - 1, year: g.y4, slash: true };
  return { kind: 'date', weekday, day: Number(g.d3 ?? g.d5 ?? g.d6), month: Number(g.m3 ?? g.m5 ?? g.m6) - 1, year: g.y3 ?? g.y5 ?? g.y6 };
}

/** That day in that year, or null when there is no such day (31 February). */
function realDate(year: number, month: number, day: number): Date | null {
  const d = new Date(year, month, day);
  return month >= 0 && month <= 11 && day >= 1 && d.getMonth() === month ? d : null;
}

const yearOf = (text: string) => Number(text) + (text.length === 2 ? 2000 : 0);

/** The date meant; without a year, the first one on or after `from`. */
function onOrAfter(ref: DateRef, from: Date): Date | null {
  if (ref.year) return realDate(yearOf(ref.year), ref.month!, ref.day);
  const d = realDate(from.getFullYear(), ref.month!, ref.day);
  return d && d < from ? realDate(from.getFullYear() + 1, ref.month!, ref.day) : d;
}

const AT = {
  date: new RegExp(DATE_TEXT, 'iy'),
  weekday: new RegExp(`(?:(next|this)\\s+)?(${DAY_RE})\\b\\.?`, 'iy'),
  offset: /(today|tomorrow|tmrw|tmw)\b/iy,
  firstOfTwo: new RegExp(`(\\d{1,2})${ORD}?(?=\\s*[-–—]\\s*\\d|\\s+(?:to|and|through|thru)\\s+)`, 'iy'),
  bareDay: new RegExp(`(\\d{1,2})${ORD}?\\b(?!\\s*[:.\\/]\\d|\\s*[ap]m)`, 'iy'),
  time: /,?\s*(?:(?:at|from|by)\s+|@\s*)?(?:(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)|(\d{1,2}):(\d{2})|(?:12\s+)?(noon|midday|midnight))\b/iy,
  join: /\s*[-–—]\s*|\s+(to|and|through|thru|until|till|til)\s+(?:the\s+)?/iy,
};
function matchAt(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  return re.exec(text);
}

interface Span {
  first: DayRef;
  last: DayRef;
  /** Set only when both ends have a time: "15 Feb 9am to 19 Feb 5pm". */
  times: [string, string] | null;
  /** The text to cut, and what to leave in its place (a time that belongs to one end only). */
  start: number;
  end: number;
  leave: string;
  /** "every Tuesday to 2 March": the second day is the end of the repeat. */
  repeating: boolean;
}

/** "15 Feb to 19 Feb", "15-19 Feb", "Friday to Sunday", "Sat 2 May 10am to Sun 3 May 4pm". */
function findSpan(text: string): Span | null {
  const dayAt = (at: number): { ref: DayRef; end: number } | null => {
    let m = matchAt(AT.date, text, at);
    if (m) return { ref: readDate(m), end: at + m[0].length };
    m = matchAt(AT.weekday, text, at);
    if (m) return { ref: { kind: 'weekday', weekday: dayOf(m[2]), which: m[1]?.toLowerCase() }, end: at + m[0].length };
    m = matchAt(AT.offset, text, at);
    return m && { ref: { kind: 'offset', days: m[1].toLowerCase() === 'today' ? 0 : 1 }, end: at + m[0].length };
  };
  const timeAt = (at: number): { time: string; end: number } | null => {
    const m = matchAt(AT.time, text, at);
    if (!m) return null;
    const time = m[6] ? (m[6].toLowerCase() === 'midnight' ? '00:00' : '12:00') : m[3] ? toTime(m[1], m[2], m[3]) : toTime(m[4], m[5], undefined, true);
    return time ? { time, end: at + m[0].length } : null;
  };

  for (const word of text.matchAll(/\S+/g)) {
    const at = word.index;
    const before = text.slice(0, at);
    const lead = /\b(?:from|between|on)\s+(?:the\s+)?$/i.exec(before);
    let first = dayAt(at);
    if (!first) {
      const m = matchAt(AT.firstOfTwo, text, at);
      if (m) first = { ref: { kind: 'date', day: Number(m[1]), month: null }, end: at + m[0].length };
    }
    if (!first) continue;
    const every = /\b(?:every|each)\s+(?:other\s+)?$/i.test(before);
    const t1 = timeAt(first.end);
    const join = matchAt(AT.join, text, t1?.end ?? first.end);
    if (!join || (join[1]?.toLowerCase() === 'and' && !/\bbetween\b/i.test(lead?.[0] ?? ''))) continue;
    const next = (t1?.end ?? first.end) + join[0].length;
    let last = dayAt(next);
    if (!last && first.ref.kind === 'date' && first.ref.monthFirst) {
      const m = matchAt(AT.bareDay, text, next);
      if (m) last = { ref: { ...first.ref, weekday: undefined, day: Number(m[1]) }, end: next + m[0].length };
    }
    if (!last) continue;
    // "every Monday to Friday" is a repeat, read later; so is the "15" of "£15 to Friday".
    if (every && last.ref.kind !== 'date') continue;
    if (first.ref.kind === 'date' && first.ref.month === null) {
      if (last.ref.kind !== 'date' || last.ref.month === null) continue;
      first = { ...first, ref: { ...first.ref, month: last.ref.month, year: last.ref.year } };
    }
    if (every) return { first: first.ref, last: last.ref, times: null, start: first.end, end: last.end, leave: t1 ? text.slice(first.end, t1.end) : '', repeating: true };
    const t2 = t1 && timeAt(last.end);
    return {
      first: first.ref,
      last: last.ref,
      times: t1 && t2 ? [t1.time, t2.time] : null,
      start: at - (lead?.[0].length ?? 0),
      end: t1 && t2 ? t2.end : last.end,
      leave: t1 && !t2 ? text.slice(first.end, t1.end) : '',
      repeating: false,
    };
  }
  return null;
}

/* ───────── The parser ───────── */

/** Longest event quick add will make from two dates; beyond this one of them is likely a slip. */
const LONGEST_SPAN = 180;
/** A date with no year that went by this recently is pointed out when it is read as next year's. */
const JUST_GONE = 60;

export function parseQuickAdd(input: string, now: Date = new Date(), weekStartsOn: WeekStart = 1, context: QuickContext = {}): QuickAddResult {
  const today = startOfDay(now);
  const typed = ` ${input.normalize('NFC').slice(0, QUICK_ADD_MAX).replace(/\s+/g, ' ')} `;
  // "3 p.m." is 3pm, and "'til" is til.
  let rest = typed.replace(new RegExp(`(\\d|\\b(?:${NUMBER_RE}|clock)) ?([ap])(?:\\. ?| )m\\b\\.?`, 'gi'), '$1 $2m').replace(/ ['’]til\b/gi, ' til');
  const unrecognised: QuickUnrecognised[] = [];
  const notes: QuickNote[] = [];
  const found = {
    date: null as Date | null,
    endDate: null as Date | null,
    time: null as string | null,
    endTime: null as string | null,
    allDay: false,
    part: null as PartOfDay | null,
    partText: '',
    /** The words the time came from. */
    timeText: '',
  };

  /** Run a pattern once; when the handler accepts the match, cut it out of the line and leave a gap mark. */
  const take = (re: RegExp, handler: (m: RegExpExecArray) => boolean, gap = GAP): boolean => {
    const m = re.exec(rest);
    if (!m || !handler(m)) return false;
    rest = `${rest.slice(0, m.index)}${gap}${rest.slice(m.index + m[0].length)}`;
    return true;
  };
  const report = (text: string, reason: QuickUnrecognised['reason'], field: QuickUnrecognised['field']) => {
    // As typed, so it can be found in the line: "3 p.m." again, not "3 pm".
    const plain = tidy(text);
    const dotted = typed.includes(plain) ? null : new RegExp(plain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ ?([ap])m\b/gi, ' ?$1[. ]*m\\.?'), 'i').exec(typed);
    const clean = dotted ? tidy(dotted[0]) : plain;
    if (clean && !unrecognised.some((u) => u.text === clean)) unrecognised.push({ text: clean, reason, field });
    return true;
  };

  /** "Tuesday next week": that day in the week after this one. */
  const inNextWeek = (target: number) => {
    const start = addDays(startOfWeek(today, { weekStartsOn }), 7);
    return addDays(start, (target - start.getDay() + 7) % 7);
  };
  const NEXT_WEEK = "next\\s+week\\b(?!['’])";
  const takeNextWeek = () => take(new RegExp(`\\b(?:in\\s+)?${NEXT_WEEK}`, 'i'), () => true, DATE_GAP);

  /* Who. Read first, so "for May" is a person before May is a month. */
  const who = findPeople(rest, context.people ?? [], context.me);
  for (const [from, to] of [...who.cuts].sort((a, b) => b[0] - a[0])) rest = rest.slice(0, from) + GAP + rest.slice(to);
  who.unclear.forEach((text) => report(text, 'name', 'people'));
  who.joined.forEach((text) => notes.push({ kind: 'with', text }));
  if (!who.everyone) who.mentioned.forEach((text) => notes.push({ kind: 'mentioned', text }));

  take(/\ball[- ]day\b/i, () => (found.allDay = true));

  // The end of a series: "until 12 February", "till 3/2", "ending 12th Feb 2027". It is read before the first date so it cannot become one.
  let untilText = '';
  let untilRef: DateRef | null = null;
  take(new RegExp(`\\b(?:until|till|til|through|ending(?:\\s+on)?|finishing(?:\\s+on)?|up\\s+to|last\\s+one\\s+(?:on|is))\\s+(?:on\\s+)?(?:the\\s+)?${DATE_TEXT}`, 'i'), (m) => {
    untilText = tidy(m[0]);
    untilRef = readDate(m);
    return true;
  });

  // What quick add cannot hold. "except school holidays" has no field to go in, so it is taken out of the title and reported.
  const saysRepeat = new RegExp(`\\b(?:every|each|alternate|daily|weekly|fortnightly|monthly|yearly|annually|week-?days|weekends|(?:${FULL_DAYS})s)\\b`, 'i').test(rest);
  if (saysRepeat) {
    take(/\b(?:except(?:\s+for)?|excluding|apart\s+from|other\s+than|but\s+not|unless|skipping|not\s+(?:in|during|on))\b(?:(?!\s+(?:(?:at|@)\s*\d|\d{1,2}(?::\d{2}|\s*[ap]m)|every\b|each\b))[^,;.\f])*/i, (m) => report(m[0], 'exclusion', 'notes'));
    take(/\b(?:in\s+|during\s+)?term[- ]time(?:\s+only)?\b/i, (m) => report(m[0], 'exclusion', 'notes'));
  }

  /* Several days: "15 Feb to 19 Feb", "Friday to Sunday". */
  const span = findSpan(rest);
  let spanText = '';
  if (span) {
    spanText = tidy(rest.slice(span.start, span.end));
    const cut = () => {
      rest = `${rest.slice(0, span.start)}${DATE_GAP}${span.leave}${rest.slice(span.end)}`;
    };
    if (span.repeating) {
      if (!untilRef && span.last.kind === 'date') {
        untilText = spanText;
        untilRef = span.last;
        cut();
      }
    } else {
      const ends = resolveSpan(span.first, span.last);
      if (ends) {
        cut();
        // "Monday to Friday next week"
        if (span.first.kind === 'weekday' && !span.first.which && takeNextWeek()) {
          const shift = differenceInCalendarDays(inNextWeek(span.first.weekday), ends[0]);
          ends[0] = addDays(ends[0], shift);
          ends[1] = addDays(ends[1], shift);
        }
        [found.date, found.endDate] = ends;
        if (span.times) [found.time, found.endTime] = span.times;
        for (const [ref, date] of [[span.first, ends[0]], [span.last, ends[1]]] as const) checkDay(ref, date, spanText);
      }
    }
  }

  // "until the end of term", "until Easter": an end was asked for but is not one we can read. A time ("until 4pm", "until noon") is left for the time rules.
  if (!untilRef) {
    take(
      new RegExp(`\\b(?:until|till|til|ending(?:\\s+on)?|finishing(?:\\s+on)?|up\\s+to|last\\s+one\\s+(?:on|is))\\s+(?!\\d|noon\\b|midday\\b|midnight\\b|@|${SPOKEN}|(?:${HOUR_RE})\\s+o['’]?clock)(?:(?!\\s+(?:(?:at|@)\\s*\\d|\\d{1,2}(?::\\d{2}|\\s*[ap]m)|every\\b|each\\b|(?:on\\s+)?(?:${DAY_RE})\\b))[^,;.${GAPS}])+`, 'i'),
      (m) => report(m[0], 'end', 'end'),
    );
  }

  /* Repeats. The ones the form has no setting for are reported first, so that no part of them is taken for something else. */
  const NTH = '(?:first|second|third|fourth|fifth|last|1st|2nd|3rd|4th|5th)';
  take(new RegExp(`\\b(?:(?:on|every)\\s+)*(?:the\\s+)?${NTH}(?:\\s+(?:and|&)\\s+${NTH})?\\s+(?:${DAY_RE}|day|weekday)\\s+(?:(?:of|in)\\s+)?(?:the|each|every|a)\\s+month\\b`, 'i'), (m) => report(m[0], 'repeat', 'repeat')) ||
    take(new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?${NTH}\\s+(?:${DAY_RE})\\s+(?:monthly\\b|(?:of|in)\\s+(?:${MONTH_RE})\\b(?:\\s+\\d{4}\\b)?)`, 'i'), (m) => (/monthly$/i.test(m[0]) ? report(m[0], 'repeat', 'repeat') : report(m[0], 'date', 'start'))) ||
    take(new RegExp(`\\bevery\\s+(?:the\\s+)?(?:first|third|fourth|fifth|last|1st|3rd|4th|5th)\\s+(?:${DAY_RE}|day|weekday)\\b`, 'i'), (m) => report(m[0], 'repeat', 'repeat')) ||
    take(new RegExp(`\\b(?:every|each)\\s+(?:(?:${NUMBER_RE})\\s+(?:days|weeks|months|years)|other\\s+(?:day|month|year|weekend)|(?:third|fourth|fifth|sixth|\\d{1,2}${ORD})\\s+(?:day|week|month|year))\\b`, 'i'), (m) =>
      /\s(?:2|two)\s+weeks$/i.test(m[0]) ? false : report(m[0], 'repeat', 'repeat'),
    ) ||
    take(new RegExp(`\\b(?:twice|thrice|(?:${NUMBER_RE})\\s+times)\\s+(?:a|per|each|every)\\s+(?:day|week|fortnight|month|year)\\b|\\b(?:quarterly|bi-?weekly|bi-?monthly|bi-?annually|every\\s+(?:quarter|term|half[- ]term|school\\s+day|bank\\s+holiday|hour))\\b`, 'i'), (m) => report(m[0], 'repeat', 'repeat'));

  // "the 1st of every month": every month, starting on the next 1st.
  take(new RegExp(`\\b(?:(?:on|every|each)\\s+)?(?:the\\s+)?(\\d{1,2}${ORD})\\s+(?:day\\s+)?of\\s+(?:the|each|every)\\s+month\\b`, 'i'), (m) => {
    rest += ` every month on the ${m[1]} `;
    return true;
  });

  let repeat: QuickRepeat | null = null;
  /** The days a repeat names, with 0 = Sunday. */
  let repeatDays: number[] = [];
  const daysIn = (text: string) => [...text.matchAll(new RegExp(`\\b(${DAY_RE})s?\\b`, 'gi'))].map((m) => dayOf(m[1]));
  const onDays = (days: number[], freq: QuickRepeat['freq']) => {
    repeatDays = [...new Set(days)];
    repeat = { freq };
    return true;
  };
  const andDays = (day: string) => `(?:${day})\\b\\.?(?:(?:\\s*,\\s*(?:and\\s+)?|\\s*[&/+]\\s*|\\s+and\\s+)(?:every\\s+|on\\s+)?(?:${day})\\b\\.?)*`;
  const every = (what: string) => new RegExp(`\\b(?:on\\s+)?(?:every|each)\\s+${what}\\b`, 'i');
  const PART_WORD: Record<string, PartOfDay> = { morning: 'morning', afternoon: 'afternoon', evening: 'evening', night: 'night', tonight: 'night', nightly: 'night' };
  const setPart = (word: string) => {
    found.part = PART_WORD[word.toLowerCase()];
    found.partText = word;
    return true;
  };
  const set = (freq: QuickRepeat['freq']) => () => Boolean((repeat = { freq }));

  take(new RegExp(`\\b(?:(?:on\\s+)?(?:every|each)\\s+)(?:mon|monday)s?\\s*(?:-|–|—|to|through)\\s*(?:fri|friday)s?\\b`, 'i'), set('weekdays'), DATE_GAP) ||
    take(every('(?:sat|saturday)s?\\s*(?:-|–|—|to|through|and|&)\\s*(?:sun|sunday)s?'), () => onDays([6, 0], 'weekly'), DATE_GAP) ||
    take(new RegExp(`\\b(?:on\\s+)?(?:every|each)\\s+(other\\s+|second\\s+|2nd\\s+|alternate\\s+)?(${andDays(`(?:${DAY_RE})s?`)})`, 'i'), (m) => onDays(daysIn(m[2]), m[1] ? 'fortnightly' : 'weekly'), DATE_GAP) ||
    take(new RegExp(`\\b(?:on\\s+)?(alternate\\s+)?(${andDays(`(?:${FULL_DAYS})s`)})`, 'i'), (m) => onDays(daysIn(m[2]), m[1] ? 'fortnightly' : 'weekly'), DATE_GAP) ||
    take(/\b(?:(?:every|each)\s+weekend|(?:on\s+|at\s+)?weekends)\b/i, () => onDays([6, 0], 'weekly'), DATE_GAP) ||
    take(/\b(?:(?:every|each)\s+week[- ]?day|(?:on\s+)?weekdays)\b/i, set('weekdays'), DATE_GAP) ||
    take(/\b(?:(?:every|each)\s+(morning|afternoon|evening|night)|nightly)\b/i, (m) => setPart(m[1] ?? 'nightly') && set('daily')(), DATE_GAP) ||
    take(/\b(?:(?:every|each|once\s+a)\s+day|daily)\b/i, set('daily'), DATE_GAP) ||
    take(/\b(?:every\s+(?:other|second|2|two)\s+weeks?|(?:every|each|once\s+a)\s+fortnight|alternate\s+weeks|fortnightly)\b/i, set('fortnightly'), DATE_GAP) ||
    take(/\b(?:(?:every|each|once\s+a)\s+week|weekly)\b/i, set('weekly'), DATE_GAP) ||
    take(/\b(?:(?:every|each|once\s+a)\s+month|monthly)\b/i, set('monthly'), DATE_GAP) ||
    take(/\b(?:(?:every|each|once\s+a)\s+year|yearly|annually)\b/i, set('yearly'), DATE_GAP);
  const freq = () => (repeat as QuickRepeat | null)?.freq ?? null;
  // "fortnightly on Mondays", "every week on Tuesday and Thursday": how often and which day can come in either order.
  if (freq() === 'weekly' && repeatDays.length) take(/\b(?:fortnightly|every\s+(?:other|second|2|two)\s+weeks?|every\s+fortnight|alternate\s+weeks)\b/i, () => onDays(repeatDays, 'fortnightly')) || take(/\b(?:every|each)\s+week\b/i, () => true);
  else if (freq() === 'weekly' || freq() === 'fortnightly') take(new RegExp(`\\b(?:on\\s+)?(${andDays(DAY_RE)})`, 'i'), (m) => daysIn(m[1]).length > 1 && onDays(daysIn(m[1]), freq()!), DATE_GAP);

  /* One day. Explicit dates first: "12 Jan", "12th of January 2027", "Jan 12", "12/1", "12/01/2027", "2027-01-12". */
  function checkDay(ref: DayRef, date: Date, text: string): void {
    if (ref.kind !== 'date') return;
    if (ref.weekday !== undefined && ref.weekday !== date.getDay()) report(text, 'weekday', 'start');
    if (ref.slash && !ref.year && ref.day <= 12 && ref.day !== ref.month! + 1) notes.push({ kind: 'day-first', text: tidy(text), date: dayKey(date) });
    if (!ref.year && date.getFullYear() > today.getFullYear()) {
      const last = realDate(date.getFullYear() - 1, date.getMonth(), date.getDate());
      if (last && last < today && differenceInCalendarDays(today, last) <= JUST_GONE) notes.push({ kind: 'next-year', text: tidy(text), date: dayKey(date) });
    }
  }
  if (!found.date) {
    take(new RegExp(`\\b(?:(?:on|from|starting(?:\\s+(?:on|from))?|beginning(?:\\s+on)?)\\s+)?(?:the\\s+)?${DATE_TEXT}`, 'i'), (m) => {
      const ref = readDate(m);
      const date = onOrAfter(ref, today);
      if (!date) return false; // 31 Feb and friends
      found.date = date;
      checkDay(ref, date, m[0]);
      return true;
    }, DATE_GAP) ||
      // "the 5th", "Tuesday 22nd": the next month that has one.
      take(new RegExp(`\\b(?:(?:(?:on|from|starting)\\s+)?(${DAY_RE})\\.?\\s+(?:the\\s+)?|(?:on|from|starting)\\s+(?:the\\s+)?|the\\s+)(\\d{1,2})${ORD}\\b(?!\\s+(?:of|birthday|anniversary|floor|hole|grade|form|time|year|team|group|class|round|night|xi)\\b)`, 'i'), (m) => {
        const day = Number(m[2]);
        for (let i = 0; i < 12 && day >= 1 && !found.date; i += 1) {
          const month = new Date(today.getFullYear(), today.getMonth() + i, 1);
          const d = realDate(month.getFullYear(), month.getMonth(), day);
          if (d && d >= today) found.date = d;
        }
        if (found.date) checkDay({ kind: 'date', day, month: found.date.getMonth(), weekday: m[1] ? dayOf(m[1]) : undefined, year: String(found.date.getFullYear()) }, found.date, m[0]);
        return found.date !== null;
      }, DATE_GAP);
  }

  /** Weekday names: "Tue", "next Thursday". */
  function weekdayDate(target: number, which: string | undefined, text: string): Date {
    const nearest = addDays(today, (target - today.getDay() + 7) % 7);
    if (which !== 'next') return nearest;
    // "Next Friday" = the Friday of the week after this one.
    const nextWeek = addDays(startOfWeek(today, { weekStartsOn }), 7);
    const date = addDays(nextWeek, (target - nextWeek.getDay() + 7) % 7);
    if (date > nearest) notes.push({ kind: 'next', text: tidy(text), date: dayKey(date) });
    return date;
  }
  function resolveSpan(a: DayRef, b: DayRef): [Date, Date] | null {
    const place = (ref: DayRef, from: Date): Date | null =>
      ref.kind === 'date' ? onOrAfter(ref, from) : ref.kind === 'weekday' ? addDays(from, (ref.weekday - from.getDay() + 7) % 7 || 7) : addDays(today, ref.days);
    let first: Date | null;
    let last: Date | null;
    if (a.kind === 'date' && b.kind === 'date') {
      if (a.month === b.month && a.day > b.day && !a.year && !b.year) return null; // "19 Feb to 15 Feb"
      // The end settles the year: "15 Feb to 19 Feb", typed on the 17th, is this week.
      const year = a.year ? yearOf(a.year) : b.year ? yearOf(b.year) : today.getFullYear();
      first = realDate(year, a.month!, a.day);
      if (first && !a.year && b.year) {
        const end = onOrAfter(b, first);
        if (end && end < first) first = realDate(year - 1, a.month!, a.day);
      }
      last = first && onOrAfter(b, first);
      if (last && last < today && !a.year && !b.year) {
        first = realDate(year + 1, a.month!, a.day);
        last = first && onOrAfter(b, first);
      }
    } else {
      first = a.kind === 'date' ? onOrAfter(a, today) : a.kind === 'weekday' ? weekdayDate(a.weekday, a.which, spanText) : addDays(today, a.days);
      last = first && place(b, first);
    }
    if (!first || !last) return null;
    if (last <= first || differenceInCalendarDays(last, first) > LONGEST_SPAN) return null;
    return [first, last];
  }

  // Relative days.
  if (!found.date) {
    const offset = (days: number) => Boolean((found.date = addDays(today, days)));
    const inWeeks = (weeks: number, day: string) => {
      const word = day.toLowerCase();
      return offset(7 * weeks + (word === 'today' ? 0 : word === 'tomorrow' ? 1 : (dayOf(word) - today.getDay() + 7) % 7 || 7));
    };
    // "Tuesday next week", "next week on Tuesday"
    take(new RegExp(`\\b(?:(?:on\\s+)?(?:next\\s+)?(${DAY_RE})\\b\\.?,?\\s+${NEXT_WEEK}|(?:in\\s+)?${NEXT_WEEK},?\\s+(?:on\\s+)?(${DAY_RE})\\b\\.?)`, 'i'), (m) => Boolean((found.date = inNextWeek(dayOf(m[1] ?? m[2])))), DATE_GAP) ||
      take(/\b(?:on\s+)?(?:the\s+)?day\s+after\s+tomorrow\b/i, () => offset(2), DATE_GAP) ||
      take(new RegExp(`\\b(?:on\\s+)?(today|tomorrow|${DAY_RE})\\s+week\\b(?!\\s*(?:end|day))`, 'i'), (m) => inWeeks(1, m[1]), DATE_GAP) ||
      // "a week on Tuesday", "2 weeks today", "a fortnight from Friday". "For 2 weeks from Friday" is how long instead.
      take(new RegExp(`\\b(for\\s+(?:about\\s+)?)?(?:(a|${NUMBER_RE})\\s+weeks?|(?:a\\s+)?(fortnight))\\s+(?:(on\\s+|from\\s+)?(today|tomorrow|${DAY_RE}))\\b(?!\\s*(?:end|day))`, 'i'), (m) => {
        const weeks = m[3] ? 2 : m[2].toLowerCase() === 'a' ? 1 : numberOf(m[2]);
        // "2 weeks Saturday" could be how long.
        if (m[1] || weeks < 1 || (weeks > 1 && !m[4] && !/^to/i.test(m[5])) || !inWeeks(weeks, m[5])) return false;
        if (/^from/i.test(m[4] ?? '')) notes.push({ kind: 'weeks-from', text: tidy(m[0]), date: dayKey(found.date!) });
        return true;
      }, DATE_GAP) ||
      take(new RegExp(`\\bin\\s+(a|${NUMBER_RE})\\s+(days?|weeks?|fortnight)(?:['’]?\\s+time)?\\b`, 'i'), (m) => {
        const n = m[1].toLowerCase() === 'a' ? 1 : numberOf(m[1]);
        return offset(n * (/^day/i.test(m[2]) ? 1 : /^week/i.test(m[2]) ? 7 : 14));
      }, DATE_GAP) ||
      take(/\b(?:(today|tomorrow|tmrw|tmw)|(tonight)|this\s+(morning|afternoon|evening))\b/i, (m) => {
        if (m[2] ?? m[3]) setPart(m[2] ?? m[3]);
        return offset(m[1] && m[1].toLowerCase() !== 'today' ? 1 : 0);
      }, DATE_GAP);
  }

  // "every Monday" with no other date starts on the next Monday (today if it is Monday).
  const startsOnRepeatDay = !found.date && repeatDays.length > 0;
  const nextOf = (from: Date) => addDays(from, Math.min(...repeatDays.map((d) => (d - from.getDay() + 7) % 7)));
  if (startsOnRepeatDay) {
    // "every Saturday starting next week"
    const later = take(new RegExp(`\\b(?:starting|beginning|from)\\s+(?:from\\s+)?${NEXT_WEEK}`, 'i'), () => true, DATE_GAP);
    found.date = nextOf(later ? inNextWeek(weekStartsOn) : today);
  }

  let bareWeekday: string | null = null;
  if (!found.date) {
    // "last Tuesday" has gone, so it is not the Tuesday to come.
    take(new RegExp(`\\b(?:on\\s+)?last\\s+(?:${DAY_RE})\\b\\.?`, 'i'), (m) => report(m[0], 'date', 'start'));
    const onDay = (m: RegExpExecArray) => {
      found.date = weekdayDate(dayOf(m[2]), m[1]?.toLowerCase(), m[0]);
      if (!m[1]) bareWeekday = tidy(m[0]).replace(/^on\s+/i, '');
      return true;
    };
    // "Sunday lunch next Tuesday": a day with "on", "next" or "this" before it is the one meant.
    take(new RegExp(`\\b(?:on\\s+)?(next|this)\\s+(${DAY_RE})\\b\\.?`, 'i'), onDay, DATE_GAP) ||
      take(new RegExp(`\\bon\\s+()(${DAY_RE})\\b\\.?`, 'i'), onDay, DATE_GAP) ||
      take(new RegExp(`\\b()(${DAY_RE})\\b\\.?`, 'i'), onDay, DATE_GAP);
    const day = found.date as Date | null;
    // "Tuesday 3pm next week", with something in between.
    if (bareWeekday && day && takeNextWeek()) {
      found.date = inNextWeek(day.getDay());
      bareWeekday = null;
    } else if (day && day < inNextWeek(weekStartsOn)) take(/\bthis\s+week(?:end)?\b(?!['’])/i, () => true, DATE_GAP);
  }
  if (!found.date) {
    take(/\b(?:(?:starting|beginning|from|in)\s+)?next\s+week\b/i, (m) => {
      found.date = addDays(today, 7);
      notes.push({ kind: 'next', text: 'next week', date: dayKey(found.date) });
      return true;
    }, DATE_GAP);
  }

  // The part of the day, next to the day ("Tuesday morning", "tomorrow night") or in so many words. It settles a time with no am or pm.
  if (!found.part) {
    take(/\v\s*(morning|afternoon|evening|night)\b/i, (m) => setPart(m[1]), DATE_GAP) ||
      take(/\bin\s+the\s+(morning|afternoon|evening)s?\b/i, (m) => setPart(m[1])) ||
      take(/\bat\s+(night)\b/i, (m) => setPart(m[1]));
  }

  /* Times. */
  const { part } = found;
  // "Dinner at 8" is in the evening. It is still pointed out, as "at 8" alone does not say so.
  const lean = part ?? (/\b(?:dinner|supper|drinks|pub|disco)\b/i.test(rest) ? 'evening' : null);
  let midnight = '';
  const setTime = (time: string | null, text: string, either: boolean): boolean => {
    if (!time) return false;
    found.time = time;
    found.timeText = tidy(text);
    if (either && !(part && FITS[part](minutes(time)))) notes.push({ kind: 'half-day', text: found.timeText.replace(/^(?:at|from|between)\s+|^@\s*/i, ''), time });
    if (time === '00:00' && !/^(?:at\s+|@\s*)?0/.test(found.timeText)) midnight = found.timeText.replace(/^at\s+|^@\s*/i, '');
    return true;
  };
  const NOT_TIME = `(?!\\s*(?:[-–]?\\s*(?:years?|yrs?|month)\\b|people|kids|children|guests|players|km\\b|miles?\\b|kg\\b|%))`;
  // "at 10 Downing Street" is an address, and "5-a-side" a game.
  // A small word cannot be part of the name: "at 3 at Mill Lane" and "at 10 in the park" are a time and then a place.
  const SMALL = 'at|in|on|by|near|the|up|to|for|with|from|and|then|over|down|until|till|til|before|after|opposite|behind|outside|inside|via|past|next';
  const NOT_ADDRESS = `(?!-[a-z])(?! +(?:(?!(?:${SMALL})\\b)[\\p{L}'’]+ +){1,3}(?:street|st|road|rd|avenue|ave|lane|ln|close|drive|way|court|gardens|place|crescent|terrace|square|hill|park|row|grove)\\b)`;
  const CLOCK4 = '([01]\\d|2[0-3])([0-5]\\d)';
  const SPOKEN_START = new RegExp(`\\b(?:(?:at|from)\\s+)?${SPOKEN}`, 'i');

  if (!found.time) {
    // Spoken times: "half past two", "quarter to 3", "ten past four", "5 o'clock".
    take(SPOKEN_START, (m) => setTime(spokenTime(m.slice(1), lean), m[0], !m[4]), TIME_GAP) ||
      take(new RegExp(`\\b(?:(?:at|from)\\s+)?(${HOUR_RE})\\s+o['’]?clock(?:\\s*(am|pm))?\\b`, 'i'), (m) => numberOf(m[1]) >= 1 && numberOf(m[1]) <= 12 && setTime(toTime(m[1], undefined, m[2], true, lean), m[0], !m[2]), TIME_GAP) ||
      // Numeric times. Ranges first: "3-4pm", "3pm to 4:30pm", "15:00-16:15", "from 9 to 11am", "between 2 and 4".
      take(new RegExp(`\\b(?:(from|between|at)\\s+)?(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)?\\s*(-|–|—|to|until|till|til|and)\\s*(\\d{1,2})(?:[:.](\\d{2}))?\\s*(am|pm)?\\b${NOT_TIME}`, 'i'), (m) => {
        const [text, lead, h1, m1, mer1, join, h2, m2, mer2] = m;
        if ((join.toLowerCase() === 'and') !== (lead?.toLowerCase() === 'between')) return false;
        if (!mer1 && !mer2 && !lead && !m1 && !m2) return false; // "12-14" is more likely ages or a score
        let start = toTime(h1, m1, mer1, true, lean);
        let either = !mer1 && !mer2 && eitherHalf(h1);
        if (!mer1 && mer2) {
          // "3-4pm" → both pm; "11-1pm" → 11am.
          const end = toTime(h2, m2, mer2);
          const same = toTime(h1, m1, mer2);
          const other = toTime(h1, m1, mer2.toLowerCase() === 'pm' ? 'am' : 'pm');
          if (!end) return false;
          start = same && minutes(same) <= minutes(end) ? same : (other ?? start);
          either = false;
        }
        if (!start) return false;
        // On the 24-hour clock an end is what it says; otherwise "7pm to 9" ends at the first 9 o'clock after 7pm.
        const exact = Number(h1) > 12 && Boolean(m2);
        const end = mer2 ? toTime(h2, m2, mer2) : exact ? toTime(h2, m2, undefined) : endAfter(start, h2, m2);
        if (!end || !setTime(start, text, either)) return false;
        found.endTime = end;
        return true;
      }, TIME_GAP) ||
      // "0900-1000", "from 1530 to 1630". "2010-2015" is more likely two years, so it needs a word before it or "hrs" after it.
      take(new RegExp(`\\b(?:(from|between|at)\\s+)?${CLOCK4}\\s*(?:h(?:ou)?rs?)?\\s*(-|–|—|to|until|till|til|and)\\s*${CLOCK4}(?![\\d-])(\\s*h(?:ou)?rs?\\b)?`, 'i'), (m) => {
        const [text, lead, h1, m1, join, h2, m2, hrs] = m;
        if ((join.toLowerCase() === 'and') !== (lead?.toLowerCase() === 'between')) return false;
        if (!lead && !hrs && (!(found.date || freq()) || (/^(?:19|20)/.test(h1) && /^(?:19|20)/.test(h2)))) return false;
        found.endTime = `${h2}:${m2}`;
        return setTime(`${h1}:${m1}`, text, false);
      }, TIME_GAP) ||
      take(new RegExp(`\\b(?:(?:at|from)\\s+|@\\s*)?(${HOUR_RE})(?:[:.](\\d{2}))?\\s*(am|pm)\\b`, 'i'), (m) => setTime(toTime(m[1], m[2], m[3]), m[0], false), TIME_GAP) ||
      take(/(?:\b(?:at|from)\s+|@\s*|\b)(\d{1,2}):(\d{2})\b/i, (m) => setTime(toTime(m[1], m[2], undefined, true, lean), m[0], eitherHalf(m[1])), TIME_GAP) ||
      take(new RegExp(`(?:\\b(?:at|from)\\s+|@\\s*)([01]\\d|2[0-3])([0-5]\\d)\\b${NOT_ADDRESS}|\\b([01]\\d|2[0-3])([0-5]\\d)\\s*h(?:ou)?rs?\\b`, 'iu'), (m) => setTime(toTime(m[1] ?? m[3], m[2] ?? m[4], undefined), m[0], false), TIME_GAP) ||
      take(new RegExp(`(?:\\bat\\s+|@\\s*)(\\d{1,2})(?:\\.(\\d{2}))?\\b(?!\\s*${ORD}\\b)${NOT_ADDRESS}${NOT_TIME}`, 'iu'), (m) => setTime(toTime(m[1], m[2], undefined, true, lean), m[0], eitherHalf(m[1])), TIME_GAP) ||
      // "Dinner at seven tomorrow"
      take(new RegExp(`\\bat\\s+(${Object.keys(NUMBERS).join('|')})(?=\\s*(?:$|[,;${GAPS}])| (?:${SMALL})\\b)`, 'i'), (m) => setTime(toTime(m[1], undefined, undefined, true, lean), m[0], true), TIME_GAP) ||
      take(new RegExp(`(?:^|\\s)(\\d{1,2})\\.([0-5]\\d)(?![\\d.])(?!\\s*(?:g|m|cm|litres?)\\b)${NOT_TIME}`, 'i'), (m) => setTime(toTime(m[1], m[2], undefined, true, lean), m[0], eitherHalf(m[1])), TIME_GAP) ||
      take(/\b(?:(?:at|from)\s+)?(?:12\s+)?(noon|midday|midnight)\b/i, (m) => setTime(m[1].toLowerCase() === 'midnight' ? '00:00' : '12:00', m[0], false), TIME_GAP);
  }
  // The end after a start already read: "8pm to midnight", "noon to 3", "half past two to quarter to four".
  if (found.time && !found.endTime) {
    take(new RegExp(`${TIME_GAP}\\s*(?:-|–|—|to|until|till|til)\\s*(?:${SPOKEN}|(?:12\\s+)?(noon|midday|midnight)\\b|(\\d{1,2})(?:[:.](\\d{2}))?(?:\\s*(am|pm))?\\b${NOT_TIME})`, 'i'), (m) => {
      const start = found.time!;
      if (m[5]) found.endTime = m[5].toLowerCase() === 'midnight' ? '00:00' : '12:00';
      else if (m[6]) found.endTime = m[8] ? toTime(m[6], m[7], m[8]) : endAfter(start, m[6], m[7]);
      else {
        const end = spokenTime(m.slice(1), lean);
        found.endTime = end && !m[4] ? endAfter(start, String(Number(end.slice(0, 2)) % 12 || 12), end.slice(3)) : end;
      }
      return found.endTime !== null;
    }, TIME_GAP);
  }

  /* How long: "for 45 minutes", "for 3 days", "for 6 weeks" of a repeat, "10 times". */
  let count: number | null = null;
  /** "for 6 weeks", in days. The last day follows once the first one is settled. */
  let length: { days: number; text: string } | null = null;
  take(new RegExp(`\\bfor\\s+(?:about\\s+)?(?:(half\\s+an)|(an?)|(${NUMBER_RE})(?:\\.(\\d))?)\\s+(minutes?|mins?|hours?|hrs?|days?|nights?|weeks?)\\b(\\s+and\\s+a\\s+half\\b)?`, 'i'), (m) => {
    const n = (m[1] ? 0.5 : m[2] ? 1 : numberOf(m[3]) + (m[4] ? Number(m[4]) / 10 : 0)) + (m[6] ? 0.5 : 0);
    const unit = m[5].toLowerCase();
    if (/^[mh]/.test(unit)) {
      const long = Math.round(n * (unit.startsWith('m') ? 1 : 60));
      if (!found.time || found.endTime || found.endDate || long < 1 || long >= 1440) return report(m[0], 'duration', 'time');
      found.endTime = clock(minutes(found.time) + long);
      return true;
    }
    const days = Math.round(n * (unit.startsWith('week') ? 7 : 1)) + (unit.startsWith('night') ? 1 : 0);
    if ((!found.date && !freq()) || found.endDate || days < 1 || days > LONGEST_SPAN) return report(m[0], 'duration', freq() ? 'end' : 'last-day');
    length = { days, text: m[0] };
    return true;
  });
  if (freq()) take(new RegExp(`\\b(?:for\\s+)?(${NUMBER_RE})\\s+(?:times|sessions|lessons|classes)\\b`, 'i'), (m) => Boolean((count = numberOf(m[1]) || null)));

  /* Settle the day. */
  const reads = repeat as QuickRepeat | null;
  const timeGiven = found.time !== null;
  if (!found.time && !found.allDay && found.part && !found.endDate) {
    if (found.part === 'evening' || found.part === 'night') {
      found.time = '19:00';
      notes.push({ kind: 'evening', text: found.partText, time: '19:00' });
    } else notes.push({ kind: 'no-time', text: found.partText });
  }
  // "Football at 10 on Saturday" typed on Saturday afternoon means next Saturday, not this morning.
  // The early hours of "Friday night" are on Saturday. (A repeat with no day named, "every night at 2", needs no moving.)
  const nextMorning = (found.part === 'night' ? found.time !== null && minutes(found.time) < NIGHT_ENDS : found.part === 'evening' && midnight !== '') && !found.endDate && !(length && !reads) && (repeatDays.length > 0 || (!reads && found.date !== null));
  const gone = (d: Date) => !nextMorning && d.getTime() === today.getTime() && found.time !== null && minutes(found.time) <= now.getHours() * 60 + now.getMinutes();
  if (bareWeekday && found.date && gone(found.date)) found.date = addDays(found.date, 7);
  else if (bareWeekday && found.date?.getTime() === today.getTime()) notes.push({ kind: 'today', text: bareWeekday, date: dayKey(today) });
  if (startsOnRepeatDay && gone(found.date!)) found.date = nextOf(addDays(today, 1));
  // "every weekday 7am" typed on a Saturday, or after 7 today, starts on the next day it can.
  let impliedStart = false;
  if (!found.date && (reads?.freq === 'weekdays' || reads?.freq === 'daily')) {
    let d = today;
    while ((reads.freq === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6)) || gone(d)) d = addDays(d, 1);
    if (d.getTime() !== today.getTime()) {
      found.date = d;
      impliedStart = true;
    }
  }
  // "every Monday from 5 January": the first one is the Monday after, when the 5th is another day.
  if (found.date && (repeatDays.length || reads?.freq === 'weekdays')) {
    const typed = found.date;
    if (repeatDays.length) found.date = nextOf(typed);
    else while (found.date.getDay() === 0 || found.date.getDay() === 6) found.date = addDays(found.date, 1);
    if (found.date > typed) notes.push({ kind: 'moved', text: dayKey(typed), date: dayKey(found.date) });
  }
  if (nextMorning) {
    found.date = addDays(found.date!, 1);
    repeatDays = repeatDays.map((d) => (d + 1) % 7);
    if (!midnight) notes.push({ kind: 'early', text: found.timeText.replace(/^at\s+|^@\s*/i, ''), date: dayKey(found.date), time: found.time! });
  }
  // Midnight tonight is the start of tomorrow.
  if (midnight) {
    if (!nextMorning && !reads && !found.endDate && (!found.date || found.date.getTime() === today.getTime())) found.date = addDays(today, 1);
    if (found.date) notes.push({ kind: 'midnight', text: midnight, date: dayKey(found.date) });
  }
  // A day with no time is an all-day event, as the form shows.
  if (found.date && !found.time && !impliedStart) found.allDay = true;

  // "every Monday" repeats on that day; "every week" on whichever day it starts.
  let finalRepeat = reads;
  if (reads && (reads.freq === 'weekly' || reads.freq === 'fortnightly') && (repeatDays.length || found.date)) {
    const weekdays = (repeatDays.length ? repeatDays : [found.date!.getDay()]).map((d) => (d + 6) % 7).sort((a, b) => a - b);
    finalRepeat = { ...reads, weekday: weekdays[0], ...(weekdays.length > 1 ? { weekdays } : {}) };
  }
  // With "every week", "every day" or the like, the second of two dates is the end of the series. "Every year" can still last several days.
  const oftenRepeats = Boolean(finalRepeat && finalRepeat.freq !== 'monthly' && finalRepeat.freq !== 'yearly');

  // The series end: a date with no year is the first one on or after the start.
  let until: string | null = null;
  const from = found.date ?? today;
  if (untilRef) {
    const ref = untilRef as DateRef;
    const end = onOrAfter(ref, from);
    if (!end) report(untilText, 'end', 'end');
    else if (!finalRepeat && found.date && !found.time && !found.endDate && end > from && differenceInCalendarDays(end, from) <= LONGEST_SPAN) found.endDate = end; // "Half term 15 Feb until 19 Feb"
    else if (!finalRepeat) report(untilText, 'end-without-repeat', 'end');
    else if (end < from) report(untilText, 'end-before-start', 'end');
    else {
      until = dayKey(nextMorning ? addDays(end, 1) : end);
      checkDay({ ...ref, slash: false, year: String(end.getFullYear()) }, end, untilText);
    }
  }
  const long = length as { days: number; text: string } | null;
  if (long && !found.date) {
    // "every day for 2 weeks" starts on the day the form has, so it is counted instead: 14 times.
    const times = reads?.freq === 'daily' ? long.days : reads?.freq === 'weekdays' && long.days % 7 === 0 ? (long.days / 7) * 5 : 0;
    if (times) count ??= times;
    else report(long.text, 'duration', 'end');
  }
  const second = found.endDate ?? (long && found.date ? addDays(found.date, long.days - 1) : null);
  if (oftenRepeats && second) {
    found.endDate = null;
    if (!until && second >= from) until = dayKey(second);
  } else if (second && second > from) found.endDate = second;
  // One time cannot be the start and the end of several days.
  if (found.endDate && found.time && !span?.times) {
    report(found.timeText, 'span-time', 'time');
    found.time = found.endTime = null;
    found.allDay = true;
  }
  if (found.allDay && found.time) {
    report(found.timeText, 'all-day', 'time');
    found.time = found.endTime = null;
  }
  if (!found.endDate && found.time && found.endTime && minutes(found.endTime) <= minutes(found.time) && found.endTime !== '00:00') notes.push({ kind: 'overnight', text: found.endTime, time: found.endTime });

  /* Where, then anything left that looks like a day, a time or a repeat. */
  // "Party Saturday 3 to 5": probably a time, but it could be ages. It stays in the title.
  if (!timeGiven) {
    const maybe = new RegExp(`${DATE_GAP}\\s*((?:[01]\\d|2[0-3])[0-5]\\d|\\d{1,2}(?:\\s*(?:-|–|—|to)\\s*\\d{1,2})?)(?=\\s*(?:$|[,;${GAPS}]|(?:at|with|for)\\s))`, 'i').exec(rest);
    // "ages 5-7" and "Year 3-4" are not times.
    const range = new RegExp(`(\\b(?:ages?|aged|years?|class|classes|pages?|chapters?|under|over|score|weeks?|rooms?)\\s+)?\\b(?:(?:from|between|at)\\s+(?:1?\\d|2[0-4])(?:\\s*(?:-|–|—|to|until|till|til|and)\\s*\\d{1,4}(?:[:.]\\d{2})?)?|(?:\\d{1,2}(?:[:.]\\d{2})?\\s*(?:-|–|—|to|until|till|til)\\s*\\d{1,2}(?:[:.]\\d{2})?|${CLOCK4}\\s*(?:-|–|—|to|until|till|til)\\s*${CLOCK4}))\\b(?![-:.]?\\d)${NOT_ADDRESS}${NOT_TIME}(?!${ORD})`, 'iu').exec(rest);
    if (maybe) report(maybe[1], 'maybe-time', 'time');
    else if (range && !range[1] && (found.date || freq())) report(range[0], 'maybe-time', 'time');
  }
  const { location, rest: afterPlace, when } = takePlace(rest, GAPS);
  if (when) report(when, 'time', 'time');
  const left = (re: RegExp, reason: QuickUnrecognised['reason'], field: QuickUnrecognised['field']) => {
    const m = re.exec(afterPlace);
    return m ? report(m[0], reason, field) : false;
  };
  left(new RegExp(`\\b\\d{1,2}${ORD}?\\s+(?:of\\s+)?(?:${MONTH_RE})\\b|\\b(?:${MONTH_RE})\\s+\\d{1,2}${ORD}?\\b(?!:)|\\b\\d{1,2}\\/\\d{1,2}\\/\\d{2,4}\\b`, 'i'), 'date', 'start');
  left(/\b(?:every|each|quarterly|fortnightly|monthly|yearly|annually)\b(?: +[\p{L}\p{N}'’]+){0,2}/iu, 'repeat', 'repeat');
  left(/\b\d{1,2}(?::\d{2}(?:\s*[ap]m)?|(?:\.\d{2})?\s*(?:[ap]m|-?ish))\b/i, 'time', 'time');
  if (!found.date) {
    left(/\b(?:(?:this|next)\s+(?:weekend|month|year|term|summer|spring|autumn|winter)|(?:at\s+)?the\s+weekend|christmas\s+(?:eve|day)|boxing\s+day|new\s+year['’]?s?\s+(?:eve|day)|(?:good\s+friday|easter\s+(?:sunday|monday))|(?:in|over|at)\s+half[- ]term|some\s*time|soon)\b/i, 'date', 'start');
  } else {
    const start = `(?:${MONTH_RE})\\b(?!\\.?\\s+\\d)|(?:next|this)\\s+(?:week|month|year|term)`;
    left(new RegExp(`\\b(?:(?:starting|beginning|from|in)\\s+(?:in\\s+)?(?:${start})|(?:the\\s+)?(?:week\\s+)?after\\s+next|next\\s+(?:week|weekend|month|year)|this\\s+(?:week|weekend|month)|(?:(?:a|${NUMBER_RE})\\s+weeks?|(?:a\\s+)?fortnight)(?=\\s*(?:$|[,;${GAPS}]|(?:on|from|after|before)\\s)))(?!['’])`, 'i'), 'date', 'start');
    left(new RegExp(`\\b(?:or|and|to|until|till|til)\\s+(?:on\\s+)?(?:${DAY_RE}|tomorrow)\\b`, 'i'), 'date', 'start');
  }

  // "Monday club Tuesday": say which of the two was not used as the day.
  const spare = found.date && !unrecognised.length ? new RegExp(`\\b(?:${FULL_DAYS})\\b`, 'i').exec(afterPlace) : null;
  if (spare && dayOf(spare[0]) !== found.date!.getDay()) notes.push({ kind: 'other-day', text: spare[0], date: dayKey(found.date!) });

  const trimmed = (text: string) => {
    let out = tidy(text.replace(new RegExp(`\\s+(?:on|at|from|between|@)\\s*(?=[${GAPS}])`, 'gi'), ' '));
    out = out.replace(/(?:\s+(?:on|at|from|for|and|between|@))+\s*$/i, '').replace(/^(?:(?:on|at|for|and)\s+)+/i, '').replace(/\s+([,;])/g, '$1').replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '');
    return out && out.charAt(0).toUpperCase() + out.slice(1);
  };

  return {
    // "At Gran's Sunday" has no other name than the place.
    title: trimmed(afterPlace) || trimmed(location),
    date: found.date ? dayKey(found.date) : null,
    endDate: found.endDate ? dayKey(found.endDate) : null,
    time: found.time,
    endTime: found.endTime,
    allDay: found.allDay,
    repeat: finalRepeat,
    until,
    count: until ? null : count,
    memberIds: who.ids,
    everyone: who.everyone && !who.ids.length,
    location,
    unrecognised,
    notes: found.time ? notes : notes.filter((n) => n.kind !== 'half-day' && n.kind !== 'midnight'),
  };
}
