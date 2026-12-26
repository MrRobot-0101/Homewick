/**
 * The shopping list for a stretch of the meal plan, what to cook to use food up, and what the
 * week is likely to cost.
 *
 * The shopping list is worked out, never stored: ingredients are scaled to each meal's servings,
 * the same ingredient is merged where the units allow (and listed twice where they do not),
 * grouped by shop section, and checked against the inventory — each thing in the house counts once
 * across all the lines, and only towards the same food (red onions are not onions). The web app then
 * sends the lines the person ticks to one of the family's ordinary lists (POST /shopping/add), leaving off
 * anything already on that list and not yet ticked off, so adding the same shop twice does not double it.
 *
 * With a shopping day set in the meal settings, `?shop=this|next` asks for one shop: the meals from that
 * shopping day up to the day before the following one.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  CostItem,
  ID,
  InventoryItem,
  IsoDate,
  List,
  ListWithItems,
  MealSuggestions,
  PlannedMeal,
  Recipe,
  ShoppingAddResult,
  ShoppingLine,
  ShoppingPlan,
  ShopSection,
  ShopTrip,
  UseItUp,
} from '@homewick/shared';
import { addDays, badRequest, httpError, HttpError, keyedQueue, parse, weekday } from '../../core/util.js';
// The list's own idea of "the same thing" (plural, case and accent insensitive), so "already on it" means what the list means.
import { entitled } from '../../core/licensing/index.js';
import { MAX_QUANTITY_LENGTH, parseQuantity } from '../lists/quantity.js';
import { textKey, tidy } from '../lists/text.js';
import { SECTIONS } from './data.js';
import { detectFlags, recipeDish, unsuitable } from './flags.js';
import { dayDiff, type InventoryStore } from './inventory.js';
import { isRealDate, type PlanStore } from './plan.js';
import type { PriceBook, PriceStore } from './prices.js';
import { toSummary, type RecipeStore } from './recipes.js';
import type { MealsState } from './state.js';
import { displayRecipe, isDisplay, quietStock } from './prefs.js';
import { formatQuantity, fromBase, matchKey, mergeAmounts, nameKey, scaleQuantity, stockKey, toBase, type Amount, type BaseAmount, type MergedAmount } from './units.js';

const money = (n: number): number => Math.round(n * 100) / 100;
const capital = (s: string): string => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** Things nobody buys for a recipe. */
const NOT_SHOPPING = new Set(['water', 'boiling water', 'tap water', 'ice']);

/**
 * How much of `have` counts towards `need`, in `need`'s own base unit; null when the two cannot be compared.
 * `eachG` (grams per item) lets "2 onions" meet "1 kg onions".
 */
export function inTermsOf(need: BaseAmount, have: BaseAmount, eachG?: number): number | null {
  if (need.family === have.family && need.unit === have.unit) return have.amount;
  const measured = (b: BaseAmount) => b.family === 'mass' || b.family === 'volume';
  if (eachG && eachG > 0) {
    if (need.family === 'count' && measured(have)) return have.amount / eachG;
    if (measured(need) && have.family === 'count') return have.amount * eachG;
  }
  return null;
}

/**
 * Nobody can buy three-quarters of a tin or one and a half carrots: what is left to buy is rounded
 * up to something a shop sells. (What the recipes need — `quantity` — stays exact.)
 */
export function roundToBuy(quantity: number | null, unit: string): number | null {
  if (quantity === null || unit === 'pinch') return null;
  if (unit === 'g' || unit === 'ml') return quantity < 20 ? Math.ceil(quantity - 1e-6) : Math.ceil((quantity - 1e-6) / 5) * 5;
  if (unit === 'kg' || unit === 'l') return Math.ceil((quantity - 1e-6) * 20) / 20;
  if (unit === 'tsp' || unit === 'tbsp') return quantity;
  // Counts, tins, jars, cloves, bunches. A whisker over (from scaling) does not mean another one.
  return Math.max(1, Math.ceil(quantity - 0.05));
}

interface Group {
  name: string;
  section: ShopSection;
  amounts: Amount[];
  usedIn: string[];
  optional: boolean;
  /** Allergy or diet clashes of this ingredient itself with someone eating a meal that uses it. */
  dietNotes: string[];
}

/** The ingredients of some meals, scaled to each meal's servings and gathered by name. */
function groupIngredients(
  meals: PlannedMeal[],
  recipes: Map<ID, Recipe>,
  dietNoteFor?: (ingredient: { name: string; note: string }, eaterIds: ID[]) => string | null,
  noRecipe?: (meal: PlannedMeal) => void,
): Map<string, Group> {
  const groups = new Map<string, Group>();
  for (const meal of meals) {
    const recipe = meal.recipeId ? recipes.get(meal.recipeId) : undefined;
    if (!recipe) {
      noRecipe?.(meal);
      continue;
    }
    const factor = meal.servings / Math.max(1, recipe.servings);
    for (const ing of recipe.ingredients) {
      const key = nameKey(ing.name);
      if (!key || NOT_SHOPPING.has(key)) continue;
      let g = groups.get(key);
      if (!g) groups.set(key, (g = { name: ing.name, section: ing.section, amounts: [], usedIn: [], optional: true, dietNotes: [] }));
      g.amounts.push({ quantity: scaleQuantity(ing.quantity, factor), unit: ing.unit });
      if (!g.usedIn.includes(recipe.title)) g.usedIn.push(recipe.title);
      g.optional = g.optional && ing.optional;
      const note = dietNoteFor?.(ing, meal.eaterIds) ?? null;
      if (note && !g.dietNotes.includes(note)) g.dietNotes.push(note);
    }
  }
  return groups;
}

/** Spoonfuls of spices, oil and stock: nobody buys 1¼ tsp of cumin, so the list says "check you have some". */
const SPOONS = new Set(['tsp', 'tbsp', 'pinch']);

/** Build the shopping plan. Pure: everything it needs is passed in. `dietNoteFor` says when an ingredient clashes with someone eating. */
export function buildShopping(input: {
  from: IsoDate;
  to: IsoDate;
  meals: PlannedMeal[];
  recipes: Map<ID, Recipe>;
  inventory: InventoryItem[];
  book: PriceBook;
  dietNoteFor?: (ingredient: { name: string; note: string }, eaterIds: ID[]) => string | null;
  /**
   * Meals planned between today and `from` (tonight's dinner, tomorrow's lunch). Their food comes out of
   * the cupboard first, so a later week's shop is not counting on wraps that tonight's fajitas will use.
   */
  earlier?: PlannedMeal[];
}): ShoppingPlan {
  const freeTextMeals: string[] = [];
  const groups = groupIngredients(input.meals, input.recipes, input.dietNoteFor, (meal) => {
    if (!freeTextMeals.includes(meal.title)) freeTextMeals.push(meal.title);
  });

  // The inventory is sorted most-urgent first, so the first match is the one to use up. What is left of
  // each item is tracked across lines: three onions cannot cover two lines that need two each.
  const stock = new Map<string, InventoryItem[]>();
  const left = new Map<ID, BaseAmount | null>();
  for (const item of input.inventory) {
    if (item.state === 'expired') continue;
    const key = stockKey(item.name);
    stock.set(key, [...(stock.get(key) ?? []), item]);
    left.set(item.id, item.quantity === null ? null : toBase(item.quantity, item.unit));
  }

  /** Take up to `part` from the matching stock; how much was found, and whether any of it could be compared. */
  const claim = (part: MergedAmount, owned: InventoryItem[], eachG: number | undefined) => {
    let still = part.amount;
    let comparable = false;
    let unmeasurable = false;
    let usedFrom: InventoryItem | null = null;
    for (const item of owned) {
      const rest = left.get(item.id);
      if (rest === null || rest === undefined) {
        unmeasurable = true;
        continue;
      }
      const amount = inTermsOf(part, rest, eachG);
      if (amount === null) {
        unmeasurable = true;
        continue;
      }
      comparable = true;
      if (amount <= 1e-9 || still <= 1e-9) continue;
      const take = Math.min(amount, still);
      still -= take;
      usedFrom ??= item;
      left.set(item.id, { ...rest, amount: rest.amount * (1 - take / amount) });
    }
    return { still, comparable, unmeasurable, usedFrom };
  };

  // The meals before this shop eat first: what they use is not there for the meals after it.
  const earlierTitles: string[] = [];
  /** Stock key → the earlier meals that take some of it. */
  const earlierBy = new Map<string, string[]>();
  if (input.earlier?.length) {
    const before = groupIngredients(input.earlier, input.recipes);
    for (const [, g] of [...before].sort(([, a], [, b]) => Number(a.optional) - Number(b.optional))) {
      const owned = stock.get(stockKey(g.name)) ?? [];
      if (!owned.length) continue;
      const { merged } = mergeAmounts(g.amounts);
      const eachG = input.book.find(g.name)?.eachG;
      for (const part of merged) {
        const { still } = claim(part, owned, eachG);
        if (part.amount - still <= 1e-6) continue;
        const by = earlierBy.get(stockKey(g.name)) ?? [];
        for (const title of g.usedIn) {
          if (!earlierTitles.includes(title)) earlierTitles.push(title);
          if (!by.includes(title)) by.push(title);
        }
        earlierBy.set(stockKey(g.name), by);
      }
    }
  }

  const lines: ShoppingLine[] = [];
  // What the recipes cannot do without claims the stock before the optional extras.
  const ordered = [...groups].sort(([, a], [, b]) => Number(a.optional) - Number(b.optional));
  for (const [key, g] of ordered) {
    const { merged, unmeasured } = mergeAmounts(g.amounts);
    const parts: (MergedAmount | null)[] = merged.length ? merged : unmeasured ? [null] : [];
    const owned = stock.get(stockKey(g.name)) ?? [];
    const eachG = input.book.find(g.name)?.eachG;

    parts.forEach((part, index) => {
      const shown = part ? fromBase(part, part.spoons) : null;
      const quantity = shown?.quantity ?? null;
      const unit = shown?.unit ?? '';
      const quantityText = formatQuantity(quantity, unit);

      let have: ShoppingLine['have'] = null;
      let buyQuantity = quantity;
      let buyUnit = unit;
      if (owned.length) {
        // `unknown`: something matches but its amount cannot be compared — the line stays ticked.
        let covers: 'all' | 'some' | 'unknown' = 'unknown';
        let usedFrom: InventoryItem | null = null;
        /** False when every match was already used up by other lines. */
        let anyLeft = true;
        if (part) {
          const claimed = claim(part, owned, eachG);
          const { still, comparable, unmeasurable } = claimed;
          usedFrom = claimed.usedFrom;
          const got = part.amount - still;
          if (comparable && still <= 1e-6) covers = 'all';
          else if (got > 1e-6) {
            covers = 'some';
            const rest = fromBase({ ...part, amount: still }, part.spoons);
            buyQuantity = rest.quantity;
            buyUnit = rest.unit;
          } else if (!unmeasurable) anyLeft = false;
        }
        if (anyLeft) {
          const first = usedFrom ?? owned[0];
          have = {
            itemId: first.id,
            name: first.name,
            place: first.place,
            quantityText: owned.length === 1 ? formatQuantity(first.quantity, first.unit) : `${owned.length} lots`,
            covers,
          };
        }
      }

      buyQuantity = roundToBuy(buyQuantity, buyUnit);
      const price = input.book.cost(g.name, buyQuantity, buyUnit);
      // A spoonful of something is a jar or a bottle in the shop: no amount on the list, just "check you have some".
      const checkOnly = SPOONS.has(buyUnit);
      lines.push({
        key: `${key}#${index}`,
        name: capital(g.name),
        quantity,
        unit,
        quantityText,
        section: g.section,
        usedIn: g.usedIn,
        optional: g.optional,
        have,
        buyQuantity,
        buyText: checkOnly ? '' : formatQuantity(buyQuantity, buyUnit),
        checkOnly,
        usedEarlier: earlierBy.get(stockKey(g.name)) ?? [],
        // An optional extra that clashes with someone's allergy or diet is never ticked for you.
        suggested: !g.optional && (!have || have.covers !== 'all'),
        dietNote: g.dietNotes.length ? g.dietNotes.slice(0, 2).join('; ') : null,
        estimatedPrice: price ? money(price.amount) : null,
        priceRough: price?.rough ?? false,
      });
    });
  }

  const sections = SECTIONS.map((s) => ({
    section: s.section,
    label: s.label,
    listSection: s.listSection,
    lines: lines.filter((l) => l.section === s.section).sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key)),
  })).filter((s) => s.lines.length);

  const suggested = lines.filter((l) => l.suggested);
  return {
    from: input.from,
    to: input.to,
    shop: null,
    mealCount: input.meals.length,
    freeTextMeals,
    earlierMeals: earlierTitles,
    sections,
    estimatedTotal: money(suggested.reduce((sum, l) => sum + (l.estimatedPrice ?? 0), 0)),
    unpriced: suggested.filter((l) => l.estimatedPrice === null && l.quantity !== null).length,
    rough: suggested.some((l) => l.priceRough),
  };
}

/** Food that wants eating: dated soon, already past its best, or open in the fridge. */
export const needsUsing = (item: InventoryItem): boolean => item.state === 'today' || item.state === 'soon' || item.state === 'past-best' || (item.openedOn !== null && item.place === 'fridge' && item.state !== 'expired');

/** Monday (or Sunday) of the week a date falls in. */
export function weekStartOf(day: IsoDate, weekStartsOn: 0 | 1): IsoDate {
  return addDays(day, -((weekday(day) - weekStartsOn + 7) % 7));
}

/**
 * The meals one shop buys for. `this` is the next shop on the shopping day (today, when today is the
 * shopping day); `next` is the one a week later. Each covers that shopping day up to the day before the
 * following one. Plain calendar dates, so a clock change makes no difference.
 */
export function shopWindow(today: IsoDate, shoppingDay: number, which: 'this' | 'next'): { from: IsoDate; to: IsoDate; trip: ShopTrip } {
  const wait = (shoppingDay - weekday(today) + 7) % 7;
  const from = addDays(today, wait + (which === 'next' ? 7 : 0));
  return { from, to: addDays(from, 6), trip: { which, day: from, isToday: from === today } };
}

const addSchema = z.object({
  listId: z.string().min(1).max(40).nullable().optional(),
  items: z
    .array(
      z.object({
        text: z.string().trim().min(1, 'Say what to add').max(200),
        quantity: z.string().trim().max(MAX_QUANTITY_LENGTH).optional(),
        section: z.string().trim().max(60).optional(),
        notes: z.string().trim().max(2000).optional(),
      }),
    )
    .min(1, 'Choose something to add')
    .max(300),
});

/** The list's key for an item about to be added, as the list itself works it out (a shopping list splits "2 eggs" into eggs, 2). */
function itemKey(text: string, quantity: string | undefined, shoppingList: boolean): string {
  let t = tidy(text);
  if (shoppingList && !quantity) {
    const parsed = parseQuantity(t);
    if (parsed) t = parsed.text;
  }
  return textKey(t);
}

export interface ShoppingStore {
  useItUp(): UseItUp;
  /** The one cost the meals module reports: the weekly food shop. */
  costs(): CostItem[];
}

export function registerShopping(app: FastifyInstance, state: MealsState, deps: { recipes: RecipeStore; plan: PlanStore; inventory: InventoryStore; prices: PriceStore }): ShoppingStore {
  const { recipes, plan, inventory, prices } = deps;

  /** "Contains milk — Sam is allergic" when the ingredient itself clashes with an allergy or diet of someone eating. */
  function dietNoteFor(ingredient: { name: string; note: string }, eaterIds: ID[]): string | null {
    const texts = ingredient.note ? [ingredient.name, ingredient.note] : [ingredient.name];
    const dish = { title: '', contains: detectFlags(texts), ingredients: texts, checked: 'recipe' as const, verified: true };
    const clash = plan.warningsFor(dish, eaterIds).find((w) => w.kind === 'allergy' || w.kind === 'diet');
    return clash?.message ?? null;
  }

  function useItUp(): UseItUp {
    const stock = inventory.all();
    const items = stock.filter((i) => needsUsing(i) || i.state === 'expired');
    const usable = items.filter((i) => i.state !== 'expired');
    const keys = new Map(usable.map((i) => [matchKey(i.name), i]));
    const everyone: ID[] = [];
    const found = recipes
      .all()
      .map((recipe) => {
        const uses = [...new Set(recipe.ingredients.map((ing) => keys.get(matchKey(ing.name))).filter((i): i is InventoryItem => !!i))];
        return { recipe, uses };
      })
      .filter((r) => r.uses.length)
      .map(({ recipe, uses }) => ({
        recipe: toSummary(recipe),
        uses: uses.map((i) => i.name),
        soonest: Math.min(...uses.map((i) => i.daysLeft ?? 99)),
        warnings: plan.warningsFor(recipeDish(recipe), everyone),
      }))
      .sort((a, b) => Number(unsuitable(a.warnings)) - Number(unsuitable(b.warnings)) || b.uses.length - a.uses.length || a.soonest - b.soonest || a.recipe.title.localeCompare(b.recipe.title));
    return { items, recipes: found.slice(0, 12).map(({ soonest: _soonest, ...r }) => r) };
  }

  app.get('/api/meals/shopping', async (req): Promise<ShoppingPlan> => {
    const query = req.query as { from?: string; to?: string; shop?: string };
    let from: string;
    let to: string;
    let trip: ShopTrip | null = null;
    if (query.shop !== undefined) {
      if (query.shop !== 'this' && query.shop !== 'next') throw badRequest('shop must be "this" or "next"');
      const day = state.settings().shoppingDay;
      if (day === null) throw badRequest('No shopping day is set. Choose one in the meal settings, or ask for dates instead');
      ({ from, to, trip } = shopWindow(state.today(), day, query.shop));
    } else {
      from = query.from ?? state.today();
      to = query.to ?? addDays(from, 6);
    }
    if (!isRealDate(from) || !isRealDate(to) || to < from) throw badRequest('from and to must be dates (YYYY-MM-DD), with to on or after from');
    if (dayDiff(from, to) > 31) throw badRequest('Shopping can be worked out for up to a month at a time');
    const map = new Map(recipes.all().map((r) => [r.id, r]));
    // Meals from today up to the shop use the cupboard first (up to a month of them).
    const today = state.today();
    const earlier = from > today ? plan.range(from > addDays(today, 31) ? addDays(from, -31) : today, addDays(from, -1), map) : [];
    const list = { ...buildShopping({ from, to, meals: plan.range(from, to, map), recipes: map, inventory: inventory.all(), book: prices.book(), dietNoteFor, earlier }), shop: trip };
    if (!isDisplay(req)) return list;
    // A wall display gets the list, not the prices or anyone's allergies.
    return {
      ...list,
      estimatedTotal: 0,
      unpriced: 0,
      rough: false,
      sections: list.sections.map((sec) => ({ ...sec, lines: sec.lines.map((l) => ({ ...l, estimatedPrice: null, priceRough: false, dietNote: null })) })),
    };
  });

  /* ───────── Putting the shopping on a list ─────────
   * Through the lists' own routes, called in-process as the person asking, so the lists' rules (who may
   * add, Lists switched off, the list's own merging and realtime updates) all still apply. What is already
   * on the list and not ticked off is left off. One add at a time per list, so two quick taps (or two
   * phones) cannot both see an empty list and add everything twice. */

  async function asCaller<T>(req: FastifyRequest, method: 'GET' | 'POST', url: string, payload?: object): Promise<T> {
    const headers: Record<string, string> = {};
    if (typeof req.headers.cookie === 'string') headers.cookie = req.headers.cookie;
    if (typeof req.headers.authorization === 'string') headers.authorization = req.headers.authorization;
    const res = await app.inject({ method, url, headers, ...(payload !== undefined ? { payload } : {}) });
    let body: any = null;
    try {
      body = res.json();
    } catch {
      /* no body */
    }
    if (res.statusCode >= 200 && res.statusCode < 300) return body as T;
    throw new HttpError(res.statusCode, typeof body?.error === 'string' ? body.error : 'error', typeof body?.message === 'string' ? body.message : 'The list could not be changed');
  }

  /** The list asked for, else the meal settings' list, else the family's first shopping list. */
  async function targetList(req: FastifyRequest, listId: ID | null | undefined): Promise<ID> {
    if (listId) return listId;
    const lists = (await asCaller<List[]>(req, 'GET', '/api/lists')).filter((l) => !l.archived);
    const chosen = state.settings().shoppingListId;
    const found = lists.find((l) => l.id === chosen) ?? lists.find((l) => l.type === 'shopping');
    if (!found) throw httpError(409, 'no_shopping_list', 'There is no shopping list yet. Make one in Lists first.');
    return found.id;
  }

  const oneAtATime = keyedQueue();

  app.post('/api/meals/shopping/add', async (req): Promise<ShoppingAddResult> => {
    const body = parse(addSchema, req.body);
    const id = await targetList(req, body.listId);
    return oneAtATime(id, async () => {
      const list = await asCaller<ListWithItems>(req, 'GET', `/api/lists/${encodeURIComponent(id)}`);
      if (list.archived) throw badRequest(`${list.name} is archived. Choose another list`);
      const shoppingList = list.type === 'shopping';
      // Items on a list are stored already split from their amount, so their text is their key.
      const onList = new Set(list.items.filter((i) => !i.done).map((i) => textKey(i.text)));
      const already: string[] = [];
      let added = 0;
      for (const item of body.items) {
        // Only what was on the list before this add counts: two lines for the same thing ("4 tins" and "200 g"
        // of chopped tomatoes) both go on, and the list puts them together.
        if (onList.has(itemKey(item.text, item.quantity, shoppingList))) {
          already.push(item.text);
          continue;
        }
        const payload = {
          text: item.text,
          ...(item.quantity ? { quantity: item.quantity } : {}),
          ...(item.section ? { section: item.section } : {}),
          ...(item.notes ? { notes: item.notes } : {}),
        };
        try {
          await asCaller(req, 'POST', `/api/lists/${encodeURIComponent(id)}/items`, payload);
        } catch (err) {
          // Say how far it got rather than pretending nothing happened.
          if (added > 0 && err instanceof HttpError) throw httpError(err.statusCode, err.code, `Only ${added} of ${body.items.length - already.length} things were added to ${list.name}: ${err.message}`);
          throw err;
        }
        added++;
      }
      return { listId: list.id, listName: list.name, added, alreadyOn: already.length, alreadyOnNames: already };
    });
  });

  /** A wall display gets the recipes without anyone's allergy, diet or favourites on them. */
  const quiet = (r: UseItUp['recipes'][number]): UseItUp['recipes'][number] => ({ ...r, recipe: displayRecipe(r.recipe), warnings: [] });

  app.get('/api/meals/use-it-up', async (req): Promise<UseItUp> => {
    const found = useItUp();
    return isDisplay(req) ? { items: found.items.map(quietStock), recipes: found.recipes.map(quiet) } : found;
  });

  app.get('/api/meals/suggestions', async (req): Promise<MealSuggestions> => {
    const today = state.today();
    const soon = new Set(plan.range(today, addDays(today, 7)).map((m) => m.recipeId));
    const notLately = recipes
      .all()
      .filter((r) => (r.favourite || r.favouriteOf.length > 0) && !soon.has(r.id))
      .map((r) => ({ recipe: toSummary(r), daysSince: r.lastCooked ? dayDiff(r.lastCooked, today) : null }))
      .filter((r) => r.daysSince === null || r.daysSince >= 21)
      .sort((a, b) => (b.daysSince ?? 100_000) - (a.daysSince ?? 100_000) || a.recipe.title.localeCompare(b.recipe.title))
      .slice(0, 8);
    // Recipes for what needs using are part of Plus; favourites not had lately are not.
    const useUp = entitled(app, 'meals.useItUp') ? useItUp().recipes.slice(0, 6) : [];
    if (isDisplay(req)) return { notLately: notLately.map((n) => ({ ...n, recipe: displayRecipe(n.recipe) })), useItUp: useUp.map(quiet) };
    return { notLately, useItUp: useUp };
  });

  function costs(): CostItem[] {
    const base = { id: 'weekly-food', module: 'meals', category: 'food' as const, frequency: 'weekly' as const, nextDue: null, endsOn: null, url: '/meals' };
    const budget = state.settings().weeklyBudget;
    // The budget is an allowance: Money counts logged food spending instead of it, not on top.
    if (budget !== null && budget > 0) return [{ ...base, label: 'Food shopping (weekly budget)', amount: budget, estimated: false, kind: 'allowance' }];
    // No budget set: the average of what recent meal plans were estimated to cost.
    const start = weekStartOf(state.today(), app.settings.get().weekStartsOn === 0 ? 0 : 1);
    const map = new Map(recipes.all().map((r) => [r.id, r]));
    const totals: number[] = [];
    for (let back = 0; back < 4; back++) {
      const from = addDays(start, -7 * back);
      const week = plan.weekCost(plan.range(from, addDays(from, 6), map), null);
      // A week with only a meal or two planned says little about the weekly shop.
      if (week.knownMeals >= 3) totals.push(week.estimated);
    }
    if (!totals.length) return [];
    const average = money(totals.reduce((a, b) => a + b, 0) / totals.length);
    return average > 0 ? [{ ...base, label: 'Food shopping (estimated from the meal plan)', amount: average, estimated: true, kind: 'estimated' }] : [];
  }

  return { useItUp, costs };
}
