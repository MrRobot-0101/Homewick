/**
 * The showcase demo household's people and the preview's reset schedule, in one place: the seed
 * creates the people from this list, the sign-in page lists them (with their PINs) on a demo
 * server, and the preview supervisor and the server agree on when the next reset is.
 *
 * Nothing here is used unless HOMEWICK_DEMO=1.
 */
import type { DemoGuide, Role } from '@homewick/shared';
import { addDays, localDate, zonedToUtc } from './util.js';
import { envValue } from './env.js';

export interface DemoPerson {
  key: 'kate' | 'tom' | 'maya' | 'finn';
  name: string;
  role: Role;
  /** The PIN the seed gives them; null = signs in with a tap. */
  pin: string | null;
  /** A few words for the sign-in page. */
  about: string;
}

/** The fictional Robinsons of Larkmoor. Grown-ups need a PIN (and an easy one is refused); the children have none. */
export const DEMO_PEOPLE: readonly DemoPerson[] = [
  { key: 'kate', name: 'Kate', role: 'admin', pin: '482613', about: 'Parent. Household admin: sees and can change everything, Settings included.' },
  { key: 'tom', name: 'Tom', role: 'adult', pin: '719352', about: 'Parent. A grown-up without the admin settings.' },
  { key: 'maya', name: 'Maya', role: 'child', pin: null, about: 'Aged 11. The child’s view: no Money or Vehicles.' },
  { key: 'finn', name: 'Finn', role: 'child', pin: null, about: 'Aged 8. The child’s view, with chores and stars.' },
];

export const demoPerson = (name: string): DemoPerson | undefined => DEMO_PEOPLE.find((p) => p.name === name);

/** How often the preview empties and re-seeds itself unless told otherwise. */
export const DEFAULT_RESET_HOURS = 6;

/**
 * Hours between resets, or null for none.
 *
 *   HOMEWICK_DEMO_RESET_HOURS  unset → 6; 0 or "off" → no resets; 1 to 24 → that many hours.
 *
 * The older HEARTH_DEMO_RESET (0/1, nightly) is no longer read: a preview.env copied from the
 * earlier example (which had HEARTH_DEMO_RESET=0) still gets the six-hourly reset.
 */
export function demoResetHours(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = (envValue('HOMEWICK_DEMO_RESET_HOURS', env) ?? '').trim().toLowerCase();
  if (raw === '') return DEFAULT_RESET_HOURS;
  if (raw === '0' || raw === 'off' || raw === 'no' || raw === 'false') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 24 ? n : DEFAULT_RESET_HOURS;
}

/**
 * The next reset strictly after `now`. Resets fall on the clock, counted from local midnight:
 * every 6 hours means 00:00, 06:00, 12:00 and 18:00 in `tz`, so everyone sees the same times.
 */
export function nextDemoResetAt(tz: string, everyHours: number, now = new Date()): Date {
  const today = localDate(tz, now);
  for (const date of [today, addDays(today, 1)]) {
    for (let h = 0; h < 24; h += everyHours) {
      const at = zonedToUtc(tz, date, `${String(h).padStart(2, '0')}:00`);
      if (at.getTime() > now.getTime()) return at;
    }
  }
  // Unreachable (tomorrow's midnight is always later), but keep the type honest.
  return zonedToUtc(tz, addDays(today, 1), '00:00');
}

/** What the sign-in page shows on a demo server: the sample people still there, and the reset times. */
export function demoGuide(members: { id: string; name: string; role: Role }[], env: NodeJS.ProcessEnv = process.env, now = new Date()): DemoGuide {
  const hours = demoResetHours(env);
  const tz = env.TZ || 'Europe/London';
  return {
    people: DEMO_PEOPLE.flatMap((p) => {
      const m = members.find((x) => x.name === p.name);
      return m ? [{ memberId: m.id, name: p.name, role: m.role, pin: p.pin, about: p.about }] : [];
    }),
    resetEveryHours: hours,
    nextResetAt: hours ? nextDemoResetAt(tz, hours, now).toISOString() : null,
    timezone: tz,
  };
}
