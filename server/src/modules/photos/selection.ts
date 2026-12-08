import { addDays } from '../../core/util.js';

/* ───────────────────────────── Slideshow ───────────────────────────── */

export interface SlideCandidate {
  favorite: boolean;
  /** When the photo is "from": takenAt, falling back to upload time (ISO). */
  at: string;
}

const DAY_MS = 86_400_000;
/** A photo's chance of being picked halves for every year of age… */
const HALF_LIFE_DAYS = 365;
/** …but never drops below this, so old holidays still come round. */
const WEIGHT_FLOOR = 0.1;

export function recencyWeight(at: string, now: number): number {
  const t = Date.parse(at);
  const ageDays = Number.isFinite(t) ? Math.max(0, (now - t) / DAY_MS) : 10 * HALF_LIFE_DAYS;
  return WEIGHT_FLOOR + (1 - WEIGHT_FLOOR) * 0.5 ** (ageDays / HALF_LIFE_DAYS);
}

function shuffle<T>(items: T[], rng: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/**
 * Pick up to `limit` photos for the wall slideshow: favourites first (shuffled,
 * so a long list of favourites rotates), then the remaining slots filled by a
 * weighted random draw without replacement that favours recent photos.
 */
export function pickSlideshow<T extends SlideCandidate>(photos: T[], limit: number, rng: () => number = Math.random, now: number = Date.now()): T[] {
  if (limit <= 0) return [];
  const favourites = shuffle(
    photos.filter((p) => p.favorite),
    rng,
  ).slice(0, limit);
  const room = limit - favourites.length;
  if (room <= 0) return favourites;
  // Efraimidis–Spirakis: key = u^(1/w); the k largest keys are a weighted sample, already in weighted-random order.
  const rest = photos
    .filter((p) => !p.favorite)
    .map((p) => ({ p, key: Math.max(rng(), Number.MIN_VALUE) ** (1 / recencyWeight(p.at, now)) }))
    .sort((a, b) => b.key - a.key)
    .slice(0, room)
    .map((x) => x.p);
  return [...favourites, ...rest];
}

/* ───────────────────────────── Memories ───────────────────────────── */

export const MEMORY_WINDOW_DAYS = 3;
export const MEMORY_LIMIT = 12;

export interface MemoryWindow {
  year: number;
  /** Today's month/day in that year (29 Feb falls back to 28 Feb in non-leap years). */
  anniversary: string;
  /** Inclusive IsoDate bounds: anniversary ± MEMORY_WINDOW_DAYS. */
  from: string;
  to: string;
}

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** The same month/day as `today` in another year. */
export function anniversaryIn(today: string, year: number): string {
  const [, m, d] = today.split('-').map(Number);
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const day = m === 2 && d === 29 && !leap ? 28 : d;
  return `${pad(year, 4)}-${pad(m)}-${pad(day)}`;
}

/** "On this day" windows for every earlier year back to `oldestYear`, newest year first. */
export function memoryWindows(today: string, oldestYear: number): MemoryWindow[] {
  const thisYear = Number(today.slice(0, 4));
  const out: MemoryWindow[] = [];
  for (let year = thisYear - 1; year >= oldestYear && year >= 1; year--) {
    const anniversary = anniversaryIn(today, year);
    out.push({ year, anniversary, from: addDays(anniversary, -MEMORY_WINDOW_DAYS), to: addDays(anniversary, MEMORY_WINDOW_DAYS) });
  }
  return out;
}

/** Whole days between two IsoDates (absolute). */
export function dayDistance(a: string, b: string): number {
  const ms = (s: string) => {
    const [y, m, d] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d);
  };
  return Math.abs(Math.round((ms(a) - ms(b)) / DAY_MS));
}
