import { addDays, format, isSameMonth, parseISO, startOfWeek } from 'date-fns';
import type { Allergen, Diet, ExpiryState, FoodFlag, InventoryItem, IsoDate, MealSlot, MemberFoodPrefs, ProposedMeal, RecipeIngredient, ShopSection, StorePlace } from '@homewick/shared';
import { formatStored } from '../../lib/storedDate';

/* ───────── Dates ───────── */

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const todayIso = (): IsoDate => iso(new Date());
export const weekStartFor = (day: IsoDate, weekStartsOn: 0 | 1): IsoDate => iso(startOfWeek(parseISO(day), { weekStartsOn }));
export const plusDays = (day: IsoDate, n: number): IsoDate => iso(addDays(parseISO(day), n));
/** Shopping is worked out for a month at a time: the last day that can be asked for from `from`. */
export const lastShoppingDay = (from: IsoDate): IsoDate => plusDays(from, 31);
export const weekDays = (weekStart: IsoDate): IsoDate[] => Array.from({ length: 7 }, (_v, i) => plusDays(weekStart, i));

/** "7 – 13 December" / "28 December – 3 January". */
export function weekLabel(weekStart: IsoDate): string {
  const from = parseISO(weekStart);
  const to = addDays(from, 6);
  return isSameMonth(from, to) ? `${format(from, 'd')} – ${format(to, 'd MMMM')}` : `${format(from, 'd MMM')} – ${format(to, 'd MMM')}`;
}
export const dayName = (day: IsoDate): string => formatStored(day, 'EEEE');
export const shortDay = (day: IsoDate): string => formatStored(day, 'EEE d');
export const niceDate = (day: IsoDate): string => formatStored(day, 'EEE d MMM');
export const longDate = (day: IsoDate): string => formatStored(day, 'd MMMM yyyy');
/** "Saturday 19 December". */
export const dayAndDate = (day: IsoDate): string => formatStored(day, 'EEEE d MMMM');
/** "Saturday 19 to Friday 25 December" / "Saturday 26 December to Friday 1 January". */
export function daysText(from: IsoDate, to: IsoDate): string {
  const a = parseISO(from);
  const b = parseISO(to);
  return `${format(a, isSameMonth(a, b) ? 'EEEE d' : 'EEEE d MMMM')} to ${format(b, 'EEEE d MMMM')}`;
}

/* ───────── Money, time, amounts ───────── */

export const pounds = (n: number): string => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const roughPounds = (n: number): string => (n >= 10 ? `£${Math.round(n)}` : `£${n.toFixed(2)}`);

export function minutesText(minutes: number | null): string {
  if (minutes === null) return '';
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} hr ${m} min` : `${h} hr`;
}

const FRACTIONS: [number, string][] = [
  [0.25, '¼'],
  [1 / 3, '⅓'],
  [0.5, '½'],
  [2 / 3, '⅔'],
  [0.75, '¾'],
];
function numberText(n: number): string {
  const whole = Math.floor(n + 1e-9);
  const rest = n - whole;
  if (Math.abs(rest) < 0.02) return String(whole);
  if (n < 20) for (const [value, glyph] of FRACTIONS) if (Math.abs(rest - value) < 0.03) return `${whole || ''}${glyph}`;
  return String(Math.round(n * 10) / 10);
}

/** The units that take a plural: every named one the server reads from a recipe line, and cups and pints. */
const PLURALS: Record<string, string> = {
  tin: 'tins', clove: 'cloves', bunch: 'bunches', pinch: 'pinches', handful: 'handfuls', slice: 'slices', pack: 'packs', jar: 'jars',
  rasher: 'rashers', sprig: 'sprigs', stick: 'sticks', knob: 'knobs', sheet: 'sheets', cube: 'cubes', bag: 'bags', pot: 'pots',
  tub: 'tubs', bottle: 'bottles', box: 'boxes', loaf: 'loaves', head: 'heads', bulb: 'bulbs', fillet: 'fillets', piece: 'pieces',
  carton: 'cartons', punnet: 'punnets', sachet: 'sachets', drop: 'drops', dash: 'dashes', splash: 'splashes', squeeze: 'squeezes',
  drizzle: 'drizzles', cup: 'cups', pint: 'pints',
};

/** An ingredient amount for people: "600 g", "1.2 kg", "2 tins", "1½ tbsp", "3". */
export function amountText(quantity: number | null, unit: string): string {
  if (quantity === null) return '';
  let q = quantity;
  let u = unit;
  if (u === 'g' && q >= 1000) [q, u] = [q / 1000, 'kg'];
  else if (u === 'ml' && q >= 1000) [q, u] = [q / 1000, 'l'];
  else if (u === 'kg' && q < 1) [q, u] = [q * 1000, 'g'];
  else if (u === 'l' && q < 1) [q, u] = [q * 1000, 'ml'];
  const metric = u === 'g' || u === 'ml' || u === 'kg' || u === 'l';
  const text = metric ? String(u === 'g' || u === 'ml' ? (q >= 20 ? Math.round(q / 5) * 5 : Math.round(q)) : Math.round(q * 100) / 100) : numberText(q);
  if (!u) return text;
  return `${text} ${q > 1.01 ? (PLURALS[u] ?? u) : u}`;
}

/** One ingredient line, scaled: "1 kg potatoes, peeled". */
export function ingredientText(ing: RecipeIngredient, factor = 1): { amount: string; name: string; note: string } {
  return { amount: amountText(ing.quantity === null ? null : ing.quantity * factor, ing.unit), name: ing.name, note: ing.note };
}

/** "Use by tomorrow" → "use by tomorrow", leaving day and month names alone. */
export const lowerFirst = (text: string): string => text.charAt(0).toLowerCase() + text.slice(1);

/* ───────── Labels ───────── */

export const SLOT_LABEL: Record<MealSlot, string> = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
export const SLOT_ICON: Record<MealSlot, string> = { breakfast: '🥣', lunch: '🥪', dinner: '🍽️' };

export const DIETS: { value: Diet; label: string; hint?: string }[] = [
  { value: 'vegetarian', label: 'Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
  { value: 'pescatarian', label: 'Pescatarian' },
  { value: 'halal', label: 'Halal', hint: 'Only pork and alcohol are flagged, not whether meat is halal.' },
  { value: 'kosher', label: 'Kosher', hint: 'Only pork and shellfish are flagged.' },
  { value: 'gluten-free', label: 'Gluten-free' },
  { value: 'dairy-free', label: 'Dairy-free' },
];
export const DIET_LABEL = Object.fromEntries(DIETS.map((d) => [d.value, d.label])) as Record<Diet, string>;

export const ALLERGENS: { value: Allergen; label: string }[] = [
  { value: 'nuts', label: 'Nuts' },
  { value: 'peanuts', label: 'Peanuts' },
  { value: 'milk', label: 'Milk' },
  { value: 'egg', label: 'Egg' },
  { value: 'gluten', label: 'Gluten (wheat)' },
  { value: 'fish', label: 'Fish' },
  { value: 'crustaceans', label: 'Prawns & crab' },
  { value: 'molluscs', label: 'Mussels & squid' },
  { value: 'soya', label: 'Soya' },
  { value: 'sesame', label: 'Sesame' },
  { value: 'celery', label: 'Celery' },
  { value: 'mustard', label: 'Mustard' },
  { value: 'sulphites', label: 'Sulphites' },
  { value: 'lupin', label: 'Lupin' },
];
export const FLAG_LABEL: Record<FoodFlag, string> = {
  ...(Object.fromEntries(ALLERGENS.map((a) => [a.value, a.label])) as Record<Allergen, string>),
  meat: 'Meat',
  pork: 'Pork',
  alcohol: 'Alcohol',
  honey: 'Honey',
};
export const FLAG_ORDER: FoodFlag[] = [...ALLERGENS.map((a) => a.value), 'meat', 'pork', 'alcohol', 'honey'];

export const SECTIONS: { value: ShopSection; label: string }[] = [
  { value: 'produce', label: 'Fruit & veg' },
  { value: 'meat', label: 'Meat & fish' },
  { value: 'dairy', label: 'Dairy & eggs' },
  { value: 'bakery', label: 'Bakery' },
  { value: 'tins', label: 'Tins & jars' },
  { value: 'cupboard', label: 'Cupboard' },
  { value: 'frozen', label: 'Frozen' },
  { value: 'drinks', label: 'Drinks' },
  { value: 'household', label: 'Household' },
  { value: 'other', label: 'Everything else' },
];

export const PLACES: { value: StorePlace; label: string; icon: string }[] = [
  { value: 'freezer', label: 'Freezer', icon: '🧊' },
  { value: 'fridge', label: 'Fridge', icon: '🥛' },
  { value: 'cupboard', label: 'Cupboard', icon: '🥫' },
];
export const PLACE_LABEL = Object.fromEntries(PLACES.map((p) => [p.value, p.label])) as Record<StorePlace, string>;
export const PLACE_ICON = Object.fromEntries(PLACES.map((p) => [p.value, p.icon])) as Record<StorePlace, string>;

export const COMMON_TAGS = ['quick', 'batch-cook', 'freezer-friendly', 'kid favourite', 'vegetarian', 'vegan', 'one-pot', 'cheap', 'weekend', 'breakfast', 'lunch', 'pudding'];
export const FREE_TEXT_IDEAS = ['Takeaway', 'Leftovers', 'Eating out', 'Freezer dinner', 'Fend for yourselves', 'Picnic tea'];
export const UNITS = ['', 'g', 'kg', 'ml', 'l', 'tsp', 'tbsp', 'tin', 'jar', 'pack', 'clove', 'bunch', 'slice', 'pinch'];

/* ───────── Inventory ───────── */

/**
 * "2 packs of chicken thighs" → 2, pack, chicken thighs; "500g mince" → 500, g, mince; "6 eggs" → 6, eggs.
 * A number must be followed by a space before the name, so "7up" stays a name. The server tidies the unit.
 */
export function splitAmount(text: string): { name: string; quantity: number | null; unit: string } {
  const m = /^(\d+(?:[.,]\d+)?)\s*(kg|g|ml|l|packs?|packets?|tins?|cans?|jars?|bags?|bottles?|box(?:es)?|bunch(?:es)?|loaf|loaves|slices?)?\s+(?:of\s+)?(\S.*)$/i.exec(text.trim());
  if (!m) return { name: text.trim(), quantity: null, unit: '' };
  const quantity = Number(m[1].replace(',', '.'));
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 9999) return { name: text.trim(), quantity: null, unit: '' };
  const name = m[3].trim();
  return { name: name.charAt(0).toUpperCase() + name.slice(1), quantity, unit: (m[2] ?? '').toLowerCase() };
}

export type Tone = 'danger' | 'warning' | 'ok' | 'muted';
export const STATE_TONE: Record<ExpiryState, Tone> = { expired: 'danger', today: 'danger', soon: 'warning', 'past-best': 'warning', ok: 'ok', none: 'muted' };

/** "Use today", "2 days left", "Out of date", "Best before 12 Jan", "Best by about March". */
export function expiryText(item: InventoryItem): string {
  if (item.expiresOn === null || item.daysLeft === null) return item.openedOn ? `Opened ${niceDate(item.openedOn)}` : 'No date';
  const days = item.daysLeft;
  const useBy = item.dateKind === 'use-by';
  if (item.state === 'expired') return days === -1 ? 'Out of date yesterday' : `Out of date ${-days} days ago`;
  if (item.state === 'past-best') return 'Past its best-before';
  if (days === 0) return useBy ? 'Use today' : 'Best before today';
  if (days === 1) return useBy ? 'Use by tomorrow' : 'Best before tomorrow';
  if (days <= 14) return useBy ? `${days} days left` : `Best before ${niceDate(item.expiresOn)}`;
  if (item.dateSuggested) return `Best by about ${format(parseISO(item.expiresOn), 'MMMM')}`;
  return `${useBy ? 'Use by' : 'Best before'} ${format(parseISO(item.expiresOn), days > 300 ? 'd MMM yyyy' : 'd MMM')}`;
}

/* ───────── A picture for a meal (cheerful, and quick for children to read) ───────── */

const EMOJI: [RegExp, string][] = [
  [/pizza/, '🍕'],
  [/spaghetti|pasta|lasagne|macaroni|bolognese|carbonara|noodle/, '🍝'],
  [/curry|korma|masala|dal|dhal/, '🍛'],
  [/soup|stew|casserole|chilli|hotpot/, '🍲'],
  [/burger/, '🍔'],
  [/fajita|taco|burrito|wrap|quesadilla/, '🌮'],
  [/sausage|hot dog/, '🌭'],
  [/fish|salmon|cod|tuna|haddock|prawn/, '🐟'],
  [/chicken|turkey|roast/, '🍗'],
  [/steak|beef|lamb|pork|meat/, '🥩'],
  [/egg|omelette|frittata/, '🍳'],
  [/rice|risotto|stir.?fry/, '🍚'],
  [/salad/, '🥗'],
  [/pie|quiche/, '🥧'],
  [/potato|chips|mash/, '🥔'],
  [/pancake|waffle/, '🥞'],
  [/porridge|cereal|granola/, '🥣'],
  [/toast|sandwich|bagel/, '🥪'],
  [/cake|pudding|crumble|brownie/, '🍰'],
  [/takeaway|take.?away|chippy/, '🥡'],
  [/leftover/, '♻️'],
  [/out |eating out|restaurant|gran|party|picnic/, '🎉'],
  [/bean|lentil|veg|chickpea/, '🥕'],
];
const FOOD: [RegExp, string][] = [
  [/milk|cream|yogh?urt/, '🥛'],
  [/cheese|cheddar|mozzarella|feta/, '🧀'],
  [/butter/, '🧈'],
  [/pepper/, '🫑'],
  [/spinach|lettuce|cabbage|kale|greens|herb|broccoli/, '🥬'],
  [/bread|loaf|roll/, '🍞'],
  [/apple/, '🍎'],
  [/banana/, '🍌'],
  [/carrot/, '🥕'],
  [/tomato/, '🍅'],
  [/onion/, '🧅'],
  [/peas\b/, '🫛'],
  [/mushroom/, '🍄'],
  [/lemon|lime/, '🍋'],
  [/berr/, '🍓'],
  [/ham|bacon/, '🥓'],
];

/** A picture for one food in the kitchen: what it looks like if Homewick can tell, else where it lives (never a milk bottle for spinach). */
export function foodEmoji(name: string, place: StorePlace): string {
  const t = `${name.toLowerCase()} `;
  for (const [pattern, emoji] of FOOD) if (pattern.test(t)) return emoji;
  const meal = mealEmoji(name);
  if (meal !== '🍽️') return meal;
  return place === 'fridge' ? '🍽️' : PLACE_ICON[place];
}

export function mealEmoji(title: string): string {
  const t = `${title.toLowerCase()} `;
  for (const [pattern, emoji] of EMOJI) if (pattern.test(t)) return emoji;
  return '🍽️';
}

/* ───────────────────────────── Editing ───────────────────────────── */

export type PrefsForm = Pick<MemberFoodPrefs, 'diets' | 'allergies' | 'otherAllergies' | 'dislikes' | 'notes'>;

export const prefsForm = (p: MemberFoodPrefs | undefined): PrefsForm => ({
  diets: p?.diets ?? [],
  allergies: p?.allergies ?? [],
  otherAllergies: p?.otherAllergies ?? [],
  dislikes: p?.dislikes ?? [],
  notes: p?.notes ?? '',
});

/**
 * What to send when a preferences sheet is saved: only what was changed in it. A changed list is the latest one with
 * those changes made to it, so something another person added while the sheet was open stays.
 */
export function changedPrefs(opened: PrefsForm, mine: PrefsForm, latest: PrefsForm): Partial<PrefsForm> {
  const out: Partial<PrefsForm> = {};
  const list = <T extends string>(was: T[], now: T[], there: T[]): T[] | undefined => {
    const added = now.filter((x) => !was.includes(x));
    const removed = was.filter((x) => !now.includes(x));
    return added.length || removed.length ? [...new Set([...there.filter((x) => !removed.includes(x)), ...added])] : undefined;
  };
  const diets = list(opened.diets, mine.diets, latest.diets);
  const allergies = list(opened.allergies, mine.allergies, latest.allergies);
  const otherAllergies = list(opened.otherAllergies, mine.otherAllergies, latest.otherAllergies);
  const dislikes = list(opened.dislikes, mine.dislikes, latest.dislikes);
  if (diets) out.diets = diets;
  if (allergies) out.allergies = allergies;
  if (otherAllergies) out.otherAllergies = otherAllergies;
  if (dislikes) out.dislikes = dislikes;
  if (mine.notes !== opened.notes) out.notes = mine.notes;
  return out;
}

/**
 * A proposed week without one of its meals. A leftovers night goes with the night that cooks it; a cook night whose
 * leftovers night goes is for one evening again.
 */
export function withoutMeal(meals: ProposedMeal[], gone: ProposedMeal): ProposedMeal[] {
  return meals
    .filter((m) => !(m.date === gone.date && m.slot === gone.slot) && !(gone.recipeId && m.leftoverOf === gone.recipeId))
    .map((m) =>
      gone.leftoverOf && m.recipeId === gone.leftoverOf
        ? {
            ...m,
            servings: Math.max(1, Math.round(m.servings / 2)),
            estimatedCost: m.estimatedCost === null ? null : Math.round(m.estimatedCost * 50) / 100,
            reason: m.reason.replace(/; cook double so \w+ is leftovers$/, ''),
          }
        : m,
    );
}
