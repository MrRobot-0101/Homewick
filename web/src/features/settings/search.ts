/** The search box in Settings: which settings this person may use, and which of them match what was typed. Works offline. */
import type { FeatureId, ModuleKey } from '@homewick/shared';
import { SWITCHABLE_AREAS } from '../../shell/areas';
import { PREF_GROUPS } from '../notifications/NotificationSettings';
import { AREA_WORDS, NOTIFICATION_WORDS, SEARCH_INDEX, type SettingEntry } from './searchIndex';
import { canOpen, inChildMenu, SECTIONS, sectionOn, type SectionAccess, type SectionDef } from './sections';

export interface Searcher {
  isAdmin: boolean;
  isAdult: boolean;
  /** A household on Homewick Cloud; undefined while that is not known, when what depends on it is left out. */
  cloud: boolean | undefined;
  /** Is Ember on for this person? */
  ember: boolean;
  /** Is the area switched on? */
  enabled: (module: ModuleKey) => boolean;
  /** Can this be connected or chosen here, by this person? */
  offered: (what: string) => boolean;
  /** Does the household have this part of Plus? */
  entitled: (feature: FeatureId) => boolean;
}

export interface FoundSetting {
  key: string;
  section: SectionDef;
  /** The section itself when it has no `setting`. */
  setting?: string;
  to: string;
  /** Headings or labels on that page to jump to; empty for the page itself. */
  at: readonly string[];
}

interface Candidate extends FoundSetting {
  title: Word[];
  words: Word[];
  /** The section's own name and description: they narrow a search ("backup passphrase"), but never match by themselves. */
  context: Word[];
}

interface Word {
  /** As written, but in lower case and without accents or apostrophes. */
  raw: string;
  /** The same for one and for many: "bin" and "bins", "category" and "categories", "box" and "boxes". */
  stem: string;
}

/** Not always a real word ("movie" and "movies" are both "movy"): only ever compared with other stems. */
const stemOf = (w: string) =>
  w.length > 3
    ? w
        .replace(/(ss|x|ch|sh)es$/, '$1')
        .replace(/([^s])s$/, '$1')
        .replace(/(..)ie$/, '$1y')
    : w;

/** The words of a text, ready to compare. */
export function wordsOf(text: string): Word[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f'’]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((raw) => ({ raw, stem: stemOf(raw) }));
}

/** Left out of a search that has other words in it: "how do I turn on dark mode" looks for "dark mode". */
const FILLER = new Set(wordsOf('a an the my our your i we me to in on off of for and or is it how do does can where what which when turn switch set change setting settings make with please').map((w) => w.stem));

const mayUse = (who: SectionAccess | undefined, p: Searcher) => who === undefined || who === 'everyone' || (who === 'admin' ? p.isAdmin : p.isAdult);

const usable = (e: SettingEntry, p: Searcher) =>
  mayUse(e.who, p) && (!e.feature || p.entitled(e.feature)) && (!e.offer || p.offered(e.offer)) && (!e.needsEmber || p.ember) && (!e.hosting || (p.cloud !== undefined && p.cloud === (e.hosting === 'cloud')));

function settingsOf(section: SectionDef, p: Searcher): SettingEntry[] {
  const own = SEARCH_INDEX[section.slug]?.settings ?? [];
  if (section.slug === 'areas') {
    return [...own, ...SWITCHABLE_AREAS.map((a): SettingEntry => ({ title: a.label, words: `${a.description} ${AREA_WORDS[a.module] ?? ''}`, who: 'admin', ...(a.module === 'smarthome' ? { offer: 'smart-home' } : {}) }))];
  }
  if (section.slug === 'notifications') {
    const rows = PREF_GROUPS.flatMap((g) => g.rows).filter((r) => !r.module || p.enabled(r.module));
    return [...own, ...rows.map((r): SettingEntry => ({ title: r.label, words: `reminders alerts ${NOTIFICATION_WORDS[r.key] ?? ''}`, who: r.adultOnly ? 'adult' : 'everyone' }))];
  }
  return own;
}

/** Everything this person may use, in menu order: each section, then the settings in it. */
export function searchable(p: Searcher): Candidate[] {
  return SECTIONS.filter((s) => sectionOn(s, p.enabled) && (p.isAdult ? canOpen(s, p) : inChildMenu(s, p))).flatMap((section) => {
    const to = `/settings/${section.slug}`;
    const context = wordsOf(`${section.title} ${section.description}`);
    const settings = settingsOf(section, p).filter((e) => usable(e, p));
    return [
      { key: section.slug, section, to, at: [], title: wordsOf(section.title), words: wordsOf(`${section.description} ${SEARCH_INDEX[section.slug]?.words ?? ''}`), context: [] },
      ...settings.map((e) => ({
        key: `${section.slug}:${e.title}`,
        section,
        setting: e.title,
        to: e.page ? `${to}/${e.page}` : to,
        at: e.at === null ? [] : typeof e.at === 'object' ? e.at : [e.at ?? e.title],
        title: wordsOf(e.title),
        words: wordsOf(e.words),
        context,
      })),
    ];
  });
}

const same = (a: Word, b: Word) => a.stem === b.stem;
/** Compared as written too, so that "categori" is on its way to "categories". */
const starts = (w: Word, typed: Word) => w.raw.startsWith(typed.raw) || w.stem.startsWith(typed.stem);

/** How well one typed word fits: the whole word beats the start of one, and the name beats the other words for it. */
function fit(word: Word, c: Candidate): number {
  if (c.title.some((w) => same(w, word))) return 10;
  if (c.words.some((w) => same(w, word))) return 7;
  if (c.title.some((w) => starts(w, word))) return 6;
  if (c.words.some((w) => starts(w, word))) return 4;
  return 0;
}

/** The settings that match every word typed, best first; ties keep the order of the menu. */
export function searchSettings(text: string, p: Searcher): FoundSetting[] {
  const typed = wordsOf(text);
  const meant = typed.filter((w) => !FILLER.has(w.stem));
  const words = meant.length ? meant : typed;
  if (words.length === 0) return [];
  const hits: { c: Candidate; score: number }[] = [];
  for (const c of searchable(p)) {
    const fits = words.map((w) => fit(w, c));
    if (!fits.some(Boolean)) continue;
    if (!words.every((w, i) => fits[i] || c.context.some((x) => starts(x, w)))) continue;
    // A name that is just what was typed comes before a longer one that has it somewhere.
    const whole = c.title.length === words.length && words.every((w) => c.title.some((t) => same(t, w)));
    // Between equals: the section, then the settings in a section about it, then the rest ("bins": Bin days, Your bins, Bin night).
    const home = c.setting === undefined ? 1 : words.some((w) => c.context.some((x) => same(x, w))) ? 0.5 : 0;
    hits.push({ c, score: fits.reduce((a, b) => a + b, 0) / words.length + (whole ? 5 : 0) + home });
  }
  return hits.sort((a, b) => b.score - a.score).map(({ c }) => ({ key: c.key, section: c.section, setting: c.setting, to: c.to, at: c.at }));
}
