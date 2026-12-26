/**
 * The meal plan: one meal per day and slot (breakfast, lunch, dinner) — a recipe from the
 * library or free text ("Takeaway", "Out at Gran's") — with who is eating, who is cooking and
 * a note. Plus "I'd like…" requests, which anyone can make and an adult drops into the plan.
 *
 * Adults change the plan. Everyone (and the wall display) can read it; a display never gets
 * the allergy and diet warnings, because it is on show to visitors.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ApplyPlanResult, DietWarning, ID, IsoDate, MealNotice, MealRequest, MealSlot, MealWeek, PlannedMeal, Recipe, WeekCost } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { handleSubject } from '../../core/notification-subjects.js';
import { addDays, badRequest, forbidden, httpError, isIsoDate, newId, notFound, nowIso, parse } from '../../core/util.js';
import { allergyInfoOf, CHECK_BEFORE_SERVING, clashes, inspectTitle, needsAllergyCheck, recipeDish, unsuitable, type Dish } from './flags.js';
import { mealsActivity, mealsTrashPut, shortDay } from './platform.js';
import { dayDiff } from './inventory.js';
import { hideAsker, isAdult, isDisplay, quietMeal, strings, type PrefsStore } from './prefs.js';
import { toSummary, type RecipeStore } from './recipes.js';
import { slotOrder, type MealsState } from './state.js';

/** A child's ideas waiting for a grown-up, at most. */
export const MAX_OPEN_REQUESTS = 20;
/** Of a child's ideas, how many in an hour send the grown-ups a notification. */
export const REQUEST_NOTICES_AN_HOUR = 5;

export const planMigrations: Migration[] = [
  {
    id: 'meals-004-plan',
    sql: `
      CREATE TABLE meals_plan (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        slot TEXT NOT NULL DEFAULT 'dinner',
        recipe_id TEXT REFERENCES meals_recipes(id) ON DELETE SET NULL,
        -- The recipe's title when planned (kept if the recipe is later deleted), or the free text.
        title TEXT NOT NULL,
        servings INTEGER NOT NULL DEFAULT 4,
        eater_ids TEXT NOT NULL DEFAULT '[]',
        cook_id TEXT REFERENCES members(id) ON DELETE SET NULL,
        note TEXT NOT NULL DEFAULT '',
        cost REAL,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (date, slot)
      );
      CREATE TABLE meals_requests (
        id TEXT PRIMARY KEY,
        member_id TEXT REFERENCES members(id) ON DELETE CASCADE,
        recipe_id TEXT REFERENCES meals_recipes(id) ON DELETE SET NULL,
        title TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
    `,
  },
  {
    // A leftovers night remembers which recipe it is leftovers of, so it is checked like that recipe.
    id: 'meals-007-leftovers',
    sql: `ALTER TABLE meals_plan ADD COLUMN leftover_of TEXT REFERENCES meals_recipes(id) ON DELETE SET NULL;`,
  },
  {
    // Additive: a meal whose only eater left the family is kept, marked "unassigned" (nobody named, which
    // must not read as "everyone"), instead of being deleted.
    id: 'meals-009-unassigned-meals',
    sql: `ALTER TABLE meals_plan ADD COLUMN unassigned INTEGER NOT NULL DEFAULT 0;`,
  },
];

export interface PlanRow {
  id: string;
  date: string;
  slot: string;
  recipe_id: string | null;
  title: string;
  servings: number;
  eater_ids: string;
  cook_id: string | null;
  note: string;
  cost: number | null;
  leftover_of: string | null;
  unassigned: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}
interface RequestRow {
  id: string;
  member_id: string | null;
  recipe_id: string | null;
  title: string;
  note: string;
  created_at: string;
}

export const isRealDate = (s: unknown): s is string => typeof s === 'string' && isIsoDate(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const money = (n: number): number => Math.round(n * 100) / 100;

const date = z.string().refine(isRealDate, 'expected a date like 2026-12-06');
const slot = z.enum(['breakfast', 'lunch', 'dinner']);
const mealFields = {
  date,
  slot: slot.optional(),
  recipeId: z.string().min(1).max(40).nullable().optional(),
  title: z.string().trim().max(120).optional(),
  servings: z.number().int().min(1).max(100).nullable().optional(),
  eaterIds: z.array(z.string().min(1).max(40)).max(40).optional(),
  cookId: z.string().min(1).max(40).nullable().optional(),
  note: z.string().trim().max(500).optional(),
  leftoverOf: z.string().min(1).max(40).nullable().optional(),
};
const mealSchema = z.object({ ...mealFields, cost: z.number().finite().min(0).max(5000).nullable().optional() });
const patchSchema = mealSchema.partial();
const applySchema = z.object({
  meals: z.array(z.object(mealFields)).min(1, 'give at least one meal').max(60),
  replace: z.boolean().optional(),
  skipAllergyConflicts: z.boolean().optional(),
});

export type MealDraft = z.infer<typeof mealSchema>;

export interface PlanStore {
  /** Planned meals in [from, to], in date and slot order, fully worked out. */
  range(from: IsoDate, to: IsoDate, recipes?: Map<ID, Recipe>): PlannedMeal[];
  /** The dish a draft would be, for checking against the people eating it. */
  dishOf(draft: { recipeId?: ID | null; title?: string; leftoverOf?: ID | null }, recipes: Map<ID, Recipe>): Dish;
  warningsFor(dish: Dish, eaterIds: ID[]): DietWarning[];
  /** How many a meal is for when nobody says. */
  defaultServings(eaterIds?: ID[]): number;
  weekCost(meals: PlannedMeal[], budget: number | null): WeekCost;
  openRequests(): MealRequest[];
  /** The weekly food figure the Money area counts (set by the module once shopping is ready). */
  setMoneyWeekly(fn: () => { amount: number; estimated: boolean } | null): void;
}

export function registerPlan(app: FastifyInstance, state: MealsState, prefs: PrefsStore, recipes: RecipeStore): PlanStore {
  const db = app.db;
  const q = {
    range: db.prepare('SELECT * FROM meals_plan WHERE date >= ? AND date <= ? ORDER BY date'),
    get: db.prepare('SELECT * FROM meals_plan WHERE id = ?'),
    at: db.prepare('SELECT * FROM meals_plan WHERE date = ? AND slot = ?'),
    insert: db.prepare(
      `INSERT INTO meals_plan (id, date, slot, recipe_id, title, servings, eater_ids, cook_id, note, cost, leftover_of, unassigned, created_by, created_at, updated_at)
       VALUES (@id, @date, @slot, @recipe_id, @title, @servings, @eater_ids, @cook_id, @note, @cost, @leftover_of, @unassigned, @created_by, @created_at, @updated_at)`,
    ),
    update: db.prepare(
      `UPDATE meals_plan SET date = @date, slot = @slot, recipe_id = @recipe_id, title = @title, servings = @servings, eater_ids = @eater_ids,
         cook_id = @cook_id, note = @note, cost = @cost, leftover_of = @leftover_of, unassigned = @unassigned, updated_at = @updated_at WHERE id = @id`,
    ),
    place: db.prepare('UPDATE meals_plan SET date = ?, slot = ?, updated_at = ? WHERE id = ?'),
    remove: db.prepare('DELETE FROM meals_plan WHERE id = ?'),
    removeAt: db.prepare('DELETE FROM meals_plan WHERE date = ? AND slot = ?'),
    clear: db.prepare('DELETE FROM meals_plan WHERE date >= ? AND date <= ?'),
    inRange: db.prepare('SELECT * FROM meals_plan WHERE date >= ? AND date <= ? ORDER BY date'),
    requests: db.prepare('SELECT * FROM meals_requests ORDER BY created_at'),
    request: db.prepare('SELECT * FROM meals_requests WHERE id = ?'),
    insertRequest: db.prepare('INSERT INTO meals_requests (id, member_id, recipe_id, title, note, created_at) VALUES (@id, @member_id, @recipe_id, @title, @note, @created_at)'),
    removeRequest: db.prepare('DELETE FROM meals_requests WHERE id = ?'),
    requestsBy: db.prepare('SELECT COUNT(*) AS n FROM meals_requests WHERE member_id = ?'),
  };

  /** When each child's recent ideas were sent to the grown-ups: after a few in an hour, the rest just wait in the list. */
  const told = new Map<ID, number[]>();
  const mayTell = (memberId: ID): boolean => {
    const now = state.now().getTime();
    const recent = (told.get(memberId) ?? []).filter((at) => now - at < 3_600_000);
    const ok = recent.length < REQUEST_NOTICES_AN_HOUR;
    told.set(memberId, ok ? [...recent, now] : recent);
    return ok;
  };

  const recipeMap = (): Map<ID, Recipe> => new Map(recipes.all().map((r) => [r.id, r]));
  const memberIds = (): Set<ID> => new Set(app.listMembers().map((m) => m.id));

  const dishOf: PlanStore['dishOf'] = (draft, map) => {
    const recipe = draft.recipeId ? map.get(draft.recipeId) : undefined;
    if (recipe) return recipeDish(recipe);
    const title = draft.title ?? '';
    // Free text has no ingredient list, so the title is all there is to go on ("Fish and chips"), and
    // "veggie" or "nut-free" in it clears nothing.
    const named = inspectTitle(title);
    const leftover = draft.leftoverOf ? map.get(draft.leftoverOf) : undefined;
    if (leftover) {
      // Leftovers are the recipe again — plus anything the text adds ("Leftover chilli with cheese").
      const dish = recipeDish(leftover);
      return { ...dish, title, contains: [...new Set([...dish.contains, ...named.detected])] };
    }
    return { title, contains: named.detected, ingredients: [], checked: 'name-only' };
  };
  const warningsFor: PlanStore['warningsFor'] = (dish, eaterIds) => clashes(dish, prefs.eaters(eaterIds));

  const defaultServings: PlanStore['defaultServings'] = (eaterIds) => {
    if (eaterIds && eaterIds.length) return eaterIds.length;
    return state.settings().defaultServings ?? Math.max(1, app.listMembers().length);
  };

  function toMeal(row: PlanRow, map: Map<ID, Recipe>): PlannedMeal {
    const recipe = row.recipe_id ? (map.get(row.recipe_id) ?? null) : null;
    const leftover = !recipe && row.leftover_of ? (map.get(row.leftover_of) ?? null) : null;
    const known = memberIds();
    const eaterIds = strings(row.eater_ids).filter((id) => known.has(id));
    const perServing = recipe?.cost.perServing ?? null;
    const dish = dishOf({ recipeId: recipe?.id, title: row.title, leftoverOf: leftover?.id }, map);
    // Nobody named = the whole family, for allergy checks (an unassigned meal too: the safe reading).
    const eaters = prefs.eaters(eaterIds);
    const warnings = clashes(dish, eaters);
    return {
      id: row.id,
      date: row.date,
      slot: (['breakfast', 'lunch', 'dinner'] as string[]).includes(row.slot) ? (row.slot as MealSlot) : 'dinner',
      recipeId: recipe ? recipe.id : null,
      title: recipe?.title ?? row.title,
      recipe: recipe ? toSummary(recipe) : null,
      leftoverOf: leftover?.id ?? null,
      checkLabel: (recipe ?? leftover)?.checkLabel ?? [],
      servings: row.servings,
      eaterIds,
      cookId: row.cook_id,
      note: row.note,
      cost: row.cost,
      estimatedCost: row.cost !== null ? money(row.cost) : perServing !== null ? money(perServing * row.servings) : null,
      warnings,
      allergyInfo: allergyInfoOf(dish),
      safetyNote: needsAllergyCheck(dish, eaters, warnings) ? CHECK_BEFORE_SERVING : null,
      unassigned: row.unassigned === 1 && eaterIds.length === 0,
      createdBy: row.created_by,
      updatedAt: row.updated_at,
    };
  }

  const range: PlanStore['range'] = (from, to, map = recipeMap()) =>
    (q.range.all(from, to) as PlanRow[]).map((r) => toMeal(r, map)).sort((a, b) => a.date.localeCompare(b.date) || slotOrder(a.slot) - slotOrder(b.slot));

  const weekCost: PlanStore['weekCost'] = (meals, budget) => {
    const known = meals.filter((m) => m.estimatedCost !== null);
    const estimated = money(known.reduce((sum, m) => sum + (m.estimatedCost ?? 0), 0));
    return {
      estimated,
      knownMeals: known.length,
      plannedMeals: meals.length,
      rough: known.some((m) => m.cost === null && m.recipe?.cost.rough === true),
      weeklyBudget: budget,
      remaining: budget === null ? null : money(budget - estimated),
    };
  };

  const toRequest = (r: RequestRow): MealRequest => ({ id: r.id, memberId: r.member_id, recipeId: r.recipe_id, title: r.title, note: r.note, createdAt: r.created_at });
  const openRequests = (): MealRequest[] => (q.requests.all() as RequestRow[]).map(toRequest);

  /* Notices for the grown-ups ("2 planned meals were only for Alex; they're now unassigned"), kept until dismissed. */
  const NOTICES = 'notices';
  const notices = (): MealNotice[] => state.get<MealNotice[]>(NOTICES) ?? [];
  const addNotice = (message: string): void => state.set(NOTICES, [...notices(), { id: newId(), message, createdAt: nowIso() }].slice(-20));
  let moneyWeekly: () => { amount: number; estimated: boolean } | null = () => null;

  /** Check a draft and turn it into the values to store. Throws a friendly 400. */
  function resolve(
    draft: MealDraft,
    map: Map<ID, Recipe>,
    label = '',
  ): { recipe_id: string | null; title: string; servings: number; eater_ids: string; cook_id: string | null; note: string; cost: number | null; leftover_of: string | null; eaterIds: ID[] } {
    const where = label ? `${label}: ` : '';
    const recipe = draft.recipeId ? map.get(draft.recipeId) : undefined;
    if (draft.recipeId && !recipe) throw badRequest(`${where}there is no recipe with the id "${draft.recipeId}"`);
    const leftover = !recipe && draft.leftoverOf ? map.get(draft.leftoverOf) : undefined;
    if (!recipe && draft.leftoverOf && !leftover) throw badRequest(`${where}there is no recipe with the id "${draft.leftoverOf}"`);
    const title = recipe?.title ?? (draft.title ?? '').trim();
    if (!title) throw badRequest(`${where}choose a recipe or say what the meal is`);
    const known = memberIds();
    const eaterIds = [...new Set(draft.eaterIds ?? [])];
    const stranger = eaterIds.find((id) => !known.has(id));
    if (stranger) throw badRequest(`${where}"${stranger}" is not a member of the family`);
    if (draft.cookId && !known.has(draft.cookId)) throw badRequest(`${where}"${draft.cookId}" is not a member of the family`);
    // Everyone ticked is the same as nobody ticked: the whole family.
    const everyone = eaterIds.length === known.size;
    return {
      recipe_id: recipe?.id ?? null,
      title,
      servings: draft.servings ?? defaultServings(eaterIds),
      eater_ids: JSON.stringify(everyone ? [] : eaterIds),
      cook_id: draft.cookId ?? null,
      note: draft.note ?? '',
      cost: draft.cost ?? null,
      leftover_of: leftover?.id ?? null,
      eaterIds: everyone ? [] : eaterIds,
    };
  }

  /** Set the meal for a day and slot, replacing what was there. */
  function put(draft: MealDraft, map: Map<ID, Recipe>, by: ID | null): PlanRow {
    const slotName = draft.slot ?? 'dinner';
    const existing = q.at.get(draft.date, slotName) as PlanRow | undefined;
    // A leftovers night saved again under the same name, with nothing said about the link, stays one.
    const stillLeftovers = draft.leftoverOf === undefined && !draft.recipeId && !!existing?.leftover_of && map.has(existing.leftover_of) && draft.title?.trim() === existing.title;
    const values = resolve(stillLeftovers ? { ...draft, leftoverOf: existing.leftover_of } : draft, map);
    const now = nowIso();
    const { eaterIds: _eaterIds, ...columns } = values;
    if (existing) {
      const next: PlanRow = { ...existing, ...columns, unassigned: 0, updated_at: now };
      q.update.run(next);
      return next;
    }
    const row: PlanRow = { id: newId(), date: draft.date, slot: slotName, ...columns, unassigned: 0, created_by: by, created_at: now, updated_at: now };
    q.insert.run(row);
    return row;
  }

  const changed = () => app.bus.publish('meals');
  const forViewer = (req: FastifyRequest, meals: PlannedMeal[]): PlannedMeal[] => (isDisplay(req) ? meals.map(quietMeal) : meals);
  /** A request carries the allergy and diet clashes it would have for the whole family ("Contains peanuts — Finn is allergic"), so the grown-up sees them before planning it. Never on a wall display. */
  const requestsFor = (req: FastifyRequest): MealRequest[] => {
    if (isDisplay(req)) return openRequests().map(hideAsker);
    const map = recipeMap();
    return openRequests().map((r) => ({ ...r, warnings: warningsFor(dishOf({ recipeId: r.recipeId, title: r.title }, map), []).filter((w) => w.kind === 'allergy' || w.kind === 'diet') }));
  };
  const needRow = (id: ID): PlanRow => {
    const row = q.get.get(id) as PlanRow | undefined;
    if (!row) throw notFound('That meal is not in the plan any more');
    return row;
  };
  const span = (query: { from?: string; to?: string }, maxDays = 100): { from: IsoDate; to: IsoDate } => {
    const from = query.from ?? state.today();
    const to = query.to ?? addDays(from, 6);
    if (!isRealDate(from) || !isRealDate(to) || to < from) throw badRequest('from and to must be dates (YYYY-MM-DD), with to on or after from');
    if (dayDiff(from, to) > maxDays) throw badRequest('That range is too long');
    return { from, to };
  };

  /* ───────── Plan routes ───────── */

  app.get('/api/meals/plan', async (req): Promise<PlannedMeal[]> => {
    const { from, to } = span(req.query as { from?: string; to?: string });
    return forViewer(req, range(from, to));
  });

  app.get('/api/meals/week', async (req): Promise<MealWeek> => {
    const { weekStart } = req.query as { weekStart?: string };
    const start = weekStart ?? state.today();
    if (!isRealDate(start)) throw badRequest('weekStart must be a date (YYYY-MM-DD)');
    const end = addDays(start, 6);
    const meals = range(start, end);
    const settings = prefs.settingsFor(req);
    return {
      weekStart: start,
      weekEnd: end,
      today: state.today(),
      slots: settings.slots,
      meals: forViewer(req, meals),
      // Costs are for the family, not a wall display.
      cost: isDisplay(req) ? { estimated: 0, knownMeals: 0, plannedMeals: meals.length, rough: false, weeklyBudget: null, remaining: null, moneyWeekly: null } : { ...weekCost(meals, settings.weeklyBudget), moneyWeekly: isAdult(req) ? moneyWeekly() : null },
      requests: requestsFor(req),
      notices: isAdult(req) ? notices() : [],
    };
  });

  app.put('/api/meals/plan', { config: { adult: true } }, async (req): Promise<PlannedMeal> => {
    const body = parse(mealSchema, req.body);
    const map = recipeMap();
    const row = put(body, map, req.auth!.memberId);
    mealsActivity(app, req, { action: 'updated', recordType: 'meal', recordId: row.id, summary: `planned “${row.title}” for ${row.slot} on ${shortDay(row.date)}`, url: '/meals' });
    changed();
    return toMeal(row, map);
  });

  app.patch('/api/meals/plan/:id', { config: { adult: true } }, async (req): Promise<PlannedMeal> => {
    const row = needRow((req.params as { id: string }).id);
    const body = parse(patchSchema, req.body);
    const map = recipeMap();
    const target = { date: body.date ?? row.date, slot: body.slot ?? (row.slot as MealSlot) };
    const taken = q.at.get(target.date, target.slot) as PlanRow | undefined;
    if (taken && taken.id !== row.id) throw badRequest('There is already a meal planned then — move or swap it instead');
    // Choosing free text drops the recipe; choosing a recipe replaces the text.
    const recipeId = body.recipeId !== undefined ? body.recipeId : body.title !== undefined ? null : row.recipe_id;
    const values = resolve(
      {
        date: target.date,
        slot: target.slot,
        recipeId: recipeId && map.has(recipeId) ? recipeId : body.recipeId,
        title: body.title ?? row.title,
        servings: body.servings === undefined ? row.servings : body.servings,
        eaterIds: body.eaterIds ?? strings(row.eater_ids).filter((id) => memberIds().has(id)),
        cookId: body.cookId === undefined ? row.cook_id : body.cookId,
        note: body.note ?? row.note,
        cost: body.cost === undefined ? row.cost : body.cost,
        leftoverOf: body.leftoverOf !== undefined ? body.leftoverOf : row.leftover_of && map.has(row.leftover_of) ? row.leftover_of : null,
      },
      map,
    );
    const { eaterIds: _eaterIds, ...columns } = values;
    // Choosing who is eating settles an unassigned meal.
    const next: PlanRow = { ...row, ...target, ...columns, unassigned: body.eaterIds !== undefined ? 0 : row.unassigned, updated_at: nowIso() };
    q.update.run(next);
    changed();
    return toMeal(next, map);
  });

  app.delete('/api/meals/plan/:id', { config: { adult: true } }, async (req) => {
    const { id } = req.params as { id: string };
    const row = q.get.get(id) as PlanRow | undefined;
    if (!row || !q.remove.run(id).changes) throw notFound('That meal is not in the plan any more');
    const when = `${row.slot} on ${shortDay(row.date)}`;
    mealsTrashPut(app, req, { recordType: 'meals.plan', recordId: row.id, title: `${row.title} (${when})`, snapshot: { meals: [row] } });
    mealsActivity(app, req, { action: 'deleted', recordType: 'meal', recordId: row.id, summary: `took “${row.title}” off the plan for ${when}`, url: '/meals' });
    changed();
    return { ok: true };
  });

  /** Move a meal to another day or slot. If something is already there the two swap places. */
  app.post('/api/meals/plan/move', { config: { adult: true } }, async (req): Promise<PlannedMeal[]> => {
    const body = parse(z.object({ id: z.string().min(1), date, slot: slot.optional() }), req.body);
    const row = needRow(body.id);
    const target = { date: body.date, slot: body.slot ?? (row.slot as MealSlot) };
    if (target.date === row.date && target.slot === row.slot) return [toMeal(row, recipeMap())];
    const other = q.at.get(target.date, target.slot) as PlanRow | undefined;
    const now = nowIso();
    db.transaction(() => {
      if (other) {
        // (date, slot) is unique, so step the first meal out of the way before the two change places.
        q.place.run(row.date, `moving-${row.id}`, now, row.id);
        q.place.run(row.date, row.slot, now, other.id);
      }
      q.place.run(target.date, target.slot, now, row.id);
    })();
    changed();
    const map = recipeMap();
    return [row.id, ...(other ? [other.id] : [])].map((id) => toMeal(needRow(id), map));
  });

  app.post('/api/meals/plan/copy-week', { config: { adult: true } }, async (req): Promise<{ copied: number }> => {
    const body = parse(z.object({ fromWeekStart: date, toWeekStart: date, replace: z.boolean().optional() }), req.body);
    if (body.fromWeekStart === body.toWeekStart) throw badRequest('Choose two different weeks');
    const offset = dayDiff(body.fromWeekStart, body.toWeekStart);
    const source = q.range.all(body.fromWeekStart, addDays(body.fromWeekStart, 6)) as PlanRow[];
    const now = nowIso();
    const copied = db.transaction(() => {
      let n = 0;
      for (const row of source) {
        const day = addDays(row.date, offset);
        if (q.at.get(day, row.slot)) {
          if (!body.replace) continue;
          q.removeAt.run(day, row.slot);
        }
        q.insert.run({ ...row, id: newId(), date: day, created_by: req.auth!.memberId, created_at: now, updated_at: now });
        n++;
      }
      return n;
    })();
    if (copied) changed();
    return { copied };
  });

  app.post('/api/meals/plan/clear', { config: { adult: true } }, async (req): Promise<{ removed: number }> => {
    const body = parse(z.object({ from: date, to: date }), req.body);
    const { from, to } = span(body, 62);
    const rows = q.inRange.all(from, to) as PlanRow[];
    const removed = q.clear.run(from, to).changes;
    if (removed) {
      const stretch = from === to ? shortDay(from) : `${shortDay(from)} to ${shortDay(to)}`;
      mealsTrashPut(app, req, { recordType: 'meals.plan', recordId: `clear-${from}-${to}-${newId()}`, title: `${removed === 1 ? '1 meal' : `${removed} meals`} (${stretch})`, snapshot: { meals: rows } });
      mealsActivity(app, req, { action: 'deleted', recordType: 'meal', recordId: null, summary: `cleared the meal plan for ${stretch}`, url: '/meals' });
      changed();
    }
    return { removed };
  });

  /**
   * Write a proposed week in one call (Ember, or the built-in planner's proposal once accepted).
   * Every recipe id is checked before anything is written; allergy and diet clashes are reported.
   */
  app.post('/api/meals/plan/apply', { config: { adult: true } }, async (req): Promise<ApplyPlanResult> => {
    const body = parse(applySchema, req.body);
    const map = recipeMap();
    const seen = new Set<string>();
    // Validate the lot first: a half-written week is worse than none.
    const drafts = body.meals.map((m, index) => {
      const slotName = m.slot ?? 'dinner';
      const key = `${m.date}|${slotName}`;
      if (seen.has(key)) throw badRequest(`meals.${index}: there are two meals for ${slotName} on ${m.date}`);
      seen.add(key);
      const values = resolve({ ...m, slot: slotName }, map, `meals.${index}`);
      return {
        draft: { ...m, slot: slotName },
        title: values.title,
        eaterIds: values.eaterIds,
        warnings: warningsFor(dishOf({ recipeId: values.recipe_id, title: values.title, leftoverOf: values.leftover_of }, map), values.eaterIds),
      };
    });

    const result: ApplyPlanResult = { applied: [], skipped: [], warnings: [] };
    db.transaction(() => {
      for (const d of drafts) {
        const at = { date: d.draft.date, slot: d.draft.slot as MealSlot, title: d.title };
        if (!body.replace && q.at.get(at.date, at.slot)) {
          result.skipped.push({ ...at, reason: 'There is already a meal planned then' });
          continue;
        }
        // Allergy and diet clashes, and meals that could not be checked when someone eating has an allergy.
        if (body.skipAllergyConflicts && unsuitable(d.warnings)) {
          result.skipped.push({ ...at, reason: d.warnings.find((w) => w.kind !== 'dislike')!.message });
          continue;
        }
        const row = put(d.draft, map, req.auth!.memberId);
        result.applied.push(toMeal(row, map));
        for (const w of d.warnings) if (w.kind !== 'dislike') result.warnings.push({ ...w, ...at });
      }
    })();
    if (result.applied.length) {
      mealsActivity(app, req, { action: 'updated', recordType: 'meal', recordId: null, summary: `planned ${result.applied.length === 1 ? '1 meal' : `${result.applied.length} meals`}`, url: '/meals' });
      changed();
    }
    return result;
  });

  /**
   * recipe id → why it does not suit someone in the family (allergy, diet, dislike). Recipes that suit
   * everyone are left out. Lets the recipe picker warn before a meal is planned.
   */
  app.get('/api/meals/suitability', async (req): Promise<Record<ID, DietWarning[]>> => {
    if (isDisplay(req)) return {};
    const eaters = prefs.eaters();
    const out: Record<ID, DietWarning[]> = {};
    for (const recipe of recipes.all()) {
      const warnings = clashes(recipeDish(recipe), eaters);
      if (warnings.length) out[recipe.id] = warnings;
    }
    return out;
  });

  /* ───────── "I'd like…" requests ───────── */

  app.get('/api/meals/requests', async (req): Promise<MealRequest[]> => requestsFor(req));

  app.post('/api/meals/requests', async (req): Promise<MealRequest> => {
    const body = parse(z.object({ recipeId: z.string().min(1).max(40).nullable().optional(), title: z.string().trim().max(120).optional(), note: z.string().trim().max(300).optional() }), req.body);
    const recipe = body.recipeId ? recipes.get(body.recipeId) : null;
    if (body.recipeId && !recipe) throw notFound('No such recipe');
    const title = recipe?.title ?? (body.title ?? '').trim();
    if (!title) throw badRequest('Say what you would like to eat');
    if (!isAdult(req) && (q.requestsBy.get(req.auth!.memberId) as { n: number }).n >= MAX_OPEN_REQUESTS) {
      throw httpError(409, 'too_many_requests', `You already have ${MAX_OPEN_REQUESTS} ideas waiting. Ask a grown-up to look at them first.`);
    }
    const row: RequestRow = { id: newId(), member_id: req.auth!.memberId, recipe_id: recipe?.id ?? null, title, note: body.note ?? '', created_at: nowIso() };
    q.insertRequest.run(row);
    mealsActivity(app, req, { action: 'created', recordType: 'request', recordId: row.id, summary: `asked for ${title}`, url: '/meals' });
    changed();
    // Tell the grown-ups, quietly. A failed notification must never fail the request.
    const asker = req.auth!.memberId ? app.listMembers().find((m) => m.id === req.auth!.memberId) : null;
    const adults = app
      .listMembers()
      .filter((m) => m.role === 'admin' || m.role === 'adult')
      .map((m) => m.id);
    if (asker && !isAdult(req) && adults.length && mayTell(asker.id)) {
      void app.services.notify
        ?.send({ kind: 'meal', title: `${asker.name} would like ${title}`, body: row.note || 'Tap to drop it into the meal plan.', url: '/meals', memberIds: adults, exceptMemberId: asker.id, dedupeKey: `meals:request:${row.id}`, about: { type: 'meal-request', id: row.id } })
        .catch((err: unknown) => app.log.warn({ err }, 'meals: request notification failed'));
    }
    return toRequest(row);
  });

  /**
   * "Sam would like Spaghetti" is waiting for a grown-up until the request is planned, turned down, taken back or removed
   * with the person who made it; every one of those deletes the request. No button: planning needs a day, and it replaces
   * whatever is in that slot, so it is not a one-tap thing.
   */
  handleSubject(app, 'meal-request', {
    topics: ['meals'],
    state(about, memberId) {
      if (!q.request.get(about.id)) return { open: false, how: 'gone' };
      // Only grown-ups are told, and only they can deal with it.
      const me = app.listMembers().find((m) => m.id === memberId);
      if (!me || (me.role !== 'admin' && me.role !== 'adult')) return { open: false, how: 'gone' };
      return { open: true };
    },
  });

  app.delete('/api/meals/requests/:id', async (req) => {
    const row = q.request.get((req.params as { id: string }).id) as RequestRow | undefined;
    if (!row) throw notFound('That request has gone');
    if (!isAdult(req) && row.member_id !== req.auth?.memberId) throw forbidden('You can only take back your own requests');
    q.removeRequest.run(row.id);
    changed();
    return { ok: true };
  });

  /** "Not this time": an adult turns a suggestion down. The plan is not touched; the person who asked is told, kindly. */
  app.post('/api/meals/requests/:id/decline', { config: { adult: true } }, async (req) => {
    const row = q.request.get((req.params as { id: string }).id) as RequestRow | undefined;
    if (!row) throw notFound('That request has gone');
    const body = parse(z.object({ message: z.string().trim().max(200).optional() }), req.body ?? {});
    q.removeRequest.run(row.id);
    mealsActivity(app, req, { action: 'updated', recordType: 'request', recordId: row.id, summary: `said “not this time” to ${row.title}`, url: '/meals' });
    changed();
    if (row.member_id && row.member_id !== req.auth!.memberId) {
      void app.services.notify
        ?.send({ kind: 'meal', title: `Not this time: ${row.title}`, body: body.message || 'Thanks for the idea — ask again another week.', url: '/meals', memberIds: [row.member_id], dedupeKey: `meals:declined:${row.id}` })
        .catch((err: unknown) => app.log.warn({ err }, 'meals: decline notification failed'));
    }
    return { ok: true };
  });

  app.post('/api/meals/notices/:id/dismiss', { config: { adult: true } }, async (req) => {
    const { id } = req.params as { id: string };
    state.set(NOTICES, notices().filter((n) => n.id !== id));
    changed();
    return { ok: true };
  });

  /** Drop a request into the plan (replacing whatever was in that slot) and tick it off. */
  app.post('/api/meals/requests/:id/plan', { config: { adult: true } }, async (req): Promise<PlannedMeal> => {
    const row = q.request.get((req.params as { id: string }).id) as RequestRow | undefined;
    if (!row) throw notFound('That request has gone');
    const body = parse(z.object({ date, slot: slot.optional() }), req.body);
    const map = recipeMap();
    const note = row.member_id ? `Asked for by ${app.listMembers().find((m) => m.id === row.member_id)?.name ?? 'someone'}` : '';
    const saved = db.transaction(() => {
      const meal = put({ date: body.date, slot: body.slot ?? 'dinner', recipeId: row.recipe_id && map.has(row.recipe_id) ? row.recipe_id : null, title: row.title, note }, map, req.auth!.memberId);
      q.removeRequest.run(row.id);
      return meal;
    })();
    changed();
    return toMeal(saved, map);
  });

  /**
   * Someone left the family: nothing here may name them. Their food preferences and requests go, and
   * they stop cooking (the foreign keys do that too; this makes it explicit). They come off every
   * meal's list of who is eating. A meal from today on that was only for them stays in the plan but
   * is marked unassigned (an empty list alone would mean "everyone"), and the grown-ups are told.
   * Days already past stay as history.
   */
  const names = new Map<ID, string>();
  // The member's row is gone by the time areas hear about it: note the name just before (core's `beforeRemoved`).
  const noteName = (memberId: ID) => {
    const m = app.listMembers().find((x) => x.id === memberId);
    if (m) names.set(m.id, m.name);
  };

  function forgetMember(memberId: ID): number {
    const today = state.today();
    let unassigned = 0;
    db.transaction(() => {
      db.prepare('DELETE FROM meals_prefs WHERE member_id = ?').run(memberId);
      db.prepare('DELETE FROM meals_requests WHERE member_id = ?').run(memberId);
      db.prepare('UPDATE meals_plan SET cook_id = NULL WHERE cook_id = ?').run(memberId);
      for (const row of db.prepare(`SELECT id, date, eater_ids FROM meals_plan WHERE eater_ids LIKE '%' || ? || '%'`).all(memberId) as { id: string; date: string; eater_ids: string }[]) {
        const before = strings(row.eater_ids);
        if (!before.includes(memberId)) continue;
        const rest = before.filter((id) => id !== memberId);
        const nobody = !rest.length && row.date >= today;
        if (nobody) unassigned++;
        db.prepare('UPDATE meals_plan SET eater_ids = ?, unassigned = CASE WHEN ? THEN 1 ELSE unassigned END, updated_at = ? WHERE id = ?').run(JSON.stringify(rest), nobody ? 1 : 0, nowIso(), row.id);
      }
    })();
    if (unassigned) {
      const who = names.get(memberId) ?? 'someone who has left';
      const message = `${unassigned === 1 ? '1 planned meal was' : `${unassigned} planned meals were`} only for ${who}; ${unassigned === 1 ? 'it’s' : 'they’re'} now unassigned`;
      addNotice(message);
      const adults = app
        .listMembers()
        .filter((m) => m.role === 'admin' || m.role === 'adult')
        .map((m) => m.id);
      if (adults.length) {
        void app.services.notify
          ?.send({ kind: 'meal', title: 'Meal plan', body: message, url: '/meals', memberIds: adults, dedupeKey: `meals:unassigned:${memberId}` })
          .catch((err: unknown) => app.log.warn({ err }, 'meals: notice failed'));
      }
    }
    names.delete(memberId);
    changed();
    return unassigned;
  }
  app.addHook('onReady', async () => {
    app.services.members?.beforeRemoved?.(noteName);
    app.services.members?.onRemoved((memberId) => void forgetMember(memberId));
  });

  return { range, dishOf, warningsFor, defaultServings, weekCost, openRequests, setMoneyWeekly: (fn) => void (moneyWeekly = fn) };
}
