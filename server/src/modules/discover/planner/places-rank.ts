/**
 * "Best for you now": the order of Places near you. Pure, on the household's own server: no AI and nothing sent. It
 * goes by how far people here go for each kind of place, whether it is open, the weather and daylight, school, who is
 * in the household and what the person looking likes and has hidden. Weights are judgement.
 */
import { plain, type Spot } from './places-merge.js';
import { kindOf, type PlannerPlace, type SpotKind } from './model.js';
import { haversineKm, type Point } from './travel.js';

type Side = 'in' | 'out' | 'either';
/** `other`: a club, a class and the like, which has no kind of its own. */
type RankKind = SpotKind | 'other';

/** Word for "Nearest …" (empty: not said), interest, how many are "enough nearby", usual reach km, furthest km, indoors or out when the source does not say. */
const KINDS: Record<RankKind, [string, number, number, number, number, Side]> = {
  playground: ['playground', 26, 5, 1.5, 15, 'out'], park: ['park', 24, 4, 3, 25, 'out'], beach: ['beach', 26, 2, 8, 40, 'out'],
  woods: ['woodland or reserve', 18, 3, 6, 30, 'out'], swim: ['swimming', 18, 2, 6, 30, 'in'], softplay: ['soft play', 22, 2, 8, 35, 'in'],
  active: ['', 16, 3, 8, 35, 'either'], museum: ['museum', 20, 3, 10, 50, 'in'], library: ['library', 12, 2, 4, 20, 'in'],
  zoo: ['zoo or aquarium', 24, 2, 25, 80, 'either'], attraction: ['', 18, 3, 10, 50, 'either'], history: ['', 8, 3, 8, 40, 'out'],
  show: ['cinema or theatre', 16, 2, 8, 35, 'in'], view: ['', 10, 3, 6, 30, 'out'], sports: ['', 6, 2, 5, 25, 'in'],
  market: ['', 10, 2, 8, 30, 'either'], cafe: ['café', 14, 5, 2, 20, 'in'], eat: ['place to eat', 10, 5, 2, 20, 'in'],
  other: ['', 8, 3, 5, 25, 'either'],
};

export interface RankOpening {
  state: 'open' | 'opens-later' | 'closed-now' | 'closed-today';
  opens?: string;
  /** Minutes until it shuts, when known. */
  closesIn?: number | null;
}

export interface RankContext {
  origin: Point;
  /** The day and time being planned for, local. */
  month: number;
  minutes: number;
  weekday: boolean;
  schoolHoliday: boolean;
  bankHoliday: boolean;
  /** Chance of rain; null when no fresh forecast. */
  rain: number | null;
  /** Minutes of local sunset; null when no fresh forecast. */
  sunset: number | null;
  /** Ages of the household's children; -1 not known. Empty: no children. */
  ages: number[];
  /** Of the person looking only. */
  taste?: { weights: Record<string, number>; vetoes: Set<string>; vetoCategories: Set<string>; wouldReturn: Set<string> };
  opening?: (p: PlannerPlace) => RankOpening | null;
  /** A group, a search or "cinemas with no films" is on: order by score only, no mixing. */
  narrowed?: boolean;
}

export interface Ranked {
  spot: Spot;
  km: number;
  score: number;
  /** At most three, in plain words. */
  reasons: string[];
  /** One of the first 24 picked for the page. */
  recommended: boolean;
}

interface Row extends Ranked {
  kind: RankKind;
  tail: boolean;
}

const adultsOnly = (p: PlannerPlace): boolean => (p.ageMin ?? 0) >= 18;
const isFood = (k: RankKind): boolean => k === 'cafe' || k === 'eat';

export function rank(spots: Spot[], c: RankContext): Ranked[] {
  const t = c.taste;
  const near = spots
    .filter((s) => !(t && s.ids.some((i) => t.vetoes.has(i))))
    .map((spot) => ({ spot, kind: (kindOf(spot.place) ?? 'other') as RankKind, km: haversineKm(c.origin, { latitude: spot.place.latitude!, longitude: spot.place.longitude! }) }));

  // The local scale: how far people here go for this kind. This is the whole of "town or countryside".
  const distances = new Map<RankKind, number[]>();
  for (const x of near) {
    const v = distances.get(x.kind);
    if (v) v.push(x.km);
    else distances.set(x.kind, [x.km]);
  }
  const scale = {} as Record<RankKind, number>;
  const nearest = {} as Record<RankKind, number>;
  for (const k of Object.keys(KINDS) as RankKind[]) {
    const [, , enough, usual, far] = KINDS[k];
    const d = (distances.get(k) ?? []).sort((a, b) => a - b);
    nearest[k] = d[0] ?? Infinity;
    scale[k] = Math.min(far, Math.max(usual, d[enough - 1] ?? far));
  }

  const kids = c.ages.length > 0;
  const known = c.ages.filter((a) => a >= 0);
  const little = known.some((a) => a < 5);
  const allBig = kids && known.length === c.ages.length && Math.min(...known) >= 12;
  const older = known.some((a) => a >= 11);
  const winter = [11, 12, 1, 2].includes(c.month);
  const wet = c.rain !== null && c.rain >= 60;
  const dry = c.rain !== null && c.rain < 20;
  const sunset = c.sunset ?? ([11, 12, 1].includes(c.month) ? 960 : [2, 10].includes(c.month) ? 1050 : 1200);
  const afterSchool = c.weekday && !c.schoolHoliday && !c.bankHoliday && c.minutes >= 900 && c.minutes < 1080 && c.ages.some((a) => a < 0 || (a >= 4 && a <= 16));
  const big = near.filter((x) => x.kind === 'zoo' || (x.spot.place.extras?.notable && (x.kind === 'museum' || x.kind === 'attraction')));

  const rows: Row[] = near.map(({ spot, kind, km }) => {
    const p = spot.place;
    const [word, interest, , , far, usualSide] = KINDS[kind];
    const notable = !!p.extras?.notable;
    const two = spot.providers.length > 1;
    // A lido or an open-air place is outdoors whatever the source says.
    const side: Side = p.indoor === false || /\b(lido|outdoor|open[- ]air|amphitheatre)\b/i.test(p.name) ? 'out' : p.indoor === true ? 'in' : usualSide;
    // A theatre is only somewhere to go when it has a show, which this list does not know.
    const theatre = kind === 'show' && (p.categories.includes('theatre') || p.extras?.osmTag === 'amenity=theatre');
    const food = isFood(kind);
    let s = 50 + interest - 22 * Math.min(2, km / scale[kind]);
    // [priority, words]
    const why: [number, string][] = [];
    if (km <= 2) why.push([3, 'Near you']);
    else if (word && km <= nearest[kind] + 0.05) why.push([3, `Nearest ${word}`]);
    const o = c.opening?.(p) ?? null;
    if (o?.state === 'open' && (o.closesIn ?? 999) < 60) s -= 15;
    else if (o?.state === 'open') {
      s += 6;
      why.push([0, 'Open now']);
    } else if (o?.state === 'opens-later') {
      s += 2;
      why.push([0, `Opens at ${o.opens}`]);
    } else if (o) s -= 40;
    if (notable) {
      s += 12;
      why.push([2, 'Well known']);
    }
    if (p.website) s += 4;
    if (p.openingHours) s += 3;
    if (two) s += 5;
    if (p.unnamed && kind !== 'beach') s -= 6;
    if (theatre) s -= 15;
    // Often for guests or lessons only.
    if (kind === 'swim' && /\b(hotel|spa|holiday|caravan|resort|swim school|lessons?)\b/i.test(p.name)) s -= 25;
    // Many markets are weekly or monthly, and much else shuts by five: without hours, not a first choice.
    if (!o && (kind === 'market' || (c.minutes >= 930 && (kind === 'museum' || kind === 'zoo' || kind === 'attraction' || kind === 'library')))) s -= 15;
    if ((kind === 'history' || kind === 'attraction' || kind === 'view') && !notable && !p.website && !two) s -= 10;
    if (food) {
      const h = p.extras?.hygiene?.rating;
      if (!h) s -= 6;
      else if (['0', '1', '2', 'Improvement Required'].includes(h)) s -= 60;
      else if (h === '5' || h === 'Pass and Eat Safe') {
        s += 8;
        why.push([4, h === '5' ? 'Food hygiene 5' : 'Passed food hygiene']);
      } else if (h === '4' || h === 'Pass') s += 4;
      if (little && p.extras?.facilities.highchair) {
        s += 5;
        why.push([4, 'High chairs']);
      }
    }
    if (p.chain && (food || kind === 'softplay')) s -= 10;
    if ((kind === 'park' || kind === 'woods') && (p.areaHa ?? 0) >= 1) {
      s += Math.min(8, 2.5 * Math.log2(1 + p.areaHa!));
      if (p.areaHa! >= 10) why.push([6, 'Big park']);
    }
    const toddler = kind === 'playground' || kind === 'softplay';
    if (toddler && little) {
      s += 6;
      why.push([5, 'Good for little ones']);
    }
    if (toddler && (!kids || allBig)) s -= 30;
    if ((kind === 'active' || kind === 'swim') && older) {
      s += 6;
      why.push([5, 'Good for older children']);
    }
    if (wet) {
      if (side === 'in' && !theatre) {
        s += 12;
        if (!food) why.push([1, 'Good for rain']);
      } else if (side === 'out') s -= 25;
    }
    if (winter && kind === 'beach') s -= 10;
    if (side === 'out' && c.minutes >= sunset - 60) s -= 20;
    if (dry && !winter && side === 'out' && (kind === 'park' || kind === 'beach' || kind === 'woods')) {
      s += kind === 'beach' && c.month >= 5 && c.month <= 9 ? 10 : 4;
      why.push([5, 'Good for a dry day']);
    }
    if (kids && c.schoolHoliday && ['softplay', 'zoo', 'museum', 'swim', 'active'].includes(kind)) {
      s += 6;
      why.push([5, 'Good for the school holidays']);
    }
    if (afterSchool) {
      if (km > 5) s -= 30;
      else if (km <= 1.5 && (kind === 'playground' || kind === 'park')) {
        s += 10;
        why.push([1, 'Close enough after school']);
      }
    }
    if (t) {
      const pts = Math.min(10, p.categories.reduce((a, x) => a + 0.6 * Math.min(20, t.weights[x] ?? 0), 0));
      s += pts;
      if (pts >= 5) why.push([2, 'You like these']);
      if (spot.ids.some((i) => t.wouldReturn.has(i))) {
        s += 4;
        why.push([2, "You'd go back"]);
      }
      if (p.categories.some((x) => t.vetoCategories.has(x))) s -= 40;
    }
    // A plaque or a hut inside a bigger attraction is not its own suggestion.
    const inside = (kind === 'history' || kind === 'attraction' || kind === 'view') && !notable
      && big.some((b) => b.spot !== spot && haversineKm({ latitude: b.spot.place.latitude!, longitude: b.spot.place.longitude! }, { latitude: p.latitude!, longitude: p.longitude! }) <= 0.4);
    return {
      spot,
      kind,
      km,
      score: Math.round(s * 10) / 10,
      reasons: why.sort((a, b) => a[0] - b[0]).slice(0, 3).map((w) => w[1]),
      recommended: false,
      // A grown-up in a home with children may still find an adults-only place, further down.
      tail: inside || (kids && adultsOnly(p)) || km > Math.min(far, 2 * scale[kind]),
    };
  });

  const byScore = (a: Row, b: Row) => b.score - a.score || a.km - b.km || a.spot.place.id.localeCompare(b.spot.place.id);
  const rest = rows.filter((r) => r.tail).sort((a, b) => a.km - b.km || a.spot.place.id.localeCompare(b.spot.place.id));
  const pool = rows.filter((r) => !r.tail).sort(byScore);
  const out = (list: Row[]): Ranked[] => list.map(({ kind: _k, tail: _t, ...r }) => r);
  if (c.narrowed) return out([...pool, ...rest]);

  // The first 24 are a mix: each further one of a kind costs 12 more.
  const first: Row[] = [];
  const count = new Map<RankKind, number>();
  const names = new Set<string>();
  let food = 0;
  let blank = 0;
  while (first.length < 24) {
    let best = -1;
    let top = -Infinity;
    for (let i = 0; i < pool.length; i++) {
      const r = pool[i]!;
      if (r.score <= top) break;
      const p = r.spot.place;
      if ((isFood(r.kind) && food >= (first.length < 12 ? 2 : 4)) || (p.unnamed && blank >= 1) || (r.kind === 'history' && (count.get('history') ?? 0) >= 2) || (!p.unnamed && names.has(plain(p.name)))) continue;
      const v = r.score - 12 * (count.get(r.kind) ?? 0);
      if (v > top) {
        top = v;
        best = i;
      }
    }
    if (best < 0 || top < 30) break;
    const [r] = pool.splice(best, 1) as [Row];
    r.recommended = true;
    first.push(r);
    count.set(r.kind, (count.get(r.kind) ?? 0) + 1);
    names.add(plain(r.spot.place.name));
    if (isFood(r.kind)) food++;
    if (r.spot.place.unnamed) blank++;
  }
  return out([...first, ...pool, ...rest]);
}
