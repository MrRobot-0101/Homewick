import { RRule } from 'rrule';

/** Days in the shortest period of each frequency, in rrule's order: yearly, monthly, weekly, daily. */
const PERIOD_DAYS = [365, 28, 7, 1];
/** Never step further than this: 20,000 days is over 50 years of a daily rule. */
const MAX_STEPS = 20_000;
const SPENT = Symbol('rrule step budget spent');

/**
 * The dates of a repeat rule from `from` to `to` (inclusive), until `more` says stop.
 *
 * The walk stops once it has stepped past `to`, whether or not the rule gave a date: rrule re-reads
 * `options.interval` on every step, so a counting getter there bounds it.
 */
export function datesBetween(rule: RRule, from: Date, to: Date, more: (date: Date, found: number) => boolean = () => true): Date[] {
  const { freq, interval, dtstart } = rule.options;
  // Sub-daily rules are not calendar dates: the server refuses them.
  if (freq > RRule.DAILY || !(interval > 0)) return [];
  const steps = Math.ceil((to.getTime() - dtstart.getTime()) / (PERIOD_DAYS[freq]! * interval * 86_400_000)) + 2;
  // It reads the interval twice a step; allow double that before calling time.
  const budget = Math.max(0, Math.min(MAX_STEPS, steps)) * 4 + 16;
  const out: Date[] = [];
  let reads = 0;
  const property = { configurable: true, enumerable: true };
  Object.defineProperty(rule.options, 'interval', {
    ...property,
    get() {
      if (++reads > budget) throw SPENT;
      return interval;
    },
  });
  try {
    rule.between(from, to, true, (date) => {
      if (!more(date, out.length)) return false;
      out.push(date);
      return true;
    });
  } catch (err) {
    if (err !== SPENT) throw err;
  } finally {
    Object.defineProperty(rule.options, 'interval', { ...property, writable: true, value: interval });
  }
  return out;
}
