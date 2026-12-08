/**
 * Quantity handling for shopping lists: pulling a quantity out of free text
 * ("2 milk", "500g mince", "milk x2") and adding two quantities together when
 * the same thing is put on the list twice.
 */
import { dict, tidy } from './text.js';

/** Longest quantity string we store (matches the route validation). */
export const MAX_QUANTITY_LENGTH = 40;

/** Measure spellings → canonical unit. */
const MEASURES = dict<string>({
  g: 'g',
  gm: 'g',
  gram: 'g',
  grams: 'g',
  kg: 'kg',
  kgs: 'kg',
  kilo: 'kg',
  kilos: 'kg',
  kilogram: 'kg',
  kilograms: 'kg',
  mg: 'mg',
  ml: 'ml',
  mls: 'ml',
  cl: 'cl',
  l: 'L',
  ltr: 'L',
  ltrs: 'L',
  litre: 'L',
  litres: 'L',
  liter: 'L',
  liters: 'L',
  lb: 'lb',
  lbs: 'lb',
  oz: 'oz',
  pt: 'pint',
  pts: 'pint',
  pint: 'pint',
  pints: 'pint',
});

/** Countable packaging words: singular → plural. */
const CONTAINERS = dict<string>({
  pack: 'packs',
  packet: 'packets',
  multipack: 'multipacks',
  tin: 'tins',
  can: 'cans',
  bottle: 'bottles',
  jar: 'jars',
  bag: 'bags',
  box: 'boxes',
  carton: 'cartons',
  bunch: 'bunches',
  punnet: 'punnets',
  tub: 'tubs',
  tube: 'tubes',
  loaf: 'loaves',
  bar: 'bars',
  pot: 'pots',
  tray: 'trays',
  sachet: 'sachets',
  piece: 'pieces',
  slice: 'slices',
  case: 'cases',
  crate: 'crates',
  head: 'heads',
  stick: 'sticks',
  clove: 'cloves',
  bulb: 'bulbs',
  pair: 'pairs',
  dozen: 'dozen',
});
const CONTAINER_SINGULAR = dict<string>({});
for (const [one, many] of Object.entries(CONTAINERS)) {
  CONTAINER_SINGULAR[one] = one;
  CONTAINER_SINGULAR[many] = one;
}

const alternation = (list: string[]) => [...list].sort((a, b) => b.length - a.length).join('|');
const NUM = String.raw`\d+(?:[.,]\d+)?(?:\s?/\s?\d+)?|[½⅓⅔¼¾⅛]`;
const MEASURE = alternation(Object.keys(MEASURES));
const CONTAINER = alternation(Object.keys(CONTAINER_SINGULAR));
/** A unit must be a whole word: "2 l'oreal" is not two litres. */
const END = String.raw`(?=\s|$)`;

const RE = {
  multiMeasure: new RegExp(String.raw`^(\d+)\s?[x×]\s?(${NUM})\s?(${MEASURE})${END}\s*(.*)$`, 'iu'),
  measure: new RegExp(String.raw`^(${NUM})\s?(${MEASURE})${END}\s*(.*)$`, 'iu'),
  nPack: /^(\d+)[\s-]?pack\s+(.+)$/iu,
  container: new RegExp(String.raw`^(${NUM})\s+(${CONTAINER})\s+(of\s+)?(.+)$`, 'iu'),
  times: /^(\d+)\s?[x×]\s+(.+)$/iu,
  plain: new RegExp(String.raw`^(\d+\s?[-–]\s?\d+|${NUM})\s+(.+)$`, 'iu'),
  trailingTimes: /^(.+?)\s+[x×]\s?(\d+)$/iu,
  trailingTimesAfter: /^(.+?)\s+(\d+)\s?[x×]$/iu,
  trailingBracket: /^(.+?)\s*\(\s*[x×]?\s?(\d+)\s*\)$/iu,
  trailingMeasure: new RegExp(String.raw`^(.+?)[\s,]+(${NUM})\s?(${MEASURE})$`, 'iu'),
  trailingContainer: new RegExp(String.raw`^(.+?)[\s,]+(${NUM})\s+(${CONTAINER})$`, 'iu'),
  trailingNumber: /^(.+?)(?:\s*[,:]\s*|\s+[-–]\s+)(\d+)$/u,
};

/** Leading numbers that are part of the name, not a count: "7 up", "4 cheese pizza", "2 in 1 shampoo". */
const NAME_NOT_COUNT =
  /^\d+\s*(?:-?\s?in\s?-?\s?\d\b|ply\b|a\s+day\b|up\b|(?:cheese|bean|seed|seeded|grain)\s+\S|spice\b|minute\b|hour\b|day\b|for\s+\d)/i;

const VULGAR = dict<number>({ '½': 0.5, '⅓': 1 / 3, '⅔': 2 / 3, '¼': 0.25, '¾': 0.75, '⅛': 0.125 });

/** Numeric value of a number token ("1,5", "1/2", "½"); null when it is not a sensible amount. */
function toNumber(raw: string): number | null {
  const s = raw.replace(/\s/g, '');
  if (s in VULGAR) return VULGAR[s];
  if (/^0\d/.test(s)) return null; // "00 flour"
  const fraction = /^(\d+)\/(\d+)$/.exec(s);
  if (fraction) {
    const top = Number(fraction[1]);
    const bottom = Number(fraction[2]);
    // "50/50 bread" is a name; real fractions are small and proper.
    return bottom > 0 && bottom <= 16 && top > 0 && top < bottom ? top / bottom : null;
  }
  if (s.includes('/')) return null;
  const n = Number(s.replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Tidy the way a number token is written, keeping fractions as typed. */
const showNumber = (raw: string): string => raw.replace(/\s/g, '').replace(',', '.');

const formatNumber = (n: number): string => String(Math.round(n * 100) / 100);

function formatMeasure(num: string, unit: string, n: number): string {
  return unit === 'pint' ? `${num} ${n === 1 ? 'pint' : 'pints'}` : `${num}${unit}`;
}

function formatContainer(num: string, singular: string, n: number): string {
  return `${num} ${n === 1 ? singular : CONTAINERS[singular]}`;
}

/** What is left once the quantity is removed; null when nothing nameable remains. */
function remainder(rest: string): string | null {
  const text = tidy(rest.replace(/^[\s,:;–-]+/, '').replace(/[\s,:;–-]+$/, '')).replace(/^of\s+/i, '');
  if (!/\p{L}/u.test(text)) return null;
  // "2 kg" on its own names nothing: leave it for the person to finish.
  const lower = text.toLowerCase();
  return lower in MEASURES || lower in CONTAINER_SINGULAR ? null : text;
}

export interface ParsedQuantity {
  text: string;
  quantity: string;
}

const result = (rest: string, quantity: string): ParsedQuantity | null => {
  const text = remainder(rest);
  return text && quantity.length <= MAX_QUANTITY_LENGTH ? { text, quantity } : null;
};

/**
 * Split a quantity off the start or end of free text. Returns null when the
 * text carries no recognisable quantity (the caller then keeps it verbatim).
 *
 *   "2 milk" → 2 · milk          "500g mince" → 500g · mince
 *   "milk x2" → 2 · milk         "2 tins of tomatoes" → 2 tins · tomatoes
 *   "4 pints milk" → 4 pints · milk   "2 x 400g chopped tomatoes" → 2 x 400g · chopped tomatoes
 */
export function parseQuantity(input: string): ParsedQuantity | null {
  const text = tidy(input);
  if (!text) return null;
  let m: RegExpExecArray | null;

  if ((m = RE.multiMeasure.exec(text))) {
    const n = toNumber(m[2]);
    const out = n === null ? null : result(m[4], `${m[1]} x ${formatMeasure(showNumber(m[2]), MEASURES[m[3].toLowerCase()], n)}`);
    if (out) return out;
  }
  if ((m = RE.measure.exec(text))) {
    const n = toNumber(m[1]);
    const out = n === null ? null : result(m[3], formatMeasure(showNumber(m[1]), MEASURES[m[2].toLowerCase()], n));
    if (out) return out;
  }
  if ((m = RE.nPack.exec(text)) && Number(m[1]) > 1) {
    const out = result(m[2], `${Number(m[1])} pack`);
    if (out) return out;
  }
  if ((m = RE.container.exec(text))) {
    const n = toNumber(m[1]);
    const word = m[2].toLowerCase();
    const singular = CONTAINER_SINGULAR[word];
    // "2 tins tomatoes" and "1 tin of tomatoes" are packaging; "2 pot noodles" and "1 can opener" are names.
    const isPackaging = Boolean(m[3]) || (n !== 1 && (word !== singular || CONTAINERS[singular] === singular));
    if (n !== null && isPackaging) {
      const out = result(m[4], formatContainer(showNumber(m[1]), singular, n));
      if (out) return out;
    }
  }
  if ((m = RE.times.exec(text))) {
    const out = result(m[2], String(Number(m[1])));
    if (out) return out;
  }
  if ((m = RE.plain.exec(text)) && !NAME_NOT_COUNT.test(text)) {
    const range = /^(\d+)\s?[-–]\s?(\d+)$/.exec(m[1]);
    if (range) {
      const low = Number(range[1]);
      const high = Number(range[2]);
      if (low > 0 && low < high && high <= 99 && !/^0\d/.test(range[1])) {
        const out = result(m[2], `${low}-${high}`);
        if (out) return out;
      }
    } else {
      const n = toNumber(m[1]);
      // Bigger bare numbers are nearly always part of the product ("100 teabags", "1000 island dressing").
      if (n !== null && n <= 99) {
        const out = result(m[2], showNumber(m[1]));
        if (out) return out;
      }
    }
  }
  if ((m = RE.trailingTimes.exec(text) ?? RE.trailingTimesAfter.exec(text) ?? RE.trailingBracket.exec(text))) {
    const n = Number(m[2]);
    const out = n > 0 ? result(m[1], String(n)) : null;
    if (out) return out;
  }
  if ((m = RE.trailingMeasure.exec(text))) {
    const n = toNumber(m[2]);
    const out = n === null ? null : result(m[1], formatMeasure(showNumber(m[2]), MEASURES[m[3].toLowerCase()], n));
    if (out) return out;
  }
  if ((m = RE.trailingContainer.exec(text))) {
    const n = toNumber(m[2]);
    const word = m[3].toLowerCase();
    const singular = CONTAINER_SINGULAR[word];
    if (n !== null && n !== 1 && (word !== singular || CONTAINERS[singular] === singular)) {
      const out = result(m[1], formatContainer(showNumber(m[2]), singular, n));
      if (out) return out;
    }
  }
  if ((m = RE.trailingNumber.exec(text))) {
    const n = Number(m[2]);
    const out = n > 0 && n <= 99 && !/^0\d/.test(m[2]) ? result(m[1], String(n)) : null;
    if (out) return out;
  }
  return null;
}

/* ───────────────────────────── Merging ───────────────────────────── */

interface Amount {
  n: number;
  /** '' for a bare count, else a canonical measure or a singular container word. */
  unit: string;
}

const AMOUNT = new RegExp(String.raw`^(?:(\d+)\s?[x×]\s?)?(${NUM})\s?([a-z]*)$`, 'iu');

function readAmount(quantity: string): Amount | null {
  const m = AMOUNT.exec(tidy(quantity));
  if (!m) return null;
  const n = toNumber(m[2]);
  if (n === null) return null;
  const word = m[3].toLowerCase();
  const unit = word === '' ? '' : (MEASURES[word] ?? CONTAINER_SINGULAR[word]);
  if (unit === undefined) return null;
  // "6 pack" is a pack size, not six packs.
  if (word in CONTAINERS && CONTAINERS[word] !== word && n !== 1) return null;
  const times = m[1] ? Number(m[1]) : 1;
  if (times <= 0) return null;
  // "2 x 500g" is a kilo; "2 x 3" is not something we can read.
  if (m[1] && unit === '') return null;
  return { n: n * times, unit };
}

/** Units that convert into each other: unit → [family, size in the family's base unit]. */
const FAMILY = dict<[family: 'mass' | 'volume', factor: number]>({
  mg: ['mass', 0.001],
  g: ['mass', 1],
  kg: ['mass', 1000],
  ml: ['volume', 1],
  cl: ['volume', 10],
  L: ['volume', 1000],
});

function formatAmount(a: Amount): string {
  if (a.unit === '') return formatNumber(a.n);
  if (a.unit in MEASURE_UNITS) return formatMeasure(formatNumber(a.n), a.unit, a.n);
  return formatContainer(formatNumber(a.n), a.unit, a.n);
}
const MEASURE_UNITS = dict<true>({});
for (const unit of Object.values(MEASURES)) MEASURE_UNITS[unit] = true;

function add(a: Amount, b: Amount): Amount | null {
  const fa = FAMILY[a.unit];
  const fb = FAMILY[b.unit];
  if (fa && fb && fa[0] === fb[0]) {
    const total = a.n * fa[1] + b.n * fb[1];
    if (fa[0] === 'mass') return total >= 1000 ? { n: total / 1000, unit: 'kg' } : { n: total, unit: 'g' };
    return total >= 1000 ? { n: total / 1000, unit: 'L' } : { n: total, unit: 'ml' };
  }
  return a.unit === b.unit ? { n: a.n + b.n, unit: a.unit } : null;
}

/**
 * Combine the quantity already on the list with the quantity of a duplicate
 * being added. A blank quantity means "one".
 *
 *   '' + '' → 2        '2' + '' → 3        '500g' + '750g' → 1.25kg
 *   '' + '500g' → 500g '2 tins' + '1 tin' → 3 tins   '2' + '500g' → 2 + 500g
 */
export function mergeQuantity(existing: string, incoming: string): string {
  const a = tidy(existing);
  const b = tidy(incoming);
  const clip = (q: string, fallback: string) => (q.length <= MAX_QUANTITY_LENGTH ? q : fallback);

  if (!a && !b) return '2';
  const amountA = a ? readAmount(a) : { n: 1, unit: '' };
  const amountB = b ? readAmount(b) : { n: 1, unit: '' };

  if (amountA && amountB) {
    const sum = add(amountA, amountB);
    if (sum) return clip(formatAmount(sum), a || b);
    // One side only said "another one" and the other is measured: keep the measurement.
    if (!a) return b;
    if (!b) return a;
  } else {
    if (!a) return b;
    if (!b) return a;
    // Two lots of something we cannot add up: "6 pack" twice is "2 x 6 pack".
    if (a.toLowerCase() === b.toLowerCase()) return /^\d/.test(a) ? clip(`2 x ${a}`, a) : a;
  }
  return clip(`${a} + ${b}`, a);
}
