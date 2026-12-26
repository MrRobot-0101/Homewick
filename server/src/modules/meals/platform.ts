/**
 * Meals and the household platform: the activity log, "Recently deleted" and household search.
 *
 * - Activity lines never carry prices, budgets or anyone's allergies or diets.
 * - A deleted recipe keeps its meals from today on, its cooking log and whose favourite it was; putting it
 *   back re-creates them with the same ids (a day that has since been given another meal keeps that one).
 * - Deleted meals (one, or a cleared stretch of days) go back only into days that are still free.
 * - A recipe's photos and files stay while it is in "Recently deleted" and go only when it is purged.
 *
 * Every call is made with `?.`, so the module works with or without the platform services.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, SearchHit, SessionRole, Visibility } from '@homewick/shared';
import { whoDid } from '../../core/platform/names.js';
import type { Actor } from '../../core/types.js';
import { addDays, forbidden, httpError } from '../../core/util.js';
import type { PrefsStore } from './prefs.js';
import type { MealsState } from './state.js';

const isGrownUp = (role: SessionRole) => role === 'admin' || role === 'adult';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "Mon 7 Dec" */
export function shortDay(date: string): string {
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  return `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

/** A line in the household activity log, after the person's name ("Kate added the recipe …"). A no-op without the platform. */
export function mealsActivity(
  app: FastifyInstance,
  actor: Actor,
  entry: { action: string; recordType: string; recordId: ID | null; summary: string; url?: string | null; changes?: { field: string; from: string | null; to: string | null }[] } & Visibility,
): void {
  try {
    app.services.activity?.record({ module: 'meals', actor, ...entry, summary: `${whoDid(app, actor)} ${entry.summary}` });
  } catch (err) {
    app.log.warn({ err }, 'meals: could not write to the activity log');
  }
}

/** Hand a deleted record to "Recently deleted". False when there is no such service (the caller then tidies files itself). */
export function mealsTrashPut(app: FastifyInstance, req: FastifyRequest, item: { recordType: string; recordId: ID; title: string; snapshot: unknown } & Visibility): boolean {
  const trash = app.services.trash;
  if (!trash) return false;
  try {
    trash.put({ ...item, actor: req });
    return true;
  } catch (err) {
    app.log.error({ err }, 'meals: could not keep a deleted record');
    return false;
  }
}

interface PlanRowLike {
  id: string;
  date: string;
  slot: string;
  recipe_id: string | null;
  leftover_of: string | null;
  title: string;
  eater_ids: string;
  cook_id: string | null;
  created_by: string | null;
  [column: string]: unknown;
}
export interface RecipeSnapshot {
  recipe: { id: string; title: string; created_by: string | null; labels_checked_by?: string | null; [column: string]: unknown };
  meals: PlanRowLike[];
  cookLog: { recipe_id: string; date: string }[];
  favouriteOf: ID[];
  /** Earlier planned days that were this recipe (or its leftovers), and ideas that asked for it. Absent in older items. */
  past?: { id: string; title: string; recipe: number | null; leftover: number | null }[];
  requests?: string[];
}
export interface MealsSnapshot {
  meals: PlanRowLike[];
}

const parseIds = (text: string): ID[] => {
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
};

/** Register the "Recently deleted" handlers and the search provider. Called from register(). */
export function registerMealsPlatform(app: FastifyInstance, state: MealsState, prefs: PrefsStore): void {
  const db = app.db;
  const columns = new Map<string, Set<string>>();
  const columnsOf = (table: string): Set<string> => {
    let set = columns.get(table);
    if (!set) {
      set = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name));
      columns.set(table, set);
    }
    return set;
  };
  const insert = (table: string, row: object): void => {
    const known = columnsOf(table);
    const cols = Object.keys(row).filter((c) => known.has(c));
    db.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})`).run(Object.fromEntries(cols.map((c) => [c, (row as Record<string, unknown>)[c]])));
  };
  const members = () => new Set(app.listMembers().map((m) => m.id));
  const recipeExists = (id: string | null) => !!id && db.prepare('SELECT 1 FROM meals_recipes WHERE id = ?').get(id) !== undefined;
  const slotTaken = (date: string, slot: string) => db.prepare('SELECT 1 FROM meals_plan WHERE date = ? AND slot = ?').get(date, slot) !== undefined;

  /** Put meals back into days that are still free. Someone who has left is not put back on a meal. */
  function putMealsBack(rows: PlanRowLike[], known: Set<ID>): number {
    let n = 0;
    for (const m of rows) {
      if (slotTaken(m.date, m.slot)) continue;
      const before = parseIds(m.eater_ids);
      const eaters = before.filter((id) => known.has(id));
      insert('meals_plan', {
        ...m,
        recipe_id: recipeExists(m.recipe_id) ? m.recipe_id : null,
        leftover_of: recipeExists(m.leftover_of) ? m.leftover_of : null,
        eater_ids: JSON.stringify(eaters),
        // Everyone it was for has gone: nobody, not "everyone".
        unassigned: before.length && !eaters.length ? 1 : (m.unassigned ?? 0),
        cook_id: m.cook_id && known.has(m.cook_id) ? m.cook_id : null,
        created_by: m.created_by && known.has(m.created_by) ? m.created_by : null,
      });
      n++;
    }
    return n;
  }

  const trash = app.services.trash;
  trash?.handler('meals.recipe', {
    module: 'meals',
    restore(snapshot, by) {
      const s = snapshot as RecipeSnapshot;
      if (!s?.recipe?.id) throw httpError(400, 'validation', 'That recipe cannot be put back');
      if (!isGrownUp(by.role)) throw forbidden('Ask a grown-up to put a recipe back');
      if (recipeExists(s.recipe.id)) throw httpError(409, 'conflict', 'That recipe is already back');
      const known = members();
      const today = state.today();
      db.transaction(() => {
        insert('meals_recipes', {
          ...s.recipe,
          created_by: s.recipe.created_by && known.has(s.recipe.created_by) ? s.recipe.created_by : null,
          labels_checked_by: s.recipe.labels_checked_by && known.has(s.recipe.labels_checked_by) ? s.recipe.labels_checked_by : null,
        });
        const log = db.prepare('INSERT OR IGNORE INTO meals_cook_log (recipe_id, date) VALUES (?, ?)');
        for (const c of s.cookLog ?? []) log.run(s.recipe.id, c.date);
        // Only meals still ahead go back; a day that has passed since stays as it was.
        putMealsBack((s.meals ?? []).filter((m) => m.date >= today), known);
        // Days gone by are still there: link them again, unless they have been changed since.
        const relink = db.prepare('UPDATE meals_plan SET recipe_id = ? WHERE id = ? AND recipe_id IS NULL AND title = ?');
        const leftovers = db.prepare('UPDATE meals_plan SET leftover_of = ? WHERE id = ? AND leftover_of IS NULL AND title = ?');
        for (const p of s.past ?? []) {
          if (p.recipe) relink.run(s.recipe.id, p.id, p.title);
          if (p.leftover) leftovers.run(s.recipe.id, p.id, p.title);
        }
        const asked = db.prepare('UPDATE meals_requests SET recipe_id = ? WHERE id = ? AND recipe_id IS NULL');
        for (const id of s.requests ?? []) asked.run(s.recipe.id, id);
      })();
      for (const memberId of s.favouriteOf ?? []) if (known.has(memberId)) prefs.setFavourite(memberId, s.recipe.id, true);
      app.bus.publish('meals');
    },
    purge(snapshot) {
      const s = snapshot as RecipeSnapshot;
      if (s?.recipe?.id) app.services.attachments?.removeFor('meals.recipe', s.recipe.id);
    },
  });

  trash?.handler('meals.plan', {
    module: 'meals',
    restore(snapshot, by) {
      const s = snapshot as MealsSnapshot;
      if (!Array.isArray(s?.meals) || !s.meals.length) throw httpError(400, 'validation', 'Those meals cannot be put back');
      if (!isGrownUp(by.role)) throw forbidden('Ask a grown-up to put meals back');
      const n = db.transaction(() => putMealsBack(s.meals, members()))();
      if (!n) throw httpError(409, 'conflict', s.meals.length === 1 ? 'That day already has a meal planned' : 'Those days already have meals planned');
      app.bus.publish('meals');
    },
  });

  /* ───────── Search: recipes and planned meals (titles only; never notes, prices or allergies) ───────── */

  app.services.search?.provider('meals', (text) => {
    const needle = text.trim().toLowerCase();
    if (needle.length < 2) return [];
    const hits: SearchHit[] = [];
    const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    for (const r of db.prepare(`SELECT id, title, tags FROM meals_recipes WHERE lower(title) LIKE ? ESCAPE '\\' OR lower(tags) LIKE ? ESCAPE '\\' ORDER BY title COLLATE NOCASE LIMIT 20`).all(like, like) as {
      id: string;
      title: string;
      tags: string;
    }[]) {
      hits.push({ module: 'meals', type: 'recipe', id: r.id, title: r.title, subtitle: parseIds(r.tags).slice(0, 3).join(', ') || 'Recipe', url: `/meals/recipes/${r.id}`, date: null });
    }
    const today = state.today();
    for (const m of db
      .prepare(`SELECT id, date, slot, title FROM meals_plan WHERE date >= ? AND date <= ? AND lower(title) LIKE ? ESCAPE '\\' ORDER BY date LIMIT 20`)
      .all(addDays(today, -28), addDays(today, 56), like) as { id: string; date: string; slot: string; title: string }[]) {
      hits.push({ module: 'meals', type: 'meal', id: m.id, title: m.title, subtitle: `${m.slot[0].toUpperCase()}${m.slot.slice(1)} · ${shortDay(m.date)}`, url: `/meals?week=${m.date}`, date: m.date });
    }
    return hits.slice(0, 30);
  });
}
