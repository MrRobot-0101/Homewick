import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AgendaItem,
  FoodFlag,
  ApplyPlanResult,
  CostItem,
  InventoryItem,
  MealSettings,
  MealWeek,
  MealsToday,
  MemberFoodPrefs,
  PlannedMeal,
  PlanningContext,
  PlanProposal,
  Recipe,
  RecipeImportResult,
  RecipeSummary,
  ShoppingLine,
  ShoppingPlan,
  UseItUp,
} from '@homewick/shared';
import { createTestApp, type TestApp, TEST_PIN } from '../../test/helpers.js';
import { guessSection, ROUGH_PRICES, STARTER_RECIPES, storageLife } from './data.js';
import { clashes, detectFlags, inspectRecipe, inspectTitle, unsuitable, withCorrections, type Dish } from './flags.js';
import { assertPublicUrl, durationMinutes, extractRecipe, importRecipe, isPrivateAddress } from './importer.js';
import { runMealNudges } from './index.js';
import { expiryReminders, expiryState, MAX_ITEMS } from './inventory.js';
import { MAX_OPEN_REQUESTS, REQUEST_NOTICES_AN_HOUR } from './plan.js';
import { proposeWeek, runsOut, seeded, type PlannerInput } from './planner.js';
import { createPriceBook } from './prices.js';
import { inTermsOf, roundToBuy, weekStartOf } from './shopping.js';
import { mealsState } from './state.js';
import { formatQuantity, matchKey, mergeAmounts, nameKey, parseIngredientLine, scaleQuantity, toBase } from './units.js';

/* ──────────────────────────────── Test plumbing ─────────────────────────────── */

// Monday 7 December 2026, 10:00 in London (GMT).
const NOW = '2026-12-07T10:00:00.000Z';
const MON = '2026-12-07';
const day = (offset: number): string => {
  const d = new Date(`${MON}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
async function as<T = any>(t: TestApp, cookie: string, method: Method, url: string, body?: unknown) {
  const res = await t.app.inject({ method, url, headers: { cookie }, ...(body !== undefined ? { payload: body as object } : {}) });
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    parsed = res.body;
  }
  return { status: res.statusCode, body: parsed as T };
}

async function displayCookie(t: TestApp): Promise<string> {
  return (await t.pairDisplay('Kitchen')).cookie;
}

type Sent = { kind: string; title: string; body: string; url: string; memberIds?: string[]; dedupeKey?: string };
function stubNotify(t: TestApp) {
  const send = vi.fn(async (_input: Sent) => undefined);
  t.app.services.notify = { send: send as never };
  return send;
}

const setClock = (t: TestApp, iso: string) => {
  mealsState(t.app).now = () => new Date(iso);
};

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
  setClock(t, NOW);
});
afterEach(async () => {
  await t.close();
});

const ing = (quantity: number | null, unit: string, name: string, extra: Record<string, unknown> = {}) => ({ quantity, unit, name, ...extra });

async function addRecipe(input: Record<string, unknown>): Promise<Recipe> {
  const res = await t.api<Recipe>('POST', '/api/meals/recipes', input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
async function addStarters(keys?: string[]): Promise<Map<string, Recipe>> {
  const res = await t.api<Recipe[]>('POST', '/api/meals/starter-recipes/add', keys ? { keys } : {});
  expect(res.status).toBe(200);
  return new Map(res.body.map((r) => [r.starterKey!, r]));
}
async function plan(input: Record<string, unknown>): Promise<PlannedMeal> {
  const res = await t.api<PlannedMeal>('PUT', '/api/meals/plan', input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
async function stock(input: Record<string, unknown>): Promise<InventoryItem> {
  const res = await t.api<InventoryItem>('POST', '/api/meals/inventory', input);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
}
const shopping = async (from = MON, to = day(6)) => (await t.api<ShoppingPlan>('GET', `/api/meals/shopping?from=${from}&to=${to}`)).body;
const lines = (s: ShoppingPlan): ShoppingLine[] => s.sections.flatMap((x) => x.lines);
const line = (s: ShoppingPlan, name: string): ShoppingLine => {
  const found = lines(s).filter((l) => l.name.toLowerCase() === name.toLowerCase());
  expect(found, `one line for ${name}`).toHaveLength(1);
  return found[0];
};

/* ──────────────────────────────── Units ─────────────────────────────── */

describe('quantities and ingredient lines', () => {
  it('parses the usual ways people write ingredients', () => {
    expect(parseIngredientLine('2 tbsp olive oil')).toMatchObject({ quantity: 2, unit: 'tbsp', name: 'olive oil' });
    expect(parseIngredientLine('400g chicken thighs, skin on')).toMatchObject({ quantity: 400, unit: 'g', name: 'chicken thighs', note: 'skin on' });
    expect(parseIngredientLine('1.5kg potatoes')).toMatchObject({ quantity: 1.5, unit: 'kg', name: 'potatoes' });
    expect(parseIngredientLine('1 ½ tsp ground cumin')).toMatchObject({ quantity: 1.5, unit: 'tsp', name: 'ground cumin' });
    expect(parseIngredientLine('½ lemon')).toMatchObject({ quantity: 0.5, unit: '', name: 'lemon' });
    expect(parseIngredientLine('2-3 carrots, peeled')).toMatchObject({ quantity: 2, unit: '', name: 'carrots', note: 'peeled' });
    expect(parseIngredientLine('1 x 400g tin chopped tomatoes')).toMatchObject({ quantity: 1, unit: 'tin', name: 'chopped tomatoes', note: '400g' });
    expect(parseIngredientLine('400g tin chopped tomatoes')).toMatchObject({ quantity: 1, unit: 'tin', name: 'chopped tomatoes', note: '400g' });
    expect(parseIngredientLine('2 cans of kidney beans (drained)')).toMatchObject({ quantity: 2, unit: 'tin', name: 'kidney beans', note: 'drained' });
    expect(parseIngredientLine('2 cloves of garlic, crushed')).toMatchObject({ quantity: 2, unit: 'clove', name: 'garlic', note: 'crushed' });
    expect(parseIngredientLine('a pinch of salt')).toMatchObject({ quantity: 1, unit: 'pinch', name: 'salt' });
    expect(parseIngredientLine('450g/1lb potatoes')).toMatchObject({ quantity: 450, unit: 'g', name: 'potatoes', note: '1lb' });
    expect(parseIngredientLine('450 g / 1 lb potatoes')).toMatchObject({ quantity: 450, unit: 'g', name: 'potatoes', note: '1 lb' });
    expect(parseIngredientLine('150ml/5fl oz double cream')).toMatchObject({ quantity: 150, unit: 'ml', name: 'double cream', note: '5fl oz' });
    expect(parseIngredientLine('400g/14oz tin chopped tomatoes')).toMatchObject({ quantity: 1, unit: 'tin', name: 'chopped tomatoes' });
    expect(parseIngredientLine('1,000g flour')).toMatchObject({ quantity: 1000, unit: 'g', name: 'flour' });
    expect(parseIngredientLine('1,5kg potatoes')).toMatchObject({ quantity: 1.5, unit: 'kg', name: 'potatoes' });
    expect(parseIngredientLine('5cm piece ginger')).toMatchObject({ quantity: 1, unit: 'piece', name: 'ginger', note: '5cm' });
    expect(parseIngredientLine('5cm/2in piece of ginger')).toMatchObject({ quantity: 1, unit: 'piece', name: 'ginger' });
    expect(parseIngredientLine('3cm cinnamon stick')).toMatchObject({ quantity: 1, unit: '', name: 'cinnamon stick', note: '3cm' });
    expect(parseIngredientLine('half a cucumber')).toMatchObject({ quantity: 0.5, unit: '', name: 'cucumber' });
    expect(parseIngredientLine('Juice of 1 lime')).toMatchObject({ quantity: 1, unit: '', name: 'lime', note: 'juice only' });
    expect(parseIngredientLine('200 ml milk')).toMatchObject({ quantity: 200, unit: 'ml', name: 'milk' });
    expect(parseIngredientLine('1 large onion')).toMatchObject({ quantity: 1, unit: '', name: 'large onion' });
    expect(parseIngredientLine('Parmesan, to serve (optional)')).toMatchObject({ quantity: null, name: 'Parmesan', optional: true });
  });

  it('leaves what it cannot read as a name with no amount, never losing the text', () => {
    expect(parseIngredientLine('salt and pepper')).toMatchObject({ quantity: null, unit: '', name: 'salt and pepper' });
    expect(parseIngredientLine('apple')).toMatchObject({ quantity: null, name: 'apple' });
    // "2 cloves" is the spice, not two of nothing.
    expect(parseIngredientLine('2 cloves')).toMatchObject({ quantity: 2, unit: '', name: 'cloves' });
  });

  it('merges compatible units and never merges incompatible ones', () => {
    const mass = mergeAmounts([
      { quantity: 500, unit: 'g' },
      { quantity: 1.2, unit: 'kg' },
    ]);
    expect(mass.merged).toHaveLength(1);
    expect(mass.merged[0]).toMatchObject({ family: 'mass', amount: 1700 });

    const volume = mergeAmounts([
      { quantity: 1, unit: 'tbsp' },
      { quantity: 2, unit: 'tsp' },
      { quantity: 0.25, unit: 'l' },
    ]);
    expect(volume.merged).toEqual([{ family: 'volume', amount: 275, unit: 'ml', spoons: false }]);

    const mixed = mergeAmounts([
      { quantity: 2, unit: '' },
      { quantity: 300, unit: 'g' },
      { quantity: 1, unit: 'x' },
      { quantity: 2, unit: 'tin' },
      { quantity: 1, unit: 'jar' },
      { quantity: null, unit: '' },
    ]);
    expect(mixed.merged.map((m) => [m.family, m.unit, m.amount])).toEqual([
      ['count', '', 3],
      ['mass', 'g', 300],
      ['other', 'tin', 2],
      ['other', 'jar', 1],
    ]);
    expect(mixed.unmeasured).toBe(1);
  });

  it('writes amounts the way a shopping list would', () => {
    expect(formatQuantity(600, 'g')).toBe('600 g');
    expect(formatQuantity(1700, 'g')).toBe('1.7 kg');
    expect(formatQuantity(1.5, 'tbsp')).toBe('1½ tbsp');
    expect(formatQuantity(2, 'tin')).toBe('2 tins');
    expect(formatQuantity(1, 'tin')).toBe('1 tin');
    expect(formatQuantity(3, '')).toBe('3');
    expect(formatQuantity(0.5, '')).toBe('½');
    expect(formatQuantity(null, 'g')).toBe('');
    expect(scaleQuantity(1, 1 / 3)).toBe(0.333);
    expect(toBase(2, 'tbsp')).toEqual({ family: 'volume', amount: 30, unit: 'ml' });
  });

  it('knows which names are the same ingredient', () => {
    expect(nameKey('Red Onions')).toBe(nameKey('red onion'));
    expect(matchKey('frozen peas')).toBe(matchKey('Peas'));
    expect(matchKey('red onion')).toBe(matchKey('onions'));
    expect(matchKey('coconut milk')).not.toBe(matchKey('milk'));
    expect(matchKey('chicken thighs')).not.toBe(matchKey('chicken breast'));
    expect(matchKey('tinned tomatoes')).toBe(matchKey('chopped tomatoes'));
    expect(matchKey('chopped tomatoes')).not.toBe(matchKey('tomatoes'));
    expect(matchKey('black pepper')).not.toBe(matchKey('red pepper'));
  });

  it('guesses the shop section, longest phrase first', () => {
    expect(guessSection('red onions')).toBe('produce');
    expect(guessSection('chicken stock cube')).toBe('cupboard');
    expect(guessSection('chicken thighs')).toBe('meat');
    expect(guessSection('chopped tomatoes')).toBe('tins');
    expect(guessSection('coconut milk')).toBe('tins');
    expect(guessSection('semi-skimmed milk')).toBe('dairy');
    expect(guessSection('frozen peas')).toBe('frozen');
    expect(guessSection('tortilla wraps')).toBe('bakery');
    expect(guessSection('unobtainium')).toBe('other');
  });
});

/* ──────────────────────────────── Allergens & diets ─────────────────────────────── */

describe('what a dish contains', () => {
  it('spots allergens in ingredient names', () => {
    expect(detectFlags(['butter', 'plain flour', 'eggs'])).toEqual(['gluten', 'egg', 'milk']);
    expect(detectFlags(['cashew nuts'])).toEqual(['nuts']);
    expect(detectFlags(['peanut butter'])).toEqual(['peanuts']);
    expect(detectFlags(['king prawns', 'soy sauce', 'sesame oil'])).toEqual(['gluten', 'crustaceans', 'sesame', 'soya']);
    // UK sausages have rusk (gluten) and a preservative (sulphites).
    expect(detectFlags(['pork sausages'])).toEqual(['gluten', 'sulphites', 'meat', 'pork']);
    // Anchovies, and malt vinegar from barley.
    expect(detectFlags(['Worcestershire sauce'])).toEqual(['gluten', 'fish']);
    expect(detectFlags(['white wine'])).toEqual(['sulphites', 'alcohol']);
  });

  it('is not fooled by look-alikes', () => {
    expect(detectFlags(['coconut milk', 'butternut squash', 'butter beans', 'nutmeg', 'coconut'])).toEqual([]);
    expect(detectFlags(['oat milk'])).toEqual(['gluten']);
    expect(detectFlags(['vegetarian sausages'])).toEqual(['gluten', 'sulphites']);
    expect(detectFlags(['vegan cheese', 'gluten-free pasta', 'dairy-free spread'])).toEqual([]);
    expect(detectFlags(['kidney beans', 'water chestnuts', 'eggplant'])).toEqual([]);
    // Wine vinegar has sulphites but no alcohol to speak of.
    expect(detectFlags(['white wine vinegar'])).toEqual(['sulphites']);
    expect(detectFlags(['rice noodles', 'cornflour'])).toEqual([]);
  });

  /* The independent review's examples, word for word. A miss here is an allergy Homewick stays quiet about. */
  const mustFlag: [string, FoodFlag][] = [
    ['peanut butter', 'peanuts'], ['walnuts', 'nuts'], ['cashew nuts', 'nuts'], ['pine nuts', 'nuts'], ['ground almonds', 'nuts'], ['chestnuts', 'nuts'],
    ['Nutella', 'nuts'], ['Nutella', 'milk'], ['korma paste', 'nuts'], ['amaretti biscuits', 'nuts'], ['macaroons', 'nuts'], ['nougat', 'nuts'], ['marzipan', 'nuts'], ['praline', 'nuts'], ['pesto', 'nuts'],
    ['monkfish', 'fish'], ['swordfish steaks', 'fish'], ['catfish', 'fish'], ['halibut', 'fish'], ['seabass fillets', 'fish'], ['sea bass', 'fish'], ['sea bream', 'fish'], ['pilchards', 'fish'],
    ['Worcester sauce', 'fish'], ['Worcestershire sauce', 'fish'], ['caesar dressing', 'fish'], ['fish sauce', 'fish'], ['crab sticks', 'fish'],
    ['seafood mix', 'crustaceans'], ['seafood mix', 'molluscs'], ['shellfish', 'crustaceans'], ['shellfish', 'molluscs'], ['crayfish tails', 'crustaceans'], ['cuttlefish', 'molluscs'],
    ['Thai green curry paste', 'crustaceans'], ['Thai red curry paste', 'fish'], ['oyster sauce', 'molluscs'],
    ['salad cream', 'egg'], ['Quorn mince', 'egg'], ['coleslaw', 'egg'], ['tartare sauce', 'egg'], ["Hellmann's", 'egg'], ['cake', 'egg'], ['mayonnaise', 'egg'], ['meringue', 'egg'],
    ['fresh pasta', 'egg'], ['egg noodles', 'egg'], ['eggs free range', 'egg'], ['2 eggs free range', 'egg'], ['Eggs (free-range)', 'egg'], ['free range eggs', 'egg'],
    ['chocolate', 'milk'], ['chocolate chips', 'milk'], ['pizza', 'milk'], ['garlic bread', 'milk'], ['naan bread', 'milk'], ['croissants', 'milk'], ['ice cream', 'milk'], ['gouda', 'milk'], ['edam', 'milk'],
    ['Philadelphia', 'milk'], ['Lurpak', 'milk'], ['margarine', 'milk'], ['custard', 'milk'], ['ghee', 'milk'], ['paneer', 'milk'], ['milk powder', 'milk'], ['lactose', 'milk'], ['kefir', 'milk'], ['pancakes', 'milk'],
    ['butter, beans', 'milk'],
    ['stock cube', 'celery'], ['gravy granules', 'celery'], ['bouillon', 'celery'],
    ['Marmite', 'gluten'], ['malt vinegar', 'gluten'], ['seitan', 'gluten'], ['spelt flour', 'gluten'], ['muesli', 'gluten'], ['cereal', 'gluten'], ['couscous', 'gluten'], ['bread', 'gluten'], ['soy sauce', 'gluten'],
    ['teriyaki sauce', 'soya'], ['hoisin sauce', 'soya'], ['miso paste', 'soya'], ['tofu', 'soya'], ['edamame beans', 'soya'], ['soy sauce', 'soya'],
    ['falafel', 'sesame'], ['hummus', 'sesame'], ['houmous', 'sesame'], ['tahini', 'sesame'], ['burger buns', 'sesame'],
    ['curry powder', 'mustard'], ['piccalilli', 'mustard'], ['raisins', 'sulphites'],
    ['pad thai', 'peanuts'], ['satay sauce', 'peanuts'], ['mixed nuts', 'peanuts'], ['Snickers', 'peanuts'],
    // "(may contain X)" counts as containing X.
    ['dark chocolate may contain nuts', 'nuts'], ['oat biscuits (may contain sesame)', 'sesame'],
    // A stand-in clears only the word it qualifies — never the whole string, never across punctuation or "and".
    ['Fish fingers and veggie sausages', 'fish'], ['Vegan nuggets for Sam, cod for the rest', 'fish'], ['Toast with butter, beans and a fried egg', 'milk'],
    ['Cheese toastie (dairy-free for Mia)', 'milk'], ['Peanut noodles — nut-free version for Tom', 'peanuts'], ['nut-free pesto', 'milk'], ['vegan sausages and bacon', 'pork'],
  ];
  const mustNotFlag: [string, FoodFlag][] = [
    ['coconut', 'nuts'], ['nutmeg', 'nuts'], ['butternut squash', 'nuts'], ['eggplant', 'egg'], ['water chestnuts', 'nuts'], ['oat milk', 'milk'], ['coconut milk', 'milk'],
    ['nut-free pesto', 'nuts'], ['nut-free granola', 'nuts'], ['egg-free mayonnaise', 'egg'], ['veggie sausage', 'meat'], ['vegan cheese', 'milk'], ['dairy-free yoghurt', 'milk'],
    ['butter beans', 'milk'], ['cocoa butter', 'milk'], ['oyster mushrooms', 'molluscs'], ['ginger beer', 'alcohol'],
  ];
  it.each(mustFlag)('flags "%s" as %s', (text, flag) => {
    expect(detectFlags([text])).toContain(flag);
    // Exactly the same when it is the title of a recipe, or a preparation note.
    expect(inspectRecipe(text, [{ name: 'water' }]).detected).toContain(flag);
    expect(inspectRecipe('Dinner', [{ name: 'water', note: text }]).detected).toContain(flag);
  });
  it.each(mustNotFlag)('does not flag "%s" as %s', (text, flag) => {
    expect(detectFlags([text])).not.toContain(flag);
  });

  it('never lets a stand-in in a free-text meal clear anything', () => {
    expect(inspectTitle('Veggie sausages').detected).toContain('meat');
    expect(inspectTitle('Fish fingers and veggie sausages').detected).toEqual(expect.arrayContaining(['fish', 'meat']));
    expect(inspectTitle('Nut-free pesto pasta').detected).toEqual(expect.arrayContaining(['nuts', 'gluten']));
    expect(inspectTitle('Dairy-free cheese toastie').detected).toContain('milk');
    expect(inspectTitle('Takeaway').checked).toBe(false);
  });

  it('reads ingredient lines the way the editor saves them, notes included', () => {
    const read = (line: string) => {
      const p = parseIngredientLine(line);
      return inspectRecipe('Dinner', [{ name: p.name, note: p.note }]).detected;
    };
    expect(read('6 eggs, free range')).toContain('egg');
    expect(read('2 eggs free range')).toContain('egg');
    expect(read('100g dark chocolate (may contain nuts)')).toEqual(expect.arrayContaining(['milk', 'nuts']));
    expect(read('1 jar pesto (contains cashew nuts)')).toContain('nuts');
  });

  it('marks shop-made foods "check the label", and says "not checked" when there is nothing to read', () => {
    expect(inspectRecipe('Pizza night', [{ name: 'pizza' }, { name: 'pesto' }, { name: 'stock cube' }]).processed).toEqual(expect.arrayContaining(['pizza', 'pesto', 'stock cube']));
    expect(inspectRecipe('Salad', [{ name: 'lettuce' }]).processed).toEqual([]);
    expect(inspectRecipe('Prawn stir-fry', []).checked).toBe(false);
    expect(inspectRecipe('Prawn stir-fry', []).detected).toContain('crustaceans');
    expect(inspectRecipe('Stir-fry', [{ name: 'stir-fry veg mix' }, { name: 'sauce' }]).checked).toBe(false);
    expect(inspectRecipe('Prawn stir-fry', [{ name: 'stir-fry veg mix' }, { name: 'rice' }]).checked).toBe(true);
  });

  it('keeps hand corrections on top of fresh detection: detected ∪ added − removed', () => {
    expect(withCorrections(['gluten', 'peanuts'], ['mustard'], ['gluten'])).toEqual(['mustard', 'peanuts']);
    expect(withCorrections(['crustaceans'], [], ['egg'])).toEqual(['crustaceans']);
  });

  it('turns them into warnings for the people eating: allergies, then diets, then dislikes', () => {
    const dish: Dish = { title: 'Satay chicken', contains: detectFlags(['chicken breast', 'peanut butter', 'mushrooms']), ingredients: ['chicken breast', 'peanut butter', 'mushrooms'], checked: 'recipe' };
    const eaters = [
      { id: 'a', name: 'Sam', prefs: { diets: [], allergies: ['peanuts' as const], otherAllergies: [], dislikes: ['mushroom'] } },
      { id: 'b', name: 'Priya', prefs: { diets: ['vegetarian' as const], allergies: [], otherAllergies: [], dislikes: [] } },
      { id: 'c', name: 'Jo', prefs: { diets: [], allergies: [], otherAllergies: [], dislikes: [] } },
    ];
    expect(clashes(dish, eaters).map((w) => [w.kind, w.message])).toEqual([
      ['allergy', 'Contains peanuts — Sam is allergic'],
      ['diet', 'Contains meat — Priya is vegetarian'],
      ['dislike', "Sam isn't keen on mushroom"],
    ]);
    // When nothing could be read, anyone with an allergy is told so — and nobody else is bothered.
    const blank: Dish = { title: 'Mystery bake', contains: [], ingredients: [], checked: 'no-ingredients' };
    expect(clashes(blank, eaters).map((w) => [w.kind, w.message])).toEqual([['unchecked', 'No ingredients are listed, so we can’t check it for Sam’s allergies']]);
    expect(clashes(blank, [eaters[2]])).toEqual([]);
    expect(clashes({ ...blank, checked: 'name-only' }, eaters)[0]).toMatchObject({ kind: 'unchecked', message: 'We only know this meal’s name, so we can’t check it for Sam’s allergies' });
    expect(unsuitable(clashes(blank, eaters))).toBe(true);
  });

  it('matches dislikes as whole foods (olives is not olive oil) but keeps allergies on the cautious side', () => {
    const person = (prefs: Partial<{ otherAllergies: string[]; dislikes: string[] }>) => [
      { id: 't', name: 'Tom', prefs: { diets: [], allergies: [], otherAllergies: [], dislikes: [], ...prefs } },
    ];
    const dish = (title: string, ingredients: string[]): Dish => ({ title, contains: detectFlags(ingredients), ingredients, checked: 'recipe' });
    const nags = (d: Dish, word: string) => clashes(d, person({ dislikes: [word] })).some((w) => w.kind === 'dislike');

    // Not nagged about a different food that happens to share a word.
    expect(nags(dish('Roast veg', ['olive oil', 'peppers']), 'olives')).toBe(false);
    expect(nags(dish('Olive oil mash', ['potatoes', 'olive oil']), 'olives')).toBe(false);
    expect(nags(dish('Satay', ['peanut butter']), 'butter')).toBe(false);
    expect(nags(dish('Curry', ['coconut milk']), 'milk')).toBe(false);
    expect(nags(dish('Wedges', ['sweet potatoes']), 'potatoes')).toBe(false);
    // Still nagged about the food itself, in any wording.
    expect(nags(dish('Pizza', ['50g black olives']), 'olives')).toBe(true);
    expect(nags(dish('Toast', ['olive tapenade']), 'olives')).toBe(true);
    expect(nags(dish('Puttanesca', ['olive oil', 'olives, pitted']), 'olives')).toBe(true);
    expect(nags(dish('Satay', ['peanut butter']), 'peanuts')).toBe(true);
    expect(nags(dish('Dressing', ['olive oil']), 'olive oil')).toBe(true);
    expect(nags(dish('Olive bread', ['flour']), 'olives')).toBe(true);
    // An allergy written in free text errs on the side of flagging: olive oil still counts for an olive allergy.
    const allergy = clashes(dish('Roast veg', ['olive oil']), person({ otherAllergies: ['olives'] }));
    expect(allergy.map((w) => [w.kind, w.message])).toEqual([['allergy', 'Contains olives — Tom is allergic']]);
  });

  it('matches free-text allergies against ingredients and titles', () => {
    const eater = [{ id: 'a', name: 'Sam', prefs: { diets: [], allergies: [], otherAllergies: ['Kiwi', 'strawberries'], dislikes: [] } }];
    expect(clashes({ title: 'Fruit salad', contains: [], ingredients: ['2 kiwis', 'grapes'], checked: 'recipe' }, eater)).toHaveLength(1);
    expect(clashes({ title: 'Strawberry jelly', contains: [], ingredients: ['jelly'], checked: 'recipe' }, eater)[0]).toMatchObject({ kind: 'allergy', message: 'Contains strawberries — Sam is allergic' });
    expect(clashes({ title: 'Apple crumble', contains: [], ingredients: ['apples'], checked: 'recipe' }, eater)).toEqual([]);
  });

  it('reads a large library quickly: the word lists are prepared once', () => {
    const names = STARTER_RECIPES.flatMap((r) => (r.ingredients ?? []).map((i) => i.name));
    const started = performance.now();
    for (let i = 0; i < 50; i++) inspectRecipe('Something', names.map((name) => ({ name })));
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

/* ──────────────────────────────── Preferences & privacy ─────────────────────────────── */

describe('dietary preferences', () => {
  it('lets children change their own dislikes and favourites, adults change everything, and keeps it all off wall displays', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const other = await t.addMember({ name: 'Mia', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${kid.member.id}`, { diets: ['vegetarian'], allergies: ['peanuts'] });

    const own = await as<MemberFoodPrefs>(t, kid.cookie, 'PUT', `/api/meals/preferences/${kid.member.id}`, { dislikes: ['Mushrooms', 'mushrooms', 'sprouts'] });
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ diets: ['vegetarian'], allergies: ['peanuts'], dislikes: ['mushrooms', 'sprouts'] });
    // Sending the same allergies and diets back (a whole-form save) is fine…
    expect((await as(t, kid.cookie, 'PUT', `/api/meals/preferences/${kid.member.id}`, { diets: ['vegetarian'], allergies: ['peanuts'], dislikes: ['sprouts'] })).status).toBe(200);
    // …but a child cannot quietly clear an allergy, or change a diet, or add one.
    for (const change of [{ allergies: [] }, { diets: [] }, { otherAllergies: ['kiwi'] }, { notes: 'not allergic any more' }]) {
      const res = await as<{ error: { message: string } }>(t, kid.cookie, 'PUT', `/api/meals/preferences/${kid.member.id}`, change);
      expect(res.status, JSON.stringify(change)).toBe(403);
    }
    expect((await t.api<MemberFoodPrefs[]>('GET', '/api/meals/preferences')).body.find((p) => p.memberId === kid.member.id)).toMatchObject({ allergies: ['peanuts'], diets: ['vegetarian'] });

    const notMine = await as(t, kid.cookie, 'PUT', `/api/meals/preferences/${other.member.id}`, { allergies: ['nuts'] });
    expect(notMine.status).toBe(403);

    const adult = await t.api<MemberFoodPrefs>('PUT', `/api/meals/preferences/${other.member.id}`, { allergies: ['nuts', 'egg'], otherAllergies: ['kiwi'] });
    expect(adult.body).toMatchObject({ allergies: ['egg', 'nuts'], otherAllergies: ['kiwi'] });

    const all = await as<MemberFoodPrefs[]>(t, kid.cookie, 'GET', '/api/meals/preferences');
    expect(all.body.map((p) => p.memberId).sort()).toEqual([t.admin.id, kid.member.id, other.member.id].sort());

    const display = await displayCookie(t);
    expect((await as(t, display, 'GET', '/api/meals/preferences')).body).toEqual([]);

    expect((await t.api('PUT', `/api/meals/preferences/${t.admin.id}`, { allergies: ['plutonium'] })).status).toBe(400);
    expect((await t.api('PUT', '/api/meals/preferences/nobody', { diets: [] })).status).toBe(404);
  });

  it('keeps every allergy and diet a child has when their list repeats one', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child', birthday: '2018-03-01' });
    await t.api('PUT', `/api/meals/preferences/${finn.member.id}`, { allergies: ['nuts', 'milk'], diets: ['vegetarian', 'gluten-free'] });
    for (const change of [{ allergies: ['milk', 'milk'] }, { diets: ['vegetarian', 'vegetarian'] }]) {
      expect((await as(t, finn.cookie, 'PUT', `/api/meals/preferences/${finn.member.id}`, change)).status, JSON.stringify(change)).toBe(403);
    }
    // The same list in another order, or with a repeat, is no change.
    expect((await as(t, finn.cookie, 'PUT', `/api/meals/preferences/${finn.member.id}`, { allergies: ['milk', 'nuts', 'milk'] })).status).toBe(200);
  });

  it('lets a child of 12 or over choose their own diet, but never change an allergy', async () => {
    // Today is 7 December 2026: Jas is 14, Finn is 8.
    const jas = await t.addMember({ name: 'Jas', role: 'child', birthday: '2012-05-01' });
    const finn = await t.addMember({ name: 'Finn', role: 'child', birthday: '2018-03-01' });
    await t.api('PUT', `/api/meals/preferences/${jas.member.id}`, { allergies: ['sesame'] });
    const veggie = await as<MemberFoodPrefs>(t, jas.cookie, 'PUT', `/api/meals/preferences/${jas.member.id}`, { diets: ['vegetarian'] });
    expect(veggie.status).toBe(200);
    expect(veggie.body).toMatchObject({ diets: ['vegetarian'], allergies: ['sesame'] });
    for (const change of [{ allergies: [] }, { otherAllergies: ['kiwi'] }, { notes: 'x' }]) {
      expect((await as(t, jas.cookie, 'PUT', `/api/meals/preferences/${jas.member.id}`, change)).status, JSON.stringify(change)).toBe(403);
    }
    expect((await as(t, finn.cookie, 'PUT', `/api/meals/preferences/${finn.member.id}`, { diets: ['vegetarian'] })).status).toBe(403);
  });

  it('keeps the plan, recipes, prices and settings for adults to change; the budget is not shown to children', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const settings = await t.api<MealSettings>('PUT', '/api/meals/settings', { weeklyBudget: 95, slots: ['breakfast', 'dinner'] });
    expect(settings.body).toMatchObject({ weeklyBudget: 95, slots: ['breakfast', 'dinner'] });
    // Dinner is always planned.
    expect((await t.api<MealSettings>('PUT', '/api/meals/settings', { slots: ['lunch'] })).body.slots).toEqual(['lunch', 'dinner']);

    expect((await as<MealSettings>(t, kid.cookie, 'GET', '/api/meals/settings')).body.weeklyBudget).toBeNull();
    for (const [method, url, body] of [
      ['PUT', '/api/meals/settings', { weeklyBudget: 1 }],
      ['PUT', '/api/meals/plan', { date: MON, title: 'Chips' }],
      ['POST', '/api/meals/recipes', { title: 'Chips' }],
      ['POST', '/api/meals/plan/apply', { meals: [{ date: MON, title: 'Chips' }] }],
      ['POST', '/api/meals/plan/propose', { weekStart: MON }],
      ['POST', '/api/meals/plan/clear', { from: MON, to: MON }],
      ['PUT', '/api/meals/prices', { name: 'chips', price: 1 }],
      ['POST', '/api/meals/starter-recipes/add', {}],
      ['POST', '/api/meals/recipes/import', { url: 'https://example.com/r' }],
    ] as const) {
      expect((await as(t, kid.cookie, method, url, body)).status, `${method} ${url}`).toBe(403);
    }
    expect((await as(t, kid.cookie, 'GET', `/api/meals/planning-context?weekStart=${MON}`)).status).toBe(403);
    expect((await t.api('PUT', '/api/meals/settings', { defrostTime: '25:00' })).status).toBe(400);
  });
});

/* ──────────────────────────────── Recipes ─────────────────────────────── */

describe('recipe library', () => {
  it('stores a recipe, works out what it contains, and lets the family correct it', async () => {
    const r = await addRecipe({
      title: '  Fish pie ',
      servings: 4,
      prepMinutes: 20,
      cookMinutes: 40,
      ingredients: [ing(400, 'Grams', 'fish pie mix'), ing(1, 'KG', 'potatoes'), ing(300, 'ml', 'milk'), ing(0, '', 'salt')],
      steps: ['Poach the fish.', '', 'Mash and bake.'],
      tags: ['Weekend', 'weekend', 'Kid Favourite'],
      sourceUrl: 'javascript:alert(1)',
    });
    expect(r).toMatchObject({ title: 'Fish pie', totalMinutes: 60, steps: ['Poach the fish.', 'Mash and bake.'], tags: ['weekend', 'kid favourite'], sourceUrl: '', containsAuto: true, timesCooked: 0, lastCooked: null });
    // The title is read too: a fish pie's sauce is usually thickened with flour.
    expect(r.contains).toEqual(['gluten', 'fish', 'milk']);
    expect(r.ingredients.map((i) => [i.quantity, i.unit, i.name, i.section])).toEqual([
      [400, 'g', 'fish pie mix', 'meat'],
      [1, 'kg', 'potatoes', 'produce'],
      [300, 'ml', 'milk', 'dairy'],
      [null, '', 'salt', 'cupboard'],
    ]);

    // The older whole-set form becomes corrections: + crustaceans, − gluten.
    const fixed = await t.api<Recipe>('PATCH', `/api/meals/recipes/${r.id}`, { contains: ['fish', 'milk', 'crustaceans'], rating: 5, favourite: true });
    expect(fixed.body).toMatchObject({ contains: ['crustaceans', 'fish', 'milk'], containsAdded: ['crustaceans'], containsRemoved: ['gluten'], containsAuto: false, rating: 5, favourite: true });
    const auto = await t.api<Recipe>('PATCH', `/api/meals/recipes/${r.id}`, { contains: null });
    expect(auto.body).toMatchObject({ contains: ['gluten', 'fish', 'milk'], containsAuto: true });

    expect((await t.api('POST', '/api/meals/recipes', { title: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/meals/recipes', { title: 'X', servings: 0 })).status).toBe(400);
    expect((await t.api('POST', '/api/meals/recipes', { title: 'X', rating: 9 })).status).toBe(400);
    expect((await t.api('GET', '/api/meals/recipes/nope')).status).toBe(404);
  });

  it('re-checks hand-corrected recipes on every save: corrections sit on top of detection', async () => {
    // The reviewer's case: set to gluten by hand, then peanuts and king prawns added.
    const r = await addRecipe({ title: 'Noodle salad', contains: ['gluten'], ingredients: [{ name: 'noodles' }] });
    expect(r.contains).toEqual(['gluten']);
    const later = await t.api<Recipe>('PATCH', `/api/meals/recipes/${r.id}`, { ingredients: [{ name: 'noodles' }, ing(50, 'g', 'peanuts'), ing(200, 'g', 'king prawns')] });
    expect(later.body.contains).toEqual(['gluten', 'crustaceans', 'peanuts']);

    // Explicit "does not contain egg" stays through later saves; an addition stays too.
    const mayo = await addRecipe({ title: 'Potato salad', ingredients: [ing(500, 'g', 'new potatoes'), ing(3, 'tbsp', 'mayonnaise', { note: 'egg-free' })] });
    expect(mayo.contains).toEqual(expect.arrayContaining(['egg', 'mustard']));
    const fixed = await t.api<Recipe>('PATCH', `/api/meals/recipes/${mayo.id}`, { containsRemoved: ['egg'], containsAdded: ['sulphites'] });
    expect(fixed.body).toMatchObject({ containsRemoved: ['egg'], containsAdded: ['sulphites'], detected: expect.arrayContaining(['egg']) });
    expect(fixed.body.contains).not.toContain('egg');
    const withNuts = await t.api<Recipe>('PATCH', `/api/meals/recipes/${mayo.id}`, { ingredients: [ing(500, 'g', 'new potatoes'), ing(3, 'tbsp', 'mayonnaise'), ing(30, 'g', 'walnuts')] });
    expect(withNuts.body.contains).toEqual(expect.arrayContaining(['nuts', 'sulphites', 'mustard']));
    expect(withNuts.body.contains).not.toContain('egg');

    // Something added later under the same name (a fresh read) is still read: corrections never freeze detection.
    const prawn = await t.api<Recipe>('PATCH', `/api/meals/recipes/${mayo.id}`, { title: 'Prawn potato salad' });
    expect(prawn.body.contains).toContain('crustaceans');
  });

  it('reads the title, ingredient names and notes; the editor preview equals what is saved', async () => {
    // The reviewer's examples: the allergen is only in the title, or there are no ingredients at all.
    const prawn = await addRecipe({ title: 'Prawn stir-fry', ingredients: [ing(1, 'bag', 'stir-fry veg mix'), ing(300, 'g', 'rice')] });
    expect(prawn.contains).toContain('crustaceans');
    expect(prawn.checked).toBe(true);
    const cookies = await addRecipe({ title: 'Peanut butter cookies' });
    expect(cookies).toMatchObject({ checked: false });
    expect(cookies.contains).toEqual(expect.arrayContaining(['peanuts', 'gluten']));
    const vague = await addRecipe({ title: 'Tea', ingredients: [{ name: 'sauce' }, { name: 'veg mix' }] });
    expect(vague.checked).toBe(false);
    const noted = await addRecipe({ title: 'Brownies', ingredients: [ing(200, 'g', 'dark chocolate', { note: 'may contain nuts' })] });
    expect(noted.contains).toEqual(expect.arrayContaining(['nuts', 'milk']));
    expect(noted.checkLabel).toContain('chocolate');

    for (const r of [prawn, cookies, vague, noted]) {
      const preview = await t.api<{ contains: FoodFlag[]; checked: boolean; checkLabel: string[] }>('POST', '/api/meals/recipes/flags', {
        title: r.title,
        ingredients: r.ingredients.map((i) => ({ name: i.name, note: i.note })),
      });
      expect(preview.body, r.title).toEqual({ contains: r.contains, detected: r.detected, checked: r.checked, checkLabel: r.checkLabel });
    }
    // With corrections, too.
    const preview = await t.api<{ contains: FoodFlag[] }>('POST', '/api/meals/recipes/flags', { title: 'Brownies', ingredients: [{ name: 'dark chocolate', note: 'may contain nuts' }], containsRemoved: ['nuts'], containsAdded: ['egg'] });
    const saved = await t.api<Recipe>('PATCH', `/api/meals/recipes/${noted.id}`, { containsRemoved: ['nuts'], containsAdded: ['egg'] });
    expect(preview.body.contains).toEqual(saved.body.contains);
    // The old form (a list of names) still answers.
    expect((await t.api<{ contains: FoodFlag[] }>('POST', '/api/meals/recipes/flags', { ingredients: ['eggs'] })).body.contains).toEqual(['egg']);
  });

  it('adds the starter set once, by key or all together', async () => {
    const list = await t.api<{ key: string; added: boolean }[]>('GET', '/api/meals/starter-recipes');
    expect(list.body.length).toBeGreaterThanOrEqual(12);
    expect(list.body.every((s) => !s.added)).toBe(true);

    const one = await addStarters(['veggie-chilli']);
    expect([...one.keys()]).toEqual(['veggie-chilli']);
    const rest = await addStarters();
    expect(rest.size).toBe(STARTER_RECIPES.length - 1);
    expect((await addStarters()).size).toBe(0);
    expect((await t.api('POST', '/api/meals/starter-recipes/add', { keys: ['nope'] })).status).toBe(400);

    const all = await t.api<RecipeSummary[]>('GET', '/api/meals/recipes');
    expect(all.body).toHaveLength(STARTER_RECIPES.length);
    // Every starter recipe is complete, costed from the rough price table, and correctly flagged.
    for (const r of all.body) {
      expect(r.cost.source, r.title).toBe('prices');
      expect(r.cost.rough).toBe(true);
      expect(r.cost.perServing!, r.title).toBeGreaterThan(0.2);
      expect(r.cost.perServing!, r.title).toBeLessThan(4);
      expect(r.cost.missing, r.title).toEqual([]);
    }
    const chilli = all.body.find((r) => r.title === 'Veggie bean chilli')!;
    expect(chilli.contains).toEqual([]);
    // Optional extras count too (the parmesan to serve): better a warning than a surprise.
    expect(all.body.find((r) => r.title === 'Spaghetti bolognese')!.contains).toEqual(['celery', 'gluten', 'milk', 'meat']);
    expect(all.body.find((r) => r.title === 'Egg fried rice with peas')!.contains).toEqual(['gluten', 'egg', 'soya']);

    const vegan = await t.api<RecipeSummary[]>('GET', '/api/meals/recipes?tag=vegan');
    expect(vegan.body.map((r) => r.title).sort()).toEqual(['Mild chickpea and spinach curry', 'Tomato and red lentil soup', 'Veggie bean chilli']);
    const search = await t.api<RecipeSummary[]>('GET', '/api/meals/recipes?q=lentils');
    expect(search.body.map((r) => r.title)).toEqual(['Tomato and red lentil soup']);
  });

  it('counts a planned meal as cooked once its day has passed, plus "we cooked this"', async () => {
    const r = await addRecipe({ title: 'Stew' });
    await plan({ date: day(-10), recipeId: r.id });
    await plan({ date: day(-3), recipeId: r.id });
    await plan({ date: MON, recipeId: r.id }); // today: not cooked yet
    await plan({ date: day(2), recipeId: r.id });
    expect((await t.api<Recipe>('GET', `/api/meals/recipes/${r.id}`)).body).toMatchObject({ timesCooked: 2, lastCooked: day(-3) });

    const cooked = await t.api<Recipe>('POST', `/api/meals/recipes/${r.id}/cooked`, {});
    expect(cooked.body).toMatchObject({ timesCooked: 3, lastCooked: MON });
    // The same day is never counted twice.
    await t.api('POST', `/api/meals/recipes/${r.id}/cooked`, { date: day(-3) });
    expect((await t.api<RecipeSummary[]>('GET', '/api/meals/recipes')).body[0]).toMatchObject({ timesCooked: 3, lastCooked: MON });
    expect((await t.api('POST', `/api/meals/recipes/${r.id}/cooked`, { date: day(1) })).status).toBe(400);
    for (const date of ['2025-99-99', '2026-11-31']) expect((await t.api('POST', `/api/meals/recipes/${r.id}/cooked`, { date })).status).toBe(400);
  });

  it('searches on as much of the query as a name could be', async () => {
    const title = `Stew ${'x'.repeat(95)}`;
    await addRecipe({ title: title.slice(0, 100), ingredients: [ing(1, '', 'onion')] });
    const found = await t.api<RecipeSummary[]>('GET', `/api/meals/recipes?q=${encodeURIComponent(`${title.slice(0, 100)} ${'onion '.repeat(500)}`)}`);
    expect(found.body.map((r) => r.title)).toEqual([title.slice(0, 100)]);
  });

  it('keeps favourites per person (children included) and tidies up when a recipe is deleted', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const r = await addRecipe({ title: 'Pancakes' });
    const fav = await as<Recipe>(t, kid.cookie, 'POST', `/api/meals/recipes/${r.id}/favourite`, { favourite: true });
    expect(fav.body.favouriteOf).toEqual([kid.member.id]);
    expect(fav.body.favourite).toBe(false);
    await t.api('POST', `/api/meals/recipes/${r.id}/favourite`, { favourite: true });
    expect((await t.api<RecipeSummary[]>('GET', '/api/meals/recipes?favourite=1')).body[0].favouriteOf.sort()).toEqual([t.admin.id, kid.member.id].sort());

    const planned = await plan({ date: day(1), recipeId: r.id });
    const past = await plan({ date: day(-2), recipeId: r.id });
    const leftovers = await plan({ date: day(2), title: 'Leftover pancakes', leftoverOf: r.id });
    expect(leftovers.leftoverOf).toBe(r.id);
    expect((await as(t, kid.cookie, 'DELETE', `/api/meals/recipes/${r.id}`)).status).toBe(403);
    // As the dialog says: its meals from today on come off the plan (leftovers nights too), and it says how many.
    expect((await t.api('DELETE', `/api/meals/recipes/${r.id}`)).body).toEqual({ ok: true, removedMeals: 2 });
    const prefs = await t.api<MemberFoodPrefs[]>('GET', '/api/meals/preferences');
    expect(prefs.body.flatMap((p) => p.favouriteRecipeIds)).toEqual([]);
    const after = await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${day(-7)}&to=${day(7)}`);
    expect(after.body.map((m) => m.id)).not.toContain(planned.id);
    expect(after.body.map((m) => m.id)).not.toContain(leftovers.id);
    // Days already past stay as history, as plain text.
    expect(after.body.find((m) => m.id === past.id)).toMatchObject({ recipeId: null, recipe: null, title: 'Pancakes' });
  });
});

/* ──────────────────────────────── Import ─────────────────────────────── */

const page = (jsonLd: unknown, extra = '') =>
  `<!doctype html><html><head><title>x</title>${extra}<script type="application/ld+json">${typeof jsonLd === 'string' ? jsonLd : JSON.stringify(jsonLd)}</script></head><body><h1>Recipe</h1></body></html>`;

const GRAPH_FIXTURE = {
  '@context': 'https://schema.org',
  '@graph': [
    { '@type': 'WebSite', name: 'Tasty Things' },
    { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Home' }] },
    {
      '@type': ['Recipe', 'NewsArticle'],
      name: 'Lemon &amp; herb chicken tray&shy;bake',
      description: '<p>An easy  one-tin dinner.</p>',
      image: ['https://example.com/a.jpg'],
      recipeYield: ['6', '6 servings'],
      prepTime: 'PT15M',
      cookTime: 'PT1H5M',
      totalTime: 'PT1H20M',
      keywords: 'chicken, traybake, Easy',
      recipeCategory: 'Dinner',
      recipeIngredient: ['8 chicken thighs', '750g new potatoes, halved', '2 tbsp olive oil', '1 lemon, zested and juiced', '&frac12; tsp dried thyme', 'salt and pepper', '1 x 400g tin butter beans (drained)'],
      recipeInstructions: [
        { '@type': 'HowToSection', name: 'Prep', itemListElement: [{ '@type': 'HowToStep', text: 'Heat the oven to 200&deg;C.' }, { '@type': 'HowToStep', text: '<p>Toss everything in a tin.</p>' }] },
        { '@type': 'HowToStep', name: 'Roast', text: 'Roast for an hour.' },
      ],
    },
  ],
};

describe('importing a recipe from a web page', () => {
  it('reads schema.org Recipe JSON-LD from an @graph, with sections, entities and durations', () => {
    const found = extractRecipe(page(GRAPH_FIXTURE), 'https://example.com/chicken');
    expect(found).not.toBeNull();
    const r = found!.recipe;
    expect(r).toMatchObject({ title: 'Lemon & herb chicken tray&shy;bake', description: 'An easy one-tin dinner.', servings: 6, prepMinutes: 15, cookMinutes: 65, sourceUrl: 'https://example.com/chicken' });
    expect(r.tags).toEqual(['dinner', 'chicken', 'traybake', 'easy']);
    expect(r.steps).toEqual(['Heat the oven to 200°C.', 'Toss everything in a tin.', 'Roast for an hour.']);
    expect(r.ingredients!.map((i) => [i.quantity, i.unit, i.name, i.note, i.section])).toEqual([
      [8, '', 'chicken thighs', '', 'meat'],
      [750, 'g', 'new potatoes', 'halved', 'produce'],
      [2, 'tbsp', 'olive oil', '', 'cupboard'],
      [1, '', 'lemon', 'zested and juiced', 'produce'],
      [0.5, 'tsp', 'dried thyme', '', 'cupboard'],
      [null, '', 'salt and pepper', '', 'cupboard'],
      [1, 'tin', 'butter beans', '400g, drained', 'tins'],
    ]);
    expect(found!.notes).toEqual(['1 ingredient has no amount — check it before saving.']);
  });

  it('copes with a bare Recipe, a single instruction string, a text yield and only a total time', () => {
    const found = extractRecipe(
      page([
        { '@type': 'Organization', name: 'Blog' },
        {
          '@type': 'Recipe',
          name: 'Flapjacks',
          recipeYield: 'Makes 12 squares',
          totalTime: 'PT35M',
          recipeIngredient: ['250g porridge oats', '125g butter', '3 tbsp golden syrup'],
          recipeInstructions: '1. Melt the butter and syrup.\n2. Stir in the oats.\n3. Bake for 25 minutes.',
        },
      ]),
      'https://example.com/flapjacks',
    )!;
    expect(found.recipe).toMatchObject({ title: 'Flapjacks', servings: 12, prepMinutes: null, cookMinutes: 35 });
    expect(found.recipe.steps).toEqual(['Melt the butter and syrup.', 'Stir in the oats.', 'Bake for 25 minutes.']);
    expect(found.notes).toEqual([]);
  });

  it('skips broken JSON-LD blocks and pages with no recipe', () => {
    const broken = `<script type="application/ld+json">{ not json </script>` + page({ '@type': 'Recipe', name: 'Toast', recipeIngredient: ['2 slices bread'], recipeInstructions: ['Toast it.'] });
    expect(extractRecipe(broken, 'https://example.com/t')!.recipe.title).toBe('Toast');
    expect(extractRecipe(page({ '@type': 'Article', name: 'News' }), 'https://example.com/n')).toBeNull();
    expect(extractRecipe('<html><body>Nothing here</body></html>', 'https://example.com/n')).toBeNull();
    expect(durationMinutes('PT1H30M')).toBe(90);
    expect(durationMinutes('P1DT2H')).toBe(1560);
    expect(durationMinutes('soon')).toBeNull();
    expect(durationMinutes('PT0M')).toBeNull();
  });

  it('refuses private, loopback and odd addresses before fetching anything', async () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.1.20', '172.16.0.1', '172.31.255.255', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fe80::1', 'fd12:3456::1', '::ffff:192.168.1.1', '::ffff:7f00:1', 'not-an-ip']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPrivateAddress(ip), ip).toBe(false);

    const fetchPage = vi.fn();
    for (const url of [
      'http://localhost/recipe',
      'http://127.0.0.1/recipe',
      'http://2130706433/recipe',
      'http://192.168.1.10:80/x',
      'http://[::1]/x',
      'http://[fd00::1]/x',
      'http://169.254.169.254/latest/meta-data',
      'http://nas/recipes',
      'http://printer.local/x',
      'https://example.com:8443/x',
      'https://user:pw@example.com/x',
      'ftp://example.com/x',
      'file:///etc/passwd',
      'not a url',
    ]) {
      await expect(importRecipe(url, fetchPage), url).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(fetchPage).not.toHaveBeenCalled();
    expect(assertPublicUrl(' https://www.example.com/recipes/pie ').hostname).toBe('www.example.com');
  });

  it('imports through the route with a mocked fetch, and turns every failure into a friendly error', async () => {
    const state = mealsState(t.app);
    const fetchPage = vi.fn(async (_url: string) => ({ status: 200, contentType: 'text/html', body: page(GRAPH_FIXTURE) }));
    state.fetchPage = fetchPage;

    const ok = await t.api<RecipeImportResult>('POST', '/api/meals/recipes/import', { url: 'https://example.com/chicken' });
    expect(ok.status).toBe(200);
    expect(fetchPage).toHaveBeenCalledWith('https://example.com/chicken');
    expect(ok.body.recipe.ingredients).toHaveLength(7);
    // Nothing is saved until the person has checked it…
    expect((await t.api<RecipeSummary[]>('GET', '/api/meals/recipes')).body).toEqual([]);
    // …and what comes back can be posted straight to the library.
    const saved = await addRecipe(ok.body.recipe as unknown as Record<string, unknown>);
    expect(saved).toMatchObject({ title: 'Lemon & herb chicken tray&shy;bake', servings: 6, sourceUrl: 'https://example.com/chicken' });
    expect(saved.contains).toEqual(['meat']);

    state.fetchPage = async () => ({ status: 200, contentType: 'text/html', body: '<html>no recipe</html>' });
    expect(await t.api('POST', '/api/meals/recipes/import', { url: 'https://example.com/x' })).toMatchObject({ status: 422, body: { error: 'no_recipe' } });
    state.fetchPage = async () => ({ status: 404, contentType: 'text/html', body: '' });
    expect((await t.api('POST', '/api/meals/recipes/import', { url: 'https://example.com/x' })).status).toBe(502);
    state.fetchPage = async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    };
    expect(await t.api('POST', '/api/meals/recipes/import', { url: 'https://example.com/x' })).toMatchObject({ status: 502, body: { error: 'unreachable' } });
    state.fetchPage = async () => {
      // What the guarded resolver raises when a public-looking name points at a private address.
      throw Object.assign(new Error('address is not public'), { code: 'EHEARTHPRIVATE' });
    };
    expect((await t.api('POST', '/api/meals/recipes/import', { url: 'https://sneaky.example.com/x' })).status).toBe(400);
    state.fetchPage = async () => ({ status: 200, contentType: 'text/html', body: 'x'.repeat(2 * 1024 * 1024 + 1) });
    expect((await t.api('POST', '/api/meals/recipes/import', { url: 'https://example.com/huge' })).status).toBe(400);
    expect((await t.api('POST', '/api/meals/recipes/import', { url: 'http://192.168.0.1/' })).status).toBe(400);
  });

  it('parses pasted ingredient lines for the editor', async () => {
    const res = await t.api<{ quantity: number | null; unit: string; name: string; section: string }[]>('POST', '/api/meals/recipes/parse-ingredients', { lines: ['500g beef mince', '', '  2 onions  ', 'a splash of milk'] });
    expect(res.body.map((i) => [i.quantity, i.unit, i.name, i.section])).toEqual([
      [500, 'g', 'beef mince', 'meat'],
      [2, '', 'onions', 'produce'],
      [1, 'splash', 'milk', 'dairy'],
    ]);
    expect((await t.api<{ contains: string[] }>('POST', '/api/meals/recipes/flags', { ingredients: ['beef mince', 'milk'] })).body.contains).toEqual(['milk', 'meat']);
  });
});

/* ──────────────────────────────── The plan ─────────────────────────────── */

describe('weekly plan', () => {
  it('holds one meal per day and slot: recipes or free text, with servings, eaters, cook and note', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const r = await addRecipe({ title: 'Curry', servings: 4, ingredients: [ing(500, 'g', 'chicken breast')] });

    const a = await plan({ date: MON, recipeId: r.id, cookId: t.admin.id, note: 'Use the big pan' });
    expect(a).toMatchObject({ date: MON, slot: 'dinner', recipeId: r.id, title: 'Curry', servings: 2, eaterIds: [], cookId: t.admin.id, note: 'Use the big pan' });
    expect(a.recipe).toMatchObject({ id: r.id, title: 'Curry' });

    // Setting the same day and slot again replaces it.
    const b = await plan({ date: MON, title: 'Takeaway', eaterIds: [sam.member.id], cost: 28 });
    expect(b).toMatchObject({ id: a.id, recipeId: null, recipe: null, title: 'Takeaway', servings: 1, eaterIds: [sam.member.id], estimatedCost: 28 });
    await plan({ date: MON, slot: 'breakfast', title: 'Toast' });
    const today = await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${MON}`);
    expect(today.body.map((m) => [m.slot, m.title])).toEqual([
      ['breakfast', 'Toast'],
      ['dinner', 'Takeaway'],
    ]);

    // Ticking everyone is the same as ticking nobody.
    const all = await plan({ date: day(1), title: 'Roast', eaterIds: [t.admin.id, sam.member.id] });
    expect(all).toMatchObject({ eaterIds: [], servings: 2 });

    const patched = await t.api<PlannedMeal>('PATCH', `/api/meals/plan/${b.id}`, { recipeId: r.id, servings: 6, cost: null });
    expect(patched.body).toMatchObject({ title: 'Curry', recipeId: r.id, servings: 6, eaterIds: [sam.member.id] });
    const text = await t.api<PlannedMeal>('PATCH', `/api/meals/plan/${b.id}`, { title: "Out at Gran's" });
    expect(text.body).toMatchObject({ title: "Out at Gran's", recipeId: null });

    expect((await t.api('PUT', '/api/meals/plan', { date: MON })).status).toBe(400);
    expect((await t.api('PUT', '/api/meals/plan', { date: '2026-02-30', title: 'X' })).status).toBe(400);
    expect((await t.api('PUT', '/api/meals/plan', { date: MON, recipeId: 'nope' })).status).toBe(400);
    expect((await t.api('PUT', '/api/meals/plan', { date: MON, title: 'X', cookId: 'nobody' })).status).toBe(400);
    expect((await t.api('PUT', '/api/meals/plan', { date: MON, title: 'X', eaterIds: ['nobody'] })).status).toBe(400);
    expect((await t.api('PATCH', `/api/meals/plan/${b.id}`, { date: day(1) })).status).toBe(400); // taken
    expect((await t.api('DELETE', `/api/meals/plan/${all.id}`)).status).toBe(200);
    expect((await t.api('DELETE', `/api/meals/plan/${all.id}`)).status).toBe(404);
  });

  it('moves a meal to a free day and swaps with a taken one', async () => {
    const a = await plan({ date: MON, title: 'Pasta' });
    const b = await plan({ date: day(2), title: 'Curry' });

    const moved = await t.api<PlannedMeal[]>('POST', '/api/meals/plan/move', { id: a.id, date: day(1) });
    expect(moved.body.map((m) => [m.title, m.date])).toEqual([['Pasta', day(1)]]);

    const swapped = await t.api<PlannedMeal[]>('POST', '/api/meals/plan/move', { id: a.id, date: day(2) });
    expect(swapped.body.map((m) => [m.title, m.date]).sort()).toEqual([
      ['Curry', day(1)],
      ['Pasta', day(2)],
    ]);
    const lunch = await t.api<PlannedMeal[]>('POST', '/api/meals/plan/move', { id: b.id, date: day(1), slot: 'lunch' });
    expect(lunch.body[0]).toMatchObject({ title: 'Curry', date: day(1), slot: 'lunch' });
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body.map((m) => [m.date, m.slot, m.title])).toEqual([
      [day(1), 'lunch', 'Curry'],
      [day(2), 'dinner', 'Pasta'],
    ]);
    expect((await t.api('POST', '/api/meals/plan/move', { id: 'nope', date: MON })).status).toBe(404);
  });

  it('copies last week into the gaps (or over the top) and clears a week', async () => {
    const r = await addRecipe({ title: 'Stew' });
    await plan({ date: day(-7), recipeId: r.id, servings: 5, cookId: t.admin.id });
    await plan({ date: day(-6), title: 'Leftovers' });
    await plan({ date: day(-1), slot: 'lunch', title: 'Soup' });
    await plan({ date: day(1), title: 'Already planned' });

    const gaps = await t.api<{ copied: number }>('POST', '/api/meals/plan/copy-week', { fromWeekStart: day(-7), toWeekStart: MON });
    expect(gaps.body.copied).toBe(2);
    let week = (await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body;
    expect(week.map((m) => [m.date, m.slot, m.title, m.servings])).toEqual([
      [MON, 'dinner', 'Stew', 5],
      [day(1), 'dinner', 'Already planned', 1],
      [day(6), 'lunch', 'Soup', 1],
    ]);
    expect(week[0].cookId).toBe(t.admin.id);

    const over = await t.api<{ copied: number }>('POST', '/api/meals/plan/copy-week', { fromWeekStart: day(-7), toWeekStart: MON, replace: true });
    expect(over.body.copied).toBe(3);
    week = (await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body;
    expect(week.map((m) => m.title)).toEqual(['Stew', 'Leftovers', 'Soup']);

    const cleared = await t.api<{ removed: number }>('POST', '/api/meals/plan/clear', { from: MON, to: day(6) });
    expect(cleared.body.removed).toBe(3);
    // Last week is untouched.
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${day(-7)}&to=${day(-1)}`)).body).toHaveLength(3);
    expect((await t.api('POST', '/api/meals/plan/copy-week', { fromWeekStart: MON, toWeekStart: MON })).status).toBe(400);
  });

  it('warns loudly when a meal clashes with an allergy or diet of someone eating it — but not on a wall display', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const priya = await t.addMember({ name: 'Priya', role: 'adult' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['nuts'], dislikes: ['mushrooms'] });
    await t.api('PUT', `/api/meals/preferences/${priya.member.id}`, { diets: ['vegetarian'] });
    const r = await addRecipe({ title: 'Chicken korma', ingredients: [ing(500, 'g', 'chicken breast'), ing(50, 'g', 'ground almonds'), ing(100, 'g', 'mushrooms')] });
    // "korma" in the title: cream and ground nuts.
    expect(r.contains).toEqual(['milk', 'nuts', 'meat']);

    const everyone = await plan({ date: MON, recipeId: r.id });
    expect(everyone.warnings.map((w) => [w.kind, w.message])).toEqual([
      ['allergy', 'Contains nuts — Sam is allergic'],
      ['diet', 'Contains meat — Priya is vegetarian'],
      ['dislike', "Sam isn't keen on mushrooms"],
    ]);
    // Only the people eating count.
    const justAdmin = await plan({ date: day(1), recipeId: r.id, eaterIds: [t.admin.id] });
    expect(justAdmin.warnings).toEqual([]);
    // Free text is checked on its title — and says only the name was checked, because Sam has an allergy.
    const chippy = await plan({ date: day(2), title: 'Sausage and chips from the chippy' });
    expect(chippy.warnings.map((w) => w.message)).toEqual(['We only know this meal’s name, so we can’t check it for Sam’s allergies', 'Contains meat — Priya is vegetarian']);
    // "Veggie" in free text clears nothing: it might be veggie sausages for one and pork for the rest.
    const mixed = await plan({ date: day(3), title: 'Fish fingers and veggie sausages', eaterIds: [priya.member.id] });
    expect(mixed.warnings.map((w) => w.message)).toEqual(['Contains meat — Priya is vegetarian', 'Contains fish — Priya is vegetarian']);

    const display = await displayCookie(t);
    const shown = await as<MealWeek>(t, display, 'GET', `/api/meals/week?weekStart=${MON}`);
    expect(shown.status).toBe(200);
    expect(shown.body.meals).toHaveLength(4);
    expect(shown.body.meals.every((m) => m.warnings.length === 0)).toBe(true);
    expect(shown.body.cost.weeklyBudget).toBeNull();

    // The recipe picker gets the same warnings before anything is planned — only for recipes with a clash.
    const fine = await addRecipe({ title: 'Jacket potatoes with beans', ingredients: [ing(4, '', 'baking potatoes'), ing(1, 'tin', 'baked beans')] });
    const suits = await t.api<Record<string, { kind: string; memberName: string }[]>>('GET', '/api/meals/suitability');
    expect(suits.status).toBe(200);
    expect(suits.body[r.id].map((w) => [w.kind, w.memberName])).toEqual([
      ['allergy', 'Sam'],
      ['diet', 'Priya'],
      ['dislike', 'Sam'],
    ]);
    expect(suits.body[fine.id]).toBeUndefined();
    expect((await as(t, display, 'GET', '/api/meals/suitability')).body).toEqual({});
    // A display cannot change the plan.
    expect((await as(t, display, 'PUT', '/api/meals/plan', { date: MON, title: 'Cake' })).status).toBe(403);
  });

  it('applies a proposed week in one call: validates everything first, fills gaps or replaces, and reports clashes', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['peanuts'] });
    const satay = await addRecipe({ title: 'Satay noodles', ingredients: [ing(2, 'tbsp', 'peanut butter'), ing(200, 'g', 'rice noodles')] });
    const soup = await addRecipe({ title: 'Soup' });
    await plan({ date: MON, title: 'Already here' });

    // One bad id rejects the whole call and writes nothing.
    const bad = await t.api('POST', '/api/meals/plan/apply', { meals: [{ date: day(1), recipeId: soup.id }, { date: day(2), recipeId: 'ghost' }] });
    expect(bad.status).toBe(400);
    expect(bad.body.message).toContain('meals.1');
    expect(bad.body.message).toContain('ghost');
    const twice = await t.api('POST', '/api/meals/plan/apply', { meals: [{ date: day(1), title: 'A' }, { date: day(1), title: 'B' }] });
    expect(twice.status).toBe(400);
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body).toHaveLength(1);

    const veg = await addRecipe({ title: 'Vegetable soup', ingredients: [ing(2, '', 'carrots'), ing(1, '', 'leek')] });
    const week = [
      { date: MON, recipeId: veg.id },
      { date: day(1), recipeId: satay.id, note: 'Double the sauce' },
      { date: day(2), title: 'Leftovers', leftoverOf: veg.id, cookId: t.admin.id },
      { date: day(3), slot: 'lunch', recipeId: satay.id, eaterIds: [t.admin.id] },
    ];
    const filled = await t.api<ApplyPlanResult>('POST', '/api/meals/plan/apply', { meals: week });
    expect(filled.status).toBe(200);
    expect(filled.body.applied.map((m) => [m.date, m.slot, m.title, m.leftoverOf])).toEqual([
      [day(1), 'dinner', 'Satay noodles', null],
      [day(2), 'dinner', 'Leftovers', veg.id],
      [day(3), 'lunch', 'Satay noodles', null],
    ]);
    expect(filled.body.skipped).toEqual([{ date: MON, slot: 'dinner', title: 'Vegetable soup', reason: 'There is already a meal planned then' }]);
    // Sam is not eating Thursday's lunch, so only Tuesday is flagged; the leftovers are checked like the soup.
    expect(filled.body.warnings).toEqual([{ date: day(1), slot: 'dinner', title: 'Satay noodles', memberId: sam.member.id, memberName: 'Sam', kind: 'allergy', message: 'Contains peanuts — Sam is allergic' }]);

    const replaced = await t.api<ApplyPlanResult>('POST', '/api/meals/plan/apply', { meals: week, replace: true, skipAllergyConflicts: true });
    expect(replaced.body.applied.map((m) => m.date)).toEqual([MON, day(2), day(3)]);
    expect(replaced.body.skipped).toEqual([{ date: day(1), slot: 'dinner', title: 'Satay noodles', reason: 'Contains peanuts — Sam is allergic' }]);
    expect(replaced.body.warnings).toEqual([]);
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${MON}`)).body[0].title).toBe('Vegetable soup');

    // skipAllergyConflicts leaves out diet clashes too, and anything that could not be checked for someone with an allergy.
    const priya = await t.addMember({ name: 'Priya', role: 'adult' });
    await t.api('PUT', `/api/meals/preferences/${priya.member.id}`, { diets: ['vegetarian'] });
    const ham = await addRecipe({ title: 'Ham salad', ingredients: [ing(100, 'g', 'ham'), ing(1, '', 'lettuce')] });
    const strict = await t.api<ApplyPlanResult>('POST', '/api/meals/plan/apply', {
      meals: [{ date: day(8), recipeId: ham.id }, { date: day(9), recipeId: soup.id }, { date: day(10), title: 'Prawn stir-fry' }, { date: day(11), title: 'Takeaway' }, { date: day(12), recipeId: veg.id }],
      skipAllergyConflicts: true,
    });
    expect(strict.body.applied.map((m) => m.title)).toEqual(['Vegetable soup']);
    expect(strict.body.skipped.map((x) => [x.title, x.reason])).toEqual([
      ['Ham salad', 'Contains meat — Priya is vegetarian'],
      ['Soup', 'No ingredients are listed, so we can’t check it for Sam’s allergies'],
      ['Prawn stir-fry', 'We only know this meal’s name, so we can’t check it for Sam’s allergies'],
      ['Takeaway', 'We only know this meal’s name, so we can’t check it for Sam’s allergies'],
    ]);
    // Without it everything is written, and every clash is reported.
    const loose = await t.api<ApplyPlanResult>('POST', '/api/meals/plan/apply', { meals: [{ date: day(15), recipeId: soup.id }] });
    expect(loose.body.warnings.map((w) => w.kind)).toEqual(['unchecked']);
    expect((await t.api('POST', '/api/meals/plan/apply', { meals: [] })).status).toBe(400);
  });

  it('keeps a leftovers night linked to its recipe when it is saved again under the same name', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['milk'] });
    const pie = await addRecipe({ title: 'Cottage pie', ingredients: [ing(200, 'ml', 'milk'), ing(500, 'g', 'potatoes')] });
    const left = await plan({ date: day(3), title: 'Leftovers: Cottage pie', leftoverOf: pie.id });

    // What the meal sheet sends when someone adds a note: no word about the link.
    const saved = await plan({ date: day(3), title: 'Leftovers: Cottage pie', note: 'Heat it right through' });
    expect(saved).toMatchObject({ id: left.id, leftoverOf: pie.id, note: 'Heat it right through' });
    expect(saved.warnings.map((w) => w.kind)).toContain('allergy');
    // A different name, or saying there is no link, drops it.
    expect((await plan({ date: day(3), title: 'Takeaway' })).leftoverOf).toBeNull();
    await plan({ date: day(4), title: 'Leftovers: Cottage pie', leftoverOf: pie.id });
    expect((await plan({ date: day(4), title: 'Leftovers: Cottage pie', leftoverOf: null })).leftoverOf).toBeNull();
  });

  it('holds a limited number of ideas from one child, and only the first few each hour notify', async () => {
    const send = stubNotify(t);
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const ask = (n: number) => as<{ id: string }>(t, sam.cookie, 'POST', '/api/meals/requests', { title: `Idea ${n}` });
    let last = '';
    for (let n = 0; n < MAX_OPEN_REQUESTS; n++) last = (await ask(n)).body.id;
    expect((await ask(99)).status).toBe(409);
    expect(send).toHaveBeenCalledTimes(REQUEST_NOTICES_AN_HOUR);
    // Grown-ups are not limited; taking one back makes room, and an hour later the grown-ups hear again.
    expect((await t.api('POST', '/api/meals/requests', { title: 'Roast' })).status).toBe(200);
    await as(t, sam.cookie, 'DELETE', `/api/meals/requests/${last}`);
    setClock(t, '2026-12-07T11:01:00.000Z');
    expect((await ask(100)).status).toBe(200);
    expect(send).toHaveBeenCalledTimes(REQUEST_NOTICES_AN_HOUR + 1);
  });

  it('lets children ask for a meal; an adult drops it into the plan', async () => {
    const send = stubNotify(t);
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const mia = await t.addMember({ name: 'Mia', role: 'child' });
    const r = await addRecipe({ title: 'Pancakes' });

    const asked = await as(t, sam.cookie, 'POST', '/api/meals/requests', { recipeId: r.id, note: 'With lemon please' });
    expect(asked.status).toBe(200);
    expect(asked.body).toMatchObject({ memberId: sam.member.id, recipeId: r.id, title: 'Pancakes', note: 'With lemon please' });
    const text = await as(t, mia.cookie, 'POST', '/api/meals/requests', { title: 'Pizza night' });
    expect((await as(t, sam.cookie, 'POST', '/api/meals/requests', {})).status).toBe(400);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'meal', title: 'Sam would like Pancakes', memberIds: [t.admin.id], dedupeKey: `meals:request:${asked.body.id}` });

    // Children can take back their own request only, and cannot plan it.
    expect((await as(t, sam.cookie, 'DELETE', `/api/meals/requests/${text.body.id}`)).status).toBe(403);
    expect((await as(t, sam.cookie, 'POST', `/api/meals/requests/${asked.body.id}/plan`, { date: day(2) })).status).toBe(403);
    expect((await as(t, mia.cookie, 'DELETE', `/api/meals/requests/${text.body.id}`)).status).toBe(200);

    const planned = await t.api<PlannedMeal>('POST', `/api/meals/requests/${asked.body.id}/plan`, { date: day(5) });
    expect(planned.body).toMatchObject({ date: day(5), slot: 'dinner', recipeId: r.id, title: 'Pancakes', note: 'Asked for by Sam' });
    expect((await t.api('GET', '/api/meals/requests')).body).toEqual([]);
    expect((await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${MON}`)).body.requests).toEqual([]);
  });

  it('shows the allergy warning on a request before it is planned, but not on a wall display', async () => {
    const finn = await t.addMember({ name: 'Finn', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${finn.member.id}`, { allergies: ['peanuts'] });
    expect((await as(t, finn.cookie, 'POST', '/api/meals/requests', { title: 'Peanut butter noodles' })).status).toBe(200);
    const [request] = (await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${MON}`)).body.requests;
    expect(request.warnings).toEqual([expect.objectContaining({ kind: 'allergy', memberName: 'Finn' })]);
    expect(request.warnings![0].message).toMatch(/peanut/i);
    const display = await displayCookie(t);
    const shown = (await as<MealWeek>(t, display, 'GET', `/api/meals/week?weekStart=${MON}`)).body.requests[0];
    expect(shown.warnings).toBeUndefined();
  });
});

/* ──────────────────────────────── Inventory ─────────────────────────────── */

describe('freezer, fridge and cupboard', () => {
  it('adds with just a name and a place, suggesting a freezer life by type', async () => {
    const quick = await stock({ name: 'Chicken thighs', place: 'freezer', suggestDate: true });
    expect(quick).toMatchObject({ place: 'freezer', addedOn: MON, dateKind: 'best-before', expiresOn: day(270), dateSuggested: true, state: 'ok', quantity: null });
    const cooked = await stock({ name: 'Leftover chicken curry', place: 'freezer', suggestDate: true });
    expect(cooked.expiresOn).toBe(day(90)); // a cooked meal, not raw chicken
    const cupboard = await stock({ name: 'Rice', suggestDate: true });
    expect(cupboard).toMatchObject({ place: 'cupboard', expiresOn: null, dateKind: null, state: 'none', daysLeft: null });

    expect(storageLife('beef mince', 'freezer')).toMatchObject({ days: 120, label: 'Raw mince and burgers' });
    expect(storageLife('sliced bread', 'freezer')).toMatchObject({ days: 90 });
    expect(storageLife('mystery tub', 'freezer')).toMatchObject({ days: 90, label: 'Frozen food' });
    expect(storageLife('beef mince', 'cupboard')).toBeNull();

    const hint = await t.api('GET', '/api/meals/inventory/suggest-date?name=salmon%20fillets&place=freezer');
    expect(hint.body).toMatchObject({ label: 'Oily fish', days: 90, date: day(90), dateKind: 'best-before', text: 'Best within 3 months in the freezer' });
    expect((await t.api('GET', '/api/meals/inventory/suggest-date?name=jam&place=cupboard')).body).toBeNull();
    expect((await t.api('POST', '/api/meals/inventory', { name: '' })).status).toBe(400);
    expect((await t.api('POST', '/api/meals/inventory', { name: 'X', expiresOn: '2026-13-01' })).status).toBe(400);
    expect((await t.api('GET', '/api/meals/inventory?place=shed')).status).toBe(400);
  });

  it('sorts by what needs using first', async () => {
    await stock({ name: 'Rice' });
    await stock({ name: 'Yoghurt', place: 'fridge', expiresOn: day(5), dateKind: 'use-by' });
    await stock({ name: 'Mince', place: 'fridge', expiresOn: MON, dateKind: 'use-by' });
    await stock({ name: 'Old ham', place: 'fridge', expiresOn: day(-1), dateKind: 'use-by' });
    await stock({ name: 'Crisps', expiresOn: day(-3), dateKind: 'best-before' });
    await stock({ name: 'Chicken', place: 'fridge', expiresOn: day(2) });
    await stock({ name: 'Open passata', place: 'fridge', openedOn: day(-2) });
    await stock({ name: 'Peas', place: 'freezer', expiresOn: day(200), dateKind: 'best-before' });

    const all = (await t.api<InventoryItem[]>('GET', '/api/meals/inventory')).body;
    expect(all.map((i) => [i.name, i.state, i.daysLeft])).toEqual([
      ['Old ham', 'expired', -1],
      ['Mince', 'today', 0],
      ['Chicken', 'soon', 2],
      ['Crisps', 'past-best', -3],
      ['Yoghurt', 'ok', 5],
      ['Peas', 'ok', 200],
      ['Open passata', 'none', null],
      ['Rice', 'none', null],
    ]);
    expect((await t.api<InventoryItem[]>('GET', '/api/meals/inventory?place=fridge')).body).toHaveLength(5);
    expect(expiryState('use-by', 3)).toBe('soon');
    expect(expiryState('use-by', 4)).toBe('ok');
    expect(expiryState('best-before', 7)).toBe('soon');
    expect(expiryState('best-before', -1)).toBe('past-best');
  });

  it('"used some" takes an amount off, "used it" removes it, and moving out of the freezer starts the defrost clock', async () => {
    const mince = await stock({ name: 'Beef mince', place: 'freezer', quantity: 1, unit: 'kg', expiresOn: day(100), dateKind: 'best-before' });

    const some = await t.api<{ item: InventoryItem | null }>('POST', `/api/meals/inventory/${mince.id}/use`, { amount: 250, unit: 'g' });
    expect(some.body.item).toMatchObject({ quantity: 0.75, unit: 'kg', openedOn: MON });
    expect((await t.api('POST', `/api/meals/inventory/${mince.id}/use`, { amount: 1, unit: 'tin' })).status).toBe(400);

    const moved = await t.api<InventoryItem>('POST', `/api/meals/inventory/${mince.id}/move`, { place: 'fridge', spot: 'Bottom shelf' });
    expect(moved.body).toMatchObject({ place: 'fridge', spot: 'Bottom shelf', dateKind: 'use-by', expiresOn: day(1), dateSuggested: true, state: 'soon' });

    // Back into the freezer: a fresh typical life, as a suggestion.
    const back = await t.api<InventoryItem>('POST', `/api/meals/inventory/${mince.id}/move`, { place: 'freezer' });
    expect(back.body).toMatchObject({ place: 'freezer', spot: '', dateKind: 'best-before', expiresOn: day(120), dateSuggested: true });
    // A date someone types is theirs.
    const typed = await t.api<InventoryItem>('PATCH', `/api/meals/inventory/${mince.id}`, { expiresOn: day(30), notes: 'Two packs' });
    expect(typed.body).toMatchObject({ expiresOn: day(30), dateSuggested: false, notes: 'Two packs' });

    const rest = await t.api<{ item: InventoryItem | null }>('POST', `/api/meals/inventory/${mince.id}/use`, { amount: 0.75 });
    expect(rest.body.item).toBeNull();
    expect((await t.api<InventoryItem[]>('GET', '/api/meals/inventory')).body).toEqual([]);

    // Cupboard to fridge keeps the date on the packet.
    const jar = await stock({ name: 'Pesto', expiresOn: day(60), dateKind: 'best-before' });
    expect((await t.api<InventoryItem>('POST', `/api/meals/inventory/${jar.id}/move`, { place: 'fridge' })).body).toMatchObject({ expiresOn: day(60), dateSuggested: false });
    const used = await t.api<{ item: InventoryItem | null }>('POST', `/api/meals/inventory/${jar.id}/use`, {});
    expect(used.body.item).toBeNull();
    expect((await t.api('POST', `/api/meals/inventory/${jar.id}/use`, {})).status).toBe(404);
  });

  it('can put something back exactly as it was after a mis-tapped "used up", and a partial edit leaves the amount alone', async () => {
    const peas = await stock({ name: 'Peas', place: 'freezer', quantity: 1, unit: 'bag', suggestDate: true, spot: 'Top drawer', notes: 'Petits pois' });
    expect(peas.dateSuggested).toBe(true);
    await t.api('POST', `/api/meals/inventory/${peas.id}/use`, {});
    // What the Kitchen page's Undo sends back.
    const { id: _id, daysLeft: _d, state: _s, updatedAt: _u, ...rest } = peas;
    const back = await t.api<InventoryItem>('POST', '/api/meals/inventory', rest);
    expect(back.body).toMatchObject({ name: 'Peas', place: 'freezer', spot: 'Top drawer', quantity: 1, unit: 'bag', addedOn: peas.addedOn, expiresOn: peas.expiresOn, dateKind: peas.dateKind, dateSuggested: true, notes: 'Petits pois' });

    // Someone uses 2 of 6 eggs while another person edits only the note: the note changes, the 4 stays.
    const eggs = await stock({ name: 'Eggs', place: 'fridge', quantity: 6 });
    await t.api('POST', `/api/meals/inventory/${eggs.id}/use`, { amount: 2 });
    const noted = await t.api<InventoryItem>('PATCH', `/api/meals/inventory/${eggs.id}`, { notes: 'Free range' });
    expect(noted.body).toMatchObject({ quantity: 4, notes: 'Free range' });
  });

  it('takes no more once the kitchen list is full', async () => {
    const add = t.app.db.prepare(`INSERT INTO meals_inventory (id, name, place, added_on, created_at, updated_at) VALUES (?, 'Tin', 'cupboard', ?, ?, ?)`);
    t.app.db.transaction(() => {
      for (let i = 0; i < MAX_ITEMS - 1; i++) add.run(`bulk-${i}`, MON, NOW, NOW);
    })();
    await stock({ name: 'The last one' });
    expect((await t.api('POST', '/api/meals/inventory', { name: 'One more' })).status).toBe(409);
    expect((await t.api('DELETE', '/api/meals/inventory/bulk-0')).status).toBe(200);
    await stock({ name: 'Room again' });
  });

  it('lets children keep the inventory up to date, but not a wall display', async () => {
    const kid = await t.addMember({ name: 'Sam', role: 'child' });
    const added = await as<InventoryItem>(t, kid.cookie, 'POST', '/api/meals/inventory', { name: 'Ice lollies', place: 'freezer' });
    expect(added.status).toBe(200);
    expect((await as(t, kid.cookie, 'POST', `/api/meals/inventory/${added.body.id}/use`, {})).status).toBe(200);
    const display = await displayCookie(t);
    expect((await as(t, display, 'GET', '/api/meals/inventory')).status).toBe(200);
    expect((await as(t, display, 'POST', '/api/meals/inventory', { name: 'Milk' })).status).toBe(403);
  });
});

describe('food expiry reminders', () => {
  it('reports dated food to the household agenda with the right reminder days', async () => {
    const adult = await t.addMember({ name: 'Priya', role: 'adult' });
    await t.addMember({ name: 'Sam', role: 'child' });
    const chicken = await stock({ name: 'Chicken thighs', place: 'fridge', spot: 'Top shelf', expiresOn: day(2), dateKind: 'use-by' });
    const flour = await stock({ name: 'Flour', expiresOn: day(40), dateKind: 'best-before' });
    const cream = await stock({ name: 'Cream', place: 'fridge', expiresOn: day(6), dateKind: 'best-before' });
    await stock({ name: 'Rice' }); // no date, no agenda item
    await stock({ name: 'Far away', expiresOn: day(300), dateKind: 'best-before' });

    const agenda = (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${MON}&to=${day(60)}`)).body.filter((a) => a.module === 'meals');
    expect(agenda.map((a) => [a.id, a.date, a.title, a.remindDaysBefore])).toEqual([
      // Neutral titles: the same words go out days before the date as well as on it.
      [`expiry-${chicken.id}`, day(2), 'Chicken thighs — use by', [2, 0]],
      [`expiry-${cream.id}`, day(6), 'Cream — best before', [1]],
      [`expiry-${flour.id}`, day(40), 'Flour — best before', [7]],
    ]);
    expect(agenda[0]).toMatchObject({ detail: 'Use by this date · Fridge, Top shelf', url: '/meals/inventory', notifyKind: 'meal', adultOnly: false, hiddenFrom: [], icon: '🥛' });
    expect(agenda[0].memberIds.sort()).toEqual([t.admin.id, adult.member.id].sort());

    expect(expiryReminders('use-by', MON, day(30))).toEqual([2, 0]);
    expect(expiryReminders(null, MON, day(1))).toEqual([2, 0]);
    expect(expiryReminders('best-before', MON, day(15))).toEqual([7]);
    expect(expiryReminders('best-before', MON, day(14))).toEqual([1]);
    // A date Homewick only suggested for the freezer or a long-life food: no reminders.
    expect(expiryReminders('best-before', MON, day(240), { suggested: true, place: 'freezer' })).toEqual([]);
    expect(expiryReminders('best-before', MON, day(5), { suggested: true, place: 'freezer' })).toEqual([]);
    expect(expiryReminders('best-before', MON, day(90), { suggested: true, place: 'cupboard' })).toEqual([]);
    expect(expiryReminders('use-by', MON, day(3), { suggested: true, place: 'fridge' })).toEqual([2, 0]);
  });

  it('gives suggested freezer dates no reminders, and turns a pile of same-day dates into one item', async () => {
    const peas = await stock({ name: 'Peas', place: 'freezer', suggestDate: true });
    expect(peas.dateSuggested).toBe(true);
    for (let i = 0; i < 30; i++) await stock({ name: `Chicken breasts batch ${i}`, place: 'freezer', suggestDate: true });
    for (const name of ['Milk', 'Yoghurt', 'Ham', 'Cream', 'Hummus']) await stock({ name, place: 'fridge', expiresOn: day(3), dateKind: 'use-by' });
    await stock({ name: 'Cheese', place: 'fridge', expiresOn: day(4), dateKind: 'use-by' });

    const agenda = (await t.api<AgendaItem[]>('GET', `/api/agenda?from=${MON}&to=${day(400)}`)).body.filter((a) => a.module === 'meals');
    const fridge = agenda.find((a) => a.date === day(3))!;
    expect(fridge).toMatchObject({ id: `expiry-day-${day(3)}`, title: '5 things to use up', remindDaysBefore: [2, 0] });
    expect(fridge.detail).toContain('Milk, Yoghurt, Ham, Cream, Hummus');
    expect(agenda.find((a) => a.date === day(4))).toMatchObject({ title: 'Cheese — use by', remindDaysBefore: [2, 0] });
    const freezer = agenda.find((a) => a.title === '30 things to use up')!;
    expect(freezer.remindDaysBefore).toEqual([]);
    expect(agenda.find((a) => a.id === `expiry-${peas.id}`)).toMatchObject({ title: 'Peas — best used by about', remindDaysBefore: [] });

    // So: one notification for the five fridge things, none for the freezer.
    const send = stubNotify(t);
    expect(await t.app.registry.sendDueReminders(new Date(`${day(1)}T10:00:00.000Z`))).toBe(1);
    expect(send.mock.calls[0][0].title).toContain('5 things to use up');
    const freezerDay = new Date(`${freezer.date}T10:00:00.000Z`);
    for (const back of [0, 1, 7]) {
      const when = new Date(freezerDay.getTime() - back * 86_400_000);
      expect(await t.app.registry.sendDueReminders(when)).toBe(0);
    }
  });

  it('has core send the reminders two days before and on the day, to the adults only', async () => {
    const send = stubNotify(t);
    await t.addMember({ name: 'Sam', role: 'child' });
    await stock({ name: 'Chicken thighs', place: 'fridge', expiresOn: day(2), dateKind: 'use-by' });
    await stock({ name: 'Flour', expiresOn: day(40), dateKind: 'best-before' });

    expect(await t.app.registry.sendDueReminders(new Date(NOW))).toBe(1);
    expect(send.mock.calls[0][0]).toMatchObject({ kind: 'meal', title: '🥛 Chicken thighs — use by', body: 'In 2 days · Use by this date · Fridge', url: '/meals/inventory', memberIds: [t.admin.id] });
    // The next day: nothing. On the day: again. A week before the flour's best-before: once.
    expect(await t.app.registry.sendDueReminders(new Date('2026-12-08T10:00:00.000Z'))).toBe(0);
    expect(await t.app.registry.sendDueReminders(new Date('2026-12-09T10:00:00.000Z'))).toBe(1);
    expect(send.mock.calls[1][0].body).toContain('Today');
    expect(await t.app.registry.sendDueReminders(new Date('2027-01-09T10:00:00.000Z'))).toBe(1);
    // A week early, so it must not say "today".
    expect(send.mock.calls[2][0].title).toBe('🥫 Flour — best before');
    expect(send.mock.calls[2][0].body).toContain('In 7 days');
  });
});

/* ──────────────────────────────── Shopping ─────────────────────────────── */

describe('shopping list from the plan', () => {
  it('scales to servings, merges what can be merged, lists incompatible units separately and groups by section', async () => {
    const a = await addRecipe({
      title: 'Bolognese',
      servings: 4,
      ingredients: [ing(500, 'g', 'beef mince'), ing(1, '', 'onion'), ing(2, 'tin', 'chopped tomatoes'), ing(1, 'tbsp', 'olive oil'), ing(200, 'ml', 'milk'), ing(null, '', 'salt'), ing(300, 'ml', 'water'), ing(1, 'tsp', 'dried oregano')],
    });
    const b = await addRecipe({
      title: 'Cottage pie',
      servings: 6,
      ingredients: [ing(0.75, 'kg', 'Beef mince'), ing(2, '', 'Onions'), ing(400, 'g', 'chopped tomatoes'), ing(2, 'tsp', 'olive oil'), ing(0.5, 'l', 'milk'), ing(1, 'pinch', 'salt'), ing(40, 'g', 'parmesan', { optional: true })],
    });
    await plan({ date: MON, recipeId: a.id, servings: 8 }); // double
    await plan({ date: day(2), recipeId: b.id, servings: 3 }); // half
    await plan({ date: day(3), title: 'Takeaway' });
    await plan({ date: day(9), recipeId: a.id, servings: 4 }); // outside the range

    const s = await shopping();
    expect(s).toMatchObject({ from: MON, to: day(6), mealCount: 3, freeTextMeals: ['Takeaway'] });
    expect(s.sections.map((x) => [x.section, x.label, x.listSection])).toEqual([
      ['produce', 'Fruit & veg', 'Fruit & veg'],
      ['meat', 'Meat & fish', 'Meat & fish'],
      ['dairy', 'Dairy & eggs', 'Dairy & eggs'],
      ['tins', 'Tins & jars', 'Cupboard'],
      ['cupboard', 'Cupboard', 'Cupboard'],
    ]);

    // 2 × 500 g + ½ × 750 g
    expect(line(s, 'beef mince')).toMatchObject({ quantity: 1.38, unit: 'kg', quantityText: '1.38 kg', section: 'meat', usedIn: ['Bolognese', 'Cottage pie'], suggested: true, have: null, buyQuantity: 1.4, buyText: '1.4 kg' });
    // 2 × 1 + ½ × 2
    expect(line(s, 'onion')).toMatchObject({ quantity: 3, unit: '', quantityText: '3' });
    // ml + l
    expect(line(s, 'milk')).toMatchObject({ quantity: 650, unit: 'ml', quantityText: '650 ml' });
    // tbsp + tsp stay in spoons: 2 tbsp + 1 tsp = 35 ml
    expect(line(s, 'olive oil')).toMatchObject({ unit: 'tbsp', quantityText: '2¼ tbsp' });
    expect(line(s, 'dried oregano')).toMatchObject({ quantity: 2, unit: 'tsp' });
    // Tins and grams are never merged: both are listed.
    const tomatoes = lines(s).filter((l) => l.name === 'Chopped tomatoes');
    expect(tomatoes.map((l) => l.quantityText).sort()).toEqual(['200 g', '4 tins']);
    // "Some salt" plus a pinch: the pinch is listed; water is never shopping; optional things are not ticked.
    expect(line(s, 'salt')).toMatchObject({ quantityText: '½ pinch', buyQuantity: null, buyText: '' });
    expect(lines(s).some((l) => l.name.toLowerCase() === 'water')).toBe(false);
    expect(line(s, 'parmesan')).toMatchObject({ optional: true, suggested: false, quantityText: '20 g' });
  });

  it('rounds what is left to buy up to something a shop sells', () => {
    expect(roundToBuy(0.75, 'tin')).toBe(1);
    expect(roundToBuy(4.25, 'tin')).toBe(5);
    expect(roundToBuy(1.5, '')).toBe(2);
    expect(roundToBuy(3.02, '')).toBe(3); // scaling noise is not another onion
    expect(roundToBuy(3.5, 'clove')).toBe(4);
    expect(roundToBuy(23, 'g')).toBe(25);
    expect(roundToBuy(113, 'g')).toBe(115);
    expect(roundToBuy(375, 'g')).toBe(375);
    expect(roundToBuy(8, 'g')).toBe(8);
    expect(roundToBuy(1.38, 'kg')).toBe(1.4);
    expect(roundToBuy(2.25, 'tbsp')).toBe(2.25);
    expect(roundToBuy(0.5, 'pinch')).toBeNull();
    expect(roundToBuy(null, '')).toBeNull();
  });

  it('takes off what is already in the house and shows it as "you have this"', async () => {
    const r = await addRecipe({
      title: 'Traybake',
      servings: 4,
      ingredients: [ing(600, 'g', 'chicken thighs'), ing(3, '', 'red onions'), ing(1, 'kg', 'potatoes'), ing(2, 'tin', 'chopped tomatoes'), ing(200, 'g', 'frozen peas'), ing(1, '', 'lemon'), ing(2, 'tbsp', 'olive oil'), ing(250, 'ml', 'coconut milk')],
    });
    await plan({ date: MON, recipeId: r.id, servings: 4 });

    const thighs = await stock({ name: 'Chicken thighs', place: 'freezer', quantity: 1, unit: 'kg' }); // more than enough
    await stock({ name: 'Red onions', quantity: 2, unit: '' }); // not enough
    await stock({ name: 'Potatoes', quantity: 400, unit: 'g' });
    await stock({ name: 'Potatoes', quantity: 0.35, unit: 'kg' }); // two lots add up: 750 g of 1 kg
    await stock({ name: 'Tinned tomatoes', quantity: 2, unit: 'tin' });
    await stock({ name: 'Peas', place: 'freezer' }); // no amount: cannot compare
    await stock({ name: 'Lemons', place: 'fridge', quantity: 2, expiresOn: day(-2), dateKind: 'use-by' }); // out of date: does not count
    await stock({ name: 'Olive oil', quantity: 1, unit: 'bottle' }); // different kind of unit: cannot compare
    await stock({ name: 'Milk', place: 'fridge', quantity: 2, unit: 'l' }); // not coconut milk

    const s = await shopping();
    expect(line(s, 'chicken thighs')).toMatchObject({ suggested: false, buyText: '600 g', have: { itemId: thighs.id, name: 'Chicken thighs', place: 'freezer', quantityText: '1 kg', covers: 'all' } });
    expect(line(s, 'red onions')).toMatchObject({ suggested: true, quantityText: '3', buyQuantity: 1, buyText: '1', have: { name: 'Red onions', covers: 'some', quantityText: '2' } });
    expect(line(s, 'potatoes')).toMatchObject({ suggested: true, buyQuantity: 250, buyText: '250 g', have: { covers: 'some', quantityText: '2 lots' } });
    expect(line(s, 'chopped tomatoes')).toMatchObject({ suggested: false, have: { name: 'Tinned tomatoes', covers: 'all' } });
    // Something matches but the amounts cannot be compared: it stays ticked ("you may have this").
    expect(line(s, 'frozen peas')).toMatchObject({ suggested: true, buyText: '200 g', have: { name: 'Peas', covers: 'unknown' } });
    expect(line(s, 'lemon')).toMatchObject({ suggested: true, have: null });
    expect(line(s, 'olive oil')).toMatchObject({ suggested: true, have: { covers: 'unknown' } });
    expect(line(s, 'coconut milk')).toMatchObject({ suggested: true, have: null });

    // Counts and weights meet through a typical item weight: 2 onions needed, 1 kg in the cupboard.
    expect(inTermsOf(toBase(2, ''), toBase(1, 'kg'), 150)).toBeCloseTo(6.67, 1);
    expect(inTermsOf(toBase(300, 'g'), toBase(2, ''), 150)).toBe(300);
    expect(inTermsOf(toBase(2, ''), toBase(1, 'kg'))).toBeNull();
    expect(inTermsOf(toBase(2, 'tin'), toBase(400, 'g'), 400)).toBeNull();
  });

  it('counts what is in the house once across lines, and only against the same food', async () => {
    // The reviewer's example, exactly.
    const soup = await addRecipe({ title: 'Soup', servings: 4, ingredients: [ing(2, '', 'onions'), ing(2, '', 'red pepper'), ing(20, 'g', 'fresh ginger'), ing(200, 'ml', 'white wine')] });
    const curry = await addRecipe({ title: 'Curry', servings: 4, ingredients: [ing(3, '', 'red onions'), ing(4, '', 'salmon fillets')] });
    const stew = await addRecipe({ title: 'Stew', servings: 4, ingredients: [ing(2, '', 'onions')] });
    await plan({ date: day(1), recipeId: soup.id, servings: 4 });
    await plan({ date: day(2), recipeId: curry.id, servings: 4 });
    await plan({ date: day(3), recipeId: stew.id, servings: 4 });
    await stock({ name: 'Onions', quantity: 3 });
    await stock({ name: 'Pepper' });
    await stock({ name: 'Ground ginger' });
    await stock({ name: 'Red wine', quantity: 750, unit: 'ml' });
    await stock({ name: 'Smoked salmon', place: 'fridge', quantity: 1, unit: 'pack' });

    const s = await shopping();
    // 4 onions needed, 3 in the house: 1 to buy, and the 3 are not counted again for anything else.
    expect(line(s, 'onions')).toMatchObject({ quantityText: '4', buyText: '1', suggested: true, have: { name: 'Onions', covers: 'some' } });
    expect(line(s, 'red onions')).toMatchObject({ buyText: '3', suggested: true, have: null });
    expect(line(s, 'red pepper')).toMatchObject({ suggested: true, have: null });
    expect(line(s, 'fresh ginger')).toMatchObject({ suggested: true, have: null });
    expect(line(s, 'white wine')).toMatchObject({ suggested: true, have: null });
    expect(line(s, 'salmon fillets')).toMatchObject({ suggested: true, have: null });
  });

  it('counts what the meals before a later shop will use from the house first, so the family is not left short', async () => {
    // Today (Monday) tonight's fajitas use all 8 wraps and 3 of the 4 chicken breasts.
    const fajitas = await addRecipe({ title: 'Fajitas', servings: 4, ingredients: [ing(8, '', 'tortilla wraps'), ing(3, '', 'chicken breasts')] });
    const wraps = await addRecipe({ title: 'Chicken wraps', servings: 4, ingredients: [ing(10, '', 'tortilla wraps'), ing(4, '', 'chicken breasts')] });
    await plan({ date: MON, recipeId: fajitas.id, servings: 4 });
    await plan({ date: day(7), recipeId: wraps.id, servings: 4 });
    await stock({ name: 'Tortilla wraps', place: 'cupboard', quantity: 8 });
    await stock({ name: 'Chicken breasts', place: 'freezer', quantity: 4 });

    const later = await shopping(day(7), day(13));
    expect(later.earlierMeals).toEqual(['Fajitas']);
    expect(line(later, 'tortilla wraps')).toMatchObject({ suggested: true, buyText: '10', usedEarlier: ['Fajitas'] });
    expect(line(later, 'chicken breasts')).toMatchObject({ suggested: true, buyText: '3', have: { covers: 'some' }, usedEarlier: ['Fajitas'] });
    // Shopping from today counts tonight as part of the shop itself.
    const now = await shopping(MON, day(13));
    expect(now.earlierMeals).toEqual([]);
    expect(line(now, 'tortilla wraps')).toMatchObject({ buyText: '10' });
    expect(line(now, 'chicken breasts')).toMatchObject({ buyText: '3' });
  });

  it('puts spoonfuls of spices and oil on the list as "check you have some", not 1¼ tsp', async () => {
    const r = await addRecipe({ title: 'Chilli', servings: 4, ingredients: [ing(1.25, 'tsp', 'ground cumin'), ing(2, 'tbsp', 'vegetable oil'), ing(500, 'g', 'beef mince')] });
    await plan({ date: MON, recipeId: r.id, servings: 4 });
    const s = await shopping();
    expect(line(s, 'ground cumin')).toMatchObject({ checkOnly: true, buyText: '', quantityText: '1¼ tsp', suggested: true });
    expect(line(s, 'vegetable oil')).toMatchObject({ checkOnly: true, buyText: '' });
    expect(line(s, 'beef mince')).toMatchObject({ checkOnly: false, buyText: '500 g' });
  });

  it('prices lines from the family’s own prices first, then the rough table, and totals only what is ticked', async () => {
    const r = await addRecipe({ title: 'Tea', servings: 2, ingredients: [ing(500, 'g', 'beef mince'), ing(2, '', 'onions'), ing(1, 'tin', 'chopped tomatoes'), ing(100, 'g', 'dragon fruit'), ing(30, 'g', 'butter', { optional: true })] });
    await plan({ date: MON, recipeId: r.id, servings: 2 });

    let s = await shopping();
    expect(line(s, 'beef mince')).toMatchObject({ estimatedPrice: 3.25, priceRough: true }); // £6.50/kg
    expect(line(s, 'onions')).toMatchObject({ estimatedPrice: 0.3, priceRough: true }); // 2 × 150 g at £1/kg
    expect(line(s, 'chopped tomatoes')).toMatchObject({ estimatedPrice: 0.5 });
    expect(line(s, 'dragon fruit')).toMatchObject({ estimatedPrice: null });
    expect(s).toMatchObject({ estimatedTotal: 4.05, unpriced: 1, rough: true });

    const saved = await t.api('PUT', '/api/meals/prices', { name: 'Beef mince', price: 4, quantity: 500, unit: 'g' });
    expect(saved.body).toMatchObject({ key: 'beef mince', price: 4, quantity: 500, unit: 'g', rough: false });
    await t.api('PUT', '/api/meals/prices', { name: 'dragon fruit', price: 1.5 }); // each — cannot price grams from it
    await t.api('PUT', '/api/meals/prices', { name: 'Onion', price: 0.4 }); // each; "onions" meets "onion"
    s = await shopping();
    expect(line(s, 'beef mince')).toMatchObject({ estimatedPrice: 4, priceRough: false });
    expect(line(s, 'onions')).toMatchObject({ estimatedPrice: 0.8, priceRough: false });
    expect(s.estimatedTotal).toBe(5.3);

    // Having it in the house takes it out of the total.
    await stock({ name: 'Beef mince', place: 'fridge', quantity: 500, unit: 'g' });
    expect((await shopping()).estimatedTotal).toBe(1.3);

    const prices = (await t.api<{ key: string; rough: boolean }[]>('GET', '/api/meals/prices')).body;
    expect(prices.filter((p) => !p.rough).map((p) => p.key)).toEqual(['beef mince', 'dragon fruit', 'onion']);
    expect(prices.filter((p) => p.rough).length).toBe(ROUGH_PRICES.length - 2);
    expect((await t.api('DELETE', '/api/meals/prices/onion')).status).toBe(200);
    expect((await t.api('DELETE', '/api/meals/prices/onion')).status).toBe(404);
    expect((await t.api('PUT', '/api/meals/prices', { name: 'x', price: -1 })).status).toBe(400);
    expect((await t.api('GET', `/api/meals/shopping?from=${day(3)}&to=${MON}`)).status).toBe(400);
    expect((await t.api('GET', `/api/meals/shopping?from=${MON}&to=${day(60)}`)).status).toBe(400);
  });

  it('never takes a price for a pack or a bunch as the price of one item', () => {
    const own = (key: string, price: number, unit: string, quantity = 1) => ({ key, name: key, price, quantity, unit, updated_at: NOW });
    const packs = createPriceBook([own('bacon', 2.5, 'pack'), own('mushroom', 1, 'pack'), own('sausage', 2, 'pack'), own('garlic', 1, 'pack'), own('spring onion', 0.6, 'bunch')]);
    // Where the pack price cannot be used, the rough guide stands in, marked as rough.
    expect(packs.cost('bacon', 200, 'g')).toEqual({ amount: expect.closeTo(1.6, 5), rough: true });
    expect(packs.cost('mushrooms', 250, 'g')).toEqual({ amount: expect.closeTo(0.9, 5), rough: true });
    expect(packs.cost('sausages', 8, '')).toEqual({ amount: expect.closeTo(2.508, 5), rough: true });
    expect(packs.cost('garlic', 2, 'clove')).toEqual({ amount: expect.closeTo(0.05, 5), rough: true });
    expect(packs.cost('spring onions', 30, 'g')).toEqual({ amount: expect.closeTo(0.16, 5), rough: true });
    expect(packs.cost('bacon', 2, 'pack')).toEqual({ amount: 5, rough: false });
    // With no rough guide either, there is still no price.
    expect(createPriceBook([own('saffron', 4, 'pack')]).cost('saffron', 1, 'g')).toBeNull();
    // Without their own price, one pack is not one rasher either; single items and tins still work.
    const none = createPriceBook([]);
    expect(none.cost('bacon', 1, 'pack')).toBeNull();
    expect(none.cost('bacon', 4, 'rasher')?.amount).toBeCloseTo(0.96, 5);
    expect(none.cost('chopped tomatoes', 2, 'tin')?.amount).toBeCloseTo(1, 5);
    // A price for one item, or per kilo, still converts.
    const each = createPriceBook([own('bacon', 0.3, ''), own('garlic', 5, 'kg'), own('chopped tomato', 0.8, 'tin'), own('egg', 1.5, '', 6)]);
    expect(each.cost('bacon', 90, 'g')?.amount).toBeCloseTo(0.9, 5);
    expect(each.cost('garlic', 2, 'clove')?.amount).toBeCloseTo(0.04, 5); // 4 g a clove
    expect(each.cost('chopped tomatoes', 200, 'g')?.amount).toBeCloseTo(0.4, 5);
    expect(each.cost('eggs', 3, '')?.amount).toBeCloseTo(0.75, 5);
  });

  it('works out prices across units', () => {
    const book = createPriceBook([{ key: 'saffron', name: 'saffron', price: 5, quantity: 1, unit: 'g', updated_at: NOW }]);
    expect(book.cost('garlic', 3, 'clove')).toEqual({ amount: expect.closeTo(0.075, 5), rough: true });
    expect(book.cost('chopped tomatoes', 400, 'g')?.amount).toBeCloseTo(0.5, 5); // a 400 g tin
    expect(book.cost('milk', 500, 'ml')?.amount).toBeCloseTo(0.6, 5);
    expect(book.cost('olive oil', 1, 'tbsp')?.amount).toBeCloseTo(0.1125, 5);
    expect(book.cost('Pork sausages', 8, '')?.amount).toBeCloseTo(2.508, 3);
    expect(book.cost('saffron', 0.5, 'g')).toEqual({ amount: 2.5, rough: false });
    expect(book.cost('saffron', 1, 'pinch')).toBeNull();
    expect(book.cost('unobtainium', 1, 'kg')).toBeNull();
    expect(book.cost('milk', null, '')).toBeNull();
    // A recipe with most of it unpriced gets no total rather than a misleading one.
    const none = book.recipeCost([ing(1, '', 'unobtainium'), ing(1, '', 'mystery'), ing(1, '', 'onion')].map((i) => ({ ...i, note: '', section: 'other' as const, optional: false })), 4, null);
    expect(none).toMatchObject({ total: null, source: 'none', missing: ['unobtainium', 'mystery'] });
    expect(book.recipeCost([], 4, 12)).toMatchObject({ total: 12, perServing: 3, source: 'manual' });
  });
});

/* ──────────────────────────────── Costs & budget ─────────────────────────────── */

describe('weekly cost', () => {
  it('adds up the week against the budget and reports one weekly food cost', async () => {
    const starters = await addStarters(['spag-bol', 'veggie-chilli', 'jacket-potatoes']);
    const bol = starters.get('spag-bol')!;
    expect(bol.cost.total).toBeGreaterThan(4);
    await plan({ date: MON, recipeId: bol.id, servings: 4 });
    await plan({ date: day(1), recipeId: starters.get('veggie-chilli')!.id, servings: 6 });
    await plan({ date: day(2), title: 'Takeaway', cost: 30 });
    await plan({ date: day(3), title: 'Leftovers' });

    const week = (await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${MON}`)).body;
    const expected = Math.round((bol.cost.total! + starters.get('veggie-chilli')!.cost.total! + 30) * 100) / 100;
    expect(week).toMatchObject({ weekStart: MON, weekEnd: day(6), today: MON, slots: ['dinner'] });
    expect(week.cost).toMatchObject({ estimated: expected, knownMeals: 3, plannedMeals: 4, rough: true, weeklyBudget: null, remaining: null });
    // A meal for twice as many costs twice as much.
    const double = await plan({ date: MON, recipeId: bol.id, servings: 8 });
    expect(double.estimatedCost).toBeCloseTo(bol.cost.total! * 2, 1);

    // No budget: the estimate, marked as one.
    let costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'meals');
    expect(costs).toHaveLength(1);
    expect(costs[0]).toMatchObject({ id: 'weekly-food', category: 'food', frequency: 'weekly', estimated: true, kind: 'estimated', url: '/meals', nextDue: null });
    expect(costs[0].amount).toBeCloseTo(expected + bol.cost.total!, 1);

    // With a budget: the budget itself.
    await t.api('PUT', '/api/meals/settings', { weeklyBudget: 120 });
    costs = (await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'meals');
    // An allowance: Money counts logged food spending instead of it, not on top of it.
    expect(costs).toEqual([expect.objectContaining({ id: 'weekly-food', amount: 120, estimated: false, kind: 'allowance', label: 'Food shopping (weekly budget)' })]);
    const budgeted = (await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${MON}`)).body;
    expect(budgeted.cost.weeklyBudget).toBe(120);
    expect(budgeted.cost.remaining).toBeCloseTo(120 - budgeted.cost.estimated, 2);
  });

  it('reports nothing when there is no budget and too little planned to estimate from', async () => {
    const starters = await addStarters(['spag-bol']);
    await plan({ date: MON, recipeId: starters.get('spag-bol')!.id });
    expect((await t.api<CostItem[]>('GET', '/api/costs')).body.filter((c) => c.module === 'meals')).toEqual([]);
    expect(weekStartOf('2026-12-09', 1)).toBe('2026-12-07');
    expect(weekStartOf('2026-12-09', 0)).toBe('2026-12-06');
    expect(weekStartOf('2026-12-06', 1)).toBe('2026-11-30');
  });
});

/* ──────────────────────────────── Plan my week ─────────────────────────────── */

const recipeFor = (over: Partial<Recipe> & { id: string; title: string }): Recipe => ({
  description: '',
  servings: 4,
  prepMinutes: 10,
  cookMinutes: 30,
  totalMinutes: 40,
  tags: [],
  rating: null,
  favourite: false,
  favouriteOf: [],
  timesCooked: 0,
  lastCooked: null,
  contains: [],
  // A test recipe is read unless it says otherwise (the real store works this out from the ingredients).
  checked: true,
  checkLabel: [],
  cost: { total: 8, perServing: 2, source: 'prices', rough: true, missing: [] },
  ingredientCount: 0,
  ingredients: [],
  steps: [],
  sourceUrl: '',
  estimatedCost: null,
  detected: [],
  containsAdded: [],
  containsRemoved: [],
  containsAuto: true,
  starterKey: null,
  createdBy: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const need = (name: string, section: 'meat' | 'produce' | 'other' = 'other') => ({ quantity: 1, unit: '', name, note: '', section, optional: false });
const week = Array.from({ length: 7 }, (_v, i) => day(i));
const calm = new Map<string, { busy: boolean; why: string | null }>(week.map((d) => [d, { busy: false, why: null }]));
const eater = (id: string, name: string, prefs: Partial<{ diets: any[]; allergies: any[]; otherAllergies: string[]; dislikes: string[] }> = {}) => ({ id, name, prefs: { diets: [], allergies: [], otherAllergies: [], dislikes: [], ...prefs } });

const baseInput = (over: Partial<PlannerInput>): PlannerInput => ({
  today: MON,
  days: week,
  slots: ['dinner'],
  recipes: [],
  eaters: [eater('a', 'Alex')],
  inventory: [],
  fixed: [],
  recent: [],
  evenings: calm,
  weeklyBudget: null,
  servings: 4,
  seed: 1,
  ...over,
});

const stockItem = (over: Partial<InventoryItem> & { id: string; name: string }): InventoryItem => ({
  place: 'fridge',
  spot: '',
  quantity: null,
  unit: '',
  addedOn: MON,
  dateKind: null,
  expiresOn: null,
  dateSuggested: false,
  openedOn: null,
  notes: '',
  daysLeft: null,
  state: 'none',
  updatedAt: NOW,
  ...over,
});

describe('the built-in planner', () => {
  const library = [
    recipeFor({ id: 'nutty', title: 'Almond chicken', contains: ['nuts', 'meat'], favourite: true, rating: 5, ingredients: [need('chicken breast', 'meat'), need('ground almonds')] }),
    recipeFor({ id: 'satay', title: 'Satay noodles', contains: ['peanuts', 'gluten'], favourite: true, rating: 5, ingredients: [need('peanut butter')] }),
    recipeFor({ id: 'beef', title: 'Beef stew', contains: ['meat'], ingredients: [need('stewing beef', 'meat')], totalMinutes: 150 }),
    recipeFor({ id: 'kiwi', title: 'Kiwi salad', ingredients: [need('kiwi fruit', 'produce')] }),
    ...['Veg chilli', 'Lentil soup', 'Bean burgers', 'Veg curry', 'Tomato pasta', 'Mushroom risotto', 'Stuffed peppers', 'Veg stir-fry'].map((title, i) =>
      recipeFor({ id: `veg${i}`, title, tags: i % 2 ? ['quick'] : [], totalMinutes: i % 2 ? 20 : 50, ingredients: [need(title.split(' ')[0].toLowerCase(), 'produce')] }),
    ),
  ];

  it('never proposes a meal that breaks an allergy or a diet for anyone eating — whatever the seed', () => {
    const eaters = [eater('a', 'Alex'), eater('s', 'Sam', { allergies: ['nuts', 'peanuts'], otherAllergies: ['kiwi'] }), eater('p', 'Priya', { diets: ['vegetarian'] })];
    for (let seed = 0; seed < 40; seed++) {
      const { meals } = proposeWeek(baseInput({ recipes: library, eaters, seed }));
      expect(meals).toHaveLength(7);
      for (const m of meals) {
        expect(['nutty', 'satay', 'beef', 'kiwi'], `seed ${seed}: ${m.title}`).not.toContain(m.recipeId);
        expect(m.warnings.filter((w) => w.kind !== 'dislike')).toEqual([]);
      }
      // No repeats while there are enough recipes.
      expect(new Set(meals.map((m) => m.recipeId)).size).toBe(7);
    }
    // The same people without those rules do get the favourites.
    const free = proposeWeek(baseInput({ recipes: library, eaters: [eater('a', 'Alex')] })).meals.map((m) => m.recipeId);
    expect(free).toContain('nutty');
    expect(free).toContain('satay');
  });

  it('leaves days empty and says why when nothing suits', () => {
    const { meals, notes } = proposeWeek(baseInput({ recipes: library.slice(0, 3), eaters: [eater('s', 'Sam', { allergies: ['nuts', 'peanuts'], diets: ['vegan'] })] }));
    expect(meals).toEqual([]);
    expect(notes[0]).toContain('suit everyone');
    expect(proposeWeek(baseInput({})).notes[0]).toContain('no recipes in the library');
  });

  it('says that a week is over, rather than proposing nothing without a word', () => {
    const { meals, notes } = proposeWeek(baseInput({ recipes: library, today: day(30) }));
    expect(meals).toEqual([]);
    expect(notes).toEqual(['This week is over. Choose this week or a later one.']);
  });

  it('uses up expiring food first, on or before the day it runs out', () => {
    const chicken = stockItem({ id: 'i1', name: 'Chicken thighs', dateKind: 'use-by', expiresOn: day(3), daysLeft: 3, state: 'soon' });
    const cream = stockItem({ id: 'i2', name: 'Double cream', dateKind: 'use-by', expiresOn: day(1), daysLeft: 1, state: 'soon' });
    const recipes = [
      ...library.slice(4),
      recipeFor({ id: 'tray', title: 'Chicken traybake', ingredients: [need('chicken thighs', 'meat'), need('potatoes', 'produce')] }),
      recipeFor({ id: 'pasta', title: 'Creamy pasta', ingredients: [need('double cream'), need('pasta')] }),
    ];
    for (let seed = 0; seed < 15; seed++) {
      const { meals } = proposeWeek(baseInput({ recipes, inventory: [cream, chicken], seed }));
      const tray = meals.find((m) => m.recipeId === 'tray')!;
      const pasta = meals.find((m) => m.recipeId === 'pasta')!;
      expect(tray, `seed ${seed}`).toBeDefined();
      expect(tray.date <= day(3), `seed ${seed}: chicken on ${tray.date}`).toBe(true);
      expect(tray.reason).toBe('uses the chicken thighs that run out Thursday');
      expect(pasta.date <= day(1), `seed ${seed}: cream on ${pasta.date}`).toBe(true);
      expect(pasta.reason).toBe('uses the double cream that runs out tomorrow');
    }
  });

  it('gives the real best-before in its reasons: a date beyond this week, and says when the food will be past it by then', () => {
    // Today is Monday 7 December. Peppers best before Thursday 10th, used for a meal on Monday 14th.
    const peppers = stockItem({ id: 'p', name: 'Red peppers', dateKind: 'best-before', expiresOn: day(3), daysLeft: 3, state: 'soon' });
    expect(runsOut(peppers, MON, day(7))).toBe('are past their best-before (Thu 10 Dec) — check them first');
    expect(runsOut(peppers, MON, day(2))).toBe('are best before Thursday');
    // Cheddar best before 5 January, not "Tuesday".
    const cheddar = stockItem({ id: 'c', name: 'Mature cheddar', dateKind: 'best-before', expiresOn: '2027-01-05', daysLeft: 29, state: 'ok' });
    expect(runsOut(cheddar, MON, day(2))).toBe('is best before Tue 5 Jan');
    // Open in the fridge but good for weeks: the date is not the reason.
    expect(runsOut({ ...cheddar, openedOn: MON }, MON, day(2))).toBe('is open in the fridge');
    expect(runsOut(stockItem({ id: 'm', name: 'Milk', dateKind: 'use-by', expiresOn: day(1), daysLeft: 1, state: 'soon' }), MON, MON)).toBe('runs out tomorrow');
  });

  it('says when one person’s diet left meals out for everyone, and how to have one anyway', () => {
    const { notes } = proposeWeek(baseInput({ recipes: library, eaters: [eater('a', 'Alex'), eater('j', 'Jas', { diets: ['vegetarian'] })] }));
    expect(notes.join(' ')).toMatch(/Jas is vegetarian, so 2 meals that don’t suit were left out \(like .+\)\. To have one anyway, add it to a day yourself and note a different option for Jas\./);
    // An allergy is never offered as "have one anyway".
    expect(proposeWeek(baseInput({ recipes: library, eaters: [eater('s', 'Sam', { allergies: ['nuts', 'peanuts'] })] })).notes).toEqual([]);
  });

  it('puts quick meals on busy evenings and says so', () => {
    const evenings = new Map(calm);
    evenings.set(day(2), { busy: true, why: 'Football practice' });
    evenings.set(day(4), { busy: true, why: null });
    // No batch-cook recipes here, so no leftovers pairing gets in the way.
    for (let seed = 0; seed < 15; seed++) {
      const { meals } = proposeWeek(baseInput({ recipes: library.slice(4), evenings, seed }));
      const wed = meals.find((m) => m.date === day(2))!;
      const fri = meals.find((m) => m.date === day(4))!;
      expect(wed.totalMinutes, `seed ${seed}`).toBe(20);
      expect(wed.reason).toBe('quick (20 min) for a busy evening — Football practice');
      expect(fri.totalMinutes).toBe(20);
      expect(fri.reason).toBe('quick (20 min) for a busy evening');
    }
  });

  it('prefers favourites that have not been cooked in the last two weeks, and avoids recent repeats', () => {
    const recipes = [
      recipeFor({ id: 'fav-old', title: 'Fish pie', favourite: true, lastCooked: day(-30), timesCooked: 4 }),
      recipeFor({ id: 'fav-recent', title: 'Lasagne', favourite: true, lastCooked: day(-5), timesCooked: 4 }),
      recipeFor({ id: 'sams', title: 'Pancakes', favouriteOf: ['s'], lastCooked: day(-20), timesCooked: 2 }),
      recipeFor({ id: 'last-week', title: 'Stew', lastCooked: day(-3), timesCooked: 1 }),
      ...Array.from({ length: 6 }, (_v, i) => recipeFor({ id: `p${i}`, title: `Plain ${i}`, lastCooked: day(-18), timesCooked: 1 })),
    ];
    for (let seed = 0; seed < 15; seed++) {
      const { meals } = proposeWeek(baseInput({ recipes, eaters: [eater('a', 'Alex'), eater('s', 'Sam')], seed }));
      const ids = meals.map((m) => m.recipeId);
      expect(ids, `seed ${seed}`).toContain('fav-old');
      expect(ids).toContain('sams');
      expect(ids).not.toContain('fav-recent');
      expect(ids).not.toContain('last-week');
      expect(meals.find((m) => m.recipeId === 'fav-old')!.reason).toMatch(/^a family favourite you haven't had for \d weeks$/);
      expect(meals.find((m) => m.recipeId === 'sams')!.reason).toMatch(/^Sam's favourite/);
    }
    // Meals from the plan's recent weeks count too, even if the recipe's own stats do not show them yet.
    const { meals } = proposeWeek(baseInput({ recipes, recent: [{ date: day(-2), recipeId: 'fav-old' }] }));
    expect(meals.map((m) => m.recipeId)).not.toContain('fav-old');
  });

  it('pairs a batch-cook with a leftovers night before a busy evening', () => {
    const evenings = new Map(calm);
    evenings.set(day(3), { busy: true, why: 'Parents’ evening' });
    const recipes = [...library.slice(4), recipeFor({ id: 'batch', title: 'Big chilli', tags: ['batch-cook'] })];
    const { meals } = proposeWeek(baseInput({ recipes, evenings }));
    const cook = meals.find((m) => m.recipeId === 'batch')!;
    const left = meals.find((m) => m.date === day(3))!;
    expect(cook).toMatchObject({ date: day(2), servings: 8, estimatedCost: 16 });
    expect(cook.reason).toContain('cook double so Thursday is leftovers');
    expect(left).toMatchObject({ recipeId: null, title: 'Leftovers: Big chilli', servings: 4, estimatedCost: 0 });
    expect(left.reason).toBe('leftovers from Wednesday — nothing to cook on a busy evening (Parents’ evening)');
    expect(meals).toHaveLength(7);
    // Never when the batch-cook itself is unsuitable.
    const vegan = proposeWeek(baseInput({ recipes: [...library.slice(4), recipeFor({ id: 'batch', title: 'Big chilli', tags: ['batch-cook'], contains: ['meat'] })], evenings, eaters: [eater('p', 'Priya', { diets: ['vegan'] })] }));
    expect(vegan.meals.some((m) => m.title.startsWith('Leftovers'))).toBe(false);
  });

  it('stays within the weekly budget where costs are known, and says when it cannot', () => {
    const cost = (perServing: number) => ({ total: perServing * 4, perServing, source: 'prices' as const, rough: true, missing: [] });
    const recipes = [
      ...Array.from({ length: 5 }, (_v, i) => recipeFor({ id: `dear${i}`, title: `Steak ${i}`, favourite: true, rating: 5, cost: cost(6) })),
      ...Array.from({ length: 9 }, (_v, i) => recipeFor({ id: `cheap${i}`, title: `Beans ${i}`, cost: cost(1) })),
    ];
    // Without a budget the favourites win.
    const free = proposeWeek(baseInput({ recipes }));
    expect(free.meals.filter((m) => m.recipeId!.startsWith('dear')).length).toBe(5);

    const tight = proposeWeek(baseInput({ recipes, weeklyBudget: 50 }));
    const total = tight.meals.reduce((sum, m) => sum + (m.estimatedCost ?? 0), 0);
    expect(tight.meals).toHaveLength(7);
    expect(total).toBeLessThanOrEqual(50);
    expect(tight.notes).toEqual([]);

    // Meals already in the plan count towards the budget.
    const withFixed = proposeWeek(baseInput({ recipes, weeklyBudget: 50, fixed: [{ date: MON, slot: 'dinner', recipeId: null, title: 'Takeaway', estimatedCost: 30 }] }));
    expect(withFixed.meals).toHaveLength(6);
    expect(withFixed.meals.reduce((sum, m) => sum + (m.estimatedCost ?? 0), 30)).toBeLessThanOrEqual(54);

    const impossible = proposeWeek(baseInput({ recipes, weeklyBudget: 10 }));
    expect(impossible.meals.every((m) => m.recipeId!.startsWith('cheap'))).toBe(true);
    expect(impossible.notes[0]).toBe('About £18 over the weekly budget of £10 — the prices are rough guides.');
  });

  it('is deterministic for a seed, skips days already planned or in the past, and re-rolls one day', () => {
    const input = baseInput({ recipes: library.slice(4), seed: 42 });
    expect(proposeWeek(input)).toEqual(proposeWeek(input));
    const other = proposeWeek({ ...input, seed: 43 });
    expect(other.meals.map((m) => m.recipeId)).not.toEqual(proposeWeek(input).meals.map((m) => m.recipeId));
    expect(seeded(7)()).toBe(seeded(7)());

    const partial = proposeWeek({ ...input, today: day(2), fixed: [{ date: day(4), slot: 'dinner', recipeId: 'veg0', title: 'Veg chilli', estimatedCost: null }] });
    expect(partial.meals.map((m) => m.date)).toEqual([day(2), day(3), day(5), day(6)]);
    expect(partial.meals.map((m) => m.recipeId)).not.toContain('veg0');

    const first = proposeWeek(input).meals;
    const tuesday = first.find((m) => m.date === day(1))!;
    const reroll = proposeWeek({
      ...input,
      seed: 99,
      only: [{ date: day(1), slot: 'dinner' }],
      fixed: first.filter((m) => m.date !== day(1)).map((m) => ({ date: m.date, slot: m.slot, recipeId: m.recipeId, title: m.title, estimatedCost: m.estimatedCost })),
      exclude: [tuesday.recipeId!],
    });
    expect(reroll.meals).toHaveLength(1);
    expect(reroll.meals[0].date).toBe(day(1));
    expect(first.map((m) => m.recipeId)).not.toContain(reroll.meals[0].recipeId);

    // With nothing left that is not already on another day, a re-roll offers nothing rather than a repeat…
    const small = baseInput({ recipes: library.slice(4, 11), seed: 5 });
    const week = proposeWeek(small).meals;
    expect(new Set(week.map((m) => m.recipeId)).size).toBe(7);
    const stuck = proposeWeek({
      ...small,
      only: [{ date: day(1), slot: 'dinner' }],
      fixed: week.filter((m) => m.date !== day(1)).map((m) => ({ date: m.date, slot: m.slot, recipeId: m.recipeId, title: m.title, estimatedCost: m.estimatedCost })),
      exclude: [week.find((m) => m.date === day(1))!.recipeId!],
    });
    expect(stuck.meals).toEqual([]);
    // …though a whole week from a tiny library still gets filled, repeats and all.
    for (let seed = 0; seed < 12; seed++) {
      const tiny = proposeWeek(baseInput({ recipes: library.slice(4, 7), seed }));
      expect(tiny.meals).toHaveLength(7);
      const ids = tiny.meals.map((m) => m.recipeId!);
      // Shared out evenly (3 recipes over 7 nights: 3 + 2 + 2) and never the same thing two nights running.
      expect(Object.values(Object.fromEntries(ids.map((id) => [id, ids.filter((x) => x === id).length]))).sort()).toEqual([2, 2, 3]);
      expect(ids.some((id, i) => i > 0 && ids[i - 1] === id)).toBe(false);
      expect(tiny.notes.join(' ')).toMatch(/not enough recipes that suit everyone/);
    }
    expect(week.length && proposeWeek(small).notes.join(' ')).not.toMatch(/not enough recipes/);
  });

  it('plans breakfasts and lunches only from recipes tagged for them', () => {
    const recipes = [...library.slice(4), recipeFor({ id: 'porridge', title: 'Porridge', tags: ['breakfast'] })];
    const { meals, notes } = proposeWeek(baseInput({ recipes, slots: ['breakfast', 'lunch', 'dinner'] }));
    expect(meals.filter((m) => m.slot === 'breakfast').every((m) => m.recipeId === 'porridge')).toBe(true);
    expect(meals.filter((m) => m.slot === 'breakfast')).toHaveLength(7); // repeats allowed when there is only one
    expect(meals.filter((m) => m.slot === 'lunch')).toEqual([]);
    expect(meals.filter((m) => m.slot === 'dinner').map((m) => m.recipeId)).not.toContain('porridge');
    expect(notes).toEqual(['No recipes are tagged "lunch", so lunches were left for you to fill in.']);
  });
});

describe('planning a week through the API', () => {
  async function household() {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['fish'], dislikes: ['spinach'] });
    const starters = await addStarters();
    await t.api('POST', `/api/meals/recipes/${starters.get('chicken-fajitas')!.id}/favourite`, { favourite: true });
    await t.api('PUT', '/api/meals/settings', { weeklyBudget: 80 });
    return { sam, starters };
  }
  const busyWednesday = () => {
    t.app.services.events = {
      occurrences: () =>
        [
          { title: 'Swimming lesson', allDay: false, occurrenceStart: `${day(2)}T17:00:00.000Z`, occurrenceEnd: `${day(2)}T18:00:00.000Z` },
          { title: 'Dentist', allDay: false, occurrenceStart: `${day(3)}T09:00:00.000Z`, occurrenceEnd: `${day(3)}T09:30:00.000Z` },
          { title: 'Birthday', allDay: true, occurrenceStart: day(4), occurrenceEnd: day(4) },
        ] as never,
    };
  };

  it('gives a planner everything it needs in one object', async () => {
    const { sam, starters } = await household();
    busyWednesday();
    await stock({ name: 'Chicken breasts', place: 'fridge', expiresOn: day(2), dateKind: 'use-by', quantity: 3 });
    await stock({ name: 'Rice' });
    await plan({ date: day(-4), recipeId: starters.get('spag-bol')!.id });
    await plan({ date: day(-30), recipeId: starters.get('cottage-pie')!.id }); // too long ago for "recent"
    await plan({ date: day(1), title: 'Takeaway' });
    await as(t, sam.cookie, 'POST', '/api/meals/requests', { title: 'Pizza' });

    const res = await t.api<PlanningContext>('GET', `/api/meals/planning-context?weekStart=${MON}`);
    expect(res.status).toBe(200);
    const c = res.body;
    expect(c).toMatchObject({ weekStart: MON, weekEnd: day(6), today: MON, slots: ['dinner'], weeklyBudget: 80, defaultServings: 2 });
    expect(c.eaters).toEqual([
      { id: t.admin.id, name: 'Alex', role: 'admin', diets: [], allergies: [], otherAllergies: [], dislikes: [], favouriteRecipeIds: [starters.get('chicken-fajitas')!.id] },
      { id: sam.member.id, name: 'Sam', role: 'child', diets: [], allergies: ['fish'], otherAllergies: [], dislikes: ['spinach'], favouriteRecipeIds: [] },
    ]);
    expect(c.inventory.map((i) => [i.name, i.state, i.expiresOn])).toEqual([
      ['Chicken breasts', 'soon', day(2)],
      ['Rice', 'none', null],
    ]);
    expect(c.recipes).toHaveLength(STARTER_RECIPES.length);
    const bol = c.recipes.find((r) => r.title === 'Spaghetti bolognese')!;
    expect(bol).toMatchObject({ lastCooked: day(-4), timesCooked: 1, totalMinutes: 45, servings: 4, unsuitableFor: [] });
    expect(bol.costPerServing).toBeGreaterThan(1);
    expect(bol.ingredients).toContain('beef mince');
    expect(bol.ingredients).not.toContain('parmesan'); // optional
    expect(c.recipes.find((r) => r.title === 'Baked salmon, new potatoes and greens')!.unsuitableFor).toEqual([sam.member.id]);
    expect(c.recipes.find((r) => r.title === 'Cottage pie')!.unsuitableFor).toEqual([sam.member.id]); // Worcestershire sauce
    expect(c.recipes.find((r) => r.title === 'Chicken fajitas')!.favouriteOf).toEqual([t.admin.id]);
    expect(c.recentMeals).toEqual([{ date: day(-4), slot: 'dinner', title: 'Spaghetti bolognese', recipeId: starters.get('spag-bol')!.id }]);
    expect(c.planned).toEqual([{ date: day(1), slot: 'dinner', title: 'Takeaway', recipeId: null }]);
    expect(c.evenings.map((e) => [e.weekday, e.busy])).toEqual([
      ['Monday', false],
      ['Tuesday', false],
      ['Wednesday', true],
      ['Thursday', false],
      ['Friday', false],
      ['Saturday', false],
      ['Sunday', false],
    ]);
    expect(c.evenings[2].events).toEqual([{ title: 'Swimming lesson', start: `${day(2)}T17:00:00.000Z`, end: `${day(2)}T18:00:00.000Z` }]);
    expect(c.requests.map((r) => r.title)).toEqual(['Pizza']);
    expect((await t.api('GET', '/api/meals/planning-context')).status).toBe(400);
  });

  it('copes without the calendar, and when the calendar throws', async () => {
    await household();
    delete t.app.services.events;
    const none = await t.api<PlanningContext>('GET', `/api/meals/planning-context?weekStart=${MON}`);
    expect(none.status).toBe(200);
    expect(none.body.evenings.every((e) => !e.busy)).toBe(true);
    t.app.services.events = {
      occurrences: () => {
        throw new Error('calendar is on fire');
      },
    };
    expect((await t.api('GET', `/api/meals/planning-context?weekStart=${MON}`)).status).toBe(200);
    expect((await t.api('POST', '/api/meals/plan/propose', { weekStart: MON, seed: 1 })).status).toBe(200);
  });

  it('proposes a week, re-rolls a day and applies it', async () => {
    const { sam, starters } = await household();
    busyWednesday();
    await stock({ name: 'Chicken breasts', place: 'fridge', expiresOn: day(1), dateKind: 'use-by', quantity: 3 });
    await plan({ date: day(4), title: 'Takeaway', cost: 25 });

    const first = await t.api<PlanProposal>('POST', '/api/meals/plan/propose', { weekStart: MON, seed: 5 });
    expect(first.status).toBe(200);
    const p = first.body;
    expect(p).toMatchObject({ weekStart: MON, seed: 5, weeklyBudget: 80 });
    expect(p.meals.map((m) => m.date)).toEqual([MON, day(1), day(2), day(3), day(5), day(6)]); // Friday is already planned
    // Sam is allergic to fish: no salmon, tuna or anything with Worcestershire sauce.
    const fishy = ['baked-salmon', 'tuna-pasta-bake', 'cottage-pie'].map((k) => starters.get(k)!.id);
    for (const m of p.meals) expect(fishy, m.title).not.toContain(m.recipeId);
    expect(p.meals.every((m) => m.reason.length > 0 && m.servings >= 2)).toBe(true);
    // The chicken that runs out tomorrow is used today or tomorrow.
    const fajitas = p.meals.find((m) => m.recipeId === starters.get('chicken-fajitas')!.id)!;
    expect(fajitas.date <= day(1)).toBe(true);
    expect(fajitas.reason).toBe('uses the chicken breasts that run out tomorrow');
    // Wednesday is busy: either leftovers from a batch-cook or something quick.
    const wed = p.meals.find((m) => m.date === day(2))!;
    expect(wed.recipeId === null ? wed.title.startsWith('Leftovers: ') : (wed.totalMinutes ?? 99) <= 30).toBe(true);
    expect(p.estimatedCost).toBeGreaterThan(25);
    expect(p.estimatedCost).toBeLessThanOrEqual(80);
    // Same seed, same week.
    expect((await t.api<PlanProposal>('POST', '/api/meals/plan/propose', { weekStart: MON, seed: 5 })).body.meals).toEqual(p.meals);
    // Nothing has been written yet.
    expect((await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${day(6)}`)).body).toHaveLength(1);

    // Re-roll Sunday only.
    const sunday = p.meals.find((m) => m.date === day(6))!;
    const again = await t.api<PlanProposal>('POST', '/api/meals/plan/propose', {
      weekStart: MON,
      seed: 6,
      only: [{ date: day(6) }],
      keep: p.meals.filter((m) => m.date !== day(6)),
      excludeRecipeIds: [sunday.recipeId],
    });
    expect(again.body.meals).toHaveLength(1);
    expect(again.body.meals[0].date).toBe(day(6));
    expect(p.meals.map((m) => m.recipeId)).not.toContain(again.body.meals[0].recipeId);
    expect(fishy).not.toContain(again.body.meals[0].recipeId);

    const final = [...p.meals.filter((m) => m.date !== day(6)), again.body.meals[0]];
    const applied = await t.api<ApplyPlanResult>('POST', '/api/meals/plan/apply', { meals: final.map(({ date, slot, recipeId, title, servings, cookId, leftoverOf }) => ({ date, slot, recipeId, title, servings, cookId, leftoverOf })) });
    expect(applied.status).toBe(200);
    expect(applied.body.applied).toHaveLength(6);
    expect(applied.body.skipped).toEqual([]);
    expect(applied.body.warnings).toEqual([]);
    const planned = (await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${MON}`)).body;
    expect(planned.meals).toHaveLength(7);
    expect(planned.cost.estimated).toBeCloseTo(again.body.estimatedCost!, 1);

    // Planning for one person who has no allergies may use the fish.
    const solo = await t.api<PlanProposal>('POST', '/api/meals/plan/propose', { weekStart: day(7), seed: 5, eaterIds: [t.admin.id] });
    expect(solo.body.meals).toHaveLength(7);
    expect(solo.body.meals.every((m) => m.servings === 1)).toBe(true);
    expect((await t.api('POST', '/api/meals/plan/propose', { weekStart: MON, eaterIds: ['ghost'] })).status).toBe(400);
    expect((await as(t, sam.cookie, 'POST', '/api/meals/plan/propose', { weekStart: MON })).status).toBe(403);
  });
});

/* ──────────────────────────────── Today, nudges, use it up ─────────────────────────────── */

describe('today and the nudges', () => {
  it('says what is for tea, who is cooking, what to defrost and what runs out soon', async () => {
    const starters = await addStarters(['spag-bol', 'veggie-chilli']);
    const mince = await stock({ name: 'Beef mince', place: 'freezer', spot: 'Top drawer' });
    await stock({ name: 'Peas', place: 'freezer' });
    const cream = await stock({ name: 'Cream', place: 'fridge', expiresOn: day(1), dateKind: 'use-by' });
    await stock({ name: 'Yoghurt', place: 'fridge', expiresOn: day(9), dateKind: 'use-by' });
    await stock({ name: 'Biscuits', expiresOn: day(2), dateKind: 'best-before' });
    await plan({ date: MON, slot: 'breakfast', title: 'Toast' });
    await plan({ date: MON, recipeId: starters.get('spag-bol')!.id, cookId: t.admin.id });
    await plan({ date: day(1), recipeId: starters.get('veggie-chilli')!.id });

    const today = (await t.api<MealsToday>('GET', '/api/meals/today')).body;
    expect(today.date).toBe(MON);
    expect(today.meals.map((m) => m.title)).toEqual(['Toast', 'Spaghetti bolognese']);
    expect(today.tonight).toMatchObject({ title: 'Spaghetti bolognese', cookId: t.admin.id });
    expect(today.cook).toEqual({ id: t.admin.id, name: 'Alex' });
    expect(today.defrost).toEqual([{ itemId: mince.id, name: 'Beef mince', spot: 'Top drawer' }]);
    expect(today.expiringSoon.map((i) => i.id)).toEqual([cream.id]);
    expect(today.tomorrow).toMatchObject({ title: 'Veggie bean chilli' });
    expect(today.openRequests).toBe(0);

    // A free-text meal named after something in the freezer counts too.
    await stock({ name: 'Leftover chilli', place: 'freezer' });
    await plan({ date: MON, title: 'Leftover chilli and rice' });
    expect((await t.api<MealsToday>('GET', '/api/meals/today')).body.defrost.map((d) => d.name)).toEqual(['Leftover chilli']);

    await t.api('POST', '/api/meals/plan/clear', { from: MON, to: day(1) });
    expect((await t.api<MealsToday>('GET', '/api/meals/today')).body).toMatchObject({ meals: [], tonight: null, cook: null, defrost: [], tomorrow: null });
  });

  it('nudges about defrosting in the morning and tells the cook in the afternoon, once each', async () => {
    const send = stubNotify(t);
    const priya = await t.addMember({ name: 'Priya', role: 'adult' });
    const starters = await addStarters(['spag-bol']);
    await stock({ name: 'Beef mince', place: 'freezer' });
    await plan({ date: MON, recipeId: starters.get('spag-bol')!.id, cookId: priya.member.id, servings: 4 });

    setClock(t, '2026-12-07T07:00:00.000Z'); // before the defrost time
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false });
    setClock(t, '2026-12-07T07:35:00.000Z');
    expect(await runMealNudges(t.app)).toEqual({ defrost: true, tonight: false });
    expect(send.mock.calls[0][0]).toEqual({ kind: 'meal', title: 'Take the beef mince out of the freezer', body: 'Tonight is Spaghetti bolognese.', url: '/meals/inventory', memberIds: [priya.member.id], dedupeKey: `meals:defrost:${MON}`, about: { type: 'defrost', id: MON }, expiresAt: '2026-12-08T00:00:00.000Z' });
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false });

    setClock(t, '2026-12-07T16:05:00.000Z');
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: true });
    expect(send.mock.calls[1][0]).toMatchObject({ kind: 'meal', title: 'Tonight is Spaghetti bolognese', body: "You're cooking for 4. It takes about 45 minutes.", memberIds: [priya.member.id], dedupeKey: `meals:tonight:${MON}`, url: `/meals/recipes/${starters.get('spag-bol')!.id}` });
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false });
    // Late at night nothing goes out, even on a fresh day's first run.
    setClock(t, '2026-12-08T23:30:00.000Z');
    await plan({ date: day(1), recipeId: starters.get('spag-bol')!.id, cookId: priya.member.id });
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false });
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('respects the switches, and does nothing without a cook or a notifier', async () => {
    const starters = await addStarters(['spag-bol']);
    await stock({ name: 'Beef mince', place: 'freezer' });
    await plan({ date: MON, recipeId: starters.get('spag-bol')!.id });
    setClock(t, '2026-12-07T16:05:00.000Z');
    delete t.app.services.notify;
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false });

    const send = stubNotify(t);
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false }); // nobody is down to cook; too late for defrosting
    await t.api('PUT', '/api/meals/settings', { defrostNudge: false, tonightReminder: false, defrostTime: '16:00' });
    await t.api('PATCH', `/api/meals/plan/${(await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${MON}&to=${MON}`)).body[0].id}`, { cookId: t.admin.id });
    expect(await runMealNudges(t.app)).toEqual({ defrost: false, tonight: false });
    await t.api('PUT', '/api/meals/settings', { defrostNudge: true });
    expect(await runMealNudges(t.app)).toEqual({ defrost: true, tonight: false });
    // With a cook set the defrost nudge goes to them; without one it goes to all the adults.
    expect(send.mock.calls[0][0].memberIds).toEqual([t.admin.id]);
  });
});

describe('use it up and suggestions', () => {
  it('suggests recipes that use what is about to expire, unsuitable ones last', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['egg'] });
    await addStarters(['chicken-fajitas', 'tray-chicken', 'egg-fried-rice', 'veggie-chilli', 'porridge']);
    const peppers = await stock({ name: 'Peppers', place: 'fridge', expiresOn: day(1), dateKind: 'use-by' });
    await stock({ name: 'Spring onions', place: 'fridge', expiresOn: day(2), dateKind: 'use-by' });
    await stock({ name: 'Milk', place: 'fridge', openedOn: day(-3) }); // open in the fridge
    const ham = await stock({ name: 'Ham', place: 'fridge', expiresOn: day(-1), dateKind: 'use-by' }); // too late — listed, not cooked with
    await stock({ name: 'Rice' }); // fine for ages

    const u = (await t.api<UseItUp>('GET', '/api/meals/use-it-up')).body;
    expect(u.items.map((i) => i.name)).toEqual(['Ham', 'Peppers', 'Spring onions', 'Milk']);
    expect(u.items[0].id).toBe(ham.id);
    expect(u.items[1].id).toBe(peppers.id);
    expect(u.recipes.map((r) => [r.recipe.title, r.uses])).toEqual([
      ['Chicken fajitas', ['Peppers']],
      ['One-tray chicken and roast veg', ['Peppers']],
      ['Veggie bean chilli', ['Peppers']],
      ['Porridge with banana', ['Milk']],
      ['Egg fried rice with peas', ['Spring onions']],
    ]);
    expect(u.recipes[4].warnings[0]).toMatchObject({ kind: 'allergy', message: 'Contains egg — Sam is allergic' });
  });

  it('keeps recipes for what needs using to Plus, and favourites not had lately for everyone', async () => {
    const starters = await addStarters(['chicken-fajitas']);
    await t.api('PATCH', `/api/meals/recipes/${starters.get('chicken-fajitas')!.id}`, { favourite: true });
    await stock({ name: 'Peppers', place: 'fridge', expiresOn: day(1), dateKind: 'use-by' });
    const suggestions = async () => (await t.api<{ notLately: unknown[]; useItUp: unknown[] }>('GET', '/api/meals/suggestions')).body;
    expect((await suggestions()).useItUp).toHaveLength(1);
    t.app.entitlements.removeLicences();
    expect((await t.api('GET', '/api/meals/use-it-up')).status).toBe(403);
    const free = await suggestions();
    expect(free.useItUp).toEqual([]);
    expect(free.notLately).toHaveLength(1);
  });

  it('suggests favourites nobody has had in a while', async () => {
    const starters = await addStarters(['spag-bol', 'veggie-chilli', 'sausage-mash', 'cottage-pie']);
    const fav = (key: string) => t.api('PATCH', `/api/meals/recipes/${starters.get(key)!.id}`, { favourite: true });
    await fav('spag-bol');
    await fav('veggie-chilli');
    await fav('cottage-pie');
    await plan({ date: day(-40), recipeId: starters.get('spag-bol')!.id });
    await plan({ date: day(-5), recipeId: starters.get('veggie-chilli')!.id }); // had recently
    await plan({ date: day(3), recipeId: starters.get('cottage-pie')!.id }); // already coming up
    await t.api('POST', `/api/meals/recipes/${starters.get('sausage-mash')!.id}/favourite`, { favourite: true }); // a personal favourite, never cooked

    const s = (await t.api<{ notLately: { recipe: RecipeSummary; daysSince: number | null }[] }>('GET', '/api/meals/suggestions')).body;
    expect(s.notLately.map((n) => [n.recipe.title, n.daysSince])).toEqual([
      ['Sausages, mash and onion gravy', null],
      ['Spaghetti bolognese', 40],
    ]);
  });
});

/* ──────────────────────────────── After the independent review ─────────────────────────────── */

describe('allergy safety in the planner', () => {
  // Sam is allergic to shellfish. The library holds the reviewer's traps: the allergen only in the title,
  // a recipe with no ingredients, one with only vague ones, and look-alikes that are fine.
  const shellfishLibrary = async () => {
    const traps = [
      await addRecipe({ title: 'Prawn stir-fry', tags: ['quick'], ingredients: [ing(1, 'bag', 'stir-fry veg mix'), ing(300, 'g', 'rice')] }),
      await addRecipe({ title: 'Seafood paella' }),
      await addRecipe({ title: 'Mystery traybake', ingredients: [{ name: 'sauce' }, { name: 'veg mix' }] }),
      await addRecipe({ title: 'Thai green curry', ingredients: [ing(1, 'jar', 'Thai green curry paste'), ing(500, 'g', 'chicken thighs')] }),
      await addRecipe({ title: 'Noodle salad', contains: ['gluten'], ingredients: [{ name: 'noodles' }] }),
    ];
    // Corrected by hand to gluten, then king prawns added: must be caught again.
    await t.api('PATCH', `/api/meals/recipes/${traps[4].id}`, { ingredients: [{ name: 'noodles' }, ing(200, 'g', 'king prawns')] });
    const safe = [];
    for (const [title, food] of [['Cottage pie', 'beef mince'], ['Veg chilli', 'kidney beans'], ['Butternut squash soup', 'butternut squash'], ['Coconut dal', 'coconut milk'], ['Jacket potatoes', 'baking potatoes'], ['Omelette', 'eggs'], ['Tomato pasta', 'penne'], ['Bean burgers', 'black beans'], ['Water chestnut stir-fry', 'water chestnuts']]) {
      safe.push(await addRecipe({ title, ingredients: [ing(500, 'g', food), ing(1, '', 'onion')] }));
    }
    return { traps, safe };
  };

  it('never plans a shellfish meal, or one it could not check, for someone allergic to shellfish — 40 seeds', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['crustaceans', 'molluscs'] });
    const { traps } = await shellfishLibrary();
    const banned = new Set(traps.map((r) => r.id));
    const suits = (await t.api<Record<string, { kind: string }[]>>('GET', '/api/meals/suitability')).body;
    for (const r of traps) expect(suits[r.id]?.some((w) => w.kind === 'allergy' || w.kind === 'unchecked'), r.title).toBe(true);

    for (let seed = 0; seed < 40; seed++) {
      const proposal = (await t.api<PlanProposal>('POST', '/api/meals/plan/propose', { weekStart: MON, seed })).body;
      expect(proposal.meals).toHaveLength(7);
      for (const m of proposal.meals) {
        expect(banned.has(m.recipeId ?? '') || banned.has(m.leftoverOf ?? ''), `seed ${seed}: ${m.title}`).toBe(false);
        expect(m.warnings.filter((w) => w.kind !== 'dislike'), `seed ${seed}: ${m.title}`).toEqual([]);
      }
    }
    // Without the allergy the traps are fair game again.
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: [] });
    const seen = new Set<string>();
    for (let seed = 0; seed < 10; seed++) for (const m of (await t.api<PlanProposal>('POST', '/api/meals/plan/propose', { weekStart: MON, seed })).body.meals) seen.add(m.recipeId ?? '');
    expect(traps.some((r) => seen.has(r.id))).toBe(true);
  });

  it('never plans a diet clash either, and says so in the planning context', async () => {
    const priya = await t.addMember({ name: 'Priya', role: 'adult' });
    await t.api('PUT', `/api/meals/preferences/${priya.member.id}`, { diets: ['vegetarian', 'gluten-free'] });
    const { traps, safe } = await shellfishLibrary();
    for (let seed = 0; seed < 40; seed++) {
      const proposal = (await t.api<PlanProposal>('POST', '/api/meals/plan/propose', { weekStart: MON, seed })).body;
      for (const m of proposal.meals) expect(m.warnings.filter((w) => w.kind !== 'dislike'), `seed ${seed}: ${m.title}`).toEqual([]);
    }
    const ctx = (await t.api<PlanningContext>('GET', `/api/meals/planning-context?weekStart=${MON}`)).body;
    const pie = ctx.recipes.find((r) => r.id === safe[0].id)!;
    expect(pie.unsuitableFor).toEqual([priya.member.id]);
    // No allergies in the family: an unchecked recipe is "not checked", but nobody is kept from it for that.
    expect(ctx.recipes.find((r) => r.id === traps[1].id)).toMatchObject({ checked: false });
  });

  it('vets the meals the wizard keeps, and shows them with their warning', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['crustaceans'] });
    const { traps, safe } = await shellfishLibrary();
    // Already in the plan, by hand: a shellfish dinner on Tuesday.
    await plan({ date: day(1), recipeId: traps[0].id });
    const proposal = (
      await t.api<PlanProposal>('POST', '/api/meals/plan/propose', {
        weekStart: MON,
        seed: 3,
        only: [{ date: day(4) }],
        keep: [
          { date: day(2), recipeId: traps[4].id },
          { date: day(3), title: 'Leftovers', leftoverOf: safe[0].id },
          { date: day(5), title: 'Takeaway' },
        ],
      })
    ).body;
    expect(proposal.meals.map((m) => m.date)).toEqual([day(4)]);
    const kept = new Map(proposal.kept.map((k) => [k.date, k]));
    expect(kept.get(day(1))!.warnings.map((w) => w.message)).toEqual(['Contains shellfish (prawns, crab) — Sam is allergic']);
    expect(kept.get(day(2))!.warnings.map((w) => w.message)).toEqual(['Contains shellfish (prawns, crab) — Sam is allergic']);
    expect(kept.get(day(3))!.warnings).toEqual([]);
    expect(kept.get(day(5))!.warnings.map((w) => w.kind)).toEqual(['unchecked']);
  });

  it('checks a leftovers night like the recipe it is leftovers of', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['milk'] });
    const mac = await addRecipe({ title: 'Monday bake', ingredients: [ing(300, 'g', 'macaroni'), ing(200, 'g', 'cheddar')] });
    const left = await plan({ date: day(1), title: 'Leftovers: Monday bake', leftoverOf: mac.id });
    expect(left.warnings.map((w) => w.message)).toEqual(['Contains milk — Sam is allergic']);
    // Without the link only the name is known, and it says so.
    const named = await plan({ date: day(2), title: 'Leftovers: Monday bake' });
    expect(named.warnings.map((w) => w.kind)).toEqual(['unchecked']);
  });
});

describe('what a wall display can see', () => {
  it('no warnings, favourites, askers, prices or costs on any meals route a display can read', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['crustaceans'] });
    await t.api('PUT', '/api/meals/settings', { weeklyBudget: 90 });
    const prawns = await addRecipe({ title: 'Garlic prawns', estimatedCost: 9, favourite: true, ingredients: [ing(200, 'g', 'king prawns')] });
    await as(t, sam.cookie, 'POST', `/api/meals/recipes/${prawns.id}/favourite`, { favourite: true });
    await as(t, sam.cookie, 'POST', '/api/meals/requests', { title: 'Pizza' });
    await stock({ name: 'King prawns', place: 'fridge', expiresOn: day(1), dateKind: 'use-by' });
    await plan({ date: MON, recipeId: prawns.id, cost: 12 });
    await plan({ date: day(1), recipeId: prawns.id });
    await t.api('PUT', '/api/meals/prices', { name: 'king prawns', price: 4, quantity: 200, unit: 'g' });

    // The family sees it all…
    const mine = (await t.api<UseItUp>('GET', '/api/meals/use-it-up')).body;
    expect(mine.recipes[0].warnings.length).toBeGreaterThan(0);
    expect((await t.api<MealsToday>('GET', '/api/meals/today')).body.tonight!.estimatedCost).toBe(12);

    // …the display sees none of it.
    const display = await displayCookie(t);
    const get = async <T,>(url: string) => {
      const res = await as<T>(t, display, 'GET', url);
      expect(res.status, url).toBe(200);
      return res.body;
    };
    const useUp = await get<UseItUp>('/api/meals/use-it-up');
    expect(useUp.recipes.length).toBeGreaterThan(0);
    for (const r of useUp.recipes) expect(r).toMatchObject({ warnings: [], recipe: { favouriteOf: [], cost: { total: null, perServing: null } } });
    const sugg = await get<{ notLately: { recipe: RecipeSummary }[]; useItUp: UseItUp['recipes'] }>('/api/meals/suggestions');
    expect(sugg.notLately.length + sugg.useItUp.length).toBeGreaterThan(0);
    for (const r of [...sugg.notLately, ...sugg.useItUp]) expect(r.recipe.favouriteOf).toEqual([]);
    for (const r of sugg.useItUp) expect(r.warnings).toEqual([]);

    const today = await get<MealsToday>('/api/meals/today');
    for (const m of [today.tonight!, today.tomorrow!, ...today.meals]) expect(m).toMatchObject({ warnings: [], cost: null, estimatedCost: null, recipe: { favouriteOf: [], cost: { total: null } } });
    const week = await get<MealWeek>(`/api/meals/week?weekStart=${MON}`);
    expect(week.cost).toMatchObject({ estimated: 0, weeklyBudget: null, remaining: null });
    expect(week.requests[0]).toMatchObject({ title: 'Pizza', memberId: null });
    for (const m of week.meals) expect(m).toMatchObject({ warnings: [], cost: null, estimatedCost: null });
    expect((await get<{ memberId: string | null }[]>('/api/meals/requests'))[0].memberId).toBeNull();
    for (const r of await get<RecipeSummary[]>('/api/meals/recipes')) expect(r).toMatchObject({ favouriteOf: [], cost: { total: null } });
    expect(await get<Recipe>(`/api/meals/recipes/${prawns.id}`)).toMatchObject({ favouriteOf: [], estimatedCost: null, cost: { total: null } });
    expect(await get<unknown[]>('/api/meals/prices')).toEqual([]);
    const shop = await get<ShoppingPlan>(`/api/meals/shopping?from=${MON}&to=${day(6)}`);
    expect(shop.estimatedTotal).toBe(0);
    expect(lines(shop).every((l) => l.estimatedPrice === null)).toBe(true);
    expect((await get<MealSettings>('/api/meals/settings')).weeklyBudget).toBeNull();
    expect(await get<unknown>('/api/meals/suitability')).toEqual({});
    expect(await get<unknown>('/api/meals/preferences')).toEqual([]);
    // The text of a display's responses carries no allergy wording at all.
    const everything = JSON.stringify([useUp, sugg, today, week]);
    expect(everything).not.toContain('allergic');
    expect(everything).not.toContain(sam.member.id);
  });
});

describe('the defrost nudge when a child is cooking', () => {
  it('goes to the child and to the grown-ups', async () => {
    const send = stubNotify(t);
    const kid = await t.addMember({ name: 'Mia', role: 'child' });
    await stock({ name: 'Beef mince', place: 'freezer' });
    await plan({ date: MON, title: 'Beef mince chilli', cookId: kid.member.id });
    setClock(t, '2026-12-07T07:35:00.000Z');
    expect((await runMealNudges(t.app)).defrost).toBe(true);
    expect(send.mock.calls[0][0].memberIds!.sort()).toEqual([kid.member.id, t.admin.id].sort());
  });
});

describe('reading hostile pages', () => {
  it('finishes a 2 MB hostile page in well under a second', () => {
    const bodies = [
      '<script '.repeat(260_000),
      `<script type="application/ld+json">${'<'.repeat(2_000_000)}`,
      `<script type="application/ld+json">${JSON.stringify({ '@type': 'Recipe', name: 'X', description: '<'.repeat(900_000), recipeIngredient: ['('.repeat(500_000), '&#'.repeat(200_000)], recipeInstructions: ' '.repeat(300_000) + 'x' })}</script>`,
      `${'<script type="application/ld+json">{"a":1}</script>'.repeat(40_000)}`,
    ];
    for (const body of bodies) {
      const started = performance.now();
      extractRecipe(body.slice(0, 2 * 1024 * 1024), 'https://example.com/');
      expect(performance.now() - started, body.slice(0, 40)).toBeLessThan(300);
    }
    const started = performance.now();
    parseIngredientLine('('.repeat(100_000));
    parseIngredientLine('<'.repeat(100_000));
    expect(performance.now() - started).toBeLessThan(100);
  });

  it('refuses IPv4 hidden inside IPv6, in any spelling', () => {
    for (const ip of ['::7f00:1', '::127.0.0.1', '0:0:0:0:0:0:7f00:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:c0a8:101', '::ffff:0:7f00:1', '64:ff9b::7f00:1', '64:ff9b::127.0.0.1', '64:FF9B:0:0:0:0:5db8:d822', '2002:7f00:1::', '2002:c0a8:0101::1', '2002::', '::', '::1', 'fe80::1', 'fd00::1', 'ff02::1', '2001:db8::1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    expect(isPrivateAddress('2a00:1450:4009:81a::200e')).toBe(false);
    expect(isPrivateAddress('2606:4700::6810:84e5')).toBe(false);
    expect(() => assertPublicUrl('http://[64:ff9b::7f00:1]/')).toThrow();
    expect(() => assertPublicUrl('http://[2002:7f00:1::]/')).toThrow();
    expect(() => assertPublicUrl('http://[::ffff:0:7f00:1]/')).toThrow();
  });
});

describe('when someone leaves the family', () => {
  it('tidies every meals record that names them', async () => {
    const sam = await t.addMember({ name: 'Sam', role: 'child' });
    const jo = await t.addMember({ name: 'Jo', role: 'adult' });
    await t.api('PUT', `/api/meals/preferences/${sam.member.id}`, { allergies: ['peanuts'], dislikes: ['peas'] });
    const satay = await addRecipe({ title: 'Satay noodles', ingredients: [ing(2, 'tbsp', 'peanut butter'), ing(200, 'g', 'rice noodles')] });
    await as(t, sam.cookie, 'POST', '/api/meals/requests', { title: 'Pizza' });
    const shared = await plan({ date: day(1), recipeId: satay.id, eaterIds: [sam.member.id, jo.member.id], cookId: sam.member.id });
    expect(shared.warnings.map((w) => w.memberName)).toEqual(['Sam']);
    const justSam = await plan({ date: day(2), title: 'Fish fingers', eaterIds: [sam.member.id] });
    const pastSam = await plan({ date: day(-2), title: 'Fish fingers', eaterIds: [sam.member.id] });

    expect((await t.api('DELETE', `/api/members/${sam.member.id}`, { parentPin: TEST_PIN })).status).toBe(200);

    const meals = (await t.api<PlannedMeal[]>('GET', `/api/meals/plan?from=${day(-7)}&to=${day(7)}`)).body;
    expect(meals.find((m) => m.id === shared.id)).toMatchObject({ eaterIds: [jo.member.id], cookId: null, warnings: [] });
    // A meal from today on that was only for them stays, unassigned (not "everyone"); one already past stays as history.
    expect(meals.find((m) => m.id === justSam.id)).toMatchObject({ title: 'Fish fingers', eaterIds: [], unassigned: true });
    expect(meals.find((m) => m.id === pastSam.id)).toMatchObject({ unassigned: false });
    // The grown-ups are told, by name, on the week page; children are not.
    const week = (await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${day(0)}`)).body;
    expect(week.notices!.map((n) => n.message)).toEqual(['1 planned meal was only for Sam; it’s now unassigned']);
    const child = await t.addMember({ name: 'Mia', role: 'child' });
    expect((await as<MealWeek>(t, child.cookie, 'GET', `/api/meals/week?weekStart=${day(0)}`)).body.notices).toEqual([]);
    expect((await as(t, child.cookie, 'POST', `/api/meals/notices/${week.notices![0].id}/dismiss`)).status).toBe(403);
    expect((await t.api('POST', `/api/meals/notices/${week.notices![0].id}/dismiss`)).status).toBe(200);
    expect((await t.api<MealWeek>('GET', `/api/meals/week?weekStart=${day(0)}`)).body.notices).toEqual([]);
    // Picking who is eating settles it.
    const settled = await t.api<PlannedMeal>('PATCH', `/api/meals/plan/${justSam.id}`, { eaterIds: [jo.member.id] });
    expect(settled.body).toMatchObject({ eaterIds: [jo.member.id], unassigned: false });
    const raw = t.app.db.prepare('SELECT eater_ids FROM meals_plan').all() as { eater_ids: string }[];
    expect(raw.some((r) => r.eater_ids.includes(sam.member.id))).toBe(false);
    expect((await t.api<{ memberId: string }[]>('GET', '/api/meals/preferences')).body.map((p) => p.memberId)).not.toContain(sam.member.id);
    expect((await t.api<unknown[]>('GET', '/api/meals/requests')).body).toEqual([]);
    // The planner no longer keeps peanuts away for someone who is not here.
    const ctx = (await t.api<PlanningContext>('GET', `/api/meals/planning-context?weekStart=${MON}`)).body;
    expect(ctx.eaters.map((e) => e.name)).not.toContain('Sam');
    expect(ctx.recipes.find((r) => r.id === satay.id)!.unsuitableFor).toEqual([]);
  });
});
