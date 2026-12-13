import type { FastifyInstance } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { guardRecordsExist } from '../attachments/guard.js';
import { inventoryMigrations, registerInventory } from './inventory.js';
import { registerToday, type NudgeResult } from './jobs.js';
import { planMigrations, registerPlan } from './plan.js';
import { registerPlanner } from './planner.js';
import { registerMealsPlatform } from './platform.js';
import { prefsMigrations, registerPrefs } from './prefs.js';
import { priceMigrations, registerPrices } from './prices.js';
import { recipeMigrations, registerRecipes } from './recipes.js';
import { registerShopping } from './shopping.js';
import { initState, stateMigrations } from './state.js';
import { entitled } from '../../core/licensing/index.js';

const nudges = new WeakMap<FastifyInstance, () => Promise<NudgeResult>>();

/** Send any meal nudges that are due now (the defrost reminder, "tonight is…"). Each goes at most once a day. */
export function runMealNudges(app: FastifyInstance): Promise<NudgeResult> {
  const run = nudges.get(app);
  if (!run) throw new Error('meals module is not registered on this app');
  return run();
}

/**
 * Meals & food: the weekly meal plan, the family recipe library, who eats what (diets,
 * allergies, favourites), the freezer / fridge / cupboard inventory with use-by dates, a
 * shopping list worked out from the plan, rough costs against a weekly budget, and a
 * built-in "Plan my week". Topic: `meals`.
 *
 * Homewick never orders food and never sends anything about the family's eating anywhere:
 * the only outbound request is fetching a recipe page the person pasted the address of.
 */
const mod: HomewickModule = {
  name: 'meals',
  migrations: [...stateMigrations, ...prefsMigrations, ...recipeMigrations, ...planMigrations, ...inventoryMigrations, ...priceMigrations],
  register(app) {
    // Files can only hang off a record that exists (and stay, unseen, while it is in Recently deleted).
    guardRecordsExist(app, 'meals.', { 'meals.recipe': 'meals_recipes' });
    const state = initState(app);
    const prices = registerPrices(app);
    const prefs = registerPrefs(app, state);
    const recipes = registerRecipes(app, state, prefs, prices);
    const plan = registerPlan(app, state, prefs, recipes);
    const inventory = registerInventory(app, state);
    const shopping = registerShopping(app, state, { recipes, plan, inventory, prices });
    // The week page shows the same weekly food figure the Money area counts.
    plan.setMoneyWeekly(() => {
      const item = shopping.costs()[0];
      return item ? { amount: item.amount, estimated: item.estimated } : null;
    });
    // Recently deleted (recipes, meals) and household search.
    registerMealsPlatform(app, state, prefs);
    registerPlanner(app, state, { prefs, recipes, plan, inventory });
    const run = registerToday(app, state, { recipes, plan, inventory });
    nudges.set(app, run);

    // Use-by and best-before dates: core sends the reminders.
    app.registry.agenda('meals', (from, to) => (entitled(app, 'meals.pantry') ? inventory.agenda(from, to) : []));
    // One weekly food figure: the family's budget, or an estimate from recent meal plans.
    app.registry.costs('meals', () => shopping.costs());

    // Time-of-day nudges (defrost in the morning, "tonight is…" in the afternoon).
    app.scheduler.every('meals-nudges', 5 * 60_000, run, { runAtStart: true });
  },
};

export default mod;
