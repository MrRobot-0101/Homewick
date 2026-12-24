/**
 * "What's for tea?" — GET /api/meals/today for the Today card and wall display — and the two
 * time-of-day nudges the agenda cannot do: take tonight's food out of the freezer (morning), and
 * tell the cook what tonight is (afternoon). Date-based expiry reminders are the agenda's job.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, InventoryItem, MealsToday, PlannedMeal } from '@homewick/shared';
import { handleSubject } from '../../core/notification-subjects.js';
import { addDays, localTime, zonedToUtc } from '../../core/util.js';
import type { InventoryStore } from './inventory.js';
import type { PlanStore } from './plan.js';
import { isDisplay, quietMeal, quietStock } from './prefs.js';
import type { RecipeStore } from './recipes.js';
import type { MealsState } from './state.js';
import { containsPhrase, matchKey } from './units.js';
import { entitled } from '../../core/licensing/index.js';

export interface NudgeResult {
  defrost: boolean;
  tonight: boolean;
}

/** "HH:mm" plus some hours, capped at the end of the day. */
const later = (time: string, hours: number): string => {
  const h = Math.min(23, Number(time.slice(0, 2)) + hours);
  return h === 23 ? '23:59' : `${String(h).padStart(2, '0')}${time.slice(2)}`;
};

function list(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

export function registerToday(app: FastifyInstance, state: MealsState, deps: { recipes: RecipeStore; plan: PlanStore; inventory: InventoryStore }): () => Promise<NudgeResult> {
  const { recipes, plan, inventory } = deps;

  /** Freezer items tonight's meal needs: an ingredient of the recipe, or named in a free-text meal ("Leftover chilli"). */
  function toDefrost(meal: PlannedMeal | null, stock: InventoryItem[]): InventoryItem[] {
    if (!meal) return [];
    const freezer = stock.filter((i) => i.place === 'freezer');
    if (!freezer.length) return [];
    const recipe = meal.recipeId ? recipes.get(meal.recipeId) : null;
    const needed = new Set((recipe?.ingredients ?? []).filter((i) => !i.optional).map((i) => matchKey(i.name)));
    const seen = new Set<string>();
    return freezer.filter((item) => {
      const key = matchKey(item.name);
      if (seen.has(key)) return false;
      const wanted = needed.has(key) || containsPhrase(meal.title, key);
      if (wanted) seen.add(key);
      return wanted;
    });
  }

  function today(): MealsToday {
    const date = state.today();
    const meals = plan.range(date, addDays(date, 1));
    const todays = meals.filter((m) => m.date === date);
    const tonight = todays.find((m) => m.slot === 'dinner') ?? null;
    const stock = inventory.all();
    const cook = tonight?.cookId ? app.listMembers().find((m) => m.id === tonight.cookId) : undefined;
    return {
      date,
      meals: todays,
      tonight,
      cook: cook ? { id: cook.id, name: cook.name } : null,
      defrost: toDefrost(tonight, stock).map((i) => ({ itemId: i.id, name: i.name, spot: i.spot })),
      expiringSoon: stock.filter((i) => i.dateKind === 'use-by' && i.daysLeft !== null && i.daysLeft >= 0 && i.daysLeft <= 3),
      tomorrow: meals.find((m) => m.date !== date && m.slot === 'dinner') ?? null,
      openRequests: plan.openRequests().length,
    };
  }

  app.get('/api/meals/today', async (req): Promise<MealsToday> => {
    const t = today();
    if (!isDisplay(req)) return t;
    const quiet = (m: PlannedMeal | null) => (m ? quietMeal(m) : null);
    return { ...t, meals: t.meals.map(quietMeal), expiringSoon: t.expiringSoon.map(quietStock), tonight: quiet(t.tonight), tomorrow: quiet(t.tomorrow) };
  });

  /**
   * "Take the chicken and peas out of the freezer" is about that day's list. It is waiting while anything tonight's meal
   * needs is still in the freezer; moving, using up or deleting the things (or changing tonight's meal) empties the list.
   * There is no button: it can name several things and "out of the freezer" means a different place for each.
   */
  handleSubject(app, 'defrost', {
    topics: ['meals'],
    state(about, _memberId, cache) {
      const day = state.today();
      if (about.id < day) return { open: false, how: 'expired' };
      // Not today (a clock change, a mistake): say nothing rather than guess.
      if (about.id > day) return { open: true };
      const t = (cache.get('meals-today') as MealsToday | undefined) ?? today();
      cache.set('meals-today', t);
      return t.defrost.length ? { open: true } : { open: false, how: 'gone' };
    },
  });

  /** Send whichever nudges are due right now. Safe to call as often as you like: each goes once a day. */
  return async function runNudges(): Promise<NudgeResult> {
    const result: NudgeResult = { defrost: false, tonight: false };
    const notify = app.services.notify;
    if (!notify) return result;
    const settings = state.settings();
    const now = localTime(state.timezone(), state.now());
    const t = today();
    if (!t.tonight) return result;
    const members = app.listMembers();
    const adults: ID[] = members.filter((m) => m.role === 'admin' || m.role === 'adult').map((m) => m.id);
    // A child who is cooking gets the nudge, and so do the grown-ups: raw meat out of the freezer is an adult's call.
    const cookIsChild = !!t.cook && members.find((m) => m.id === t.cook!.id)?.role === 'child';
    const defrostTo = t.cook ? (cookIsChild ? [...new Set([t.cook.id, ...adults])] : [t.cook.id]) : adults;

    if (entitled(app, 'meals.useItUp') && settings.defrostNudge && now >= settings.defrostTime && now < later(settings.defrostTime, 5) && t.defrost.length && state.get<string>('nudge:defrost') !== t.date) {
      const names = t.defrost.map((d) => d.name.toLowerCase());
      await notify.send({
        kind: 'meal',
        title: `Take the ${list(names)} out of the freezer`,
        body: `Tonight is ${t.tonight.title}.`,
        url: '/meals/inventory',
        memberIds: defrostTo,
        dedupeKey: `meals:defrost:${t.date}`,
        about: { type: 'defrost', id: t.date },
        // Out of date at the end of that day, whether or not anything was done.
        expiresAt: zonedToUtc(state.timezone(), addDays(t.date, 1), '00:00').toISOString(),
      });
      state.set('nudge:defrost', t.date);
      result.defrost = true;
    }

    if (settings.tonightReminder && t.cook && now >= settings.tonightReminderTime && now < later(settings.tonightReminderTime, 4) && state.get<string>('nudge:tonight') !== t.date) {
      const minutes = t.tonight.recipe?.totalMinutes;
      await notify.send({
        kind: 'meal',
        title: `Tonight is ${t.tonight.title}`,
        body: [`You're cooking for ${t.tonight.servings}.`, minutes ? `It takes about ${minutes} minutes.` : '', t.tonight.note].filter(Boolean).join(' '),
        url: t.tonight.recipeId ? `/meals/recipes/${t.tonight.recipeId}` : '/meals',
        memberIds: [t.cook.id],
        dedupeKey: `meals:tonight:${t.date}`,
      });
      state.set('nudge:tonight', t.date);
      result.tonight = true;
    }
    return result;
  };
}
