/**
 * Quick add: a small, forgiving parser for lines like "Dentist Tue 3pm",
 * "Swimming tomorrow 16:30-17:15", "Gran's birthday 12 Jan", "Parents' evening next Thursday at 6"
 * or "Football every Saturday 10am".
 * It never guesses wildly — anything it does not recognise stays in the title.
 */
import { addDays, startOfDay, startOfWeek } from 'date-fns';
import { dayKey, type WeekStart } from './dates';

export interface QuickAddResult {
  /** What is left once date and time words are removed. */
  title: string;
  /** IsoDate, or null when no day was mentioned. */
  date: string | null;
  /** "HH:mm", or null when no time was mentioned. */
  time: string | null;
  endTime: string | null;
  /** True when the text says "all day", or names a day but no time ("Nan's birthday 4 March"). */
  allDay: boolean;
  /** "every Monday", "weekly", "every weekday"… — null when it happens once. */
  repeat: QuickRepeat | null;
  /** IsoDate of the last day of a repeating series ("until 12 February"), or null when none was given. */
  until: string | null;
  /** Parts of the text that were understood as words but not as something the form can hold; they are left out of the title. */
  unrecognised: QuickUnrecognised[];
}

/** A phrase quick add could not turn into a setting, with why (shown to the person so they can fix it by hand). */
export interface QuickUnrecognised {
  text: string;
  reason: 'exclusion' | 'end' | 'end-before-start' | 'end-without-repeat';
  /** The form field to open: the repeat's end ("end") or the notes ("notes"). */
  field: 'end' | 'notes';
}

/** A repeat quick add understood. `weekday` (rrule numbering, 0 = Monday) is set for "every Monday". */
export interface QuickRepeat {
  freq: 'daily' | 'weekdays' | 'weekly' | 'fortnightly' | 'monthly' | 'yearly';
  weekday?: number;
}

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
const MONTH_RE = Object.keys(MONTHS).join('|');
const pad = (n: number) => String(n).padStart(2, '0');

/** Resolve an hour with an optional am/pm. Bare hours lean towards the daytime: "at 3" is 15:00, "at 9" is 09:00. */
function toTime(hourText: string, minuteText: string | undefined, meridiem: string | undefined, bare = false): string | null {
  let h = Number(hourText);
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
    if (bare && h >= 1 && h <= 7 && !hourText.startsWith('0')) h += 12;
  }
  return `${pad(h)}:${pad(m)}`;
}

const HOUR_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const HOUR_RE = `${Object.keys(HOUR_WORDS).join('|')}|\\d{1,2}`;
const hourOf = (word: string) => HOUR_WORDS[word.toLowerCase()] ?? Number(word);

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));

export function parseQuickAdd(input: string, now: Date = new Date(), weekStartsOn: WeekStart = 1): QuickAddResult {
  const today = startOfDay(now);
  let rest = ` ${input} `;
  const found: { date: Date | null; time: string | null; endTime: string | null; allDay: boolean; evening: boolean } = {
    date: null,
    time: null,
    endTime: null,
    allDay: false,
    evening: false,
  };

  /** Run a pattern once; when the handler accepts the match, cut it out of the title. */
  const take = (re: RegExp, handler: (m: RegExpExecArray) => boolean): boolean => {
    const m = re.exec(rest);
    if (!m || !handler(m)) return false;
    rest = `${rest.slice(0, m.index)} ${rest.slice(m.index + m[0].length)}`;
    return true;
  };

  const setDate = (day: number, month: number, yearText?: string): boolean => {
    if (day < 1 || day > 31 || month < 0 || month > 11) return false;
    let year = yearText ? Number(yearText) : today.getFullYear();
    if (yearText && yearText.length === 2) year += 2000;
    let d = new Date(year, month, day);
    if (d.getMonth() !== month) return false; // 31 Feb and friends
    if (!yearText && d < today) d = new Date(year + 1, month, day);
    found.date = d;
    return true;
  };

  take(/\ball[- ]day\b/i, () => (found.allDay = true));

  // What quick add cannot hold. "except school holidays" has no field to go in, so it is taken out of the title and reported.
  const unrecognised: QuickUnrecognised[] = [];
  // The end of a series: "until 12 February", "till 3/2", "ending 12th Feb 2027". It is read before the first date so it cannot become one.
  const untilDate = `(?:(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_RE})\\b\\.?(?:,?\\s+(\\d{4})\\b)?|(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4})\\b)?|(\\d{1,2})\\/(\\d{1,2})(?:\\/(\\d{4}|\\d{2}))?\\b)`;
  const UNTIL_WORD = '(?:until|till|through|ending(?:\\s+on)?|finishing(?:\\s+on)?|up\\s+to|last\\s+one\\s+(?:on|is))';
  let untilText = '';
  let untilParts: { day: number; month: number; year?: string } | null = null;
  take(new RegExp(`\\b${UNTIL_WORD}\\s+(?:on\\s+)?(?:the\\s+)?${untilDate}`, 'i'), (m) => {
    untilText = m[0].trim();
    untilParts = m[1] ? { day: Number(m[1]), month: MONTHS[m[2].toLowerCase()], year: m[3] } : m[4] ? { day: Number(m[5]), month: MONTHS[m[4].toLowerCase()], year: m[6] } : { day: Number(m[7]), month: Number(m[8]) - 1, year: m[9] };
    return true;
  });

  take(/\b(?:except(?:\s+for)?|excluding|apart\s+from|other\s+than|but\s+not|unless|skipping|not\s+(?:in|during|on))\b(?:(?!\s+(?:at|@)\s*\d)[^,;.])*/i, (m) => {
    unrecognised.push({ text: m[0].trim(), reason: 'exclusion', field: 'notes' });
    return true;
  });

  // "until the end of term", "until Easter": an end was asked for but is not one we can read. A time ("until 4pm", "until noon") is left for the time rules.
  if (!untilParts) {
    take(new RegExp(`\\b${UNTIL_WORD}\\s+(?!\\d|noon\\b|midday\\b|midnight\\b|@)[^,;.]+`, 'i'), (m) => {
      unrecognised.push({ text: m[0].trim(), reason: 'end', field: 'end' });
      return true;
    });
  }

  // Repeats: "every Monday", "every other Tuesday", "Mondays", "every weekday", "every week", "fortnightly", "monthly"…
  let repeat: QuickRepeat | null = null;
  let repeatDay: number | null = null;
  const FULL_DAYS = Object.keys(DAYS).filter((d) => d.endsWith('day')).join('|');
  take(new RegExp(`\\b(?:on\\s+)?every\\s+(other\\s+|second\\s+|2nd\\s+)?(${DAY_RE})s?\\b\\.?`, 'i'), (m) => {
    repeatDay = DAYS[m[2].toLowerCase()];
    repeat = { freq: m[1] ? 'fortnightly' : 'weekly' };
    return true;
  }) ||
    take(new RegExp(`\\b(?:on\\s+)?(${FULL_DAYS})s\\b`, 'i'), (m) => {
      repeatDay = DAYS[m[1].toLowerCase()];
      repeat = { freq: 'weekly' };
      return true;
    }) ||
    take(/\b(?:every\s+week[- ]?day|(?:on\s+)?weekdays)\b/i, () => Boolean((repeat = { freq: 'weekdays' }))) ||
    take(/\b(?:every\s+day|daily)\b/i, () => Boolean((repeat = { freq: 'daily' }))) ||
    take(/\b(?:every\s+(?:other|2|two)\s+weeks?|every\s+fortnight|fortnightly)\b/i, () => Boolean((repeat = { freq: 'fortnightly' }))) ||
    take(/\b(?:every\s+week|weekly)\b/i, () => Boolean((repeat = { freq: 'weekly' }))) ||
    take(/\b(?:every\s+month|monthly)\b/i, () => Boolean((repeat = { freq: 'monthly' }))) ||
    take(/\b(?:every\s+year|yearly|annually)\b/i, () => Boolean((repeat = { freq: 'yearly' })));

  // Explicit dates: "12 Jan", "12th of January 2027", "Jan 12", "12/1", "12/01/2027".
  take(new RegExp(`\\b(?:on\\s+)?(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_RE})\\b\\.?(?:,?\\s+(\\d{4})\\b)?`, 'i'), (m) => setDate(Number(m[1]), MONTHS[m[2].toLowerCase()], m[3])) ||
    take(new RegExp(`\\b(?:on\\s+)?(${MONTH_RE})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s*[:.]\\d)(?!\\s*[ap]m)(?:,?\\s+(\\d{4})\\b)?`, 'i'), (m) => setDate(Number(m[2]), MONTHS[m[1].toLowerCase()], m[3])) ||
    take(/\b(?:on\s+)?(\d{1,2})\/(\d{1,2})(?:\/(\d{4}|\d{2}))?\b/, (m) => setDate(Number(m[1]), Number(m[2]) - 1, m[3]));

  // Relative days.
  if (!found.date) {
    take(/\b(today|tonight|this evening|tomorrow|tmrw|tmw)\b(?:\s+(night|evening))?/i, (m) => {
      const word = m[1].toLowerCase();
      const tomorrow = word.startsWith('tom') || word.startsWith('tm');
      found.date = addDays(today, tomorrow ? 1 : 0);
      found.evening = word === 'tonight' || word === 'this evening' || Boolean(m[2]);
      return true;
    });
  }

  // "every Monday" with no other date starts on the next Monday (today if it is Monday).
  const startsOnRepeatDay = !found.date && repeatDay !== null;
  if (startsOnRepeatDay) found.date = addDays(today, (repeatDay! - today.getDay() + 7) % 7);

  // Weekday names: "Tue", "on Friday", "next Thursday".
  let bareWeekday = false;
  if (!found.date) {
    take(new RegExp(`\\b(?:on\\s+)?(?:(next|this)\\s+)?(${DAY_RE})\\b\\.?`, 'i'), (m) => {
      const target = DAYS[m[2].toLowerCase()];
      if (m[1]?.toLowerCase() === 'next') {
        // "Next Friday" = the Friday of the week after this one.
        const nextWeek = addDays(startOfWeek(today, { weekStartsOn }), 7);
        found.date = addDays(nextWeek, (target - nextWeek.getDay() + 7) % 7);
      } else {
        found.date = addDays(today, (target - today.getDay() + 7) % 7);
        bareWeekday = m[1]?.toLowerCase() !== 'this';
      }
      return true;
    });
  }
  if (!found.date) take(/\bnext week\b/i, () => Boolean((found.date = addDays(today, 7))));

  // Spoken times: "half past two", "quarter to 3", "ten past four", "5 o'clock". Bare hours lean to the afternoon as elsewhere.
  take(new RegExp(`\\b(?:at\\s+)?(half|quarter|five|ten|twenty|twenty[- ]five)\\s+(past|to)\\s+(${HOUR_RE})(?:\\s*(am|pm))?\\b`, 'i'), (m) => {
    const word = m[1].toLowerCase().replace('-', ' ');
    const away = word === 'half' ? 30 : word === 'quarter' ? 15 : word === 'five' ? 5 : word === 'ten' ? 10 : word === 'twenty' ? 20 : 25;
    const hour = hourOf(m[3]);
    if (!Number.isInteger(hour) || hour < 1 || hour > 12) return false;
    // Resolve the named hour first. A quarter to noon is still in the morning.
    const target = toTime(String(hour), undefined, m[4], true);
    if (!target) return false;
    const total = (minutes(target) + (m[2].toLowerCase() === 'past' ? away : -away) + 1440) % 1440;
    found.time = pad(Math.floor(total / 60)) + ':' + pad(total % 60);
    return true;
  }) ||
    take(new RegExp(`\\b(?:at\\s+)?(${HOUR_RE})\\s+o['’]?clock(?:\\s*(am|pm))?\\b`, 'i'), (m) => {
      const hour = hourOf(m[1]);
      return Number.isInteger(hour) && hour >= 1 && hour <= 12 && Boolean((found.time = toTime(String(hour), undefined, m[2], true)));
    });

  // Numeric times. Ranges first: "3-4pm", "3pm to 4:30pm", "15:00-16:15", "from 9 to 11am".
  if (!found.time) take(/\b(?:from\s+|at\s+)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\s*(?:-|–|—|to|until|till)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?\b/i, (m) => {
    const [, h1, m1, mer1, h2, m2, mer2] = m;
    if (!mer1 && !mer2 && !(m1 && m2)) return false; // "12-14" is more likely a date range or a score
    const end = toTime(h2, m2, mer2, true);
    let start = toTime(h1, m1, mer1 ?? undefined, !mer2);
    if (start && end && !mer1 && mer2) {
      // "3-4pm" → both pm; "11-1pm" → 11am.
      const same = toTime(h1, m1, mer2);
      const other = toTime(h1, m1, mer2.toLowerCase() === 'pm' ? 'am' : 'pm');
      start = same && minutes(same) <= minutes(end) ? same : other;
    }
    if (!start || !end) return false;
    found.time = start;
    found.endTime = end;
    return true;
  }) ||
    take(/\b(?:at\s+|@\s*)?(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/i, (m) => Boolean((found.time = toTime(m[1], m[2], m[3])))) ||
    take(/(?:\bat\s+|@\s*|\b)(\d{1,2}):(\d{2})\b/i, (m) => Boolean((found.time = toTime(m[1], m[2], undefined, true)))) ||
    take(/(?:\bat\s+|@\s*)(\d{1,2})(?:\.(\d{2}))?\b(?!\s*(?:st|nd|rd|th)\b)/i, (m) => Boolean((found.time = toTime(m[1], m[2], undefined, true)))) ||
    take(/\b(?:at\s+)?(noon|midday|midnight)\b/i, (m) => Boolean((found.time = m[1].toLowerCase() === 'midnight' ? '00:00' : '12:00')));

  if (!found.time && found.evening && !found.allDay) found.time = '19:00';

  // "Football at 10 on Saturday" typed on Saturday afternoon means next Saturday, not this morning.
  const gone = (d: Date) => d.getTime() === today.getTime() && found.time !== null && minutes(found.time) <= now.getHours() * 60 + now.getMinutes();
  if ((bareWeekday || startsOnRepeatDay) && found.date && gone(found.date)) found.date = addDays(found.date, 7);
  // "every weekday 7am" typed on a Saturday, or after 7 today, starts on the next day it can.
  const rep = repeat as QuickRepeat | null;
  let impliedStart = false;
  if (!found.date && (rep?.freq === 'weekdays' || rep?.freq === 'daily')) {
    let d = today;
    while ((rep.freq === 'weekdays' && (d.getDay() === 0 || d.getDay() === 6)) || gone(d)) d = addDays(d, 1);
    if (d.getTime() !== today.getTime()) {
      found.date = d;
      impliedStart = true;
    }
  }
  // A day with no time is an all-day event, as the "Got it" line shows.
  if (found.date && !found.time && !impliedStart) found.allDay = true;
  // "every Monday" repeats on that day; "every week" on whichever day it starts.
  const r = repeat as QuickRepeat | null;
  // An explicit weekday wins over the day the first event happens to fall on ("every Monday until 12 February" stays on Mondays).
  const dayOfStart = found.date ? (found.date.getDay() + 6) % 7 : null;
  const explicitDay = repeatDay === null ? null : ((repeatDay as number) + 6) % 7;
  const weekday = explicitDay ?? dayOfStart;
  const finalRepeat: QuickRepeat | null = r && (r.freq === 'weekly' || r.freq === 'fortnightly') && weekday !== null ? { ...r, weekday } : r;

  // The series end: a date with no year is the first one on or after the start.
  let until: string | null = null;
  const parts = untilParts as { day: number; month: number; year?: string } | null;
  if (parts) {
    const from = found.date ?? today;
    let year = parts.year ? Number(parts.year) : from.getFullYear();
    if (parts.year && parts.year.length === 2) year += 2000;
    let end = new Date(year, parts.month, parts.day);
    if (!parts.year && end < from) end = new Date(year + 1, parts.month, parts.day);
    if (end.getMonth() !== parts.month || parts.month < 0 || parts.month > 11) unrecognised.push({ text: untilText, reason: 'end', field: 'end' });
    else if (!finalRepeat) unrecognised.push({ text: untilText, reason: 'end-without-repeat', field: 'end' });
    else if (end < from) unrecognised.push({ text: untilText, reason: 'end-before-start', field: 'end' });
    else until = dayKey(end);
  }

  let title = rest
    .replace(/\s+/g, ' ')
    .replace(/\s+(on|at|from|@)\s*$/i, '')
    .replace(/^\s*(on|at)\s+/i, '')
    .replace(/\s+([,;])/g, '$1')
    .replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '');
  if (title) title = title.charAt(0).toUpperCase() + title.slice(1);

  return { title, date: found.date ? dayKey(found.date) : null, time: found.time, endTime: found.endTime, allDay: found.allDay, repeat: finalRepeat, until, unrecognised };
}
