import type { HomewickModule } from '../../core/types.js';
import { guardRecordsExist } from '../attachments/guard.js';
import { registerBudget } from './budget.js';
import { createEngine } from './engine.js';
import { registerGoals } from './goals.js';
import { registerPayments } from './payments.js';
import { registerProviders } from './providers.js';
import { registerSharing } from './sharing.js';
import { initMoneyState, moneyMigrations, removeMember } from './store.js';
import { registerViews } from './views.js';

/**
 * Household finances ("Money"): the joint monthly budget, regular payments, what is about to leave
 * the account, subscriptions, contracts and price rises, shared expenses, savings goals, monthly
 * running costs and a twelve-month forecast. Adults only throughout. Topic: `money`.
 *
 * Costs come from three places: the family's own regular payments (kept here), the renewals
 * module, and whatever the other modules report into the household registry. Homewick never
 * connects to a bank — every figure is typed in or estimated, and estimates are marked.
 *
 *   maths.ts      pence, frequencies, schedules, splits, debt simplification, goal progress (pure)
 *   store.ts      migrations, row shapes, the injectable clock
 *   engine.ts     every cost as one list ("commitments"), price changes applied on their day
 *   budget.ts     categories, income, the spending log, the monthly budget and its saved months
 *   payments.ts   regular payments, commitment prefs, price changes
 *   sharing.ts    shared expenses and who owes what
 *   goals.ts      savings goals
 *   views.ts      upcoming, subscriptions, contracts, running costs, forecast, summary + alerts
 *   providers.ts  what Money reports to the household registry (costs and agenda)
 */
const mod: HomewickModule = {
  name: 'money',
  migrations: moneyMigrations,
  register(app) {
    const state = initMoneyState(app);
    const engine = createEngine(state);
    const budget = registerBudget(engine);
    registerPayments(engine);
    const sharing = registerSharing(engine);
    // Files hang only off payments and shared expenses that exist; a private expense's receipt is only for the people in it.
    guardRecordsExist(
      app,
      'money.',
      { 'money.payment': 'money_payments', 'money.expense': 'money_expenses' },
      (ownerType, ownerId, viewer) => ownerType !== 'money.expense' || sharing.seesExpense(ownerId, viewer.memberId),
      (ownerType, ownerId) => (ownerType === 'money.expense' ? sharing.privateTo(ownerId) : null),
    );
    const goals = registerGoals(engine);
    registerViews(engine, budget, goals);
    registerProviders(engine, goals);
    // Who the family pays, by name only, for other areas' lists (moving house: who to tell about the new address).
    app.services.money = {
      payees() {
        const today = engine.today();
        return engine
          .own()
          .filter((c) => c.kind === 'payment' && !c.privateTo && !(c.endsOn && c.endsOn < today))
          .map((c) => ({ id: c.sourceId ?? c.ref, name: c.label, kind: c.paymentKind ?? 'other', url: c.url }));
      },
    };

    // Someone left the household. Money's history stays as it was — what was spent, saved and shared
    // still adds up, and a balance against their name stays until it is settled — but nothing current
    // points at them any more: their income becomes the household's, and they are taken off the
    // people a payment or cost is for. Nothing in Money is private to one person, so nothing becomes
    // visible to anyone else by this.
    app.addHook('onReady', async () => {
      app.services.members?.onRemoved((memberId) => {
        removeMember(state.db, memberId);
        engine.changed();
      });
    });

    // A few times a day: apply price changes whose day has come and keep this month's budget saved
    // (that is what lets an earlier month be looked back at, even if nobody opened Money that day).
    app.scheduler.every(
      'money-daily',
      3 * 60 * 60_000,
      () => {
        if (!app.moduleEnabled('money')) return;
        engine.settle();
        budget.saveSnapshot();
      },
      { runAtStart: true },
    );
  },
};

export default mod;
