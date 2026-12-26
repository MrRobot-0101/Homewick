/**
 * Quantities and ingredient names: unit families and conversion, merging, friendly formatting,
 * name normalisation, and parsing a free-text ingredient line ("2 tbsp olive oil").
 *
 * Rules that matter:
 * - g/kg (and oz/lb) add up as weight; ml/l/tsp/tbsp (and cups, pints) add up as volume;
 *   bare numbers add up as a count; any other unit ("tin", "clove") only adds to itself.
 * - Amounts in different families are NEVER merged — both are listed.
 */

export type UnitFamily = 'mass' | 'volume' | 'count' | 'other';

interface UnitDef {
  unit: string;
  family: UnitFamily;
  /** Multiplier to the family's base (g or ml). */
  factor: number;
}

const def = (unit: string, family: UnitFamily, factor = 1): UnitDef => ({ unit, family, factor });

const table = <T>(entries: Record<string, T>): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, entries);

const G = def('g', 'mass');
const KG = def('kg', 'mass', 1000);
const ML = def('ml', 'volume');
const L = def('l', 'volume', 1000);
const TSP = def('tsp', 'volume', 5);
const TBSP = def('tbsp', 'volume', 15);
const COUNT = def('', 'count');

/** Every spelling we understand → its unit. */
const UNITS = table<UnitDef>({
  g: G,
  gm: G,
  gr: G,
  gram: G,
  grams: G,
  kg: KG,
  kgs: KG,
  kilo: KG,
  kilos: KG,
  kilogram: KG,
  kilograms: KG,
  mg: def('mg', 'mass', 0.001),
  oz: def('oz', 'mass', 28.35),
  ounce: def('oz', 'mass', 28.35),
  ounces: def('oz', 'mass', 28.35),
  lb: def('lb', 'mass', 453.6),
  lbs: def('lb', 'mass', 453.6),
  pound: def('lb', 'mass', 453.6),
  pounds: def('lb', 'mass', 453.6),
  ml: ML,
  mls: ML,
  millilitre: ML,
  millilitres: ML,
  milliliter: ML,
  milliliters: ML,
  cl: def('cl', 'volume', 10),
  dl: def('dl', 'volume', 100),
  l: L,
  ltr: L,
  litre: L,
  litres: L,
  liter: L,
  liters: L,
  tsp: TSP,
  tsps: TSP,
  teaspoon: TSP,
  teaspoons: TSP,
  tbsp: TBSP,
  tbsps: TBSP,
  tbs: TBSP,
  tablespoon: TBSP,
  tablespoons: TBSP,
  dsp: def('dsp', 'volume', 10),
  dessertspoon: def('dsp', 'volume', 10),
  dessertspoons: def('dsp', 'volume', 10),
  cup: def('cup', 'volume', 240),
  cups: def('cup', 'volume', 240),
  pint: def('pint', 'volume', 568),
  pints: def('pint', 'volume', 568),
  pt: def('pint', 'volume', 568),
  x: COUNT,
  each: COUNT,
  whole: COUNT,
});

/** Named units that only ever add to themselves: singular → plural. */
const NAMED = table<string>({
  tin: 'tins',
  clove: 'cloves',
  bunch: 'bunches',
  pinch: 'pinches',
  handful: 'handfuls',
  slice: 'slices',
  pack: 'packs',
  jar: 'jars',
  rasher: 'rashers',
  sprig: 'sprigs',
  stick: 'sticks',
  knob: 'knobs',
  sheet: 'sheets',
  cube: 'cubes',
  bag: 'bags',
  pot: 'pots',
  tub: 'tubs',
  bottle: 'bottles',
  loaf: 'loaves',
  head: 'heads',
  bulb: 'bulbs',
  fillet: 'fillets',
  piece: 'pieces',
  carton: 'cartons',
  punnet: 'punnets',
  sachet: 'sachets',
  drop: 'drops',
  dash: 'dashes',
  splash: 'splashes',
  squeeze: 'squeezes',
  drizzle: 'drizzles',
});
const NAMED_ALIASES = table<string>({ can: 'tin', cans: 'tin', packet: 'pack', packets: 'pack', pkt: 'pack', pkts: 'pack', pcs: 'piece' });
for (const [singular, plural] of Object.entries(NAMED)) {
  NAMED_ALIASES[singular] = singular;
  NAMED_ALIASES[plural] = singular;
}

/** The unit behind a spelling, or null when it is not a unit we know. */
export function lookupUnit(raw: string): UnitDef | null {
  const key = raw.trim().toLowerCase().replace(/\.$/, '');
  if (key === '') return COUNT;
  const known = UNITS[key];
  if (known) return known;
  const named = NAMED_ALIASES[key];
  if (named) return def(named, 'other');
  return null;
}

/** Canonical spelling of a unit: "Grams" → "g", "cans" → "tin", "" for a count. Unknown words are kept, lower-cased. */
export function canonUnit(raw: string): string {
  const found = lookupUnit(raw);
  if (found) return found.unit;
  return raw.trim().toLowerCase().slice(0, 20);
}

export interface BaseAmount {
  family: UnitFamily;
  /** In g (mass), ml (volume), items (count) or the unit itself (other). */
  amount: number;
  /** For `other`: the unit. For the rest: "g", "ml" or "". */
  unit: string;
}

/** Convert to the family's base unit so amounts can be added and compared. */
export function toBase(quantity: number, unit: string): BaseAmount {
  const u = lookupUnit(unit) ?? def(canonUnit(unit), 'other');
  if (u.family === 'mass') return { family: 'mass', amount: quantity * u.factor, unit: 'g' };
  if (u.family === 'volume') return { family: 'volume', amount: quantity * u.factor, unit: 'ml' };
  if (u.family === 'count') return { family: 'count', amount: quantity, unit: '' };
  return { family: 'other', amount: quantity, unit: u.unit };
}

const isSpoon = (unit: string): boolean => {
  const u = lookupUnit(unit);
  return !!u && (u.unit === 'tsp' || u.unit === 'tbsp' || u.unit === 'dsp');
};

const FRACTIONS: [number, string][] = [
  [0.25, '¼'],
  [1 / 3, '⅓'],
  [0.5, '½'],
  [2 / 3, '⅔'],
  [0.75, '¾'],
];

/** "1½", "0.3", "12" — fractions for the kitchen-friendly ones, otherwise up to two decimals. */
export function formatNumber(n: number, fractions = true): string {
  if (!Number.isFinite(n)) return '';
  const whole = Math.floor(n + 1e-9);
  const rest = n - whole;
  if (Math.abs(rest) < 0.02) return String(whole);
  if (fractions && n < 20) {
    for (const [value, glyph] of FRACTIONS) if (Math.abs(rest - value) < 0.02) return `${whole || ''}${glyph}`;
  }
  return String(Math.round(n * 100) / 100);
}

const round = (n: number, step: number): number => Math.round(n / step) * step;

/** A quantity as people would write it: "600 g", "1.2 kg", "2 tins", "1½ tbsp", "3". */
export function formatQuantity(quantity: number | null, unit: string): string {
  if (quantity === null || !Number.isFinite(quantity)) return '';
  const u = lookupUnit(unit);
  if (!u) return `${formatNumber(quantity)} ${unit}`.trim();
  if (u.family === 'count') return formatNumber(quantity);
  if (u.family === 'other') {
    const plural = quantity > 1 + 1e-9 ? (NAMED[u.unit] ?? `${u.unit}s`) : u.unit;
    return `${formatNumber(quantity)} ${plural}`;
  }
  if (u.unit === 'g' || u.unit === 'ml') {
    if (quantity >= 1000) return `${formatNumber(Math.round(quantity / 10) / 100, false)} ${u.unit === 'g' ? 'kg' : 'l'}`;
    return `${formatNumber(quantity >= 20 ? Math.round(quantity) : Math.round(quantity * 10) / 10, false)} ${u.unit}`;
  }
  if (u.unit === 'kg' || u.unit === 'l') return `${formatNumber(Math.round(quantity * 100) / 100, false)} ${u.unit}`;
  const spoon = u.unit === 'tsp' || u.unit === 'tbsp' || u.unit === 'dsp';
  const text = formatNumber(spoon ? round(quantity, 0.25) || quantity : quantity);
  const plural = (u.unit === 'cup' || u.unit === 'pint') && quantity > 1 + 1e-9 ? `${u.unit}s` : u.unit;
  return `${text} ${plural}`;
}

/** A base amount back in a sensible unit for a shopping list. `spoons` keeps small volumes in tsp/tbsp. */
export function fromBase(base: BaseAmount, spoons = false): { quantity: number; unit: string } {
  if (base.family === 'mass') return base.amount >= 1000 ? { quantity: Math.round(base.amount / 10) / 100, unit: 'kg' } : { quantity: Math.round(base.amount * 10) / 10, unit: 'g' };
  if (base.family === 'volume') {
    if (spoons && base.amount < 90) return base.amount >= 15 ? { quantity: round(base.amount / 15, 0.25), unit: 'tbsp' } : { quantity: round(base.amount / 5, 0.25) || base.amount / 5, unit: 'tsp' };
    return base.amount >= 1000 ? { quantity: Math.round(base.amount / 10) / 100, unit: 'l' } : { quantity: Math.round(base.amount * 10) / 10, unit: 'ml' };
  }
  return { quantity: Math.round(base.amount * 100) / 100, unit: base.unit };
}

/** Scale a recipe quantity, keeping it readable (no 0.3333333). */
export function scaleQuantity(quantity: number | null, factor: number): number | null {
  if (quantity === null) return null;
  const scaled = quantity * factor;
  return Math.round(scaled * 1000) / 1000;
}

/* ───────────────────────────── Merging ───────────────────────────── */

export interface Amount {
  quantity: number | null;
  unit: string;
}

export interface MergedAmount extends BaseAmount {
  /** True when every contribution was a spoon measure. */
  spoons: boolean;
}

/**
 * Add amounts up. Compatible units are merged; incompatible ones stay separate (one entry each).
 * Amounts with no quantity ("some salt") are counted in `unmeasured`.
 */
export function mergeAmounts(amounts: Amount[]): { merged: MergedAmount[]; unmeasured: number } {
  const merged: MergedAmount[] = [];
  let unmeasured = 0;
  for (const a of amounts) {
    if (a.quantity === null || !Number.isFinite(a.quantity) || a.quantity <= 0) {
      unmeasured++;
      continue;
    }
    const base = toBase(a.quantity, a.unit);
    const spoon = isSpoon(a.unit);
    const twin = merged.find((m) => m.family === base.family && m.unit === base.unit);
    if (twin) {
      twin.amount += base.amount;
      twin.spoons = twin.spoons && spoon;
    } else merged.push({ ...base, spoons: spoon });
  }
  return { merged, unmeasured };
}

/* ───────────────────────────── Names ───────────────────────────── */

const IRREGULAR = table<string>({
  loaves: 'loaf',
  leaves: 'leaf',
  halves: 'half',
  chillies: 'chilli',
  chilies: 'chilli',
  chilis: 'chilli',
  chili: 'chilli',
  chillis: 'chilli',
  yogurt: 'yoghurt',
  yogurts: 'yoghurt',
  yoghurts: 'yoghurt',
  houmous: 'hummus',
  humous: 'hummus',
  soy: 'soya',
  mayo: 'mayonnaise',
  spaghetti: 'spaghetti',
  couscous: 'couscous',
  hummus: 'hummus',
  asparagus: 'asparagus',
  molasses: 'molasses',
  swiss: 'swiss',
  citrus: 'citrus',
  lasagne: 'lasagne',
  lasagna: 'lasagne',
  aubergines: 'aubergine',
  courgettes: 'courgette',
  mangetout: 'mangetout',
});

/** Reduce a lower-case word to a plural-insensitive token ("tomatoes" → "tomato", "berries" → "berry"). */
export function stem(word: string): string {
  const irregular = IRREGULAR[word];
  if (irregular) return irregular;
  let w = word;
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) {
    if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
    else if (w.length > 5 && w.endsWith('oes')) w = w.slice(0, -2);
    else if (/(?:ch|sh|ss|x|zz)es$/.test(w)) w = w.slice(0, -2);
    else w = w.slice(0, -1);
  }
  return w;
}

/** Lower-case word tokens, accents and punctuation removed, plurals folded. */
export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map(stem);
}

/** Key for "the same ingredient" when merging lines: "Red Onions" and "red onion" meet. */
export const nameKey = (name: string): string => tokens(name).join(' ');

/** Words that describe an ingredient without changing what it is, for matching against the inventory and prices. */
const DESCRIPTORS = new Set(
  `fresh frozen dried dry large small medium big little chopped sliced diced grated whole baby new ripe cooked raw mixed
   skinless boneless lean extra virgin unsalted salted plain mature mild strong free range organic finely roughly thinly
   peeled crushed minced ground tinned canned tin can of the a an and or to taste good quality semi skimmed skimmed full fat
   low reduced light smoked unsmoked thick thin cut pack packet bag bunch floury waxy easy cook quick ready red white brown
   british scottish welsh english jar bottle carton tub pot loaf piece fillet`.split(/\s+/),
);

/** Looser key: descriptors dropped, so "frozen peas" matches "peas" and "red onion" matches "onions". */
export function matchKey(name: string): string {
  const all = tokens(name);
  // Tinned tomatoes are not fresh tomatoes, whatever the tin says on the front.
  if (all.includes('tomato') && all.some((t) => t === 'chopped' || t === 'tinned' || t === 'canned' || t === 'tin' || t === 'plum')) return 'chopped tomato';
  const core = all.filter((t) => !DESCRIPTORS.has(t) && !/^\d/.test(t));
  return (core.length ? core : all).join(' ');
}

/**
 * Stricter key for "is this already in the house?": like `matchKey`, but colour, ground, smoked,
 * fresh, dried and cooked stay, because they are different foods to buy — ground ginger is not fresh
 * ginger, red wine is not white wine, smoked salmon is not a salmon fillet, a pepper is not a red one.
 */
const STOCK_KEEPS = new Set(['fresh', 'dried', 'dry', 'ground', 'smoked', 'unsmoked', 'red', 'white', 'brown', 'cooked', 'raw']);
export function stockKey(name: string): string {
  const all = tokens(name);
  if (all.includes('tomato') && all.some((t) => t === 'chopped' || t === 'tinned' || t === 'canned' || t === 'tin' || t === 'plum')) return 'chopped tomato';
  const core = all.filter((t) => (STOCK_KEEPS.has(t) || !DESCRIPTORS.has(t)) && !/^\d/.test(t)).map((t) => (t === 'dry' ? 'dried' : t));
  return (core.length ? core : all).join(' ');
}

/** True when `phrase` appears in `text` as whole (stemmed) words. */
export function containsPhrase(text: string, phrase: string): boolean {
  const hay = ` ${tokens(text).join(' ')} `;
  const needle = tokens(phrase).join(' ');
  return needle !== '' && hay.includes(` ${needle} `);
}

/* ───────────────────────────── Parsing an ingredient line ───────────────────────────── */

export interface ParsedLine {
  quantity: number | null;
  unit: string;
  name: string;
  note: string;
  optional: boolean;
}

const GLYPHS: Record<string, string> = { '½': '1/2', '⅓': '1/3', '⅔': '2/3', '¼': '1/4', '¾': '3/4', '⅛': '1/8', '⅜': '3/8', '⅝': '5/8', '⅞': '7/8', '⅕': '1/5', '⅙': '1/6' };
const WORD_NUMBERS = table<number>({ a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, half: 0.5, dozen: 12 });
const FILLER = new Set(['heaped', 'level', 'rounded', 'scant', 'generous', 'good']);

function number(text: string): number | null {
  const mixed = /^(\d+)\s+(\d+)\/(\d+)$/.exec(text);
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]);
  const fraction = /^(\d+)\/(\d+)$/.exec(text);
  if (fraction) return Number(fraction[2]) === 0 ? null : Number(fraction[1]) / Number(fraction[2]);
  // "1,000" is a thousand; "1,5" is one and a half.
  const n = Number(/^[1-9]\d{0,2}(,\d{3})+$/.test(text) ? text.replace(/,/g, '') : text.replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

const AMOUNT = String.raw`(?:\d{1,5}\s\d{1,3}\/\d{1,3}|\d{1,5}\/\d{1,3}|\d{1,5}(?:[.,]\d{1,3})?)`;
const MEASURE = String.raw`(?:fl\.?\s?oz|kg|g|mg|oz|lbs?|ml|cl|litres?|l|pints?|pt|cups?|tbsp|tsp|cm|mm|inch(?:es)?|in)(?![a-z])\.?`;
/** "450g/1lb": the same amount said twice. The first is kept; the second goes to the note. */
const SAID_TWICE = new RegExp(String.raw`(${AMOUNT}\s?${MEASURE})((?:\s?\/\s?${AMOUNT}\s?${MEASURE}(?:\s${AMOUNT}\s?oz(?![a-z]))?){1,3})`, 'i');
/** "5cm piece ginger": the number is how big the piece is, not how many. */
const SIZED_PIECE = new RegExp(String.raw`^(${AMOUNT}(?:\s?(?:-|–|to)\s?${AMOUNT})?\s?(?:cm|mm|inch(?:es)?)(?![a-z]))[\s-]?(?:(piece|knob|chunk|stick)s?(?![a-z])\s?)?`, 'i');

/** Best-effort split of "2 tbsp olive oil" / "1 x 400g tin chopped tomatoes" / "salt and pepper" — the person can correct it. */
export function parseIngredientLine(raw: string): ParsedLine {
  // Cut first, and only linear patterns: a pasted or imported line can be anything.
  let text = raw
    .slice(0, 300)
    .replace(/<[^<>]*>/g, ' ')
    .replace(/[   ]/g, ' ')
    .replace(/^[\s\-–•*·]+/, '')
    .replace(/[½⅓⅔¼¾⅛⅜⅝⅞⅕⅙]/g, (g) => ` ${GLYPHS[g]}`)
    .replace(/(\d)\s+(\d+\/\d+)/, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

  let optional = false;
  text = text.replace(/\(?\boptional\b\)?,?/i, () => {
    optional = true;
    return ' ';
  });

  const notes: string[] = [];
  // Parentheses hold sizes and asides: "1 (400g) tin tomatoes", "butter (softened)".
  text = text.replace(/\(([^()]*)\)/g, (_m, inner: string) => {
    if (inner.trim()) notes.push(inner.trim());
    return ' ';
  });
  text = text.replace(/\s+/g, ' ').trim();

  const prefix = /^(juice and zest|zest and juice|juice|zest) of\s+/i.exec(text);
  if (prefix) {
    notes.unshift(`${prefix[1].toLowerCase()} only`);
    text = text.slice(prefix[0].length);
  }

  let quantity: number | null = null;
  let unit = '';

  text = text.replace(SAID_TWICE, (_m, first: string, rest: string) => {
    notes.push(rest.replace(/^\s?\/\s?/, '').trim());
    return first;
  });
  const sizedPiece = SIZED_PIECE.exec(text);
  if (sizedPiece) {
    const word = sizedPiece[2]?.toLowerCase();
    notes.unshift(sizedPiece[1].replace(/\s+/g, ''));
    quantity = 1;
    unit = word ? (NAMED_ALIASES[word] ?? 'piece') : '';
    text = text.slice(sizedPiece[0].length);
  }

  const lead = sizedPiece ? null : /^(\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?)(?:\s*(?:-|–|to)\s*(?:\d+\s+\d+\/\d+|\d+\/\d+|\d+(?:[.,]\d+)?))?\s*/.exec(text);
  if (lead) {
    quantity = number(lead[1]);
    text = text.slice(lead[0].length);
  } else if (!sizedPiece) {
    const word = /^([a-z]+)\s+(a\s+|an\s+)?/i.exec(text);
    const value = word ? WORD_NUMBERS[word[1].toLowerCase()] : undefined;
    // "a pinch of salt", "half a lemon", "two onions" — but not "apple" or "a" on its own.
    if (word && value !== undefined && text.length > word[0].length) {
      quantity = value;
      text = text.slice(word[0].length);
    }
  }

  if (quantity !== null && !sizedPiece) {
    // "1 x 400g tin chopped tomatoes": the size goes to the note, the container is the unit.
    const sized = /^(?:x\s*)?(\d+(?:[.,]\d+)?\s*(?:g|kg|ml|l|cl|oz|lb))\s+([a-z]+)\b\s*/i.exec(text);
    const container = sized ? NAMED_ALIASES[sized[2].toLowerCase()] : undefined;
    if (sized && container) {
      unit = container;
      notes.unshift(sized[1].replace(/\s+/g, ''));
      text = text.slice(sized[0].length);
    } else {
      text = text.replace(/^x\s+/i, '');
      let words = text.split(' ');
      while (words.length > 1 && FILLER.has(words[0].toLowerCase())) {
        notes.push(words[0].toLowerCase());
        words = words.slice(1);
      }
      // Units glued to the number were split off by the regex above ("400g" → "g …").
      const first = words[0]?.toLowerCase().replace(/\.$/, '') ?? '';
      const two = `${first} ${words[1]?.toLowerCase() ?? ''}`;
      if (two === 'fl oz' && words.length > 2) {
        quantity = quantity * 28.4;
        unit = 'ml';
        words = words.slice(2);
      } else if (first && words.length > 1 && first !== 'x') {
        const found = UNITS[first] ?? (NAMED_ALIASES[first] ? def(NAMED_ALIASES[first], 'other') : null);
        // "2 cloves" is a spice; "2 cloves garlic" / "2 cloves of garlic" is a unit. Any unit needs a name after it.
        const packaging = found && found.family !== 'other' && found.family !== 'count' && words.length > 2 ? NAMED_ALIASES[words[1].toLowerCase()] : undefined;
        if (found && packaging) {
          // "400g tin chopped tomatoes" is one tin; the size is a note.
          notes.unshift(`${formatNumber(quantity, false)}${found.unit}`);
          quantity = 1;
          unit = packaging;
          words = words.slice(2);
        } else if (found) {
          unit = found.unit;
          words = words.slice(1);
        }
      }
      text = words.join(' ');
    }
  }

  text = text.replace(/^of\s+/i, '').trim();
  const comma = text.indexOf(',');
  if (comma > 0) {
    notes.push(text.slice(comma + 1).trim());
    text = text.slice(0, comma);
  }
  const name = text.replace(/\s+/g, ' ').trim();
  if (!name) return { quantity: null, unit: '', name: raw.trim().slice(0, 120), note: '', optional };
  return {
    quantity: quantity !== null && quantity > 0 ? Math.round(quantity * 1000) / 1000 : null,
    unit,
    name: name.slice(0, 120),
    note: notes.filter(Boolean).join(', ').slice(0, 200),
    optional,
  };
}
