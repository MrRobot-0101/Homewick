/**
 * The daily reminder run. The decisions are pure (`dueReminder`, `energyAlert`);
 * `runDailyReminders` wires them to the database and `notify`, reading the time
 * from the module's injectable clock. It decides whether today's run is due,
 * sends each reminder at most once, and never throws.
 */
import type { FastifyInstance } from 'fastify';
import type { EnergyComparison, ID, IsoDate, RenewalView } from '@homewick/shared';
import type { NotificationAbout } from '../../core/notification-subjects.js';
import { localDate, localTime } from '../../core/util.js';
import { reminderText } from './advice.js';
import { SUBJECT_BY_KIND } from './costs.js';
import { SUPPLIER_TTL_MS, type EnergyService } from './energy.js';
import type { RenewalsStore } from './renewals.js';
import { renewalsState, safeTimezone } from './state.js';
import { entitled } from '../../core/licensing/index.js';

/** Local time of day from which the daily run happens. */
export const DAILY_RUN_TIME = '09:00';
/** A reminder whose day was missed (server off, phone flat) is still worth sending this many days late. */
export const CATCH_UP_DAYS = 2;
/** Days after the date for the one "this has passed" nudge. */
export const OVERDUE_NUDGE_DAYS = 3;

const KEY_LAST_RUN = 'job.lastRunDate';
const KEY_LAST_VERDICT = 'job.lastEnergyVerdict';

export interface DailyRunResult {
  /** False when it was too early, or today's run has already happened. */
  ran: boolean;
  sent: number;
}

interface Due {
  /** Which reminder this is, for the once-only log: "t28", "day", "overdue". */
  slot: string;
  /** Days left to quote in the wording. */
  daysLeft: number;
}

/** Which reminder (if any) a renewal is due today. At most one, the most pressing. */
export function dueReminder(r: Pick<RenewalView, 'daysLeft' | 'remindDaysBefore'>): Due | null {
  const { daysLeft } = r;
  if (daysLeft < 0) {
    return -daysLeft >= OVERDUE_NUDGE_DAYS && -daysLeft <= OVERDUE_NUDGE_DAYS + CATCH_UP_DAYS ? { slot: 'overdue', daysLeft } : null;
  }
  if (daysLeft === 0) return { slot: 'day', daysLeft };
  // The nearest threshold that has been reached; a little lateness is forgiven.
  const reached = r.remindDaysBefore.filter((t) => t >= daysLeft).sort((a, b) => a - b)[0];
  return reached !== undefined && reached - daysLeft <= CATCH_UP_DAYS ? { slot: `t${reached}`, daysLeft } : null;
}

const gbp = (n: number): string => `£${Math.round(Math.abs(n)).toLocaleString('en-GB')}`;

/** The words of the energy alert for a verdict worth interrupting someone for. */
export function energyAlert(c: EnergyComparison): { title: string; body: string } | null {
  if (!c.available || c.verdict === 'stay') return null;
  if (c.verdict === 'switch') {
    const best = c.references.filter((r) => r.source !== 'price-cap').sort((a, b) => b.saving - a.saving)[0];
    return {
      title: best ? `Energy: you could save about ${gbp(best.saving)} a year` : 'Energy: a cheaper tariff has turned up',
      body: c.message,
    };
  }
  return { title: 'Energy: worth checking your tariff', body: c.message };
}

export function createDailyJob(app: FastifyInstance, renewals: RenewalsStore, energy: EnergyService) {
  const state = renewalsState(app);
  const db = app.db;
  const q = {
    logged: db.prepare('SELECT 1 FROM renewals_reminder_log WHERE key = ?'),
    log: db.prepare('INSERT OR IGNORE INTO renewals_reminder_log (key, sent_at) VALUES (?, ?)'),
    prune: db.prepare('DELETE FROM renewals_reminder_log WHERE sent_at < ?'),
  };
  let running = false;

  /** Send once: true when this call was the one that sent it. */
  async function sendOnce(key: string, input: { title: string; body: string; url: string; memberIds: ID[]; about?: NotificationAbout }, at: Date): Promise<boolean> {
    if (q.logged.get(key)) return false;
    const notify = app.services.notify;
    if (!notify || input.memberIds.length === 0) return false;
    await notify.send({ kind: 'renewal', pref: 'renewalReminders', title: input.title, body: input.body, url: input.url, memberIds: input.memberIds, dedupeKey: key, ...(input.about ? { about: input.about } : {}) });
    q.log.run(key, at.toISOString());
    return true;
  }

  const remindedElsewhere = (subject: string, date: IsoDate): boolean =>
    app.registry.allAgenda(date, date).some((i) => i.module !== 'renewals' && i.subject === subject && i.date === date && i.remindDaysBefore.length > 0);

  async function renewalReminders(now: Date): Promise<number> {
    const adults = renewals.adultIds();
    let sent = 0;
    for (const r of renewals.list(false)) {
      const due = dueReminder(r);
      if (!due) continue;
      // The same bill kept in the area it belongs to (the car insurance in Vehicles, broadband in Our home)
      // on the same day: that area's reminders already reach the family, so they are not told twice.
      const subject = SUBJECT_BY_KIND[r.kind];
      if (subject && r.renewalDate && remindedElsewhere(subject, r.renewalDate)) continue;
      // Children are never told about bills, even if one was somehow left on the list.
      const keepers = r.memberIds.filter((id) => adults.includes(id));
      const text = reminderText(r, due.daysLeft);
      // Keyed by the date being reminded about, so next year's cycle starts afresh.
      const key = `renewal:${r.id}:${r.renewalDate}:${due.slot}`;
      if (await sendOnce(key, { ...text, url: `/renewals/${r.id}`, memberIds: keepers.length ? keepers : adults, about: { type: 'renewal', id: r.id, date: r.renewalDate } }, now)) sent++;
    }
    return sent;
  }

  async function energyReminder(now: Date, today: IsoDate): Promise<number> {
    if (!energy.tariff() || !entitled(app, 'renewals.advanced')) return 0;
    await energy.refreshSupplier(SUPPLIER_TTL_MS);
    const comparison = energy.comparison();
    // Only a change of verdict is news; the same answer day after day is not.
    const previous = state.kv.get<string>(KEY_LAST_VERDICT)?.value ?? 'stay';
    if (comparison.verdict === previous) return 0;
    state.kv.set(KEY_LAST_VERDICT, comparison.verdict, now.toISOString());
    const alert = energyAlert(comparison);
    if (!alert) return 0;
    // One alert per kind of news per month, however often the verdict flips back and forth.
    const key = `energy:${comparison.verdict}:${today.slice(0, 7)}`;
    return (await sendOnce(key, { ...alert, url: '/renewals/energy', memberIds: renewals.adultIds() }, now)) ? 1 : 0;
  }

  /** Run today's reminders if they are due and have not been done. Safe to call as often as you like. */
  return async function runDailyReminders(): Promise<DailyRunResult> {
    const now = state.now();
    const tz = safeTimezone(app.settings.get().timezone);
    const today = localDate(tz, now);
    if (running || state.closed || localTime(tz, now) < DAILY_RUN_TIME) return { ran: false, sent: 0 };
    if (state.kv.get<string>(KEY_LAST_RUN)?.value === today) return { ran: false, sent: 0 };
    running = true;
    try {
      let sent = 0;
      try {
        sent += await renewalReminders(now);
      } catch (err) {
        app.log.error({ err }, 'renewals: reminder run failed');
      }
      try {
        sent += await energyReminder(now, today);
      } catch (err) {
        app.log.error({ err }, 'renewals: energy check failed');
      }
      if (!state.closed) {
        state.kv.set(KEY_LAST_RUN, today, now.toISOString());
        q.prune.run(new Date(now.getTime() - 400 * 86_400_000).toISOString());
      }
      return { ran: true, sent };
    } finally {
      running = false;
    }
  };
}
