/**
 * Seasonal appearance for the wall display: which artwork belongs to which dates.
 *
 * Only dates and names live here (no clock, no artwork), so the display can work it out by itself, also at midnight
 * with the server away, and the settings page can say when something starts. Dates are the household's own. This has
 * nothing to do with the layouts a display changes to (`DisplayLayoutPlan`): the panels stay exactly as they are.
 */
import type { IsoDate } from './index.js';

/** Order matters: where dates overlap, the one named first shows. */
export const SEASON_THEMES = [
  // Single days a household may add. None is on until somebody chooses it.
  'valentines', 'st-davids', 'st-patricks', 'st-georges', 'st-andrews',
  // Occasions
  'new-year', 'christmas', 'easter', 'halloween', 'bonfire',
  // Seasons
  'winter', 'spring', 'summer', 'autumn',
] as const;
export type SeasonTheme = (typeof SEASON_THEMES)[number];
export type SeasonGroup = 'season' | 'occasion' | 'day';

/** What drifts by when a household asks for gentle movement. The others stay still. */
export type SeasonDrift = 'snow' | 'petal' | 'leaf';

export const SEASON_INFO: Record<SeasonTheme, { name: string; group: SeasonGroup; drift?: SeasonDrift }> = {
  winter: { name: 'Winter', group: 'season', drift: 'snow' },
  spring: { name: 'Spring', group: 'season', drift: 'petal' },
  summer: { name: 'Summer', group: 'season' },
  autumn: { name: 'Autumn', group: 'season', drift: 'leaf' },
  christmas: { name: 'Christmas', group: 'occasion', drift: 'snow' },
  'new-year': { name: 'New Year', group: 'occasion' },
  easter: { name: 'Easter', group: 'occasion', drift: 'petal' },
  halloween: { name: 'Halloween', group: 'occasion', drift: 'leaf' },
  bonfire: { name: 'Bonfire Night', group: 'occasion' },
  valentines: { name: 'Valentine’s Day', group: 'day' },
  'st-davids': { name: 'St David’s Day', group: 'day' },
  'st-patricks': { name: 'St Patrick’s Day', group: 'day' },
  'st-georges': { name: 'St George’s Day', group: 'day' },
  'st-andrews': { name: 'St Andrew’s Day', group: 'day' },
};

export const isSeasonTheme = (v: unknown): v is SeasonTheme => (SEASON_THEMES as readonly unknown[]).includes(v);

/** "Automatic" follows the dates; a theme's name keeps that one up until it is changed. */
export type SeasonMode = 'off' | 'automatic' | SeasonTheme;
export const isSeasonMode = (v: unknown): v is SeasonMode => v === 'off' || v === 'automatic' || isSeasonTheme(v);

/** The household's choice (Settings → Wall display → Seasonal appearance). */
export interface SeasonalAppearance {
  mode: SeasonMode;
  /** What "automatic" may show. */
  themes: SeasonTheme[];
  /** Snow, petals or leaves drift by now and then. */
  movement: boolean;
}

/** One display's own choice in place of the household's. Which themes "automatic" may show is always the household's. */
export interface DisplaySeasonal {
  mode: SeasonMode;
  movement: boolean;
}

/** Everything but the single days: those are for a household to add. */
export const DEFAULT_SEASON_THEMES: readonly SeasonTheme[] = SEASON_THEMES.filter((t) => SEASON_INFO[t].group !== 'day');
export const defaultSeasonal = (): SeasonalAppearance => ({ mode: 'off', themes: [...DEFAULT_SEASON_THEMES], movement: false });

const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** A stored choice, read back. A theme this version does not know (saved by a newer one) is off, never an error. */
export function cleanSeasonal(value: unknown): SeasonalAppearance {
  const v = objectOf(value);
  const given = v.themes;
  return {
    mode: isSeasonMode(v.mode) ? v.mode : 'off',
    themes: Array.isArray(given) ? SEASON_THEMES.filter((t) => given.includes(t)) : [...DEFAULT_SEASON_THEMES],
    movement: v.movement === true,
  };
}

/** One display's own choice, read back; null means it follows the household. */
export function cleanDisplaySeasonal(value: unknown): DisplaySeasonal | null {
  const v = objectOf(value);
  return isSeasonMode(v.mode) ? { mode: v.mode, movement: v.movement === true } : null;
}

/* ───────── Dates ───────── */

const pad = (n: number) => String(n).padStart(2, '0');
const plusDays = (date: IsoDate, days: number): IsoDate => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Easter Sunday (Gregorian), by the anonymous "Meeus/Jones/Butcher" method. */
export function easterSunday(year: number): IsoDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
}

/** Where the household is, as far as the dates care. */
export interface SeasonPlace {
  region?: 'england-and-wales' | 'scotland' | 'northern-ireland';
  /** ISO country code; blank counts as the UK, as it does for bank holidays. */
  country?: string;
}
const isUk = (p: SeasonPlace) => ['', 'GB', 'UK'].includes((p.country ?? '').trim().toUpperCase());

/** First and last day (both included) of a theme that starts in `year`, or null where it is not kept. */
export function seasonDates(theme: SeasonTheme, year: number, place: SeasonPlace = {}): { from: IsoDate; to: IsoDate } | null {
  const days = (from: string, to = from, endYear = year) => ({ from: `${year}-${from}`, to: `${endYear}-${to}` });
  const scotland = isUk(place) && place.region === 'scotland';
  switch (theme) {
    case 'winter':
      return days('12-01', '01-31', year + 1);
    case 'christmas':
      return days('12-01', '01-05', year + 1); // to Twelfth Night
    case 'new-year':
      return days('12-31', scotland ? '01-02' : '01-01', year + 1); // 2 January is a holiday in Scotland
    case 'valentines':
      return days('02-14');
    case 'st-davids':
      return days('03-01');
    case 'st-patricks':
      return days('03-17');
    case 'spring':
      return days('03-20', '04-30');
    case 'easter': {
      const sunday = easterSunday(year);
      return { from: plusDays(sunday, -7), to: plusDays(sunday, 1) }; // Palm Sunday to Easter Monday
    }
    case 'st-georges':
      return days('04-23');
    case 'summer':
      return days('06-21', '08-31');
    case 'autumn':
      return days('09-22', '11-14');
    case 'halloween':
      return days('10-25', '10-31');
    case 'bonfire':
      // Not a custom in Northern Ireland, nor outside the UK. It can still be chosen by hand.
      return isUk(place) && place.region !== 'northern-ireland' ? days('11-03', '11-05') : null;
    case 'st-andrews':
      return days('11-30');
  }
}

/** What "automatic" shows on `date` (a household date), or null for the ordinary look. */
export function seasonOn(date: IsoDate, themes: readonly SeasonTheme[], place: SeasonPlace = {}): SeasonTheme | null {
  const year = Number(date.slice(0, 4));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  // Christmas and winter run into the next year, so the year before counts too.
  const on = (t: SeasonTheme) => [year - 1, year].some((y) => {
    const d = seasonDates(t, y, place);
    return d !== null && d.from <= date && date <= d.to;
  });
  return SEASON_THEMES.find((t) => themes.includes(t) && on(t)) ?? null;
}

/** The dates of `theme` that are on now or come next, or null where it is not kept. */
export function nextSeasonDates(theme: SeasonTheme, today: IsoDate, place: SeasonPlace = {}): { from: IsoDate; to: IsoDate } | null {
  const year = Number(today.slice(0, 4));
  for (const y of [year - 1, year, year + 1]) {
    const d = seasonDates(theme, y, place);
    if (d && d.to >= today) return d;
  }
  return null;
}

/** The theme to show on `date`: the one chosen by hand, or whatever is in season. */
export function seasonToShow(choice: SeasonalAppearance | undefined, date: IsoDate, place: SeasonPlace = {}): SeasonTheme | null {
  if (!choice || choice.mode === 'off') return null;
  return choice.mode === 'automatic' ? seasonOn(date, choice.themes, place) : choice.mode;
}
