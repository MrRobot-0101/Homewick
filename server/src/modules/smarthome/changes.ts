/**
 * Whether a new state from Home Assistant changes anything somebody could be looking at, and how
 * soon they need to know. Many changes show nowhere (a phone's coordinates, a light's exact colour, a
 * temperature moving by a hundredth): browsers are not told about those.
 */
import type { SmartThingKind } from '@homewick/shared';
import { sceneContents } from './discover.js';
import { numberOf, roundTo, toKwh, toPounds, toWatts } from './energy.js';
import type { HaState } from './ha.js';
import { readHeating, readHotWater, readingText, readLight, readOpening, readPerson } from './read.js';
import type { Thing } from './store.js';

/** `now`: say so at once (a light, a door). `reading`: a number that moved, which can wait. Null: nothing to see. */
export type VisibleChange = 'now' | 'reading' | null;

export interface ChangeContext {
  unit: string;
  isStale(s: HaState | null): boolean;
  /** Whether this Home Assistant person is shown to the family at all. */
  personShown(thing: Thing): boolean;
}

/** A reading as finely as any screen shows it. */
function shownReading(kind: SmartThingKind, thing: Thing, s: HaState | null, unit: string): number | string | null {
  const rounded = (n: number | null, places: number) => (n === null ? null : roundTo(n, places));
  switch (kind) {
    case 'temperature':
      return rounded(numberOf(s), 1);
    case 'humidity':
    case 'battery':
      return rounded(numberOf(s), 0);
    case 'power':
      return rounded(toWatts(s), 0);
    // Today's share of a running total is worked out from these, so they are compared as they are.
    case 'energy':
    case 'gas':
      return toKwh(s);
    case 'cost':
      return toPounds(s);
    default:
      return readingText(thing, s, unit);
  }
}

/** What the screens show of a state, split into what matters at once and what can wait. */
function look(thing: Thing, s: HaState | null, ctx: ChangeContext): { now: unknown; reading: unknown } {
  switch (thing.kind) {
    case 'light':
    case 'switch':
      return { now: readLight(thing, s), reading: null };
    case 'heating': {
      const { current, ...rest } = readHeating(thing, s, ctx.unit, undefined);
      return { now: rest, reading: [current, ctx.isStale(s)] };
    }
    case 'hot_water': {
      const { current, ...rest } = readHotWater(thing, s, ctx.unit);
      return { now: rest, reading: current };
    }
    case 'door':
    case 'window':
    case 'garage':
    case 'lock':
    case 'alarm':
      return { now: readOpening(thing, s), reading: null };
    case 'person':
      return { now: ctx.personShown(thing) ? readPerson(s) : null, reading: null };
    // What a scene changes decides who may use it. When it was last used is shown nowhere.
    case 'scene':
    case 'script':
      return { now: [readingText(thing, s, ctx.unit), sceneContents(s)], reading: null };
    default:
      return { now: null, reading: [shownReading(thing.kind, thing, s, ctx.unit), ctx.isStale(s)] };
  }
}

export function visibleChange(thing: Thing, prev: HaState | null, next: HaState | null, ctx: ChangeContext): VisibleChange {
  const before = look(thing, prev, ctx);
  const after = look(thing, next, ctx);
  if (JSON.stringify(before.now) !== JSON.stringify(after.now)) return 'now';
  return JSON.stringify(before.reading) !== JSON.stringify(after.reading) ? 'reading' : null;
}
