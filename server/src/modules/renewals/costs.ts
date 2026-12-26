/**
 * What renewals cost, for the household registry and the money module.
 *
 * `renewalCost` turns one renewal into a `CostItem` (pure). `renewalsHooks(app)` is the small seam
 * the money module uses: it reads every renewal cost with the renewal behind it, and hears when a
 * renewal is deleted, when its price is set here (renewed, or edited), and when anything changes.
 */
import type { FastifyInstance } from 'fastify';
import type { CostCategory, CostFrequency, CostItem, ID, IsoDate, RenewalKind, RenewalView } from '@homewick/shared';
import { rollForward } from './advice.js';

/** The id of the energy tariff's estimated cost among this module's cost items. */
export const ENERGY_COST_ID = 'energy-tariff';

export const CATEGORY_BY_KIND: Record<RenewalKind, CostCategory> = {
  'car-insurance': 'insurance',
  'home-insurance': 'insurance',
  'breakdown-cover': 'insurance',
  'pet-insurance': 'insurance',
  'life-insurance': 'insurance',
  'travel-insurance': 'insurance',
  energy: 'utilities',
  broadband: 'utilities',
  mobile: 'utilities',
  'tv-licence': 'utilities',
  mot: 'transport',
  'car-tax': 'transport',
  subscription: 'subscriptions',
  'boiler-service': 'housing',
  passport: 'other',
  other: 'other',
};

/**
 * The real-world bill a renewal is, in the words the household registry uses (`CostItem.subject`),
 * so that the same bill recorded in another area (car insurance in Vehicles, broadband in Our home)
 * can be recognised and counted once. Kinds that are not one particular bill have none.
 */
export const SUBJECT_BY_KIND: Partial<Record<RenewalKind, string>> = {
  'car-insurance': 'car-insurance',
  'home-insurance': 'home-insurance',
  'breakdown-cover': 'breakdown-cover',
  'pet-insurance': 'pet-insurance',
  'life-insurance': 'life-insurance',
  'travel-insurance': 'travel-insurance',
  energy: 'energy',
  broadband: 'broadband',
  mobile: 'mobile',
  'tv-licence': 'tv-licence',
  mot: 'mot',
  'car-tax': 'car-tax',
  'boiler-service': 'boiler-service',
};

const money = (n: number): number => Math.round(n * 100) / 100;

export interface RenewalCost {
  item: CostItem;
  /** The renewal behind it; null for the energy estimate. */
  renewal: RenewalView | null;
  /** `item.amount` = the renewal's `price` × this (a yearly price paid monthly is 1/12). */
  factor: number;
}

/**
 * One renewal as a regular cost, or null when it is archived or has no price.
 *
 * - a monthly price is a monthly cost; its payment day is only known when it also renews monthly;
 * - a yearly price is paid at each renewal: yearly, quarterly or monthly by its repeat interval;
 *   other intervals up to a year have no payment dates Homewick can know, so the yearly price is
 *   reported as it is, undated and marked as an estimate (readers spread it over the year — which
 *   adds up to the yearly price, where a rounded twelfth times twelve would not);
 * - something that comes round less often than yearly (a passport), or only once, is a one-off
 *   on its date.
 */
export function renewalCost(r: RenewalView, today: IsoDate): RenewalCost | null {
  if (r.archived || r.price === null || !(r.price > 0)) return null;
  const repeat = r.repeatMonths;
  // The next date money actually moves: a repeating renewal that is overdue is assumed to have rolled on.
  const nextDate = repeat !== null && r.renewalDate < today ? rollForward(r.renewalDate, repeat, Number(r.renewalDate.slice(8, 10)), addDay(today, -1)) : r.renewalDate;

  let frequency: CostFrequency;
  let factor = 1;
  let nextDue: IsoDate | null = nextDate;
  let estimated = false;
  if (r.pricePeriod === 'month') {
    frequency = 'monthly';
    if (repeat !== 1) nextDue = null;
  } else if (repeat === null || repeat > 12) {
    frequency = 'one-off';
  } else if (repeat === 12) {
    frequency = 'yearly';
  } else if (repeat === 3) {
    frequency = 'quarterly';
    factor = 1 / 4;
  } else if (repeat === 1) {
    frequency = 'monthly';
    factor = 1 / 12;
  } else {
    frequency = 'yearly';
    nextDue = null;
    estimated = true;
  }
  const amount = money(r.price * factor);
  if (!(amount > 0)) return null;
  return {
    item: {
      id: r.id,
      module: 'renewals',
      label: r.provider && !r.title.toLowerCase().includes(r.provider.toLowerCase()) ? `${r.title} (${r.provider})` : r.title,
      category: CATEGORY_BY_KIND[r.kind] ?? 'other',
      amount,
      frequency,
      nextDue,
      endsOn: null,
      url: `/renewals/${r.id}`,
      estimated,
      kind: estimated ? 'estimated' : 'committed',
      subject: SUBJECT_BY_KIND[r.kind] ?? null,
    },
    renewal: r,
    factor,
  };
}

function addDay(date: IsoDate, days: number): IsoDate {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** The energy tariff's estimated yearly cost as a monthly `utilities` estimate. */
export function energyCost(annualCost: number | null, hasGas: boolean): RenewalCost | null {
  if (annualCost === null || !(annualCost > 0)) return null;
  return {
    item: {
      id: ENERGY_COST_ID,
      module: 'renewals',
      label: hasGas ? 'Gas and electricity' : 'Electricity',
      category: 'utilities',
      amount: money(annualCost / 12),
      frequency: 'monthly',
      nextDue: null,
      endsOn: null,
      url: '/renewals/energy',
      estimated: true,
      kind: 'estimated',
      subject: 'energy',
    },
    renewal: null,
    factor: 1 / 12,
  };
}

export interface RenewalsHooks {
  /** Every renewal cost, set by the renewals module. */
  allCosts: () => RenewalCost[];
  /** Called after a renewal is deleted. */
  onDeleted(listener: (id: ID) => void): void;
  /** Tell the listeners a renewal has gone (called by the renewals module). */
  deleted(id: ID): void;
  /**
   * Called after a renewal's price is settled in this module — it was marked renewed, or its price
   * was edited. Price changes Money was waiting to apply to it are out of date from then on: all of
   * them, or with `upTo` only those dated on or before that day.
   */
  onPriceSet(listener: (id: ID, upTo?: IsoDate) => void): void;
  priceSet(id: ID, upTo?: IsoDate): void;
  /** Called after anything about renewals or the energy tariff changes. */
  onChanged(listener: () => void): void;
  changed(): void;
  /**
   * What another module keeps against a renewal (Money: price changes, "same bill" notes, payments linked to
   * it), so that a renewal put back from Recently deleted comes back with it — and a payment that stands in
   * for it is linked again rather than the bill being counted twice.
   */
  keepWith(module: string, keeper: { capture(id: ID): unknown; restore(id: ID, kept: unknown): void }): void;
  /** Gather every module's records about a renewal (called just before it is deleted). */
  capture(id: ID): Record<string, unknown>;
  /** Hand them back once the renewal is back. */
  restore(id: ID, kept: Record<string, unknown>): void;
}

const hooks = new WeakMap<FastifyInstance, RenewalsHooks>();

export function renewalsHooks(app: FastifyInstance): RenewalsHooks {
  let h = hooks.get(app);
  if (!h) {
    const onDeleted: ((id: ID) => void)[] = [];
    const onPriceSet: ((id: ID, upTo?: IsoDate) => void)[] = [];
    const onChanged: (() => void)[] = [];
    const keepers = new Map<string, { capture(id: ID): unknown; restore(id: ID, kept: unknown): void }>();
    const tell = <A extends unknown[]>(listeners: ((...args: A) => void)[], what: string, ...args: A): void => {
      for (const listener of listeners) {
        try {
          listener(...args);
        } catch (err) {
          app.log.error({ err }, `renewals: a ${what} listener failed`);
        }
      }
    };
    h = {
      allCosts: () => [],
      onDeleted: (listener) => void onDeleted.push(listener),
      deleted: (id) => tell(onDeleted, 'delete', id),
      onPriceSet: (listener) => void onPriceSet.push(listener),
      priceSet: (id, upTo) => tell(onPriceSet, 'price', id, upTo),
      onChanged: (listener) => void onChanged.push(listener),
      changed: () => tell(onChanged, 'change'),
      keepWith: (module, keeper) => void keepers.set(module, keeper),
      capture(id) {
        const out: Record<string, unknown> = {};
        for (const [module, keeper] of keepers) {
          try {
            out[module] = keeper.capture(id);
          } catch (err) {
            app.log.error({ err, module }, 'renewals: could not keep what another area holds about a renewal');
          }
        }
        return out;
      },
      restore(id, kept) {
        for (const [module, keeper] of keepers) {
          if (kept[module] === undefined) continue;
          try {
            keeper.restore(id, kept[module]);
          } catch (err) {
            app.log.error({ err, module }, 'renewals: could not put back what another area held about a renewal');
          }
        }
      },
    };
    hooks.set(app, h);
  }
  return h;
}

/**
 * Tell connected screens that renewals changed. Money's figures are built from them (the budget,
 * the forecast, upcoming payments), so they are refreshed too when that area is switched on, and
 * the household agenda shows renewals on their dates.
 */
export function renewalsChanged(app: FastifyInstance): void {
  app.bus.publish('renewals');
  app.bus.publish('agenda');
  if (app.moduleEnabled('money')) app.bus.publish('money');
  renewalsHooks(app).changed();
}
