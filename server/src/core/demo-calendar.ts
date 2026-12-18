/**
 * Term time for the fictional demo household's calendar, so regular school runs, piano lessons and
 * bake sales never land on Christmas Day or in a school holiday. Used by the seed only: it makes
 * sample events and never looks at a real household's calendar. The holidays are the usual English
 * pattern in outline (Christmas, summer), plus the break and inset day the seed also puts in Settings.
 */
import { addDays, weekday } from './util.js';

export interface TermBreak {
  start: string;
  end: string;
}

/** True on a day with no school: bank holidays, the Christmas and summer holidays, or one of the given breaks. */
export function schoolFree(date: string, breaks: readonly TermBreak[] = []): boolean {
  const md = date.slice(5);
  if (md >= '12-20' || md <= '01-02') return true; // Christmas holidays, which take in Christmas Day, Boxing Day and New Year's Day
  if (md >= '07-24' && md <= '08-31') return true; // summer holidays
  return breaks.some((b) => date >= b.start && date <= b.end);
}

/** Smallest offset from `today` that is >= `min`, on one of `weekdays` (0 = Sunday) and not a school-free day. */
export function termDay(today: string, breaks: readonly TermBreak[], min: number, weekdays: readonly number[] = [1, 2, 3, 4, 5]): number {
  let o = min;
  for (; o < min + 800; o++) {
    const d = addDays(today, o);
    if (weekdays.includes(weekday(d)) && !schoolFree(d, breaks)) return o;
  }
  return min;
}

/** One stretch of a weekly term-time routine: the offset of its first occurrence and the last day it may run (null = keeps going). */
export interface TermRun {
  first: number;
  until: string | null;
}

/**
 * A weekly routine that pauses in school holidays, as a list of runs for separate repeating events
 * (the calendar repeats until a date, so each run ends where a holiday begins and the next starts after it).
 */
export function termRuns(today: string, breaks: readonly TermBreak[], weekdays: readonly number[], fromOffset = 0, horizonDays = 400): TermRun[] {
  const runs: TermRun[] = [];
  let o = fromOffset;
  while (o <= horizonDays) {
    if (schoolFree(addDays(today, o), breaks)) {
      o++;
      continue;
    }
    const start = o;
    while (o <= horizonDays && !schoolFree(addDays(today, o), breaks)) o++;
    const first = Array.from({ length: o - start }, (_, i) => start + i).find((i) => weekdays.includes(weekday(addDays(today, i))));
    if (first !== undefined) runs.push({ first, until: o > horizonDays ? null : addDays(today, o - 1) });
  }
  return runs;
}
