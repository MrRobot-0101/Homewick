import type { FastifyInstance } from 'fastify';
import type { HomewickModule } from '../../core/types.js';
import { guardRecordsExist } from '../attachments/guard.js';
import type { AgendaItem, CostItem, IsoDate, RenewalKind } from '@homewick/shared';
import { energyCost, renewalCost, renewalsHooks, SUBJECT_BY_KIND, type RenewalCost } from './costs.js';
import { hasGas, registerEnergy } from './energy.js';
import { createDailyJob, type DailyRunResult } from './jobs.js';
import { registerRenewals, renewalMigrations } from './renewals.js';
import { initState, stateMigrations } from './state.js';

const ICON_BY_KIND: Partial<Record<RenewalKind, string>> = {
  'car-insurance': '🚗',
  'home-insurance': '🏠',
  'breakdown-cover': '🛟',
  'pet-insurance': '🐾',
  'life-insurance': '🛡️',
  'travel-insurance': '✈️',
  energy: '⚡',
  broadband: '🌐',
  mobile: '📱',
  'tv-licence': '📺',
  mot: '🔧',
  'car-tax': '🚙',
  subscription: '🔁',
  'boiler-service': '🔥',
  passport: '🛂',
};
/** "Car insurance renews", "MOT is due", "Passport runs out". */
const DUE_WORDS: Partial<Record<RenewalKind, string>> = {
  mot: 'is due',
  'car-tax': 'is due',
  'boiler-service': 'is due',
  passport: 'runs out',
  'tv-licence': 'is due',
};
/** "Home insurance renews", but "Broadband contract ends" stays as it is (not "…ends renews"). */
export function dueTitle(title: string, words: string): string {
  return /\b(ends?|ending|ended|due|expires?|expiry|runs? out|renews?|renewal|deadline|finishes|closes)\s*[.!]?$/i.test(title.trim()) ? title.trim() : `${title.trim()} ${words}`;
}
const pounds = (n: number): string => `£${n.toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;

const dailyJobs = new WeakMap<FastifyInstance, () => Promise<DailyRunResult>>();

/** Run the daily reminder job now, if it is due (it checks the clock and its own "already ran today" note). */
export function runDailyReminders(app: FastifyInstance): Promise<DailyRunResult> {
  const job = dailyJobs.get(app);
  if (!job) throw new Error('renewals module is not registered on this app');
  return job();
}

/**
 * Renewals & bills: everything the household has to renew, re-quote or review
 * on a date — insurance, MOT, the energy deal, broadband — with a reminder at
 * the moment shopping around pays off, and a sanity check of the energy tariff
 * against published reference prices. Adults only. Topic: `renewals`.
 *
 * Homewick does not (and cannot) fetch personal quotes: it remembers, reminds,
 * advises and links to the places that can.
 */
const mod: HomewickModule = {
  name: 'renewals',
  migrations: [...renewalMigrations, ...stateMigrations],
  register(app) {
    // Files can only hang off a record that exists (and stay, unseen, while it is in Recently deleted).
    guardRecordsExist(app, 'renewals.', { 'renewals.renewal': 'renewals' });
    initState(app);
    const renewals = registerRenewals(app);
    const energy = registerEnergy(app);
    const job = createDailyJob(app, renewals, energy);
    dailyJobs.set(app, job);

    app.services.renewals = { upcoming: renewals.upcoming, followRenewal: renewals.followRenewal };

    // What the household pays for energy, for the vehicles (charging) and smart-home modules.
    app.services.energy = {
      electricityUnitRate: () => energy.tariff()?.electricityUnitRate ?? null,
      gasUnitRate: () => energy.tariff()?.gasUnitRate ?? null,
    };

    // Household registry: every active renewal with a price is a regular cost, and the energy
    // tariff's estimated yearly cost is a monthly estimate — unless the family has typed in what
    // they actually pay for energy as a renewal, which is the better figure.
    const hooks = renewalsHooks(app);
    hooks.allCosts = (): RenewalCost[] => {
      const today = renewals.today();
      const out: RenewalCost[] = [];
      let energyPriced = false;
      for (const r of renewals.list(false)) {
        const cost = renewalCost(r, today);
        if (!cost) continue;
        if (r.kind === 'energy') energyPriced = true;
        out.push(cost);
      }
      if (!energyPriced) {
        const tariff = energy.tariff();
        const comparison = energy.comparison();
        const estimate = tariff && comparison.available ? energyCost(comparison.currentAnnualCost, hasGas(tariff)) : null;
        if (estimate) out.push(estimate);
      }
      return out;
    };
    // Money counts a renewal once by itself (a regular payment linked to a renewal stands in for it
    // there, and Money then leaves that payment out of what it reports), so every cost is reported here.
    app.registry.costs('renewals', (): CostItem[] => hooks.allCosts().map((c) => c.item));

    // Household agenda: each renewal on its date, for the grown-ups (Today's "Coming up", the wall
    // display's adult view, Ember). No reminders from here — the daily job above sends this module's own.
    app.registry.agenda('renewals', (from: IsoDate, to: IsoDate): AgendaItem[] => {
      const adults = new Set(renewals.adultIds());
      return renewals
        .list(false)
        .filter((r) => r.renewalDate >= from && r.renewalDate <= to)
        .map((r) => ({
          id: `renewal-${r.id}`,
          module: 'renewals',
          date: r.renewalDate,
          endDate: null,
          time: null,
          title: dueTitle(r.title, DUE_WORDS[r.kind] ?? (r.repeatMonths === null ? 'is due' : 'renews')),
          detail:
            [r.provider || null, r.price !== null ? `${pounds(r.price)}${r.pricePeriod === 'month' ? ' a month' : r.repeatMonths !== null && r.repeatMonths <= 12 ? ' a year' : ''}` : null, r.autoRenews ? 'renews by itself' : null]
              .filter(Boolean)
              .join(' · ') || null,
          icon: ICON_BY_KIND[r.kind] ?? '🔁',
          url: `/renewals/${r.id}`,
          memberIds: r.memberIds.filter((id) => adults.has(id)),
          adultOnly: true,
          hiddenFrom: [],
          remindDaysBefore: [],
          notifyKind: 'renewal',
          // The same words as this renewal's cost item, so the household agenda shows the car insurance or
          // MOT that Vehicles also has on that day once (core keeps the area-specific copy).
          subject: SUBJECT_BY_KIND[r.kind] ?? null,
        }));
    });

    // Checked every quarter of an hour; acts once a day, from 09:00 household time.
    app.scheduler.every('renewals-daily', 15 * 60_000, job, { runAtStart: true });
  },
};

export default mod;
