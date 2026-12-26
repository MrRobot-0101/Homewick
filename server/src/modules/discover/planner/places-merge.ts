/**
 * One entry per place, for a list or a ranking. Two sources, or two records of one, may hold the same place: the first
 * by source leads and keeps its id, name and position, and borrows only what it lacks. Done in memory when a page is
 * drawn: what is stored is never changed, and the merged entry is never written anywhere.
 */
import { kindOf, type PlannerPlace, type SpotKind } from './model.js';
import { haversineKm } from './travel.js';

export interface Spot {
  /** The entry shown: a copy. */
  place: PlannerPlace;
  /** Every record's id and provider that make up this entry, the leading one first. */
  ids: string[];
  providers: string[];
  /** The records themselves, unchanged: each source is credited, and checks that need any of them can look. */
  records: PlannerPlace[];
}

export const plain = (s: string): string => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').trim();
const FILLER = new Set(['the', 'ltd', 'limited', 'and', 'of', 'at']);
/** Words that only say what sort of place it is: "Regal" and "Regal Cinema" are one place. */
const KIND_WORDS = new Set(['cinema', 'cinemas', 'theatre', 'museum', 'gallery', 'cafe', 'restaurant', 'park', 'library', 'zoo', 'pub', 'inn', 'bar', 'coffee', 'shop']);
const words = (s: string): string[] => plain(s).split(' ').filter((w) => w && !FILLER.has(w));

/** Every word of the shorter name is in the longer. */
const shorterInside = (a: string[], b: string[]): { short: string[]; long: string[] } | null => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return short.length && short.every((w) => long.includes(w)) ? { short, long } : null;
};

/** The names differ only in words for the sort of place; or, from two sources, one of two telling words is wholly inside the other. */
function sameName(a: string[], b: string[], twoSources: boolean): boolean {
  const m = shorterInside(a, b);
  if (!m) return false;
  if (m.long.filter((w) => !m.short.includes(w)).every((w) => KIND_WORDS.has(w))) return true;
  return twoSources && m.short.filter((w) => !KIND_WORDS.has(w)).length >= 2;
}

/** Two sources a few steps apart: a name of two words or more, one of them telling, inside the other. */
function insideName(a: string[], b: string[]): boolean {
  const m = shorterInside(a, b);
  return !!m && m.short.length >= 2 && m.short.some((w) => !KIND_WORDS.has(w));
}

/** Kinds that may be the same place under another label. */
const ALIKE: Partial<Record<SpotKind, string>> = {
  cafe: 'food', eat: 'food', museum: 'sight', attraction: 'sight', history: 'sight', zoo: 'sight', park: 'green', woods: 'green',
  active: 'play', softplay: 'play', swim: 'sport', sports: 'sport',
};

const PREFER: Record<string, number> = { 'osm-overpass': 0, 'os-greenspace': 1, overture: 2 };
/** How much a record says: among one source's records, the fuller one leads. */
const detail = (p: PlannerPlace): number =>
  (p.website ? 3 : 0) + (p.openingHours ? 3 : 0) + (p.extras?.hygiene ? 2 : 0) + Object.keys(p.extras?.facilities ?? {}).length + (p.town ? 1 : 0) + (p.fee !== 'unknown' ? 1 : 0) + (p.wheelchair !== 'unknown' ? 1 : 0);

const isPlayName = (p: Pick<PlannerPlace, 'name' | 'unnamed'>): boolean => !!p.unnamed || /^play area\b/i.test(p.name);
/** A real name beats "Play area, X", which beats "Play area". */
const nameRank = (p: PlannerPlace): number => (p.unnamed ? 2 : isPlayName(p) ? 1 : 0);

const creditOf = (p: PlannerPlace) => ({ provider: p.provider, label: p.providerLabel, attribution: p.rights.attribution });

interface Entry {
  /** The order entries were started in: the first that matches is the one joined. */
  n: number;
  /** The square it is filed in: where its first record is. */
  square: number;
  spot: Spot;
  words: string[];
  kind: SpotKind | null;
  alike: string;
  /** Sources with an open, and with a closed, record of it. */
  open: Set<string>;
  shut: Set<string>;
}

/** Entries by the square of about 1 km where they started. */
type Squares = Map<number, Entry[]>;

/** One whole number for each square: small enough to be quick to look up by. */
const squareKey = (y: number, x: number): number => y * 32_768 + x;

/** Lists stay in the order entries were started, also when one is added under a new name. */
function file(squares: Squares, e: Entry): void {
  const list = squares.get(e.square);
  if (!list) squares.set(e.square, [e]);
  else {
    let i = list.length;
    while (i > 0 && list[i - 1]!.n > e.n) i--;
    if (list[i - 1] !== e) list.splice(i, 0, e);
  }
}

/** The squares filed under a word. */
function under(byWord: Map<string, Squares>, word: string): Squares {
  let squares = byWord.get(word);
  if (!squares) byWord.set(word, (squares = new Map()));
  return squares;
}

/** Nothing further apart than 900 m is one place: this much latitude, and a little over, is further than that. */
const TOO_FAR_DEG = 0.0083;
/** How many records are put together before others may have a turn. */
export const MERGE_STEP = 2000;

/** The record looking for its entry. */
interface Candidate {
  p: PlannerPlace;
  words: string[];
  kind: SpotKind | null;
  alike: string;
  playName: boolean;
  narrow: number;
}

const onItsOwn = (k: string) => k === 'food' || k === 'market';
/** Further apart than this, two records of one source with one name are two branches of a café, takeaway or market. */
const SAME_BRANCH_M = 40;

function matches(e: Entry, { p, words: theirs, kind, alike, playName, narrow }: Candidate): boolean {
  const lead = e.spot.place;
  // Cheap first: most neighbours are too far off.
  if (Math.abs(lead.latitude! - p.latitude!) > TOO_FAR_DEG || Math.abs(lead.longitude! - p.longitude!) * narrow > TOO_FAR_DEG) return false;
  const m = haversineKm(lead as { latitude: number; longitude: number }, p as { latitude: number; longitude: number }) * 1000;
  if (m > 900) return false;
  const size = Math.max(lead.areaHa ?? 0, p.areaHa ?? 0);
  const reach = size ? Math.sqrt((size * 1e4) / Math.PI) + 40 : 0;
  if (e.alike !== alike) return m <= 100 && !onItsOwn(alike) && !onItsOwn(e.alike) && !!theirs.length && theirs.join(' ') === e.words.join(' ');
  if (kind === 'playground' && (playName || isPlayName(lead))) return m <= Math.max(75, Math.min(reach, 200));
  const twoSources = !e.spot.providers.includes(p.provider);
  // Each branch keeps its own position, hours and rating. Records of different sources may sit further apart.
  if (!twoSources && onItsOwn(alike) && !e.spot.records.some((r) => r.provider === p.provider && haversineKm(r as { latitude: number; longitude: number }, p as { latitude: number; longitude: number }) * 1000 <= SAME_BRANCH_M)) return false;
  if (twoSources && e.kind === kind && m <= 100 && insideName(e.words, theirs)) return true;
  return m <= Math.max(300, Math.min(reach, 900)) && sameName(e.words, theirs, twoSources);
}

/** The entry that matches and was started first: the one already found, or one of this list. */
function earliest(list: Entry[] | undefined, c: Candidate, found: Entry | undefined): Entry | undefined {
  if (list) {
    for (const e of list) {
      if (found && e.n >= found.n) break;
      if (matches(e, c)) return e;
    }
  }
  return found;
}

/** Runs steps straight through. */
export function atOnce<T>(steps: Generator<void, T>): T {
  for (;;) {
    const s = steps.next();
    if (s.done) return s.value;
  }
}

/**
 * The same place? The same name among alike kinds within 300 m (further across a large site; for cafés, places to eat
 * and markets, two records of one source only within 40 m), or exactly the same name within 100 m however each classes
 * it (except cafés and shops). Play areas go by distance when either has only a
 * play area's name. An entry is left out when a source says it is closed and has no open record of it.
 *
 * Names that match share a word, so only neighbours with a word in common (or a play area nearby) are looked at.
 * Pauses every so often, so that a long list can be put together without holding everything else up.
 */
export function* combining(places: PlannerPlace[]): Generator<void, Spot[]> {
  // Where to look: entries with a word of their name, every play area, and those started under only a play area's name
  // (a name is only ever replaced by a better one).
  const byWord = new Map<string, Squares>();
  const play: Squares = new Map();
  const playNamed: Squares = new Map();
  const out: Entry[] = [];
  const sorted = places
    .filter((p) => p.kind === 'place' && p.latitude !== null && p.longitude !== null)
    .map((p) => ({ p, source: PREFER[p.provider] ?? 3, shut: Number(p.status !== 'open'), detail: detail(p) }))
    .sort((a, b) => a.source - b.source || a.shut - b.shut || b.detail - a.detail || a.p.id.localeCompare(b.p.id));
  // Many records share a name.
  const read = new Map<string, string[]>();
  let done = 0;
  for (const { p } of sorted) {
    if (++done % MERGE_STEP === 0) yield;
    let theirs = read.get(p.name);
    if (!theirs) read.set(p.name, (theirs = words(p.name)));
    const kind = kindOf(p);
    const alike = kind ? (ALIKE[kind] ?? kind) : 'other';
    const y = Math.floor(p.latitude! / 0.01);
    const x = Math.floor(p.longitude! / 0.016);
    const c: Candidate = { p, words: theirs, kind, alike, playName: isPlayName(p), narrow: Math.cos((p.latitude! * Math.PI) / 180) };
    let hit: Entry | undefined;
    const near = theirs.map((w) => byWord.get(w));
    if (kind === 'playground') near.push(c.playName ? play : playNamed);
    // Square by square, and within a square the earliest entry that matches.
    for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1 && !hit; dx++) {
      const square = squareKey(y + dy, x + dx);
      for (const squares of near) if (squares) hit = earliest(squares.get(square), c, hit);
    }
    const status = p.status === 'open' ? 'open' : 'shut';
    if (hit) {
      const s = hit.spot;
      const lead = s.place;
      if (!s.ids.includes(p.id)) s.ids.push(p.id);
      if (!s.providers.includes(p.provider)) s.providers.push(p.provider);
      s.records.push(p);
      if (!lead.credits!.some((c) => c.provider === p.provider && c.attribution === p.rights.attribution)) lead.credits!.push(creditOf(p));
      hit[status].add(p.provider);
      if (nameRank(p) < nameRank(lead)) {
        lead.name = p.name;
        lead.unnamed = p.unnamed;
        hit.words = theirs;
        for (const w of theirs) file(under(byWord, w), hit);
      }
      lead.website ??= p.website;
      lead.openingHours ??= p.openingHours;
      lead.town ||= p.town;
      lead.areaHa ??= p.areaHa;
      lead.chain ||= p.chain;
      if (p.extras?.hygiene || p.extras?.notable) {
        const x0 = lead.extras ?? { osmTag: null, facilities: {}, cuisine: [], hygiene: null, notable: false, wikidata: null };
        lead.extras = { ...x0, hygiene: x0.hygiene ?? p.extras.hygiene, notable: x0.notable || p.extras.notable };
      }
      continue;
    }
    const place = { ...p, ids: [p.id], providers: [p.provider], credits: [creditOf(p)] };
    // The entry and its place share the two lists, so each record added is seen by both.
    const entry: Entry = { n: out.length, square: squareKey(y, x), spot: { place, ids: place.ids, providers: place.providers, records: [p] }, words: theirs, kind, alike, open: new Set(), shut: new Set() };
    entry[status].add(p.provider);
    out.push(entry);
    for (const w of theirs) file(under(byWord, w), entry);
    if (alike === 'playground') {
      file(play, entry);
      if (c.playName) file(playNamed, entry);
    }
  }
  return out.filter((e) => [...e.shut].every((source) => e.open.has(source))).map((e) => e.spot);
}

export const merge = (places: PlannerPlace[]): Spot[] => atOnce(combining(places));

/** The entries alone. */
export const onePerPlace = (places: PlannerPlace[]): PlannerPlace[] => merge(places).map((s) => s.place);
