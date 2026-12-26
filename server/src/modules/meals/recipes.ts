/**
 * The family recipe library: recipes with scalable ingredients, steps, tags, ratings and
 * favourites; the starter set; import from a web page.
 *
 * "Times cooked" needs no button-pressing: every planned meal whose day has passed counts,
 * plus any time someone tapped "We cooked this".
 */
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { FoodFlag, ID, IsoDate, Recipe, RecipeFlags, RecipeImportResult, RecipeIngredient, RecipeInput, RecipeSummary, ShopSection, StarterRecipe } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { badRequest, forbidden, isRealDay, newId, notFound, nowIso, parse } from '../../core/util.js';
import { guessSection, SECTION_IDS, STARTER_RECIPES, type StarterDef } from './data.js';
import { allergyInfoOf, FOOD_FLAGS, inspectRecipe, withCorrections, type Inspection } from './flags.js';
import { fetchPublicPage, importRecipe } from './importer.js';
import { mealsActivity, mealsTrashPut } from './platform.js';
import { displayRecipe, isAdult, isDisplay, strings, type PrefsStore } from './prefs.js';
import type { PriceBook, PriceStore } from './prices.js';
import type { MealsState } from './state.js';
import { canonUnit, containsPhrase, parseIngredientLine } from './units.js';

export const recipeMigrations: Migration[] = [
  {
    id: 'meals-003-recipes',
    sql: `
      CREATE TABLE meals_recipes (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        servings INTEGER NOT NULL DEFAULT 4,
        prep_minutes INTEGER,
        cook_minutes INTEGER,
        ingredients TEXT NOT NULL DEFAULT '[]',
        steps TEXT NOT NULL DEFAULT '[]',
        tags TEXT NOT NULL DEFAULT '[]',
        source_url TEXT NOT NULL DEFAULT '',
        rating INTEGER,
        favourite INTEGER NOT NULL DEFAULT 0,
        estimated_cost REAL,
        -- JSON array chosen by hand; NULL = worked out from the ingredients.
        contains_manual TEXT,
        starter_key TEXT,
        created_by TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX meals_recipes_by_title ON meals_recipes (title COLLATE NOCASE);
      CREATE TABLE meals_cook_log (
        recipe_id TEXT NOT NULL REFERENCES meals_recipes(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        PRIMARY KEY (recipe_id, date)
      );
    `,
  },
  {
    // Hand corrections are kept as additions and removals on top of fresh detection, never as a
    // whole set that replaces it (which hid ingredients added later). contains_manual is converted
    // when the module starts and is not written any more.
    id: 'meals-006-recipe-corrections',
    sql: `
      ALTER TABLE meals_recipes ADD COLUMN contains_added TEXT NOT NULL DEFAULT '[]';
      ALTER TABLE meals_recipes ADD COLUMN contains_removed TEXT NOT NULL DEFAULT '[]';
    `,
  },
  {
    // Additive: an adult can record that they checked the packet labels. Cleared when the recipe's
    // title, ingredients or allergen corrections change. Every existing recipe starts "not checked".
    id: 'meals-008-label-checks',
    sql: `
      ALTER TABLE meals_recipes ADD COLUMN labels_checked_on TEXT;
      ALTER TABLE meals_recipes ADD COLUMN labels_checked_by TEXT;
    `,
  },
];

interface RecipeRow {
  id: string;
  title: string;
  description: string;
  servings: number;
  prep_minutes: number | null;
  cook_minutes: number | null;
  ingredients: string;
  steps: string;
  tags: string;
  source_url: string;
  rating: number | null;
  favourite: number;
  estimated_cost: number | null;
  contains_manual: string | null;
  contains_added: string;
  contains_removed: string;
  starter_key: string | null;
  labels_checked_on: string | null;
  labels_checked_by: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function ingredientsOf(text: string): RecipeIngredient[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is Record<string, unknown> => typeof v === 'object' && v !== null && typeof (v as { name?: unknown }).name === 'string')
      .map((v) => ({
        quantity: typeof v.quantity === 'number' && Number.isFinite(v.quantity) ? v.quantity : null,
        unit: typeof v.unit === 'string' ? v.unit : '',
        name: v.name as string,
        note: typeof v.note === 'string' ? v.note : '',
        section: (SECTION_IDS as string[]).includes(v.section as string) ? (v.section as ShopSection) : 'other',
        optional: v.optional === true,
      }));
  } catch {
    return [];
  }
}

/* ───────────────────────────── Validation ───────────────────────────── */

const ingredientSchema = z.object({
  quantity: z.number().finite().min(0).max(100_000).nullable().optional(),
  unit: z.string().trim().max(20).optional(),
  name: z.string().trim().min(1, 'every ingredient needs a name').max(120),
  note: z.string().trim().max(200).optional(),
  section: z.enum(SECTION_IDS).optional(),
  optional: z.boolean().optional(),
});
const minutes = z.number().int().min(0).max(60 * 24).nullable();
const flagList = z.array(z.enum(FOOD_FLAGS as [FoodFlag, ...FoodFlag[]])).max(FOOD_FLAGS.length);
const fields = {
  title: z.string().trim().min(1, 'give the recipe a name').max(120),
  description: z.string().trim().max(600),
  servings: z.number().int().min(1, 'at least one serving').max(100),
  prepMinutes: minutes,
  cookMinutes: minutes,
  ingredients: z.array(ingredientSchema).max(80),
  steps: z.array(z.string().trim().max(2000)).max(60),
  tags: z.array(z.string().trim().min(1).max(24)).max(12),
  sourceUrl: z.string().trim().max(500),
  rating: z.number().int().min(1).max(5).nullable(),
  favourite: z.boolean(),
  estimatedCost: z.number().finite().min(0).max(1000).nullable(),
  contains: flagList.nullable(),
  containsAdded: flagList,
  containsRemoved: flagList,
};
const createSchema = z.object({ ...fields }).partial().required({ title: true });
const patchSchema = z.object(fields).partial();

const tidyIngredient = (ing: z.infer<typeof ingredientSchema>): RecipeIngredient => ({
  quantity: ing.quantity === undefined || ing.quantity === null || ing.quantity === 0 ? null : ing.quantity,
  unit: canonUnit(ing.unit ?? ''),
  name: ing.name,
  note: ing.note ?? '',
  section: ing.section ?? guessSection(ing.name),
  optional: ing.optional ?? false,
});
const tidyTags = (tags: string[]): string[] => [...new Set(tags.map((t) => t.toLowerCase()))];
const flagsOf = (text: string): FoodFlag[] => {
  const list = strings(text);
  return FOOD_FLAGS.filter((f) => list.includes(f));
};

/**
 * The family's corrections, as stored: explicit additions and explicit "does not contain" removals.
 * The older whole-set form (`contains`) is turned into corrections against what is detected now.
 */
function corrections(
  input: { contains?: FoodFlag[] | null; containsAdded?: FoodFlag[]; containsRemoved?: FoodFlag[] },
  detected: FoodFlag[],
  before: { added: FoodFlag[]; removed: FoodFlag[] },
): { added: FoodFlag[]; removed: FoodFlag[] } {
  let added = before.added;
  let removed = before.removed;
  if (input.contains === null) {
    added = [];
    removed = [];
  } else if (input.contains !== undefined) {
    const want = input.contains;
    added = want.filter((f) => !detected.includes(f));
    removed = detected.filter((f) => !want.includes(f));
  }
  if (input.containsAdded !== undefined) added = input.containsAdded;
  if (input.containsRemoved !== undefined) removed = input.containsRemoved;
  // A flag cannot be both: the addition wins (a false "contains" is the safe mistake).
  return { added: FOOD_FLAGS.filter((f) => added.includes(f)), removed: FOOD_FLAGS.filter((f) => removed.includes(f) && !added.includes(f)) };
}
const tidyUrl = (raw: string): string => {
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : '';
  } catch {
    return '';
  }
};

/* ───────────────────────────── Store ───────────────────────────── */

export interface RecipeStore {
  /** Every recipe, fully worked out (stats, favourites, cost), by title. */
  all(): Recipe[];
  get(id: ID): Recipe | null;
  exists(id: ID): boolean;
  summary(recipe: Recipe): RecipeSummary;
  /** Record that a recipe was cooked on a day. */
  logCooked(id: ID, date: IsoDate): void;
}

export const toSummary = (r: Recipe): RecipeSummary => ({
  id: r.id,
  title: r.title,
  description: r.description,
  servings: r.servings,
  prepMinutes: r.prepMinutes,
  cookMinutes: r.cookMinutes,
  totalMinutes: r.totalMinutes,
  tags: r.tags,
  rating: r.rating,
  favourite: r.favourite,
  favouriteOf: r.favouriteOf,
  timesCooked: r.timesCooked,
  lastCooked: r.lastCooked,
  contains: r.contains,
  checked: r.checked,
  checkLabel: r.checkLabel,
  cost: r.cost,
  ingredientCount: r.ingredientCount,
  allergyInfo: r.allergyInfo,
  labelsChecked: r.labelsChecked ?? null,
});

export function registerRecipes(app: FastifyInstance, state: MealsState, prefs: PrefsStore, prices: PriceStore): RecipeStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM meals_recipes ORDER BY title COLLATE NOCASE, created_at'),
    get: db.prepare('SELECT * FROM meals_recipes WHERE id = ?'),
    exists: db.prepare('SELECT 1 FROM meals_recipes WHERE id = ?'),
    starterKeys: db.prepare('SELECT starter_key FROM meals_recipes WHERE starter_key IS NOT NULL'),
    insert: db.prepare(
      `INSERT INTO meals_recipes (id, title, description, servings, prep_minutes, cook_minutes, ingredients, steps, tags, source_url, rating,
         favourite, estimated_cost, contains_added, contains_removed, starter_key, created_by, created_at, updated_at)
       VALUES (@id, @title, @description, @servings, @prep_minutes, @cook_minutes, @ingredients, @steps, @tags, @source_url, @rating,
         @favourite, @estimated_cost, @contains_added, @contains_removed, @starter_key, @created_by, @created_at, @updated_at)`,
    ),
    update: db.prepare(
      `UPDATE meals_recipes SET title = @title, description = @description, servings = @servings, prep_minutes = @prep_minutes,
         cook_minutes = @cook_minutes, ingredients = @ingredients, steps = @steps, tags = @tags, source_url = @source_url, rating = @rating,
         favourite = @favourite, estimated_cost = @estimated_cost, contains_added = @contains_added, contains_removed = @contains_removed,
         updated_at = @updated_at
       WHERE id = @id`,
    ),
    remove: db.prepare('DELETE FROM meals_recipes WHERE id = ?'),
    labels: db.prepare('UPDATE meals_recipes SET labels_checked_on = ?, labels_checked_by = ? WHERE id = ?'),
    planned: db.prepare('SELECT * FROM meals_plan WHERE (recipe_id = @id OR leftover_of = @id) AND date >= @today'),
    cookLog: db.prepare('SELECT recipe_id, date FROM meals_cook_log WHERE recipe_id = ?'),
    past: db.prepare('SELECT id, title, recipe_id = @id AS recipe, leftover_of = @id AS leftover FROM meals_plan WHERE (recipe_id = @id OR leftover_of = @id) AND date < @today'),
    requestsFor: db.prepare('SELECT id FROM meals_requests WHERE recipe_id = ?'),
    // Its meals from today on come off the plan (and any leftovers nights of it); earlier ones stay as history.
    unplan: db.prepare('DELETE FROM meals_plan WHERE (recipe_id = @id OR leftover_of = @id) AND date >= @today'),
    legacy: db.prepare('SELECT id, title, ingredients, contains_manual, contains_added FROM meals_recipes WHERE contains_manual IS NOT NULL'),
    convert: db.prepare('UPDATE meals_recipes SET contains_added = ?, contains_removed = ?, contains_manual = NULL WHERE id = ?'),
    // A planned meal counts as cooked once its day has passed.
    // Counted in the database: one row per recipe, however many years of meals there are.
    cooked: db.prepare(
      `SELECT recipe_id, COUNT(*) AS times, MAX(date) AS last FROM (
         SELECT recipe_id, date FROM meals_plan WHERE recipe_id IS NOT NULL AND date < @today
         UNION SELECT recipe_id, date FROM meals_cook_log WHERE date <= @today
       ) GROUP BY recipe_id`,
    ),
    cookedOne: db.prepare(
      `SELECT recipe_id, date FROM meals_plan WHERE recipe_id = @id AND date < @today
       UNION SELECT recipe_id, date FROM meals_cook_log WHERE recipe_id = @id AND date <= @today`,
    ),
    logCooked: db.prepare('INSERT OR IGNORE INTO meals_cook_log (recipe_id, date) VALUES (?, ?)'),
  };

  type Stats = Map<ID, { times: number; last: IsoDate }>;
  function stats(rows: { recipe_id: string; date: string }[]): Stats {
    const out: Stats = new Map();
    for (const r of rows) {
      const s = out.get(r.recipe_id);
      if (!s) out.set(r.recipe_id, { times: 1, last: r.date });
      else {
        s.times++;
        if (r.date > s.last) s.last = r.date;
      }
    }
    return out;
  }

  /*
   * Reading a recipe (parsing its ingredients, detecting what it contains) is the expensive part, and
   * it only changes when the recipe does: kept per recipe, keyed by everything it is worked out from.
   */
  interface Read {
    key: string;
    ingredients: RecipeIngredient[];
    inspection: Inspection;
    added: FoodFlag[];
    removed: FoodFlag[];
    contains: FoodFlag[];
  }
  const reads = new Map<ID, Read>();
  function read(row: RecipeRow): Read {
    const key = `${row.updated_at}\u0000${row.title}\u0000${row.contains_added}\u0000${row.contains_removed}\u0000${row.ingredients}`;
    const cached = reads.get(row.id);
    if (cached && cached.key === key) return cached;
    const ingredients = ingredientsOf(row.ingredients);
    const inspection = inspectRecipe(row.title, ingredients);
    const added = flagsOf(row.contains_added);
    const removed = flagsOf(row.contains_removed);
    const fresh: Read = { key, ingredients, inspection, added, removed, contains: withCorrections(inspection.detected, added, removed) };
    reads.set(row.id, fresh);
    return fresh;
  }

  // Recipes saved before corrections existed held a whole hand-picked set. Keep what it ADDED; drop what
  // it took away, because that is exactly what hid allergens in ingredients added later.
  db.transaction(() => {
    for (const row of q.legacy.all() as { id: string; title: string; ingredients: string; contains_manual: string; contains_added: string }[]) {
      const detected = inspectRecipe(row.title, ingredientsOf(row.ingredients)).detected;
      const added = [...new Set([...flagsOf(row.contains_added), ...flagsOf(row.contains_manual).filter((f) => !detected.includes(f))])];
      q.convert.run(JSON.stringify(FOOD_FLAGS.filter((f) => added.includes(f))), '[]', row.id);
    }
  })();

  function build(row: RecipeRow, ctx: { stats: Stats; favs: Map<ID, ID[]>; book: PriceBook }): Recipe {
    const { ingredients, inspection, added, removed, contains } = read(row);
    const labelsChecked = row.labels_checked_on ? { on: row.labels_checked_on, by: row.labels_checked_by } : null;
    const cooked = ctx.stats.get(row.id);
    const total = row.prep_minutes === null && row.cook_minutes === null ? null : (row.prep_minutes ?? 0) + (row.cook_minutes ?? 0);
    return {
      id: row.id,
      title: row.title,
      description: row.description,
      servings: row.servings,
      prepMinutes: row.prep_minutes,
      cookMinutes: row.cook_minutes,
      totalMinutes: total,
      tags: strings(row.tags),
      rating: row.rating,
      favourite: row.favourite === 1,
      favouriteOf: ctx.favs.get(row.id) ?? [],
      timesCooked: cooked?.times ?? 0,
      lastCooked: cooked?.last ?? null,
      contains,
      checked: inspection.checked,
      checkLabel: inspection.processed,
      cost: ctx.book.recipeCost(ingredients, row.servings, row.estimated_cost),
      ingredientCount: ingredients.length,
      allergyInfo: allergyInfoOf({ checked: inspection.checked ? 'recipe' : 'no-ingredients', verified: !!labelsChecked }),
      labelsChecked,
      ingredients,
      steps: strings(row.steps),
      sourceUrl: row.source_url,
      estimatedCost: row.estimated_cost,
      detected: inspection.detected,
      containsAdded: added,
      containsRemoved: removed,
      containsAuto: added.length === 0 && removed.length === 0,
      starterKey: row.starter_key,
      createdBy: row.created_by,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  const all = (): Recipe[] => {
    const ctx = { stats: new Map((q.cooked.all({ today: state.today() }) as { recipe_id: string; times: number; last: string }[]).map((r) => [r.recipe_id, { times: r.times, last: r.last }])) as Stats, favs: prefs.favouritesByRecipe(), book: prices.book() };
    return (q.all.all() as RecipeRow[]).map((r) => build(r, ctx));
  };
  const get = (id: ID): Recipe | null => {
    const row = q.get.get(id) as RecipeRow | undefined;
    if (!row) return null;
    return build(row, {
      stats: stats(q.cookedOne.all({ id, today: state.today() }) as { recipe_id: string; date: string }[]),
      favs: prefs.favouritesByRecipe(),
      book: prices.book(),
    });
  };
  const need = (id: ID): Recipe => {
    const r = get(id);
    if (!r) throw notFound('No such recipe');
    return r;
  };

  function insert(input: z.infer<typeof createSchema>, createdBy: ID | null, starterKey: string | null = null): ID {
    const now = nowIso();
    const id = newId();
    const ingredients = (input.ingredients ?? []).map(tidyIngredient);
    const fixes = corrections(input, inspectRecipe(input.title, ingredients).detected, { added: [], removed: [] });
    q.insert.run({
      id,
      title: input.title,
      description: input.description ?? '',
      servings: input.servings ?? 4,
      prep_minutes: input.prepMinutes ?? null,
      cook_minutes: input.cookMinutes ?? null,
      ingredients: JSON.stringify(ingredients),
      steps: JSON.stringify((input.steps ?? []).filter(Boolean)),
      tags: JSON.stringify(tidyTags(input.tags ?? [])),
      source_url: tidyUrl(input.sourceUrl ?? ''),
      rating: input.rating ?? null,
      favourite: input.favourite ? 1 : 0,
      estimated_cost: input.estimatedCost ?? null,
      contains_added: JSON.stringify(fixes.added),
      contains_removed: JSON.stringify(fixes.removed),
      starter_key: starterKey,
      created_by: createdBy,
      created_at: now,
      updated_at: now,
    });
    return id;
  }

  const store: RecipeStore = {
    all,
    get,
    exists: (id) => q.exists.get(id) !== undefined,
    summary: toSummary,
    logCooked: (id, date) => void q.logCooked.run(id, date),
  };

  /* ───────── Routes ───────── */

  app.get('/api/meals/recipes', async (req): Promise<RecipeSummary[]> => {
    const query = req.query as { q?: string; tag?: string; favourite?: string };
    // Each ingredient of each recipe is matched against it, so only as much as a name could be.
    const text = (query.q ?? '').trim().slice(0, 100);
    const tag = (query.tag ?? '').trim().toLowerCase();
    return all()
      .filter((r) => !tag || r.tags.includes(tag))
      .filter((r) => query.favourite !== '1' || r.favourite || r.favouriteOf.length > 0)
      .filter((r) => !text || containsPhrase(r.title, text) || r.title.toLowerCase().includes(text.toLowerCase()) || r.ingredients.some((ing) => containsPhrase(ing.name, text)) || r.tags.includes(text.toLowerCase()))
      .map((r) => (isDisplay(req) ? displayRecipe(toSummary(r)) : toSummary(r)));
  });

  app.post('/api/meals/recipes', { config: { adult: true } }, async (req): Promise<Recipe> => {
    const body = parse(createSchema, req.body);
    const id = insert(body, req.auth!.memberId);
    mealsActivity(app, req, { action: 'created', recordType: 'recipe', recordId: id, summary: `added the recipe “${body.title}”`, url: `/meals/recipes/${id}` });
    app.bus.publish('meals');
    return need(id);
  });

  /** The editor's preview. It reads exactly what a save reads (title, names, notes) and applies the same corrections. */
  app.post('/api/meals/recipes/flags', async (req): Promise<RecipeFlags> => {
    const body = parse(
      z.object({
        title: z.string().max(200).optional(),
        ingredients: z.array(z.union([z.string().max(300), z.object({ name: z.string().max(300), note: z.string().max(300).optional() })])).max(120),
        containsAdded: flagList.optional(),
        containsRemoved: flagList.optional(),
      }),
      req.body,
    );
    const ingredients = body.ingredients.map((i) => (typeof i === 'string' ? { name: i.trim() } : { name: i.name.trim(), note: (i.note ?? '').trim() })).filter((i) => i.name);
    const inspection = inspectRecipe((body.title ?? '').trim(), ingredients);
    const fixes = corrections(body, inspection.detected, { added: [], removed: [] });
    return { contains: withCorrections(inspection.detected, fixes.added, fixes.removed), detected: inspection.detected, checked: inspection.checked, checkLabel: inspection.processed };
  });

  app.post('/api/meals/recipes/parse-ingredients', async (req): Promise<RecipeIngredient[]> => {
    const body = parse(z.object({ lines: z.array(z.string().max(300)).max(120) }), req.body);
    return body.lines
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const p = parseIngredientLine(line);
        return { ...p, section: guessSection(p.name) };
      });
  });

  app.post('/api/meals/recipes/import', { config: { adult: true } }, async (req): Promise<RecipeImportResult> => {
    const body = parse(z.object({ url: z.string().trim().min(4, 'paste the address of the recipe page').max(1000) }), req.body);
    // The one outside service here: say how it went on the admin's Integrations page (the site's name only, never the address).
    const site = (() => {
      try {
        return new URL(/^https?:\/\//i.test(body.url) ? body.url : `https://${body.url}`).hostname;
      } catch {
        return null;
      }
    })();
    try {
      const result = await importRecipe(body.url, state.fetchPage ?? fetchPublicPage);
      app.services.health?.report('recipe-import', { label: 'Recipe import', status: 'ok', ok: true, message: 'Read a recipe page', verified: false, detail: { site } });
      return result;
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode;
      // A page that is not a recipe is the person's link, not a fault; a page that could not be reached is worth a warning.
      app.services.health?.report('recipe-import', {
        label: 'Recipe import',
        status: 'warning',
        ok: false,
        message: status && status < 500 ? 'The last recipe page could not be read' : 'The last recipe page could not be reached',
        verified: false,
        detail: { site },
      });
      throw err;
    }
  });

  app.get('/api/meals/recipes/:id', async (req): Promise<Recipe> => {
    const recipe = need((req.params as { id: string }).id);
    return isDisplay(req) ? displayRecipe(recipe) : recipe;
  });

  app.patch('/api/meals/recipes/:id', { config: { adult: true } }, async (req): Promise<Recipe> => {
    const { id } = req.params as { id: string };
    const row = q.get.get(id) as RecipeRow | undefined;
    if (!row) throw notFound('No such recipe');
    const body = parse(patchSchema, req.body);
    const title = body.title ?? row.title;
    const ingredients = body.ingredients ? body.ingredients.map(tidyIngredient) : ingredientsOf(row.ingredients);
    const fixes = corrections(body, inspectRecipe(title, ingredients).detected, { added: flagsOf(row.contains_added), removed: flagsOf(row.contains_removed) });
    const nextIngredients = body.ingredients ? JSON.stringify(ingredients) : row.ingredients;
    // A label check is for the recipe as it was: new ingredients (or a new name or allergen correction) need checking again.
    const recheck =
      title !== row.title || nextIngredients !== row.ingredients || JSON.stringify(fixes.added) !== row.contains_added || JSON.stringify(fixes.removed) !== row.contains_removed;
    if (recheck && row.labels_checked_on) q.labels.run(null, null, id);
    q.update.run({
      id,
      title,
      description: body.description ?? row.description,
      servings: body.servings ?? row.servings,
      prep_minutes: body.prepMinutes === undefined ? row.prep_minutes : body.prepMinutes,
      cook_minutes: body.cookMinutes === undefined ? row.cook_minutes : body.cookMinutes,
      ingredients: nextIngredients,
      steps: body.steps ? JSON.stringify(body.steps.filter(Boolean)) : row.steps,
      tags: body.tags ? JSON.stringify(tidyTags(body.tags)) : row.tags,
      source_url: body.sourceUrl === undefined ? row.source_url : tidyUrl(body.sourceUrl),
      rating: body.rating === undefined ? row.rating : body.rating,
      favourite: body.favourite === undefined ? row.favourite : body.favourite ? 1 : 0,
      estimated_cost: body.estimatedCost === undefined ? row.estimated_cost : body.estimatedCost,
      contains_added: JSON.stringify(fixes.added),
      contains_removed: JSON.stringify(fixes.removed),
      updated_at: nowIso(),
    });
    mealsActivity(app, req, {
      action: 'updated',
      recordType: 'recipe',
      recordId: id,
      summary: recheck && row.labels_checked_on ? `changed the recipe “${title}” (its labels need checking again)` : `changed the recipe “${title}”`,
      url: `/meals/recipes/${id}`,
    });
    app.bus.publish('meals');
    return need(id);
  });

  /** An adult checked the packet labels for this recipe (or takes that back). Never makes a known allergen go away. */
  app.post('/api/meals/recipes/:id/labels-checked', { config: { adult: true } }, async (req): Promise<Recipe> => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ checked: z.boolean() }), req.body);
    const recipe = need(id);
    q.labels.run(body.checked ? state.today() : null, body.checked ? req.auth!.memberId : null, id);
    mealsActivity(app, req, {
      action: 'updated',
      recordType: 'recipe',
      recordId: id,
      summary: body.checked ? `checked the ingredient labels for “${recipe.title}”` : `marked the labels for “${recipe.title}” as not checked`,
      url: `/meals/recipes/${id}`,
    });
    app.bus.publish('meals');
    return need(id);
  });

  app.delete('/api/meals/recipes/:id', { config: { adult: true } }, async (req): Promise<{ ok: true; removedMeals: number }> => {
    const { id } = req.params as { id: string };
    const row = q.get.get(id) as RecipeRow | undefined;
    if (!row) throw notFound('No such recipe');
    const today = state.today();
    // Everything needed to put it back: the recipe, its meals from today on, the cooking log and whose favourite it was.
    const snapshot = {
      recipe: row,
      meals: q.planned.all({ id, today }) as object[],
      cookLog: q.cookLog.all(id) as { recipe_id: string; date: string }[],
      favouriteOf: prefs.favouritesByRecipe().get(id) ?? [],
      // Days gone by and ideas waiting stay where they are; they only lose the link, which putting it back restores.
      past: q.past.all({ id, today }) as { id: string; title: string; recipe: number | null; leftover: number | null }[],
      requests: (q.requestsFor.all(id) as { id: string }[]).map((r) => r.id),
    };
    const removedMeals = db.transaction(() => {
      const n = q.unplan.run({ id, today }).changes;
      q.remove.run(id);
      return n;
    })();
    reads.delete(id);
    prefs.dropRecipe(id);
    // Its photos and files wait in Recently deleted with it (they go when it is removed for good).
    if (!mealsTrashPut(app, req, { recordType: 'meals.recipe', recordId: id, title: row.title, snapshot })) app.services.attachments?.removeFor('meals.recipe', id);
    mealsActivity(app, req, {
      action: 'deleted',
      recordType: 'recipe',
      recordId: id,
      summary: removedMeals ? `deleted the recipe “${row.title}” (and ${removedMeals === 1 ? 'its planned meal' : `its ${removedMeals} planned meals`})` : `deleted the recipe “${row.title}”`,
      url: null,
    });
    app.bus.publish('meals');
    return { ok: true, removedMeals };
  });

  /** The caller's own favourite (children included). The family favourite is the recipe's `favourite` field. */
  app.post('/api/meals/recipes/:id/favourite', async (req): Promise<Recipe> => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ favourite: z.boolean() }), req.body);
    if (!req.auth?.memberId) throw forbidden();
    need(id);
    prefs.setFavourite(req.auth.memberId, id, body.favourite);
    app.bus.publish('meals');
    return need(id);
  });

  app.post('/api/meals/recipes/:id/cooked', async (req): Promise<Recipe> => {
    const { id } = req.params as { id: string };
    const body = parse(z.object({ date: z.string().optional() }), req.body ?? {});
    need(id);
    const today = state.today();
    const date = body.date ?? today;
    if (!isRealDay(date) || date > today) throw badRequest('Pick today or a day in the past');
    store.logCooked(id, date);
    app.bus.publish('meals');
    return need(id);
  });

  /* ───────── Starter set ───────── */

  const starterTotal = (s: StarterDef) => s.prepMinutes + s.cookMinutes;

  app.get('/api/meals/starter-recipes', async (): Promise<StarterRecipe[]> => {
    const added = new Set((q.starterKeys.all() as { starter_key: string }[]).map((r) => r.starter_key));
    return STARTER_RECIPES.map((s) => ({ key: s.key, title: s.title, description: s.description, tags: s.tags, totalMinutes: starterTotal(s), servings: s.servings, added: added.has(s.key) }));
  });

  app.post('/api/meals/starter-recipes/add', { config: { adult: true } }, async (req): Promise<Recipe[]> => {
    const body = parse(z.object({ keys: z.array(z.string().max(40)).max(50).optional() }), req.body ?? {});
    const unknown = body.keys?.find((k) => !STARTER_RECIPES.some((s) => s.key === k));
    if (unknown) throw badRequest(`There is no starter recipe called "${unknown}"`);
    const added = new Set((q.starterKeys.all() as { starter_key: string }[]).map((r) => r.starter_key));
    const wanted = STARTER_RECIPES.filter((s) => (!body.keys || body.keys.includes(s.key)) && !added.has(s.key));
    const ids = db.transaction(() => wanted.map((s) => insert({ ...s }, req.auth!.memberId, s.key)))();
    if (ids.length) app.bus.publish('meals');
    return ids.map(need);
  });

  return store;
}
