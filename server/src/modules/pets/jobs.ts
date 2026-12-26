/**
 * Time-of-day nudges for the pets module (date-based reminders are sent by core from the agenda):
 *   - a meal still not marked 30 minutes after its time            → everyone
 *   - a timed dose at its time, and once more if an hour goes by   → whoever usually gives it, else the grown-ups
 *   - a date-based dose (flea, worming) left two or more days late → the same people, once
 *   - a walk coming up in the next quarter of an hour              → the walker
 * Every nudge carries a `dedupeKey`, so running the job again (or twice at once) never repeats one.
 */
import type { FastifyInstance } from 'fastify';
import type { ID } from '@homewick/shared';
import type { NotificationAbout } from '../../core/notification-subjects.js';
import { FEED_LATE_MINUTES, LATE_MINUTES, chaseAfter, daysBetween, listText, minutesOf } from './logic.js';
import { SYSTEM_VIEWER, type PetStore } from './store.js';
import { doseAbout, endOfDay, mealAbout, overdueAbout, walkAbout } from './subjects.js';

/** A nudge whose moment was missed (server off) is still sent up to this many minutes late — after that it would only confuse. */
export const CATCH_UP_MINUTES = 120;
/** How long before a walk its walker is reminded. */
export const WALK_LEAD_MINUTES = 15;
/** Overdue date-based doses: nudge once, from this many days late, from this time of day. */
export const OVERDUE_AFTER_DAYS = 2;
export const OVERDUE_FROM_TIME = '09:00';

export function createPetJobs(app: FastifyInstance, store: PetStore) {
  /** Keys already handed to `notify` by this process, so the minute job does not call it sixty times an hour. */
  const sent = new Set<string>();
  let sentFor = '';
  let running = false;

  /** Run every check once. Returns how many nudges were sent for the first time by this process. */
  return async function run(): Promise<number> {
    const notify = app.services.notify;
    if (!notify || running) return 0;
    running = true;
    let count = 0;
    try {
      const today = store.today();
      const now = minutesOf(store.nowTime());
      if (sentFor !== today) {
        sent.clear();
        sentFor = today;
      }
      const adults = store.adultIds();
      const send = async (key: string, input: { title: string; body: string; url: string; memberIds?: ID[]; about: NotificationAbout; expiresAt?: string }): Promise<void> => {
        if (sent.has(key)) return;
        sent.add(key);
        await notify.send({ kind: 'pet', ...input, dedupeKey: key });
        count++;
      };

      for (const f of store.feedsOn(today, SYSTEM_VIEWER)) {
        const late = now - minutesOf(f.time);
        const chase = chaseAfter(f.time, FEED_LATE_MINUTES);
        if (f.state === 'fed' || late < chase || late > chase + CATCH_UP_MINUTES) continue;
        await send(`pets:feed:${f.petId}:${f.mealId}:${today}`, {
          title: `${f.petEmoji} Has ${f.petName} been fed?`,
          body: `${f.name} (${f.time}) has not been marked as fed yet.`,
          url: '/pets',
          about: mealAbout(f.mealId, today),
          expiresAt: endOfDay(store, today),
        });
      }

      for (const d of store.dosesToday(SYSTEM_VIEWER)) {
        if (d.state === 'given') continue;
        const to = d.giverId ? [d.giverId] : adults;
        if (!to.length) continue;
        const what = [d.dose, d.instructions].filter(Boolean).join(' · ');
        if (d.time) {
          const late = now - minutesOf(d.time);
          const chase = chaseAfter(d.time, LATE_MINUTES);
          if (late >= 0 && late < chase) {
            await send(`pets:dose:${d.medicationId}:${today}:${d.time}`, {
              title: `💊 Time for ${d.petName}'s ${d.name}`,
              body: what || `Due at ${d.time}.`,
              url: `/pets/${d.petId}/medication`,
              memberIds: to,
              about: doseAbout(d.medicationId, today, d.time),
              expiresAt: endOfDay(store, today),
            });
          } else if (late >= chase && late <= chase + CATCH_UP_MINUTES) {
            // An hour on and still not ticked: tell all the grown-ups, not only the usual giver.
            await send(`pets:dose-late:${d.medicationId}:${today}:${d.time}`, {
              title: `💊 ${d.petName}'s ${d.time} ${d.name} has not been marked`,
              body: what ? `${what}. Tick it off once it has been given.` : 'Tick it off once it has been given.',
              url: `/pets/${d.petId}/medication`,
              memberIds: [...new Set([...to, ...adults])],
              // The same about as the first reminder: this one replaces it, and both go when the dose is given.
              about: doseAbout(d.medicationId, today, d.time),
              expiresAt: endOfDay(store, today),
            });
          }
        } else if (d.state === 'overdue' && store.nowTime() >= OVERDUE_FROM_TIME) {
          const days = daysBetween(d.date, today);
          if (days < OVERDUE_AFTER_DAYS) continue;
          await send(`pets:dose-overdue:${d.medicationId}:${d.date}`, {
            title: `💊 ${d.petName}'s ${d.name} is overdue`,
            body: `It was due ${days} days ago${what ? ` — ${what}` : ''}.`,
            url: `/pets/${d.petId}/medication`,
            memberIds: to,
            // About the date it fell due: a dose given since then moves that on, and the notice goes.
            about: overdueAbout(d.medicationId, d.date),
          });
        }
      }

      // One reminder per walker per slot, naming every dog they are taking.
      const groups = new Map<string, { walkerId: ID; slotId: ID; slotName: string; time: string; pets: string[] }>();
      for (const w of store.walksOn(today, SYSTEM_VIEWER)) {
        if (w.state !== 'upcoming' || !w.walkerId || !w.slotId) continue;
        const lead = minutesOf(w.time) - now;
        if (lead <= 0 || lead > WALK_LEAD_MINUTES) continue;
        const key = `pets:walk:${today}:${w.slotId}:${w.walkerId}`;
        const g = groups.get(key);
        if (g) g.pets.push(w.petName);
        else groups.set(key, { walkerId: w.walkerId, slotId: w.slotId, slotName: w.slotName, time: w.time, pets: [w.petName] });
      }
      for (const [key, g] of groups) {
        await send(key, {
          title: `🐾 Walk time soon`,
          body: `Your turn to walk ${listText(g.pets)} at ${g.time} (${g.slotName.toLowerCase()}).`,
          url: '/pets',
          memberIds: [g.walkerId],
          about: walkAbout(g.slotId, today, g.walkerId),
          expiresAt: endOfDay(store, today),
        });
      }
    } catch (err) {
      app.log.error({ err }, 'pets: reminder job failed');
    } finally {
      running = false;
    }
    return count;
  };
}
