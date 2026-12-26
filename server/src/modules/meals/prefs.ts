/**
 * Who eats what: each member's diets, allergies, dislikes and favourites, plus the family's meal
 * settings (which meals are planned, the weekly budget, the reminder times, the shopping day).
 *
 * Adults edit anyone's preferences. Children change their own dislikes and favourites, and from 12 their
 * own diet (a teenager going vegetarian); their allergies and notes are for an adult to change, so a child
 * cannot quietly clear an allergy. Wall displays never see any of it.
 */
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Allergen, Diet, ID, MealSettings, MemberFoodPrefs, RecipeCost } from '@homewick/shared';
import type { Migration } from '../../core/types.js';
import { forbidden, nowIso, parse } from '../../core/util.js';
import { ALLERGENS, DIETS, type Eater } from './flags.js';
import { SLOTS, type MealsState } from './state.js';

export const prefsMigrations: Migration[] = [
  {
    id: 'meals-002-prefs',
    sql: `
      CREATE TABLE meals_prefs (
        member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE,
        diets TEXT NOT NULL DEFAULT '[]',
        allergies TEXT NOT NULL DEFAULT '[]',
        other_allergies TEXT NOT NULL DEFAULT '[]',
        dislikes TEXT NOT NULL DEFAULT '[]',
        favourite_recipe_ids TEXT NOT NULL DEFAULT '[]',
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      );
    `,
  },
];

interface PrefsRow {
  member_id: string;
  diets: string;
  allergies: string;
  other_allergies: string;
  dislikes: string;
  favourite_recipe_ids: string;
  notes: string;
  updated_at: string;
}

export function strings(text: string): string[] {
  try {
    const parsed: unknown = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

const emptyPrefs = (memberId: ID): MemberFoodPrefs => ({ memberId, diets: [], allergies: [], otherAllergies: [], dislikes: [], favouriteRecipeIds: [], notes: '', updatedAt: null });

const toPrefs = (r: PrefsRow): MemberFoodPrefs => ({
  memberId: r.member_id,
  diets: strings(r.diets).filter((d): d is Diet => (DIETS as string[]).includes(d)),
  allergies: strings(r.allergies).filter((a): a is Allergen => (ALLERGENS as string[]).includes(a)),
  otherAllergies: strings(r.other_allergies),
  dislikes: strings(r.dislikes),
  favouriteRecipeIds: strings(r.favourite_recipe_ids),
  notes: r.notes,
  updatedAt: r.updated_at,
});

const wordList = z
  .array(z.string().trim().min(1).max(40))
  .max(40)
  .transform((list) => [...new Map(list.map((w) => [w.toLowerCase(), w])).values()]);

const prefsSchema = z.object({
  diets: z.array(z.enum(DIETS as [Diet, ...Diet[]])).max(DIETS.length).optional(),
  allergies: z.array(z.enum(ALLERGENS as [Allergen, ...Allergen[]])).max(ALLERGENS.length).optional(),
  otherAllergies: wordList.optional(),
  dislikes: wordList.optional(),
  favouriteRecipeIds: z.array(z.string().min(1).max(40)).max(500).optional(),
  notes: z.string().trim().max(1000).optional(),
});

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'expected a time like 16:00');
const settingsSchema = z.object({
  slots: z.array(z.enum(['breakfast', 'lunch', 'dinner'])).max(3).optional(),
  weeklyBudget: z.number().finite().min(0, 'cannot be negative').max(5000).nullable().optional(),
  defaultServings: z.number().int().min(1).max(30).nullable().optional(),
  defrostNudge: z.boolean().optional(),
  defrostTime: time.optional(),
  tonightReminder: z.boolean().optional(),
  tonightReminderTime: time.optional(),
  shoppingListId: z.string().min(1).max(40).nullable().optional(),
  /** 0 = Sunday … 6 = Saturday; null = no set day. */
  shoppingDay: z.number().int('expected a day of the week, 0 (Sunday) to 6 (Saturday)').min(0).max(6).nullable().optional(),
});

export interface PrefsStore {
  /** Preferences for every current member (empty ones for people who have not filled theirs in). */
  all(): MemberFoodPrefs[];
  /** The people eating, with their rules. Empty or missing ids = everyone. */
  eaters(ids?: ID[]): Eater[];
  /** recipe id → members who marked it a favourite. */
  favouritesByRecipe(): Map<ID, ID[]>;
  setFavourite(memberId: ID, recipeId: ID, on: boolean): void;
  /** Forget a recipe that has been deleted. */
  dropRecipe(recipeId: ID): void;
  /** Settings as this caller may see them (the budget is for adults). */
  settingsFor(req: FastifyRequest): MealSettings;
}

export const isAdult = (req: FastifyRequest): boolean => req.auth?.role === 'admin' || req.auth?.role === 'adult';

/** From this age a child chooses their own diet (vegetarian, vegan…). Allergies stay with the grown-ups. */
export const OWN_DIET_AGE = 12;

/** Whole years from a birthday to a day; null without a birthday. */
export function ageOn(birthday: string | null | undefined, today: string): number | null {
  if (!birthday || !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return null;
  let age = Number(today.slice(0, 4)) - Number(birthday.slice(0, 4));
  if (today.slice(5) < birthday.slice(5)) age -= 1;
  return age;
}
export const isDisplay = (req: FastifyRequest): boolean => req.auth?.role === 'display';

/*
 * A wall display is on show to visitors: whose favourite a recipe is, who asked for a meal, every
 * allergy or diet warning, every price or cost and every note (on a meal, a request or something in
 * the kitchen) stay off it.
 */
const NO_COST: RecipeCost = { total: null, perServing: null, source: 'none', rough: false, missing: [] };
export const displayRecipe = <T extends { favouriteOf: ID[]; cost: RecipeCost }>(r: T): T => ({
  ...r,
  favouriteOf: [],
  cost: NO_COST,
  ...('estimatedCost' in r ? { estimatedCost: null } : {}),
});
export const hideAsker = <T extends { memberId: ID | null; note: string }>(r: T): T => ({ ...r, memberId: null, note: '' });
export const quietStock = <T extends { notes: string }>(item: T): T => ({ ...item, notes: '' });
export const quietMeal = <T extends { note: string; warnings: unknown[]; recipe: { favouriteOf: ID[]; cost: RecipeCost } | null; cost: number | null; estimatedCost: number | null }>(m: T): T => ({
  ...m,
  note: '',
  warnings: [],
  cost: null,
  estimatedCost: null,
  recipe: m.recipe ? displayRecipe(m.recipe) : null,
});

export function registerPrefs(app: FastifyInstance, state: MealsState): PrefsStore {
  const db = app.db;
  const q = {
    all: db.prepare('SELECT * FROM meals_prefs'),
    get: db.prepare('SELECT * FROM meals_prefs WHERE member_id = ?'),
    upsert: db.prepare(
      `INSERT INTO meals_prefs (member_id, diets, allergies, other_allergies, dislikes, favourite_recipe_ids, notes, updated_at)
       VALUES (@member_id, @diets, @allergies, @other_allergies, @dislikes, @favourite_recipe_ids, @notes, @updated_at)
       ON CONFLICT(member_id) DO UPDATE SET diets = excluded.diets, allergies = excluded.allergies, other_allergies = excluded.other_allergies,
         dislikes = excluded.dislikes, favourite_recipe_ids = excluded.favourite_recipe_ids, notes = excluded.notes, updated_at = excluded.updated_at`,
    ),
  };

  const one = (memberId: ID): MemberFoodPrefs => {
    const row = q.get.get(memberId) as PrefsRow | undefined;
    return row ? toPrefs(row) : emptyPrefs(memberId);
  };
  const save = (p: MemberFoodPrefs): MemberFoodPrefs => {
    const updatedAt = nowIso();
    q.upsert.run({
      member_id: p.memberId,
      diets: JSON.stringify(p.diets),
      allergies: JSON.stringify(p.allergies),
      other_allergies: JSON.stringify(p.otherAllergies),
      dislikes: JSON.stringify(p.dislikes),
      favourite_recipe_ids: JSON.stringify(p.favouriteRecipeIds),
      notes: p.notes,
      updated_at: updatedAt,
    });
    return { ...p, updatedAt };
  };

  const all = (): MemberFoodPrefs[] => {
    const rows = new Map((q.all.all() as PrefsRow[]).map((r) => [r.member_id, toPrefs(r)]));
    return app.listMembers().map((m) => rows.get(m.id) ?? emptyPrefs(m.id));
  };

  const store: PrefsStore = {
    all,
    eaters(ids) {
      const prefs = new Map(all().map((p) => [p.memberId, p]));
      const members = app.listMembers();
      const chosen = ids && ids.length ? members.filter((m) => ids.includes(m.id)) : members;
      return chosen.map((m) => ({ id: m.id, name: m.name, prefs: prefs.get(m.id) ?? emptyPrefs(m.id) }));
    },
    favouritesByRecipe() {
      const out = new Map<ID, ID[]>();
      for (const p of all()) for (const id of p.favouriteRecipeIds) out.set(id, [...(out.get(id) ?? []), p.memberId]);
      return out;
    },
    setFavourite(memberId, recipeId, on) {
      const p = one(memberId);
      const rest = p.favouriteRecipeIds.filter((id) => id !== recipeId);
      save({ ...p, favouriteRecipeIds: on ? [...rest, recipeId] : rest });
    },
    dropRecipe(recipeId) {
      for (const p of all()) if (p.favouriteRecipeIds.includes(recipeId)) save({ ...p, favouriteRecipeIds: p.favouriteRecipeIds.filter((id) => id !== recipeId) });
    },
    settingsFor(req) {
      const s = state.settings();
      return isAdult(req) ? s : { ...s, weeklyBudget: null };
    },
  };

  app.get('/api/meals/preferences', async (req): Promise<MemberFoodPrefs[]> => {
    // A wall display is on show to visitors: health details stay off it.
    if (isDisplay(req)) return [];
    return all();
  });

  app.put('/api/meals/preferences/:memberId', async (req): Promise<MemberFoodPrefs> => {
    const { memberId } = req.params as { memberId: string };
    const member = app.getMember(memberId);
    if (!isAdult(req) && req.auth?.memberId !== member.id) throw forbidden('You can change your own food preferences; ask a grown-up to change someone else’s');
    const body = parse(prefsSchema, req.body);
    const before = one(member.id);
    if (!isAdult(req)) {
      // The same things, however often or in whatever order they are said.
      const same = (a: string[], b: string[]) => {
        const [sent, stored] = [a, b].map((list) => new Set(list.map((x) => x.toLowerCase())));
        return sent.size === stored.size && [...sent].every((x) => stored.has(x));
      };
      const ownDiet = (ageOn(member.birthday, state.today()) ?? 0) >= OWN_DIET_AGE;
      const health =
        (!ownDiet && body.diets && !same(body.diets, before.diets)) ||
        (body.allergies && !same(body.allergies, before.allergies)) ||
        (body.otherAllergies && !same(body.otherAllergies, before.otherAllergies)) ||
        (body.notes !== undefined && body.notes !== before.notes);
      if (health) throw forbidden(ownDiet ? 'Allergies and notes are changed by a grown-up — ask one of them. You can change your diet, dislikes and favourites.' : 'Allergies, diets and notes are changed by a grown-up — ask one of them. You can change your dislikes and favourites.');
    }
    const saved = save({
      ...before,
      diets: body.diets ? DIETS.filter((d) => body.diets!.includes(d)) : before.diets,
      allergies: body.allergies ? ALLERGENS.filter((a) => body.allergies!.includes(a)) : before.allergies,
      otherAllergies: body.otherAllergies ?? before.otherAllergies,
      dislikes: body.dislikes ?? before.dislikes,
      favouriteRecipeIds: body.favouriteRecipeIds ? [...new Set(body.favouriteRecipeIds)] : before.favouriteRecipeIds,
      notes: body.notes ?? before.notes,
    });
    app.bus.publish('meals');
    return saved;
  });

  app.get('/api/meals/settings', async (req): Promise<MealSettings> => store.settingsFor(req));

  app.put('/api/meals/settings', { config: { adult: true } }, async (req): Promise<MealSettings> => {
    const body = parse(settingsSchema, req.body);
    const before = state.settings();
    const next: MealSettings = { ...before };
    if (body.slots) next.slots = SLOTS.filter((s) => s === 'dinner' || body.slots!.includes(s));
    if (body.weeklyBudget !== undefined) next.weeklyBudget = body.weeklyBudget === null || body.weeklyBudget === 0 ? null : Math.round(body.weeklyBudget * 100) / 100;
    if (body.defaultServings !== undefined) next.defaultServings = body.defaultServings;
    if (body.defrostNudge !== undefined) next.defrostNudge = body.defrostNudge;
    if (body.defrostTime) next.defrostTime = body.defrostTime;
    if (body.tonightReminder !== undefined) next.tonightReminder = body.tonightReminder;
    if (body.tonightReminderTime) next.tonightReminderTime = body.tonightReminderTime;
    if (body.shoppingListId !== undefined) next.shoppingListId = body.shoppingListId;
    if (body.shoppingDay !== undefined) next.shoppingDay = body.shoppingDay;
    state.saveSettings(next);
    app.bus.publish('meals');
    return next;
  });

  return store;
}
