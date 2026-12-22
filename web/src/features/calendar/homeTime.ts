/**
 * Between the household's clock and this device's. The event form works in the device's own time; a line typed into
 * quick add ("Dentist Tuesday 3:30") means the time at home. The two differ only when the device is set to another
 * time zone, for example a phone on holiday abroad.
 */
import { dayAt, minutesAt } from '../display/time';
import { atTime, dayKey, timeKey } from './dates';

export interface Wall {
  /** IsoDate */
  day: string;
  /** "HH:mm" */
  time: string;
}

const MINUTE = 60_000;
const DAY = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** The household's day and time at an instant. */
export function homeWall(ms: number, zone?: string): Wall {
  const m = minutesAt(ms, zone);
  return { day: dayAt(ms, zone), time: `${pad(Math.floor(m / 60))}:${pad(m % 60)}` };
}

/** The household's day and time now, as a plain local Date for the parser to read. */
export function homeNow(ms: number, zone?: string): Date {
  const { day, time } = homeWall(ms, zone);
  return atTime(day, time);
}

/** A wall-clock time as if it were UTC, so that two can be compared. */
const floating = ({ day, time }: Wall) => Date.parse(`${day}T${time}:00Z`);

export interface HomeInstant {
  ms: number;
  /** "skipped": the clocks go forward past this time. "twice": they go back, so it comes round again; the first one is meant. */
  change: 'skipped' | 'twice' | null;
}

/** The instant of a time on the household's clock. A skipped time moves on by the hour that is missing. */
export function homeInstant(wall: Wall, zone?: string): HomeInstant {
  const want = floating(wall);
  const offset = (ms: number) => floating(homeWall(ms, zone)) - Math.floor(ms / MINUTE) * MINUTE;
  const before = want - offset(want - DAY);
  const after = want - offset(want + DAY);
  const real = [...new Set([before, after])].filter((ms) => floating(homeWall(ms, zone)) === want);
  if (!real.length) return { ms: before, change: 'skipped' };
  return { ms: Math.min(...real), change: real.length > 1 ? 'twice' : null };
}

/** A time at home, as this device (and so the form) shows it. */
export function homeToDevice(wall: Wall, zone?: string): Wall {
  const d = new Date(homeInstant(wall, zone).ms);
  return { day: dayKey(d), time: timeKey(d) };
}

/** A time in the form, as the clock at home shows it. */
export const deviceToHome = (wall: Wall, zone?: string): Wall => homeWall(atTime(wall.day, wall.time).getTime(), zone);
