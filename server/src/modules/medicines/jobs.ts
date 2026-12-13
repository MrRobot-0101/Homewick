/**
 * Medicine reminders, through the notifications module (kind `medicine`, switch `medicineReminders`):
 *   - at each scheduled time, one reminder per person and time        → the person and everyone who looks after them
 *   - once, `followUpMinutes` later (default 30), if still not logged   → the same people; never again after that
 *   - "running low", once when stock falls to the line (sent when the dose is logged, see routes.ts), then
 *     quiet until a refill tops it up                                  → the grown-ups who look after it
 * The words never name the medicine unless the person (or, for a child, a grown-up) switched on
 * "Show medicine names in notifications". Every reminder carries a `dedupeKey`, so running the job again (or
 * twice at once) never repeats one; a moment missed while the server was off is caught up for two hours at most.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, Member, MedicineSettings } from '@homewick/shared';
import { CATCH_UP_MINUTES, listText, minutesOf, possessive } from './logic.js';
import { isGrownUp, type MedicineRow, type MedicineStore } from './store.js';

export interface Notice {
  title: string;
  body: string;
  url: string;
  memberIds: ID[];
  dedupeKey: string;
}

const URL = '/medicines';
const capitalise = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** What a medicine is called in a notification: its name only when the person opted in. */
const named = (settings: MedicineSettings, rows: Pick<MedicineRow, 'name'>[]): string | null =>
  settings.showNamesInNotifications ? listText([...new Set(rows.map((r) => r.name))]) : null;

/** "your" when the reminder goes to the person alone (as the settings promise), else "Sam's". */
const whose = (member: Member, to: ID[]): string => (to.length === 1 && to[0] === member.id ? 'your' : possessive(member.name));

export function dueNotice(member: Member, settings: MedicineSettings, rows: MedicineRow[], time: string, date: string, to: ID[]): Notice {
  const names = named(settings, rows);
  return {
    title: `Time for ${whose(member, to)} medicine`,
    body: names ? `${names}, due at ${time}.` : `Due at ${time}. Tick it off in Homewick when it's taken.`,
    url: URL,
    memberIds: to,
    dedupeKey: `medicines:due:${member.id}:${date}:${time}`,
  };
}

export function followUpNotice(member: Member, settings: MedicineSettings, rows: MedicineRow[], time: string, date: string, to: ID[]): Notice {
  const names = named(settings, rows);
  return {
    title: `A medicine hasn't been logged yet`,
    body: names ? `${capitalise(whose(member, to))} ${names}, due at ${time}.` : `${capitalise(whose(member, to))} medicine, due at ${time}. Tick it off as taken or skipped.`,
    url: URL,
    memberIds: to,
    dedupeKey: `medicines:late:${member.id}:${date}:${time}`,
  };
}

export function lowStockNotice(member: Member, settings: MedicineSettings, row: MedicineRow, left: number, to: ID[], doseId: ID): Notice {
  const names = named(settings, [row]);
  return {
    title: names ? `Running low on ${names}` : 'A medicine is running low',
    // Without the person's say-so the name stays off the lock screen, so say where to find it.
    body: `${capitalise(whose(member, to))} medicine: ${left === 0 ? 'none' : `only ${left}`} left. Time to get a refill.${names ? '' : ' Open Medicines to see which one.'}`,
    url: URL,
    memberIds: to,
    dedupeKey: `medicines:low-stock:${doseId}`,
  };
}

/** The grown-ups who look after this person's medicines (the person too, when a grown-up). */
export const carersOf = (store: MedicineStore, member: Member): ID[] =>
  store.audience(member).filter((id) => {
    const m = store.memberById(id);
    return m !== null && isGrownUp(m.role);
  });

export function createMedicineJobs(app: FastifyInstance, store: MedicineStore) {
  /** Keys already handed to `notify` by this process, so the minute job does not call it sixty times an hour. */
  const sent = new Set<string>();
  let sentFor = '';
  let running = false;

  /** Run every check once. Returns how many reminders were sent for the first time by this process. */
  return async function run(): Promise<number> {
    const notify = app.services.notify;
    // A switched-off area reminds nobody (the scheduler skips it too; this covers a run by hand).
    if (!notify || running || !app.moduleEnabled('medicines')) return 0;
    running = true;
    let count = 0;
    try {
      const today = store.today();
      const now = minutesOf(store.nowTime());
      if (sentFor !== today) {
        sent.clear();
        sentFor = today;
      }
      const send = async (n: Notice): Promise<void> => {
        if (sent.has(n.dedupeKey) || !n.memberIds.length) return;
        sent.add(n.dedupeKey);
        await notify.send({ kind: 'medicine', title: n.title, body: n.body, url: n.url, memberIds: n.memberIds, dedupeKey: n.dedupeKey });
        count++;
      };

      // One reminder per person and time, however many medicines fall at that time.
      const groups = new Map<string, { member: Member; settings: MedicineSettings; time: string; all: MedicineRow[]; open: MedicineRow[] }>();
      for (const d of store.dueToday()) {
        const key = `${d.member.id}|${d.time}`;
        const g = groups.get(key) ?? { member: d.member, settings: d.settings, time: d.time, all: [], open: [] };
        g.all.push(d.row);
        if (!d.logged) g.open.push(d.row);
        groups.set(key, g);
      }
      for (const g of groups.values()) {
        if (!g.open.length) continue;
        const late = now - minutesOf(g.time);
        const to = store.audience(g.member);
        if (late >= 0 && late < g.settings.followUpMinutes && late <= CATCH_UP_MINUTES) {
          await send(dueNotice(g.member, g.settings, g.open, g.time, today, to));
        } else if (late >= g.settings.followUpMinutes && late <= g.settings.followUpMinutes + CATCH_UP_MINUTES) {
          await send(followUpNotice(g.member, g.settings, g.open, g.time, today, to));
        }
      }
    } catch (err) {
      app.log.error({ err }, 'medicines: reminder job failed');
    } finally {
      running = false;
    }
    return count;
  };
}
