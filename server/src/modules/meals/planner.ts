/**
 * Planning a week.
 *
 * - `planningContext` gathers everything a planner (Ember, in a later phase) needs in one object.
 * - `proposeWeek` is the built-in "Plan my week": no AI, fully deterministic for a given seed.
 *
 * The planner's rules, in order of importance:
 *   1. Never break an allergy or a diet for anyone eating, and never offer a recipe Homewick could not
 *      check (no ingredients worth reading) to anyone with an allergy: those are simply not candidates.
 *   2. Use up food that is about to expire, on or before the day it runs out.
 *   3. Quick meals on busy evenings.
 *   4. Prefer favourites that have not been cooked in the last two weeks; avoid repeats.
 *   5. Pair a batch-cook with a leftovers night when there is a busy evening to save.
 *   6. Stay within the weekly budget where costs are known.
 * Every choice carries a one-line reason.
 */
import type { FastifyInstance } from 'fastify';
import type { DietWarning, ID, InventoryItem, IsoDate, MealSlot, PlanningContext, PlanProposal, ProposedMeal, Recipe } from '@homewick/shared';
import { z } from 'zod';
import { addDays, badRequest, parse, weekday, zonedToUtc } from '../../core/util.js';
import { clashes, recipeDish, unsuitable, type Eater } from './flags.js';
import { dayDiff, type InventoryStore } from './inventory.js';
import { isRealDate, type PlanStore } from './plan.js';
import { shortDay } from './platform.js';
import type { PrefsStore } from './prefs.js';
import type { RecipeStore } from './recipes.js';
import { needsUsing } from './shopping.js';
import { SLOTS, slotOrder, type MealsState } from './state.js';
import { matchKey } from './units.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekdayName = (day: IsoDate): string => WEEKDAYS[weekday(day)];
const money = (n: number): number => Math.round(n * 100) / 100;
const pounds = (n: number): string => `£${n.toFixed(2).replace(/\.00$/, '')}`;

/** Small seeded generator (mulberry32): the same seed always gives the same week. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Evening {
  busy: boolean;
  /** What makes it busy, for the reason line. */
  why: string | null;
}

export interface PlannerInput {
  today: IsoDate;
  /** The seven days of the week being planned. */
  days: IsoDate[];
  slots: MealSlot[];
  recipes: Recipe[];
  eaters: Eater[];
  inventory: InventoryItem[];
  /** Meals that stay as they are (already planned, or the rest of a proposal during a re-roll). */
  fixed: { date: IsoDate; slot: MealSlot; recipeId: ID | null; title: string; estimatedCost: number | null }[];
  /** Recipes eaten in the three weeks before the week, with the day. */
  recent: { date: IsoDate; recipeId: ID }[];
  evenings: Map<IsoDate, Evening>;
  weeklyBudget: number | null;
  servings: number;
  seed: number;
  /** Re-roll: plan only these. */
  only?: { date: IsoDate; slot: MealSlot }[];
  exclude?: ID[];
}

interface Reason {
  weight: number;
  text: string;
}
interface Scored {
  recipe: Recipe;
  score: number;
  reasons: Reason[];
  uses: InventoryItem[];
}

const isQuick = (r: Recipe): boolean => r.tags.includes('quick') || (r.totalMinutes !== null && r.totalMinutes <= 30);
/** The main protein, for not serving chicken three nights running. */
const mainOf = (r: Recipe): string | null => {
  const meat = r.ingredients.find((i) => i.section === 'meat' && !i.optional);
  return meat ? matchKey(meat.name).split(' ')[0] : null;
};

function candidatesFor(slot: MealSlot, recipes: Recipe[]): Recipe[] {
  if (slot === 'breakfast') return recipes.filter((r) => r.tags.includes('breakfast'));
  if (slot === 'lunch') return recipes.filter((r) => r.tags.includes('lunch') || r.tags.includes('packed lunch'));
  return recipes.filter((r) => !r.tags.includes('breakfast') && !r.tags.includes('pudding') && !r.tags.includes('packed lunch') && !r.tags.includes('snack'));
}

function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * "that run out Thursday", "that are best before Tue 5 Jan". Said from today (so "tomorrow" means tomorrow),
 * with a weekday only inside the coming week and a date beyond it; and plainly when the food will already be
 * past its best-before by the day of the meal.
 */
export function runsOut(item: InventoryItem, today: IsoDate, mealDate: IsoDate): string {
  // "the chicken thighs that run out", "the cream that runs out".
  const plural = /[^s]s$/i.test(item.name.trim());
  if (!item.expiresOn) return plural ? 'are open in the fridge' : 'is open in the fridge';
  const ahead = dayDiff(today, item.expiresOn);
  const when = ahead === 0 ? 'today' : ahead === 1 ? 'tomorrow' : ahead > 1 && ahead < 7 ? weekdayName(item.expiresOn) : shortDay(item.expiresOn);
  if (item.state === 'past-best' || item.expiresOn < mealDate) {
    if (item.dateKind === 'best-before') return `${plural ? 'are' : 'is'} past ${plural ? 'their' : 'its'} best-before (${shortDay(item.expiresOn)}) — check ${plural ? 'them' : 'it'} first`;
  }
  // Open in the fridge but dated well after the meal: the date is not the reason.
  if (item.openedOn !== null && item.place === 'fridge' && dayDiff(mealDate, item.expiresOn) > 7) return plural ? 'are open in the fridge' : 'is open in the fridge';
  if (item.dateKind === 'best-before') return `${plural ? 'are' : 'is'} best before ${when}`;
  return `${plural ? 'run' : 'runs'} out ${when}`;
}

/** The built-in planner. Pure: same input, same output. */
export function proposeWeek(input: PlannerInput): { meals: ProposedMeal[]; notes: string[] } {
  const rng = seeded(input.seed);
  const notes: string[] = [];
  const exclude = new Set(input.exclude ?? []);
  const weekEnd = input.days[input.days.length - 1];

  // Rule 1: allergies and diets are not a preference. A recipe that breaks one is never a candidate.
  const warningsOf = new Map<ID, DietWarning[]>(input.recipes.map((r) => [r.id, clashes(recipeDish(r), input.eaters)]));
  const suitable = input.recipes.filter((r) => !unsuitable(warningsOf.get(r.id) ?? []));

  const fixedAt = new Set(input.fixed.map((f) => `${f.date}|${f.slot}`));
  const wanted = (date: IsoDate, slot: MealSlot): boolean => (input.only ? input.only.some((o) => o.date === date && o.slot === slot) : !fixedAt.has(`${date}|${slot}`));
  const targets = input.days
    .filter((d) => d >= input.today)
    .flatMap((date) => input.slots.map((slot) => ({ date, slot })))
    .filter((t) => wanted(t.date, t.slot));

  if (input.days.every((d) => d < input.today)) notes.push('This week is over. Choose this week or a later one.');
  if (!input.recipes.length) notes.push('There are no recipes in the library yet — add a few (the starter set is one tap) and try again.');
  else if (!suitable.length && targets.length) notes.push('None of the recipes in the library suit everyone who is eating. Add some that do, or plan those days by hand.');
  // One person's diet (not an allergy) leaves meals out for everyone: say so, and how to have one anyway.
  const dietOnly = input.recipes.filter((r) => {
    const w = warningsOf.get(r.id) ?? [];
    return w.some((x) => x.kind === 'diet') && w.every((x) => x.kind === 'diet' || x.kind === 'dislike');
  });
  if (suitable.length && dietOnly.length && targets.length) {
    const why = [...new Set(dietOnly.flatMap((r) => (warningsOf.get(r.id) ?? []).filter((w) => w.kind === 'diet').map((w) => w.message.split(' — ')[1] ?? '')))].filter(Boolean);
    const who = [...new Set(dietOnly.flatMap((r) => (warningsOf.get(r.id) ?? []).filter((w) => w.kind === 'diet').map((w) => w.memberName)))];
    if (why.length) notes.push(`${list(why)}, so ${dietOnly.length === 1 ? 'a meal that doesn’t suit was' : `${dietOnly.length} meals that don’t suit were`} left out (like ${dietOnly[0].title}). To have one anyway, add it to a day yourself and note a different option for ${list(who)}.`);
  }

  // What needs eating, and which recipes would use it.
  const expiring = input.inventory.filter((i) => needsUsing(i) || (i.expiresOn !== null && i.state !== 'expired' && i.expiresOn <= addDays(weekEnd, 1)));
  const expiringByKey = new Map<string, InventoryItem>();
  for (const item of expiring) if (!expiringByKey.has(matchKey(item.name))) expiringByKey.set(matchKey(item.name), item);
  const inHouse = new Set(input.inventory.filter((i) => i.state !== 'expired').map((i) => matchKey(i.name)));
  const usedUp = new Set<ID>();

  const lastEaten = new Map<ID, IsoDate>();
  for (const r of input.recipes) if (r.lastCooked) lastEaten.set(r.id, r.lastCooked);
  for (const m of input.recent) if (!lastEaten.has(m.recipeId) || lastEaten.get(m.recipeId)! < m.date) lastEaten.set(m.recipeId, m.date);

  const byId = new Map(input.recipes.map((r) => [r.id, r]));
  const taken = new Set<ID>(input.fixed.map((f) => f.recipeId).filter((id): id is ID => !!id));
  /** recipe → the days it is already on, for spacing repeats out when the library is too small to avoid them. */
  const placed = new Map<ID, IsoDate[]>();
  const place = (id: ID, date: IsoDate) => placed.set(id, [...(placed.get(id) ?? []), date]);
  for (const f of input.fixed) if (f.recipeId) place(f.recipeId, f.date);
  let repeated = false;
  /** date → main protein of that evening's dinner, for variety. */
  const mains = new Map<IsoDate, string | null>();
  for (const f of input.fixed) if (f.slot === 'dinner' && f.recipeId && byId.has(f.recipeId)) mains.set(f.date, mainOf(byId.get(f.recipeId)!));

  const dinners = input.days.length;
  const perDinner = input.weeklyBudget !== null ? (input.weeklyBudget * 0.6) / dinners : null;
  const costOf = (r: Recipe, servings = input.servings): number | null => (r.cost.perServing === null ? null : money(r.cost.perServing * servings));
  const eaterNames = new Map(input.eaters.map((e) => [e.id, e.name]));

  function score(recipe: Recipe, date: IsoDate, slot: MealSlot): Scored {
    const reasons: Reason[] = [];
    let total = 0;
    const add = (points: number, weight = 0, text = '') => {
      total += points;
      if (text) reasons.push({ weight, text });
    };

    // Rule 2: use up what is about to expire, while it is still good.
    const uses: InventoryItem[] = [];
    let owned = 0;
    for (const key of new Set(recipe.ingredients.filter((i) => !i.optional).map((i) => matchKey(i.name)))) {
      const item = expiringByKey.get(key);
      if (item && !usedUp.has(item.id) && (item.expiresOn === null || item.expiresOn >= date || item.dateKind === 'best-before')) uses.push(item);
      else if (inHouse.has(key)) owned++;
    }
    uses.forEach((item, index) => {
      const daysToSpare = item.expiresOn ? dayDiff(date, item.expiresOn) : 2;
      add((index === 0 ? 45 : 15) + (daysToSpare <= 1 ? 10 : 0), 100 - index, `uses the ${item.name.toLowerCase()} that ${runsOut(item, input.today, date)}`);
    });
    if (owned) add(Math.min(9, owned * 3), 5, owned > 1 ? 'you already have several of the ingredients' : 'you already have one of the main ingredients');

    // Rule 3: quick meals on busy evenings.
    const evening = input.evenings.get(date);
    if (slot === 'dinner' && evening?.busy) {
      if (isQuick(recipe)) add(35, 80, `quick${recipe.totalMinutes ? ` (${recipe.totalMinutes} min)` : ''} for a busy evening${evening.why ? ` — ${evening.why}` : ''}`);
      else add(recipe.totalMinutes !== null && recipe.totalMinutes > 45 ? -45 : -10);
    } else if (slot === 'dinner' && recipe.tags.includes('weekend') && (weekday(date) === 0 || weekday(date) === 6)) add(8, 20, 'a weekend cook, when there is more time');

    // Rule 4: favourites not cooked lately; nothing too soon after the last time.
    const last = lastEaten.get(recipe.id);
    const since = last ? dayDiff(last, date) : null;
    const fans = recipe.favouriteOf.filter((id) => eaterNames.has(id)).map((id) => eaterNames.get(id)!);
    if ((recipe.favourite || fans.length) && (since === null || since >= 14)) {
      const weeks = since === null ? null : Math.floor(since / 7);
      const lately = weeks !== null && weeks >= 3 ? ` you haven't had for ${weeks} weeks` : '';
      add((recipe.favourite ? 14 : 0) + Math.min(18, fans.length * 6), 60, recipe.favourite ? `a family favourite${lately}` : `${fans.length === 1 ? `${fans[0]}'s favourite` : `a favourite of ${list(fans)}`}${lately}`);
    }
    if (since !== null && since < 7) add(-50);
    else if (since !== null && since < 14) add(-25);
    else if (since !== null && since >= 30) add(6, 15, `not cooked for ${Math.floor(since / 7)} weeks`);
    else if (since === null && recipe.timesCooked === 0) add(4, 10, 'something new to try');

    const dislikes = (warningsOf.get(recipe.id) ?? []).filter((w) => w.kind === 'dislike').length;
    if (dislikes) add(-12 * dislikes);
    if (recipe.rating !== null) add((recipe.rating - 3) * 3, recipe.rating >= 4 ? 12 : 0, recipe.rating >= 4 ? `rated ${recipe.rating} out of 5` : '');

    // Variety: not the same main ingredient two nights running.
    if (slot === 'dinner') {
      const main = mainOf(recipe);
      if (main && (mains.get(addDays(date, -1)) === main || mains.get(addDays(date, 1)) === main)) add(-15);
      if (main && [...mains.values()].filter((m) => m === main).length >= 2) add(-10);
    }

    // Rule 6: the budget, where costs are known.
    const cost = costOf(recipe);
    if (perDinner !== null && cost !== null && slot === 'dinner') {
      if (cost > perDinner) add(-Math.min(30, ((cost - perDinner) / perDinner) * 20));
      else if (cost <= perDinner * 0.6) add(5, 8, 'an inexpensive meal that helps the budget');
    }

    add(rng() * 8);
    return { recipe, score: total, reasons, uses };
  }

  function best(date: IsoDate, slot: MealSlot, pool: Recipe[], bonus?: (r: Recipe) => number): Scored | null {
    const fresh = pool.filter((r) => !exclude.has(r.id));
    const unused = fresh.filter((r) => !taken.has(r.id));
    // Avoid repeats — unless the library is too small to fill the week without them. A re-roll never
    // answers with something already on another day: better to say there is nothing else.
    let from = unused;
    if (!unused.length && !input.only && fresh.length) {
      // Repeats it is, then: the ones had least so far, as far apart as the week allows.
      const times = (r: Recipe) => placed.get(r.id)?.length ?? 0;
      const gap = (r: Recipe) => Math.min(...(placed.get(r.id) ?? []).map((d) => Math.abs(dayDiff(d, date))), 99);
      const fewest = Math.min(...fresh.map(times));
      const least = fresh.filter((r) => times(r) === fewest);
      const widest = Math.max(...least.map(gap));
      from = least.filter((r) => gap(r) === widest);
    }
    let top: Scored | null = null;
    // Scored in title order so the seeded jitter lands on the same recipes every time.
    for (const recipe of [...from].sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))) {
      const s = score(recipe, date, slot);
      if (bonus) s.score += bonus(recipe);
      if (!top || s.score > top.score) top = s;
    }
    return top;
  }

  const meals: ProposedMeal[] = [];
  const reasonOf = (s: Scored): string => {
    const top = [...s.reasons].sort((a, b) => b.weight - a.weight)[0];
    return top?.text ?? 'a change from what you have had lately';
  };
  const commit = (date: IsoDate, slot: MealSlot, s: Scored, servings = input.servings, reason = reasonOf(s)) => {
    // Porridge every morning is normal; the same dinner twice in a week is worth a word.
    if (slot === 'dinner' && taken.has(s.recipe.id)) repeated = true;
    taken.add(s.recipe.id);
    place(s.recipe.id, date);
    for (const item of s.uses) usedUp.add(item.id);
    if (slot === 'dinner') mains.set(date, mainOf(s.recipe));
    meals.push({
      date,
      slot,
      recipeId: s.recipe.id,
      title: s.recipe.title,
      servings,
      cookId: null,
      leftoverOf: null,
      reason,
      totalMinutes: s.recipe.totalMinutes,
      estimatedCost: costOf(s.recipe, servings),
      warnings: (warningsOf.get(s.recipe.id) ?? []).filter((w) => w.kind === 'dislike'),
      checkLabel: s.recipe.checkLabel,
    });
  };

  const done = new Set<string>();
  const dinnerPool = candidatesFor('dinner', suitable);

  // Rule 5: cook double before a busy evening and have the leftovers on it.
  if (!input.only) {
    const busyTargets = targets.filter((t) => t.slot === 'dinner' && input.evenings.get(t.date)?.busy);
    pairing: for (const busy of busyTargets) {
      for (const gap of [1, 2]) {
        const cookDay = addDays(busy.date, -gap);
        const free = targets.some((t) => t.slot === 'dinner' && t.date === cookDay) && !input.evenings.get(cookDay)?.busy;
        if (!free) continue;
        const pick = best(
          cookDay,
          'dinner',
          dinnerPool.filter((r) => r.tags.includes('batch-cook')),
        );
        if (!pick || pick.score < -20) continue;
        commit(cookDay, 'dinner', pick, input.servings * 2, `${reasonOf(pick)}; cook double so ${weekdayName(busy.date)} is leftovers`);
        meals.push({
          date: busy.date,
          slot: 'dinner',
          recipeId: null,
          title: `Leftovers: ${pick.recipe.title}`,
          servings: input.servings,
          cookId: null,
          leftoverOf: pick.recipe.id,
          reason: `leftovers from ${weekdayName(cookDay)} — nothing to cook on a busy evening${input.evenings.get(busy.date)?.why ? ` (${input.evenings.get(busy.date)!.why})` : ''}`,
          totalMinutes: 10,
          estimatedCost: 0,
          // The same food as the night it was cooked, so the same checks and nudges.
          warnings: (warningsOf.get(pick.recipe.id) ?? []).filter((w) => w.kind === 'dislike'),
          checkLabel: pick.recipe.checkLabel,
        });
        mains.set(busy.date, mainOf(pick.recipe));
        done.add(`${cookDay}|dinner`).add(`${busy.date}|dinner`);
        break pairing;
      }
    }
  }

  // Busy evenings choose first (they have the fewest good options), then the rest in date order.
  const order = targets
    .filter((t) => !done.has(`${t.date}|${t.slot}`))
    .sort((a, b) => {
      const busyA = a.slot === 'dinner' && input.evenings.get(a.date)?.busy ? 0 : 1;
      const busyB = b.slot === 'dinner' && input.evenings.get(b.date)?.busy ? 0 : 1;
      return slotOrder(b.slot) - slotOrder(a.slot) || busyA - busyB || a.date.localeCompare(b.date);
    });
  const empty = new Set<MealSlot>();
  for (const t of order) {
    const pick = best(t.date, t.slot, t.slot === 'dinner' ? dinnerPool : candidatesFor(t.slot, suitable));
    if (pick) commit(t.date, t.slot, pick);
    else empty.add(t.slot);
  }
  if (suitable.length) {
    if (empty.has('breakfast')) notes.push('No recipes are tagged "breakfast", so breakfasts were left for you to fill in.');
    if (empty.has('lunch')) notes.push('No recipes are tagged "lunch", so lunches were left for you to fill in.');
    if (empty.has('dinner')) notes.push('There were not enough suitable recipes to fill every dinner.');
  }
  if (repeated) notes.push('There are not enough recipes that suit everyone to fill the week without repeats, so some come round twice. Add a few more for variety.');

  // Rule 6 again: if the week comes out over budget, swap the dearest meals for cheaper ones.
  const fixedCost = input.fixed.reduce((sum, f) => sum + (f.estimatedCost ?? 0), 0);
  const total = () => money(fixedCost + meals.reduce((sum, m) => sum + (m.estimatedCost ?? 0), 0));
  if (input.weeklyBudget !== null) {
    for (let round = 0; round < 12 && total() > input.weeklyBudget; round++) {
      const swappable = meals
        .filter((m) => m.recipeId && m.estimatedCost !== null && !done.has(`${m.date}|${m.slot}`))
        .sort((a, b) => (b.estimatedCost ?? 0) - (a.estimatedCost ?? 0));
      let swapped = false;
      for (const dear of swappable) {
        const pool = (dear.slot === 'dinner' ? dinnerPool : candidatesFor(dear.slot, suitable)).filter((r) => {
          const c = costOf(r, dear.servings);
          return !taken.has(r.id) && c !== null && c < (dear.estimatedCost ?? 0);
        });
        const pick = best(dear.date, dear.slot, pool);
        if (!pick) continue;
        taken.delete(dear.recipeId!);
        placed.set(dear.recipeId!, (placed.get(dear.recipeId!) ?? []).filter((d) => d !== dear.date));
        meals.splice(meals.indexOf(dear), 1);
        const why = reasonOf(pick);
        commit(dear.date, dear.slot, pick, dear.servings, why === 'a change from what you have had lately' ? 'a cheaper choice that keeps the week within budget' : `${why}; keeps the week within budget`);
        swapped = true;
        break;
      }
      if (!swapped) break;
    }
    const over = total() - input.weeklyBudget;
    if (over > 0.5) notes.push(`About ${pounds(Math.round(over))} over the weekly budget of ${pounds(input.weeklyBudget)} — the prices are rough guides.`);
  }
  const unpriced = meals.filter((m) => m.recipeId && m.estimatedCost === null).length;
  if (unpriced && input.weeklyBudget !== null) notes.push(`${unpriced} meal${unpriced === 1 ? ' has' : 's have'} no cost yet, so the total is on the low side.`);

  meals.sort((a, b) => a.date.localeCompare(b.date) || slotOrder(a.slot) - slotOrder(b.slot));
  return { meals, notes };
}

/* ───────────────────────────── Routes ───────────────────────────── */

const date = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const slot = z.enum(['breakfast', 'lunch', 'dinner']);
const proposeSchema = z.object({
  weekStart: date,
  slots: z.array(slot).min(1).max(3).optional(),
  eaterIds: z.array(z.string().min(1).max(40)).max(40).optional(),
  replace: z.boolean().optional(),
  seed: z.number().int().min(0).max(0xffffffff).optional(),
  only: z.array(z.object({ date, slot: slot.optional() })).max(21).optional(),
  keep: z
    .array(
      z
        .object({
          date,
          slot: slot.optional(),
          recipeId: z.string().max(40).nullable().optional(),
          title: z.string().max(120).optional(),
          servings: z.number().int().min(1).max(100).nullable().optional(),
          leftoverOf: z.string().max(40).nullable().optional(),
        })
        .passthrough(),
    )
    .max(30)
    .optional(),
  excludeRecipeIds: z.array(z.string().max(40)).max(200).optional(),
});

export function registerPlanner(app: FastifyInstance, state: MealsState, deps: { prefs: PrefsStore; recipes: RecipeStore; plan: PlanStore; inventory: InventoryStore }): void {
  const { prefs, recipes, plan, inventory } = deps;

  /** How busy each evening is, from the family calendar. Tolerates the calendar being absent or failing. */
  function evenings(days: IsoDate[]): Map<IsoDate, Evening & { events: { title: string; start: string; end: string }[] }> {
    const tz = state.timezone();
    const out = new Map<IsoDate, Evening & { events: { title: string; start: string; end: string }[] }>();
    let occurrences: { title: string; allDay: boolean; occurrenceStart: string; occurrenceEnd: string }[] = [];
    try {
      occurrences = app.services.events?.occurrences(days[0], days[days.length - 1]) ?? [];
    } catch (err) {
      app.log.warn({ err }, 'meals: could not read the calendar for busy evenings');
    }
    for (const day of days) {
      // Anything timed between half past four and eight gets in the way of cooking.
      const from = zonedToUtc(tz, day, '16:30').getTime();
      const to = zonedToUtc(tz, day, '20:00').getTime();
      const events = occurrences
        .filter((o) => !o.allDay && Date.parse(o.occurrenceStart) < to && Date.parse(o.occurrenceEnd) > from)
        .map((o) => ({ title: o.title, start: o.occurrenceStart, end: o.occurrenceEnd }));
      out.set(day, { busy: events.length > 0, why: events[0]?.title ?? null, events });
    }
    return out;
  }

  const weekDays = (weekStart: IsoDate): IsoDate[] => Array.from({ length: 7 }, (_v, i) => addDays(weekStart, i));

  app.get('/api/meals/planning-context', { config: { adult: true } }, async (req): Promise<PlanningContext> => {
    const { weekStart } = req.query as { weekStart?: string };
    if (!isRealDate(weekStart)) throw badRequest('weekStart must be a date (YYYY-MM-DD)');
    const days = weekDays(weekStart);
    const weekEnd = days[6];
    const settings = state.settings();
    const eaters = prefs.eaters();
    const members = new Map(app.listMembers().map((m) => [m.id, m]));
    const all = recipes.all();
    const map = new Map(all.map((r) => [r.id, r]));
    const allPrefs = new Map(prefs.all().map((p) => [p.memberId, p]));
    const busy = evenings(days);
    const brief = (m: { date: IsoDate; slot: MealSlot; title: string; recipeId: ID | null }) => ({ date: m.date, slot: m.slot, title: m.title, recipeId: m.recipeId });
    return {
      weekStart,
      weekEnd,
      today: state.today(),
      slots: settings.slots,
      weeklyBudget: settings.weeklyBudget,
      defaultServings: plan.defaultServings(),
      eaters: eaters.map((e) => ({
        id: e.id,
        name: e.name,
        role: members.get(e.id)?.role ?? 'adult',
        diets: e.prefs.diets,
        allergies: e.prefs.allergies,
        otherAllergies: e.prefs.otherAllergies,
        dislikes: e.prefs.dislikes,
        favouriteRecipeIds: allPrefs.get(e.id)?.favouriteRecipeIds.filter((id) => map.has(id)) ?? [],
      })),
      inventory: inventory.all().map((i) => ({ id: i.id, name: i.name, place: i.place, quantity: i.quantity, unit: i.unit, dateKind: i.dateKind, expiresOn: i.expiresOn, daysLeft: i.daysLeft, state: i.state, openedOn: i.openedOn })),
      recipes: all.map((r) => ({
        id: r.id,
        title: r.title,
        tags: r.tags,
        totalMinutes: r.totalMinutes,
        servings: r.servings,
        costPerServing: r.cost.perServing,
        lastCooked: r.lastCooked,
        timesCooked: r.timesCooked,
        favourite: r.favourite,
        favouriteOf: r.favouriteOf,
        rating: r.rating,
        contains: r.contains,
        checked: r.checked,
        allergyInfo: r.allergyInfo,
        ingredients: r.ingredients
          .filter((i) => !i.optional)
          .map((i) => i.name)
          .slice(0, 14),
        unsuitableFor: eaters.filter((e) => unsuitable(clashes(recipeDish(r), [e]))).map((e) => e.id),
      })),
      recentMeals: plan
        .range(addDays(weekStart, -21), addDays(weekStart, -1), map)
        .map(brief)
        .reverse(),
      planned: plan.range(weekStart, weekEnd, map).map(brief),
      evenings: days.map((day) => ({ date: day, weekday: weekdayName(day), busy: busy.get(day)!.busy, events: busy.get(day)!.events })),
      requests: plan.openRequests(),
    };
  });

  app.post('/api/meals/plan/propose', { config: { adult: true } }, async (req): Promise<PlanProposal> => {
    const body = parse(proposeSchema, req.body);
    const days = weekDays(body.weekStart);
    const settings = state.settings();
    const all = recipes.all();
    const map = new Map(all.map((r) => [r.id, r]));
    const known = new Set(app.listMembers().map((m) => m.id));
    const stranger = body.eaterIds?.find((id) => !known.has(id));
    if (stranger) throw badRequest(`"${stranger}" is not a member of the family`);
    const servings = plan.defaultServings(body.eaterIds);
    const only = body.only?.map((o) => ({ date: o.date, slot: o.slot ?? ('dinner' as MealSlot) }));
    const isTarget = (d: IsoDate, s: MealSlot) => !!only?.some((o) => o.date === d && o.slot === s);

    // What stays put: meals already in the plan (unless replacing), and the rest of the proposal during a
    // re-roll. They are vetted like everything else, so a clash in a kept meal is shown, never hidden.
    const eaters = prefs.eaters(body.eaterIds);
    const fixed: PlannerInput['fixed'] = [];
    const kept: PlanProposal['kept'] = [];
    for (const k of body.keep ?? []) {
      const s = k.slot ?? 'dinner';
      if (isTarget(k.date, s) || k.date < days[0] || k.date > days[6]) continue;
      const recipe = k.recipeId ? map.get(k.recipeId) : undefined;
      const title = recipe?.title ?? k.title ?? '';
      fixed.push({ date: k.date, slot: s, recipeId: recipe?.id ?? null, title, estimatedCost: recipe?.cost.perServing != null ? money(recipe.cost.perServing * (k.servings ?? servings)) : null });
      const leftover = !recipe && k.leftoverOf ? map.get(k.leftoverOf) : undefined;
      kept.push({ date: k.date, slot: s, recipeId: recipe?.id ?? null, title, warnings: clashes(plan.dishOf({ recipeId: recipe?.id, title, leftoverOf: leftover?.id }, map), eaters), checkLabel: (recipe ?? leftover)?.checkLabel ?? [] });
    }
    if (!body.replace) {
      for (const m of plan.range(days[0], days[6], map)) {
        if (isTarget(m.date, m.slot) || fixed.some((f) => f.date === m.date && f.slot === m.slot)) continue;
        fixed.push({ date: m.date, slot: m.slot, recipeId: m.recipeId, title: m.title, estimatedCost: m.estimatedCost });
        kept.push({ date: m.date, slot: m.slot, recipeId: m.recipeId, title: m.title, warnings: m.warnings, checkLabel: m.checkLabel });
      }
    }
    kept.sort((a, b) => a.date.localeCompare(b.date) || slotOrder(a.slot) - slotOrder(b.slot));

    const seed = body.seed ?? state.seed?.() ?? Math.floor(state.now().getTime() % 0xffffffff);
    const busy = evenings(days);
    const slots = body.slots ? SLOTS.filter((s) => body.slots!.includes(s)) : (['dinner'] as MealSlot[]);
    const { meals, notes } = proposeWeek({
      today: state.today(),
      days,
      slots,
      recipes: all,
      eaters,
      inventory: inventory.all(),
      fixed,
      recent: plan
        .range(addDays(days[0], -21), addDays(days[0], -1), map)
        .filter((m) => m.recipeId)
        .map((m) => ({ date: m.date, recipeId: m.recipeId! })),
      evenings: busy,
      weeklyBudget: settings.weeklyBudget,
      servings,
      seed,
      only,
      exclude: body.excludeRecipeIds,
    });
    const costs = [...fixed.map((f) => f.estimatedCost), ...meals.map((m) => m.estimatedCost)].filter((c): c is number => c !== null);
    return {
      weekStart: body.weekStart,
      seed,
      meals,
      kept,
      estimatedCost: costs.length ? money(costs.reduce((a, b) => a + b, 0)) : null,
      weeklyBudget: settings.weeklyBudget,
      notes,
    };
  });
}
