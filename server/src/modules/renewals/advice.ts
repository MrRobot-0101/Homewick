/**
 * Pure rules for a renewal: how far off it is, which stage that puts it in,
 * what to say about it, and how dates roll forward. No database, no clock —
 * everything takes "today" as an argument so it can be tested exactly.
 */
import type { IsoDate, RenewalKind, RenewalStage } from '@hearth/shared';
import { DUE_SOON_DAYS, KINDS } from './data.js';

/* ───────────────────────────────── Calendar maths ───────────────────────────── */

const parts = (date: IsoDate): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number);
  return [y, m, d];
};
const pad = (n: number) => String(n).padStart(2, '0');

/** "YYYY-MM-DD" that is also a real calendar day (rejects 2026-02-30). */
export function isRealDate(value: unknown): value is IsoDate {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = parts(value);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Whole days from `from` to `to` (positive when `to` is later). */
export function daysBetween(from: IsoDate, to: IsoDate): number {
  const ms = (date: IsoDate) => {
    const [y, m, d] = parts(date);
    return Date.UTC(y, m - 1, d);
  };
  return Math.round((ms(to) - ms(from)) / 86_400_000);
}

export const dayOfMonth = (date: IsoDate): number => parts(date)[2];

/**
 * Add calendar months, clamping to the end of a shorter month (31 Jan + 1
 * month = 28/29 Feb). `anchorDay` is the day of the month the renewal really
 * falls on, so a clamped date springs back: 31 Jan → 28 Feb → 31 Mar.
 */
export function addMonths(date: IsoDate, months: number, anchorDay: number = dayOfMonth(date)): IsoDate {
  const [y, m] = parts(date);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${pad(month)}-${pad(Math.min(anchorDay, lastDay))}`;
}

/** The next renewal date after `date` that is also after `today` (catches up a long-overdue monthly renewal in one go). */
export function rollForward(date: IsoDate, repeatMonths: number, anchorDay: number, today: IsoDate): IsoDate {
  let next = addMonths(date, repeatMonths, anchorDay);
  for (let i = 0; i < 1_200 && next <= today; i++) next = addMonths(next, repeatMonths, anchorDay);
  return next;
}

/* ─────────────────────────────────── Stages ─────────────────────────────────── */

export function stageFor(kind: RenewalKind, daysLeft: number): RenewalStage {
  if (daysLeft < 0) return 'overdue';
  if (daysLeft <= DUE_SOON_DAYS) return 'due-soon';
  return daysLeft <= KINDS[kind].shopFromDays ? 'shop-around' : 'ok';
}

export const defaultReminders = (kind: RenewalKind): number[] => [...KINDS[kind].reminders];

/** Normalise a reminder list: whole days, no repeats, furthest out first. */
export const tidyReminders = (days: number[]): number[] => [...new Set(days)].sort((a, b) => b - a);

/* ──────────────────────────────────── Tips ──────────────────────────────────── */

interface TipContext {
  autoRenews: boolean;
}
type Tip = string | ((ctx: TipContext) => string);

const TIPS: Record<RenewalKind, Record<RenewalStage, Tip>> = {
  'car-insurance': {
    ok: 'Insurers usually quote cheapest about three to four weeks before renewal — Homewick will remind you then.',
    'shop-around':
      'This is the best time to compare: quotes are typically cheapest three to four weeks ahead and creep up nearer the day. Get a few, then ask your current insurer to beat the best one.',
    'due-soon': ({ autoRenews }) =>
      autoRenews
        ? 'It will renew by itself at whatever price your insurer has set unless you act. There is still time to compare and switch before the date.'
        : 'Cover stops on the renewal date and driving uninsured is illegal, so sort it before then. A quick comparison is still worth it.',
    overdue: 'The renewal date has passed. Check you are still covered (it may have renewed by itself), then mark it renewed here with the new price.',
  },
  'home-insurance': {
    ok: 'Home insurance quotes are usually cheapest about three to four weeks before renewal — Homewick will remind you then.',
    'shop-around':
      'This is the best time to compare: quotes are typically cheapest three to four weeks ahead. Check the rebuild cost and contents cover are still right, then ask your insurer to beat the best quote.',
    'due-soon': ({ autoRenews }) =>
      autoRenews
        ? 'It will renew by itself at the price in your renewal letter unless you act. There is still time to compare and switch.'
        : 'Cover stops on the renewal date — arrange a new policy before then, and tell your mortgage lender if they ask for proof of buildings cover.',
    overdue: 'The renewal date has passed. Check you are still covered (it may have renewed by itself), then mark it renewed here with the new price.',
  },
  energy: {
    ok: 'In the last 49 days of a fixed deal you can switch without paying exit fees — Homewick will remind you when that window opens.',
    'shop-around':
      'You can now leave this fixed deal without exit fees. Compare new fixes against the price cap on the Energy check page before it rolls onto the standard variable tariff.',
    'due-soon':
      'When the fix ends you will normally be moved onto your supplier’s standard variable tariff at the price cap unless you choose a new deal first.',
    overdue:
      'The fixed deal has ended, so you are probably on the standard variable tariff now. Update your tariff on the Energy check page to see how it compares.',
  },
  broadband: {
    ok: 'Prices usually jump when the minimum term ends. Your provider has to tell you before it does, and Homewick will remind you a month ahead.',
    'shop-around':
      'The contract is nearly up, so you will soon be free to switch without an exit fee. Compare deals, then ask your provider to beat the best one — new-customer prices are often much lower.',
    'due-soon': 'From the end date you can leave freely. Do nothing and you will usually roll onto a higher out-of-contract price.',
    overdue: 'You are probably out of contract and may be paying more than you need to. Compare deals, or ring your provider and ask for their new-customer price.',
  },
  mobile: {
    ok: 'After the minimum term you may carry on paying for a handset you have already paid off. Homewick will remind you a month before it ends.',
    'shop-around':
      'Nearly out of contract: once the handset is paid off a SIM-only deal is often far cheaper. Compare, and text PAC to 65075 if you want to keep your number when you switch.',
    'due-soon': 'From the end date you can switch freely. Text PAC to 65075 to keep your number, or INFO to 85075 to check for exit charges.',
    overdue: 'You are probably out of contract. If the handset is paid off, moving to SIM-only usually cuts the bill straight away.',
  },
  mot: {
    ok: 'You can have the MOT done up to a month (minus a day) before it runs out and still keep the same renewal date.',
    'shop-around': 'You can book the MOT now and keep the same renewal date — going early leaves time for any repairs.',
    'due-soon': 'The MOT runs out soon. Driving without one can mean a fine of up to £1,000, so get a test booked before the date.',
    overdue: 'The MOT has run out. The car can only be driven to a pre-booked test or to be repaired. Book a test, then mark it done here.',
  },
  'car-tax': {
    ok: 'DVLA sends a reminder (V11) a few weeks before the tax runs out. Homewick will nudge you too.',
    'shop-around': 'You can renew vehicle tax online now with the reference on your V11 reminder or your V5C log book. The car needs a valid MOT.',
    'due-soon': 'Vehicle tax runs out soon. Renew it online at GOV.UK — paying by Direct Debit renews it by itself in future.',
    overdue: 'The tax date has passed. An untaxed vehicle on the road can be fined, so tax it or declare it off the road (SORN).',
  },
  'breakdown-cover': {
    ok: 'Breakdown cover often renews at more than new customers pay. Homewick will remind you in time to compare.',
    'shop-around':
      'Renewal prices are often higher than new-customer deals. Compare, ask your provider to match — and check whether a bank account or your car insurance already includes cover.',
    'due-soon': ({ autoRenews }) =>
      autoRenews ? 'It will renew by itself at the quoted price unless you act. A quick comparison could still save money.' : 'Cover stops on the renewal date — renew or switch before then.',
    overdue: 'The renewal date has passed. Check whether you are still covered, then mark it renewed here.',
  },
  'pet-insurance': {
    ok: 'Homewick will remind you before renewal so there is time to look at the price.',
    'shop-around':
      'Look at the renewal price, but take care before switching: a new insurer will not normally cover conditions your pet already has. Asking your current insurer to review the price can be the better move.',
    'due-soon': 'It usually renews by itself. If the price has jumped, ring the insurer before the date — switching can leave existing conditions uncovered.',
    overdue: 'The renewal date has passed. Check the policy is still running, then mark it renewed here with the new price.',
  },
  'life-insurance': {
    ok: 'Life cover is usually fixed for its whole term, so there is rarely anything to renew — use this date to check it still fits your family and mortgage.',
    'shop-around': 'A good moment to check the cover still matches your mortgage and who depends on you. If your health or habits have improved, a new quote may be cheaper.',
    'due-soon': 'If this is the end of the term, cover stops on the date — arrange new cover first if you still need it.',
    overdue: 'The date has passed. Check whether the policy is still in force, then update it here.',
  },
  'travel-insurance': {
    ok: 'Annual travel cover usually renews by itself. Homewick will remind you in time to compare.',
    'shop-around':
      'Compare before it renews, check a bank account does not already include travel cover, and make sure any medical conditions are declared on a new policy.',
    'due-soon': 'If you have a trip booked, make sure there is no gap in cover — cancellation cover only works while a policy is in force.',
    overdue: 'The renewal date has passed. If you have a trip booked, check you are still covered.',
  },
  'tv-licence': {
    ok: 'A TV licence lasts a year. Homewick will remind you before it runs out.',
    'shop-around':
      'It renews soon. If nobody at home watches live TV on any channel or uses BBC iPlayer any more, you may not need one — you can check on the TV Licensing site.',
    'due-soon': 'The licence runs out soon. Renew online, or tell TV Licensing if you no longer need one.',
    overdue: 'The licence date has passed. Renew it, or tell TV Licensing you no longer need one.',
  },
  'boiler-service': {
    ok: 'A yearly service keeps the boiler safe and is often a condition of its warranty. Homewick will remind you in time to book.',
    'shop-around': 'Time to book a Gas Safe registered engineer — slots fill up quickly once the weather turns cold.',
    'due-soon': 'The service is due soon. If it is not booked yet, ring round now; check the engineer’s Gas Safe ID when they arrive.',
    overdue: 'The service is overdue. Book a Gas Safe registered engineer — a missed service can affect the warranty.',
  },
  subscription: {
    ok: 'Homewick will remind you before it renews so you can decide whether you still want it.',
    'shop-around': 'Still using it? Decide before it renews. Yearly plans are often cheaper than monthly, and some services offer a better price when you go to cancel.',
    'due-soon': ({ autoRenews }) =>
      autoRenews ? 'It renews by itself soon. Cancel before the date if you no longer use it.' : 'It runs out soon — renew it if you still want it.',
    overdue: 'The renewal date has passed. If you kept it, mark it renewed here; if not, you can archive it.',
  },
  passport: {
    ok: 'Many countries want at least three to six months left on a passport when you travel, so renew well before any trip.',
    'shop-around': 'Renew now if you have travel planned. Applications usually take a few weeks and longer before the summer holidays.',
    'due-soon': 'The passport is about to expire. Renew it online at GOV.UK; there is a fast-track service if you are travelling soon.',
    overdue: 'The passport has expired, so it cannot be used for travel. Renew it online at GOV.UK.',
  },
  other: {
    ok: 'Homewick will remind you before the date so there is time to look around.',
    'shop-around': 'A good time to look around and see whether there is a better price before it renews.',
    'due-soon': ({ autoRenews }) => (autoRenews ? 'It renews by itself soon. Act before the date if you want to change or cancel it.' : 'It is due soon — sort it before the date.'),
    overdue: 'The date has passed. Once it is sorted, mark it renewed here.',
  },
};

/** Plain advice for this kind of renewal at this stage. */
export function tipFor(kind: RenewalKind, stage: RenewalStage, ctx: TipContext): string {
  const tip = TIPS[kind][stage];
  return typeof tip === 'function' ? tip(ctx) : tip;
}

/* ─────────────────────────────── Reminder wording ───────────────────────────── */

export const inDays = (days: number): string => (days === 1 ? 'tomorrow' : `in ${days} days`);

/** What to do about this kind once its shop-around window is open — the tail of a reminder. */
const ACTION: Partial<Record<RenewalKind, string>> = {
  'car-insurance': 'the best time to compare quotes is now',
  'home-insurance': 'the best time to compare quotes is now',
  energy: 'you can now switch without exit fees, so compare deals',
  broadband: 'time to compare deals and haggle',
  mobile: 'time to compare deals — SIM-only is often cheaper',
  mot: 'you can book it now and keep the same renewal date',
  'car-tax': 'you can renew it online at GOV.UK',
  'breakdown-cover': 'worth comparing before it renews',
  'pet-insurance': 'check the renewal price before it goes through',
  'travel-insurance': 'worth comparing before it renews',
  'boiler-service': 'time to book an engineer',
  subscription: 'decide whether you still want it',
  passport: 'renew in good time before any trip',
};

export interface ReminderText {
  title: string;
  body: string;
}

/**
 * The words of a reminder. `daysLeft` > 0 is an advance reminder, 0 is the
 * day itself and a negative number is the "overdue" nudge.
 */
export function reminderText(r: { kind: RenewalKind; title: string; provider: string; autoRenews: boolean }, daysLeft: number): ReminderText {
  const verb = r.kind === 'mot' || r.kind === 'car-tax' || r.kind === 'passport' || r.kind === 'tv-licence' ? 'runs out' : r.kind === 'boiler-service' ? 'is due' : r.kind === 'energy' ? 'ends' : 'renews';
  const withProvider = r.provider ? ` (${r.provider})` : '';
  if (daysLeft < 0) {
    const ago = -daysLeft === 1 ? 'yesterday' : `${-daysLeft} days ago`;
    return {
      title: `${r.title}: date passed ${ago}`,
      body: `${tipFor(r.kind, 'overdue', r)}`,
    };
  }
  if (daysLeft === 0) {
    return {
      title: `${r.title} ${verb} today`,
      body: r.autoRenews
        ? `It will renew by itself${withProvider}. Once you know the new price, mark it renewed in Homewick to keep track year on year.`
        : `Today is the day${withProvider}. Once it is sorted, mark it renewed in Homewick.`,
    };
  }
  const stage = stageFor(r.kind, daysLeft);
  const action = stage === 'shop-around' ? ACTION[r.kind] : undefined;
  return {
    title: `${r.title} ${verb} ${inDays(daysLeft)}${action ? ` — ${action}` : ''}`,
    body: tipFor(r.kind, stage, r),
  };
}
