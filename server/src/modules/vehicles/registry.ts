/** What the vehicles module reports to the household registry: dated things (agenda) and regular costs. */
import type { AgendaItem, CostItem, IsoDate } from '@homewick/shared';
import { addDays } from '../../core/util.js';
import { addMonths } from './dates.js';
import { pcpReminderDetail } from './finance.js';
import { isPlugIn, KIND_META, remindsItself, type DateRow, type FuelRow, type Store } from './store.js';

const gbp = (n: number): string => `£${Number.isInteger(n) ? n.toLocaleString('en-GB') : n.toFixed(2)}`;
const TYPE_NAME: Record<string, string> = { pcp: 'PCP', hp: 'HP', lease: 'lease', loan: 'loan' };

export function agendaItems(store: Store, from: IsoDate, to: IsoDate): AgendaItem[] {
  const on = store.today();
  const out: AgendaItem[] = [];
  const base = { endDate: null, time: null, memberIds: [], adultOnly: true, hiddenFrom: [], notifyKind: 'vehicle' as const, module: 'vehicles' };
  const vehicles = store.rows(false);
  const records = store.recordsOf(vehicles);
  for (const v of vehicles) {
    const readings = records.readings(v.id);
    for (const d of store.keyDatesOf(v.id, readings, on, records.dates(v.id))) {
      if (!d.effectiveDate || d.effectiveDate < from || d.effectiveDate > to) continue;
      const meta = KIND_META[d.kind];
      const detail: string[] = [];
      if (d.provider) detail.push(d.provider);
      if (d.cost !== null) detail.push(`${gbp(d.cost)}${d.costPeriod === 'month' ? ' a month' : ' last time'}`);
      if (d.dueMiles !== null) detail.push(d.milesLeft !== null && d.milesLeft > 0 ? `or at ${d.dueMiles.toLocaleString('en-GB')} miles (about ${d.milesLeft.toLocaleString('en-GB')} to go)` : `due at ${d.dueMiles.toLocaleString('en-GB')} miles`);
      out.push({
        ...base,
        id: `date:${d.id}`,
        date: d.effectiveDate,
        title: d.kind === 'custom' ? `${v.nickname}: ${d.title}` : `${v.nickname}: ${meta.agenda}`,
        detail: detail.length ? detail.join(' · ') : null,
        icon: meta.icon,
        url: `/vehicles/${v.id}`,
        // The same words as the cost, so an MOT also kept in Renewals is shown and reminded once.
        subject: SUBJECT[d.kind] ?? null,
        // A date that also comes round by mileage moves with every odometer reading, so core's
        // "N days before" reminders could repeat or be missed. Those are sent by this module
        // instead (jobs.ts, mileageReminders), once per stage for each time the work falls due.
        remindDaysBefore: remindsItself(d) ? [] : d.remindDaysBefore,
      });
    }

    const f = store.financeView(v, readings, on, records.finance(v.id));
    // Still shown (and reminded about) on the day it ends, even though the last payment has gone by then.
    if (!f || f.endDate < on) continue;
    const url = `/vehicles/${v.id}?tab=finance`;
    if (f.type === 'pcp') {
      const detail = pcpReminderDetail(v.nickname, f.balloon, v.current_value);
      // Core only looks 120 days ahead for reminders, so the six-month heads-up is a dated item of its own.
      const headsUp = addDays(f.endDate, -180);
      if (headsUp >= from && headsUp <= to) {
        out.push({ ...base, id: `finance-decide:${v.id}`, date: headsUp, title: `${v.nickname}: six months until the PCP ends`, detail: `Time to start weighing it up. ${detail}`, icon: '🚗', url, remindDaysBefore: [0] });
      }
      if (f.endDate >= from && f.endDate <= to) {
        out.push({ ...base, id: `finance-end:${v.id}`, date: f.endDate, title: `${v.nickname}: PCP ends`, detail, icon: '🚗', url, remindDaysBefore: [90, 30, 7] });
      }
    } else if (f.endDate >= from && f.endDate <= to) {
      const lease = f.type === 'lease';
      out.push({
        ...base,
        id: `finance-end:${v.id}`,
        date: f.endDate,
        title: lease ? `${v.nickname}: lease ends` : `${v.nickname}: last ${TYPE_NAME[f.type]} payment`,
        detail: lease ? 'The car goes back — book the collection and check it over for damage and mileage.' : `${gbp(f.monthlyPayment)} a month until then, and then it is paid off.`,
        icon: '🚗',
        url,
        remindDaysBefore: lease ? [90, 30, 7] : [30, 7],
      });
    }
  }
  return out;
}

/** The real-world bill behind a key date, so Money can tell when the same one is also recorded under Renewals. */
export const SUBJECT: Record<string, string> = { insurance: 'car-insurance', tax: 'car-tax', mot: 'mot', breakdown: 'breakdown-cover' };

function dateCost(v: { id: string; nickname: string }, d: DateRow, on: IsoDate): CostItem | null {
  if (d.cost === null || d.cost <= 0) return null;
  const meta = KIND_META[d.kind as keyof typeof KIND_META] ?? KIND_META.custom;
  const item = {
    id: `date:${d.id}`,
    module: 'vehicles',
    label: `${v.nickname} ${(d.title || meta.title || 'cost').toLowerCase().replace(/\bmot\b/g, 'MOT')}`,
    category: meta.category,
    url: `/vehicles/${v.id}`,
    endsOn: null,
    ...(SUBJECT[d.kind] ? { subject: SUBJECT[d.kind] } : {}),
  };
  if (d.cost_period === 'month') return { ...item, amount: d.cost, frequency: 'monthly', nextDue: null, estimated: false };
  if (d.repeat_months === null) {
    // A one-off only counts while it is still to come.
    return d.due_date && d.due_date >= on ? { ...item, amount: d.cost, frequency: 'one-off', nextDue: d.due_date, estimated: false } : null;
  }
  if (d.repeat_months === 12) return { ...item, amount: d.cost, frequency: 'yearly', nextDue: d.due_date, estimated: false };
  if (d.repeat_months === 3) return { ...item, amount: d.cost, frequency: 'quarterly', nextDue: d.due_date, estimated: false };
  if (d.repeat_months === 1) return { ...item, amount: d.cost, frequency: 'monthly', nextDue: d.due_date, estimated: false };
  // Rarer than yearly with a date: the real bill on the real day (£240 every two years is £240 then, not £120 a year).
  if (d.repeat_months > 12 && d.due_date) return { ...item, amount: d.cost, frequency: 'one-off', nextDue: d.due_date, estimated: false };
  // Anything else is spread over the year, so there is no single payment to put a date on.
  return { ...item, amount: Math.round(((d.cost * 12) / d.repeat_months) * 100) / 100, frequency: 'yearly', nextDue: null, estimated: true };
}

/**
 * A year's fuel worked out from the fill-ups logged in the last twelve months: only with at least
 * three of them spread over two months or more, so one big fill-up does not make a monthly bill.
 * What went in after the first fill is what was used between the first day and the last.
 */
export function fuelFromFillUps(rows: FuelRow[], on: IsoDate): number | null {
  const from = addMonths(on, -12);
  const recent = rows.filter((r) => r.date > from && r.date <= on);
  if (recent.length < 3) return null;
  const first = recent.reduce((a, r) => (r.date < a.date ? r : a));
  const last = recent.reduce((a, r) => (r.date > a ? r.date : a), first.date);
  const days = (Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first.date}T00:00:00Z`)) / 86_400_000;
  if (days < 60) return null;
  const spent = recent.reduce((sum, r) => sum + r.cost, 0) - first.cost;
  return Math.round(((spent * 365.25) / days) * 100) / 100;
}

export function costItems(store: Store): CostItem[] {
  const on = store.today();
  const out: CostItem[] = [];
  const tariff = store.tariff();
  const setup = store.storedSetup();
  const vehicles = store.rows(false);
  const records = store.recordsOf(vehicles);
  const logs = store.logsOf(vehicles);
  for (const v of vehicles) {
    const readings = records.readings(v.id);
    const finance = records.finance(v.id);
    for (const d of records.dates(v.id)) {
      const cost = dateCost(v, d, on);
      if (cost) out.push(cost);
    }
    const f = store.financeView(v, readings, on, finance);
    if (f && f.paymentsRemaining > 0 && f.monthlyPayment > 0) {
      out.push({
        id: `finance:${v.id}`,
        module: 'vehicles',
        label: `${v.nickname} ${TYPE_NAME[f.type]} payment`,
        category: 'transport',
        amount: f.monthlyPayment,
        frequency: 'monthly',
        nextDue: f.nextPaymentDate,
        endsOn: f.endDate,
        url: `/vehicles/${v.id}?tab=finance`,
        estimated: false,
        // A signed agreement: money the family has promised to pay.
        kind: 'committed',
        subject: 'car-finance',
      });
    }
    if (f && f.type === 'pcp' && f.balloon && f.balloon > 0 && f.endDate >= on) {
      out.push({
        id: `balloon:${v.id}`,
        module: 'vehicles',
        label: `${v.nickname} optional final payment (PCP)`,
        category: 'transport',
        amount: f.balloon,
        frequency: 'one-off',
        nextDue: f.endDate,
        endsOn: f.endDate,
        url: `/vehicles/${v.id}?tab=finance`,
        estimated: false,
        // Only if the family decides to keep the car: they may hand it back instead.
        kind: 'planned',
      });
    }
    if (isPlugIn(v.fuel)) {
      const stats = store.chargingStats(v, logs.charges(v.id), readings, finance, tariff, on, setup);
      if (stats?.averageMonthlyHomeCost) {
        out.push({
          id: `charging:${v.id}`,
          module: 'vehicles',
          label: `${v.nickname} home charging`,
          category: 'transport',
          amount: stats.averageMonthlyHomeCost,
          frequency: 'monthly',
          nextDue: null,
          endsOn: null,
          url: `/vehicles/${v.id}?tab=charging`,
          estimated: true,
          kind: 'estimated',
          // Already inside the household's electricity bill, when that is being counted.
          partOf: 'renewals:energy-tariff',
        });
      }
    }
    // A car that runs on petrol or diesel is not free to run either. With a few months of fill-ups
    // logged, what was actually spent is the guide; otherwise a rough figure from its mileage.
    const fromLog = fuelFromFillUps(logs.fuel(v.id), on);
    const fuel = fromLog ?? store.fuelPerYear(v, readings, finance, on, setup);
    if (fuel !== null && fuel > 0) {
      out.push({
        id: `fuel:${v.id}`,
        module: 'vehicles',
        label: `${v.nickname} ${v.fuel === 'diesel' ? 'diesel' : 'petrol'}${fromLog !== null ? ' (from fill-ups)' : ''}`,
        category: 'transport',
        amount: Math.round((fuel / 12) * 100) / 100,
        frequency: 'monthly',
        nextDue: null,
        endsOn: null,
        url: `/vehicles/${v.id}?tab=mileage`,
        estimated: true,
        kind: 'estimated',
      });
    }
  }
  return out;
}
