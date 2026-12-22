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

/** How long the slideshow keeps the same photos in the same order before it draws again. */
export const SLIDESHOW_BLOCK_MS = 6 * 60 * 60_000;

/** A number from 0 up to 1 that looks random but is always the same for the same text (FNV-1a, then MurmurHash3's final mix). */
export function seededDraw(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Pick up to `limit` photos for the wall slideshow: favourites first (in a
 * drawn order, so a long list of favourites rotates), then the remaining slots
 * filled by a weighted random draw without replacement that favours recent
 * photos. `draw` gives each photo its random number: when that depends only on
 * the photo, adding or removing one leaves the order of the others alone.
 */
export function pickSlideshow<T extends SlideCandidate>(photos: T[], limit: number, draw: (photo: T) => number = Math.random, now: number = Date.now()): T[] {
  if (limit <= 0) return [];
  const best = (items: T[], n: number, key: (p: T) => number): T[] =>
    items
      .map((p) => ({ p, key: key(p) }))
      .sort((a, b) => b.key - a.key)
      .slice(0, n)
      .map((x) => x.p);
  const favourites = best(
    photos.filter((p) => p.favorite),
    limit,
    draw,
  );
  const room = limit - favourites.length;
  if (room <= 0) return favourites;
  // Efraimidis–Spirakis: key = u^(1/w); the k largest keys are a weighted sample, already in weighted-random order.
  const rest = best(
    photos.filter((p) => !p.favorite),
    room,
    (p) => Math.max(draw(p), Number.MIN_VALUE) ** (1 / recencyWeight(p.at, now)),
  );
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
