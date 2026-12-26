/**
 * What the medicine notifications are about, for the notifications module (core/notification-subjects.ts):
 *   - `medicine-slot`  one person's time of day, covering every medicine they take then. It stays while any is not logged.
 *   - `medicine-dose`  one medicine at one time, sent when it was the only one still open. Its "Taken" button is offered
 *                      only while that is still true, and only to someone who may log it.
 *   - `medicine-stock` "running low": stays while the stock is at or below the line.
 * The handlers only read. Nothing here names a medicine, and a "Taken" tap goes through the app's own `logDose`, so the
 * minimum gap, the daily most, the double tap, "already logged", paused and "not a day it is taken" all still apply.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID, IsoDate, Member } from '@homewick/shared';
import { handleSubject, type NotificationAbout, type SubjectState } from '../../core/notification-subjects.js';
import { httpError, zonedToUtc, addDays } from '../../core/util.js';
import type { MedicineLogging } from './routes.js';
import type { DoseRow, MedicineStore, Viewer } from './store.js';

/** The end of the local day a notice is for: after this it is out of date. */
export const endOfDay = (store: MedicineStore, date: IsoDate): string => zonedToUtc(store.tz(), addDays(date, 1), '00:00').toISOString();

export const doseAbout = (medicineId: ID, date: IsoDate, slot: string): NotificationAbout => ({ type: 'medicine-dose', id: medicineId, date, slot });
export const slotAbout = (memberId: ID, date: IsoDate, slot: string): NotificationAbout => ({ type: 'medicine-slot', id: memberId, date, slot });
export const stockAbout = (medicineId: ID): NotificationAbout => ({ type: 'medicine-stock', id: medicineId });

export function registerSubjects(app: FastifyInstance, store: MedicineStore, logging: MedicineLogging): void {
  const viewerFor = (id: ID): { me: Member; viewer: Viewer } | null => {
    const me = store.memberById(id);
    return me ? { me, viewer: { role: me.role, memberId: me.id } } : null;
  };

  /** Today's scheduled doses, read once per round of questions. */
  const dueToday = (cache?: Map<string, unknown>): ReturnType<MedicineStore['dueToday']> => {
    const cached = cache?.get('medicines:due') as ReturnType<MedicineStore['dueToday']> | undefined;
    if (cached) return cached;
    const fresh = store.dueToday();
    cache?.set('medicines:due', fresh);
    return fresh;
  };
  /** The doses at this time that the viewer may see (all of them when nobody is asking). */
  const at = (memberId: ID, slot: string, viewer: Viewer | null, cache?: Map<string, unknown>) =>
    dueToday(cache).filter((d) => d.member.id === memberId && d.time === slot && (!viewer || store.canSeeMedicine(viewer, d.member, d.row)));

  /** Who logged the dose (or doses) at this time, as far as is known. */
  function loggedBy(memberId: ID, slot: string, medicineId?: ID): ID | null {
    const logs = (store.q.dayLogs.all(store.today()) as DoseRow[]).filter((d) => d.member_id === memberId && d.slot === slot && (!medicineId || d.medicine_id === medicineId));
    const by = logs.at(-1)?.logged_by ?? null;
    return by && store.memberById(by) ? by : null;
  }

  /** A day other than today is out of date; a day still to come cannot have been sent yet, so say nothing. */
  const dayState = (about: NotificationAbout): SubjectState | null => {
    if (!about.date || !about.slot) return { open: true };
    const today = store.today();
    if (about.date < today) return { open: false, how: 'expired' };
    return about.date > today ? { open: true } : null;
  };

  handleSubject(app, 'medicine-slot', {
    topics: ['medicines'],
    state(about, memberId, cache): SubjectState {
      const early = dayState(about);
      if (early) return early;
      const owner = store.memberById(about.id);
      const who = viewerFor(memberId);
      if (!owner || !who || !store.canSee(who.viewer, owner)) return { open: false, how: 'gone' };
      const rows = at(owner.id, about.slot!, who.viewer, cache);
      // Nothing is scheduled then any more (paused, deleted, times changed): there is nothing left to take.
      if (!rows.length) return { open: false, how: 'gone' };
      if (rows.some((d) => !d.logged)) return { open: true };
      return { open: false, how: 'done', by: loggedBy(owner.id, about.slot!) };
    },
  });

  handleSubject(app, 'medicine-dose', {
    topics: ['medicines'],
    state(about, memberId, cache): SubjectState {
      const early = dayState(about);
      if (early) return early;
      const row = store.medicineRow(about.id);
      const owner = row ? store.memberById(row.member_id) : null;
      const who = viewerFor(memberId);
      if (!row || !owner || !who || !store.canSeeMedicine(who.viewer, owner, row)) return { open: false, how: 'gone' };
      const rows = at(owner.id, about.slot!, who.viewer, cache);
      const mine = rows.find((d) => d.row.id === row.id);
      if (!mine) return { open: false, how: 'gone' };
      if (mine.logged) return { open: false, how: 'done', by: loggedBy(owner.id, about.slot!, row.id) };
      // One tap is one dose only while it is the only one waiting at that time, and only for someone who may log it.
      const alone = rows.filter((d) => !d.logged).length === 1;
      return { open: true, actions: alone && store.canLog(who.viewer, owner, row) ? ['taken'] : [] };
    },
    act(req: FastifyRequest, about, action) {
      if (action !== 'taken' || !about.date || !about.slot) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
      const { date, slot } = about;
      // Queued like a tap in the app, and looked at again once it is this one's turn: another medicine may have been
      // added at that time, or this one logged, since the button was shown.
      return logging.oneAtATime(about.id, async () => {
        const row = store.medicineRow(about.id);
        if (!row) throw httpError(409, 'no_action', 'Open Homewick to deal with this one');
        const asking = req.auth?.memberId ? viewerFor(req.auth.memberId) : null;
        const others = at(row.member_id, slot, asking?.viewer ?? null).filter((d) => !d.logged && d.row.id !== row.id);
        if (others.length) throw httpError(409, 'no_action', 'More than one medicine is waiting now. Open Homewick to log them');
        // Exactly that dose, at the moment of the tap, for that day only.
        return logging.logDose(req, about.id, { status: 'taken', time: slot }, date);
      });
    },
  });

  handleSubject(app, 'medicine-stock', {
    topics: ['medicines'],
    state(about, memberId): SubjectState {
      const row = store.medicineRow(about.id);
      const owner = row ? store.memberById(row.member_id) : null;
      const who = viewerFor(memberId);
      if (!row || !owner || !who || row.active !== 1 || !store.canManage(who.viewer, owner, row)) return { open: false, how: 'gone' };
      const low = row.stock !== null && row.low_stock_at !== null && row.stock <= row.low_stock_at;
      return low ? { open: true } : { open: false, how: 'done' };
    },
  });
}
