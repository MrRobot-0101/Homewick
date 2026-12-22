/**
 * What the pet notifications are about, for the notifications module (core/notification-subjects.ts):
 *   - `pet-meal`     a meal not yet marked as fed. "Fed" for whoever may tick it (children only where the pet allows it).
 *   - `pet-dose`     a timed dose, due or late. "Given", for that time and day only, for whoever may give it.
 *   - `pet-overdue`  a date-based dose two or more days late. "Given" (today) only where that is a plain right answer.
 *   - `pet-walk`     a walker's turn (or being put down for one). No button: it is sent before the walk.
 *   - `pet-stock`    a medicine running low. No button: a reorder needs a number.
 * Handlers only read. A button goes through the app's own routes (`markFed`, `giveDose`, `editAppointment`), so the vet's
 * limits, the double-dose guard and who may tick what all apply. A button is only ever for today, with the day and the
 * time written out, never "the next one".
 *
 * The household agenda's reminders (vet visits, vaccinations, date-based doses) end by themselves when the agenda stops
 * listing them; this file adds only their buttons: "Given" on the day a date-based dose is due, "Done" for a vet visit.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, IsoDate, Member, PetMedSchedule } from '@homewick/shared';
import { handleSubject, type NotificationAbout, type SubjectState } from '../../core/notification-subjects.js';
import { addDays, forbidden, httpError, zonedToUtc } from '../../core/util.js';
import { inCourse, nextDueDate } from './logic.js';
import type { PetActions } from './routes.js';
import { SYSTEM_VIEWER, isAdultViewer, mayTick, parseTimes, type DoseRow, type FeedRow, type MedRow, type PetRow, type PetStore, type Viewer } from './store.js';

/** The end of the local day a notice is for: after this it is out of date. */
export const endOfDay = (store: PetStore, date: IsoDate): string => zonedToUtc(store.tz(), addDays(date, 1), '00:00').toISOString();

export const mealAbout = (mealId: ID, date: IsoDate): NotificationAbout => ({ type: 'pet-meal', id: mealId, date });
export const doseAbout = (medId: ID, date: IsoDate, slot: string): NotificationAbout => ({ type: 'pet-dose', id: medId, date, slot });
export const overdueAbout = (medId: ID, dueDate: IsoDate): NotificationAbout => ({ type: 'pet-overdue', id: medId, date: dueDate });
export const walkAbout = (slotId: ID, date: IsoDate, walkerId: ID): NotificationAbout => ({ type: 'pet-walk', id: slotId, date, slot: walkerId });
export const stockAbout = (medId: ID): NotificationAbout => ({ type: 'pet-stock', id: medId });

export function registerSubjects(app: FastifyInstance, store: PetStore, actions: PetActions): void {
  const viewerFor = (id: ID): Viewer | null => {
    const me: Member | undefined = app.listMembers().find((m) => m.id === id);
    return me ? { role: me.role, memberId: me.id } : null;
  };
  const known = (id: ID | null): ID | null => (id && app.listMembers().some((m) => m.id === id) ? id : null);

  const petOf = (id: ID): PetRow | null => {
    const p = store.q.pet.get(id) as PetRow | undefined;
    return p && p.archived === 0 ? p : null;
  };
  const medOf = (id: ID): { med: MedRow; pet: PetRow } | null => {
    const med = store.q.med.get(id) as MedRow | undefined;
    const pet = med ? petOf(med.pet_id) : null;
    return med && pet && med.active === 1 ? { med, pet } : null;
  };
  /** A dose that asks how much was given cannot be given with one tap. */
  const asksQuantity = (m: MedRow): boolean => m.max_per_dose !== null && m.dose_quantity === null;
  const dated = (m: MedRow): boolean => m.schedule === 'every-n-days' || m.schedule === 'monthly';
  const timing = (m: MedRow) => ({ schedule: m.schedule as PetMedSchedule, intervalDays: m.interval_days, intervalMonths: m.interval_months, startDate: m.start_date, endDate: m.end_date });
  const counting = (medId: ID): DoseRow[] => store.q.countingDoses.all(medId) as DoseRow[];
  const lastDated = (medId: ID): IsoDate | null => counting(medId).reduce<IsoDate | null>((best, d) => (best === null || d.date > best ? d.date : best), null);

  /** A day that has gone by is out of date; null while it is still the day. */
  function dayState(about: NotificationAbout): SubjectState | null {
    if (!about.date) return { open: true };
    const today = store.today();
    if (about.date < today) return { open: false, how: 'expired' };
    return null;
  }

  type Ask = (about: NotificationAbout, memberId: ID) => SubjectState;
  /**
   * The app's own checks are the last word, but a button is only ever run for something that is waiting for this person
   * right now and that they may do: the same question the notification was shown with, asked again at the press.
   */
  function mustOffer(req: FastifyRequest, about: NotificationAbout, action: 'fed' | 'given', ask: Ask): void {
    const memberId = req.auth?.memberId;
    if (!memberId || req.auth?.role === 'display') throw forbidden('Open Homewick on your own phone to do this');
    const now = ask(about, memberId);
    if (!now.open || !now.actions?.includes(action)) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
  }

  /* ───────────────────────────────── Meals ───────────────────────────────── */

  const mealState = (about: NotificationAbout, memberId: ID): SubjectState => {
    const early = dayState(about);
    if (early) return early;
    const meal = store.q.meal.get(about.id) as { id: ID; pet_id: ID; active: number } | undefined;
    const pet = meal ? petOf(meal.pet_id) : null;
    if (!meal || meal.active !== 1 || !pet) return { open: false, how: 'gone' };
    const fed = store.q.feed.get(meal.id, about.date!) as FeedRow | undefined;
    if (fed) return { open: false, how: 'done', by: known(fed.fed_by) };
    const viewer = viewerFor(memberId);
    return { open: true, actions: viewer && about.date === store.today() && mayTick(viewer, pet, 'feed') ? ['fed'] : [] };
  };
  handleSubject(app, 'pet-meal', {
    topics: ['pets'],
    state: (about, memberId) => mealState(about, memberId),
    act(req, about, action) {
      if (action !== 'fed') throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
      mustOffer(req, about, 'fed', mealState);
      // The day the notice was for, written out: never "today" as of whenever the button is pressed.
      return actions.markFed(req, about.id, { date: about.date });
    },
  });

  /* ───────────────────────────── Timed doses ───────────────────────────── */

  const doseState = (about: NotificationAbout, memberId: ID): SubjectState => {
    const early = dayState(about);
    if (early) return early;
    const found = medOf(about.id);
    const slot = about.slot;
    if (!found || !slot || found.med.schedule !== 'daily' || !inCourse({ startDate: found.med.start_date, endDate: found.med.end_date }, about.date!) || !parseTimes(found.med.times).includes(slot)) {
      return { open: false, how: 'gone' };
    }
    const given = counting(found.med.id).find((d) => d.date === about.date && d.slot_time === slot);
    if (given) return { open: false, how: 'done', by: known(given.given_by) };
    const viewer = viewerFor(memberId);
    const ok = viewer && about.date === store.today() && mayTick(viewer, found.pet, 'medicate') && !asksQuantity(found.med);
    return { open: true, actions: ok ? ['given'] : [] };
  };
  handleSubject(app, 'pet-dose', {
    topics: ['pets'],
    state: (about, memberId) => doseState(about, memberId),
    act(req, about, action) {
      if (action !== 'given' || !about.slot) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
      mustOffer(req, about, 'given', doseState);
      // That time on that day, named. Without a time the app would give "the next one", which may be another dose.
      return actions.giveDose(req, about.id, { time: about.slot, date: about.date });
    },
  });

  /* ──────────────────────────── Date-based doses ───────────────────────── */

  const overdueState = (about: NotificationAbout, memberId: ID): SubjectState => {
    const found = medOf(about.id);
    if (!found || !dated(found.med) || !about.date) return { open: false, how: 'gone' };
    const { med, pet } = found;
    const due = nextDueDate(timing(med), lastDated(med.id));
    if (due !== about.date) {
      // A dose since then moved the date on; anything else (the medicine was changed) is not a dose.
      const since = counting(med.id).filter((d) => d.date >= about.date!).at(-1);
      return since ? { open: false, how: 'done', by: known(since.given_by) } : { open: false, how: 'gone' };
    }
    const viewer = viewerFor(memberId);
    // "Given" records today. That is right for a dose that is due (or late) now; it is never offered for any other day.
    const ok = viewer && due <= store.today() && mayTick(viewer, pet, 'medicate') && !asksQuantity(med);
    return { open: true, actions: ok ? ['given'] : [] };
  };
  handleSubject(app, 'pet-overdue', {
    topics: ['pets'],
    state: (about, memberId) => overdueState(about, memberId),
    act(req, about, action) {
      if (action !== 'given') throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
      mustOffer(req, about, 'given', overdueState);
      // Today, named, and no time: a date-based dose has none. The app's own "already had this dose" window still applies.
      return actions.giveDose(req, about.id, { date: store.today() });
    },
  });

  /* ─────────────────────────────────── Walks ───────────────────────────── */

  handleSubject(app, 'pet-walk', {
    topics: ['pets'],
    state(about, memberId): SubjectState {
      const early = dayState(about);
      if (early) return early;
      // Every dog this person is walking in that slot on that day. None left (handed on, rota changed, walking
      // switched off, slot removed) and it is no longer theirs.
      const rows = store.walksOn(about.date!, SYSTEM_VIEWER).filter((w) => w.slotId === about.id && w.walkerId === about.slot);
      if (!rows.length || memberId !== about.slot) return { open: false, how: 'gone' };
      if (rows.every((w) => w.walk)) return { open: false, how: 'done', by: known(rows.map((w) => w.walk!.walkedBy).find((b) => b !== null) ?? null) };
      return { open: true };
    },
  });

  /* ─────────────────────────────────── Stock ───────────────────────────── */

  handleSubject(app, 'pet-stock', {
    topics: ['pets'],
    state(about, memberId): SubjectState {
      const found = medOf(about.id);
      const viewer = viewerFor(memberId);
      if (!found || !viewer || !isAdultViewer(viewer)) return { open: false, how: 'gone' };
      const { stock, low_stock_at: line } = found.med;
      return stock !== null && line !== null && stock <= line ? { open: true } : { open: false, how: 'done' };
    },
  });

  /* ───────────────────── Buttons on the household agenda ───────────────── */

  /** `medication:<medId>:<date>` or `appointment:<apptId>`. */
  const parts = (id: string): string[] => id.split(':');
  const agendaOffer = (item: { id: string; date: IsoDate; time?: string | null }, memberId: ID): { action: 'given' | 'done'; target: ID } | null => {
    const viewer = viewerFor(memberId);
    if (!viewer) return null;
    const [kind, target] = parts(item.id);
    const today = store.today();
    if (kind === 'medication' && target) {
      // A date-based dose, on the day it is due. (A day early or late is the overdue reminder's business.)
      const found = medOf(target);
      if (!found || !dated(found.med) || item.date !== today || !mayTick(viewer, found.pet, 'medicate') || asksQuantity(found.med)) return null;
      return { action: 'given', target };
    }
    if (kind === 'appointment' && target) {
      // Ticking a visit off is a grown-up's job (as in the app), once the day has come, and not before a timed visit.
      const a = store.q.appointment.get(target) as { done: number } | undefined;
      if (!a || a.done === 1 || !isAdultViewer(viewer) || item.date > today) return null;
      if (item.date === today && item.time && item.time > store.nowTime()) return null;
      return { action: 'done', target };
    }
    return null;
  };

  app.registry.agendaActions('pets', {
    route: (item) => (parts(item.id)[0] === 'appointment' ? '/api/pets/appointments/x' : '/api/pets/medications/x/given'),
    actions: (item, memberId) => {
      const offer = agendaOffer(item, memberId);
      return offer ? [offer.action] : [];
    },
    act(req, item, action) {
      const memberId = req.auth?.memberId;
      const offer = memberId && req.auth?.role !== 'display' ? agendaOffer(item, memberId) : null;
      if (!offer || offer.action !== action) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
      if (action === 'given') return actions.giveDose(req, offer.target, { date: store.today() });
      return actions.oneAtATime(offer.target, () => actions.editAppointment(req, offer.target, { done: true }));
    },
  });
}
