/**
 * The calendar's part in the household platform: activity lines, Recently deleted and search.
 * Events are for the whole family, so none of these are hidden from anyone; putting back has the rules of deleting.
 */
import type { FastifyInstance } from 'fastify';
import { mayDeleteEvent, type SearchHit, type SessionRole, type ID } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { whoDid } from '../../core/platform/names.js';
import { forbidden, httpError, localDate } from '../../core/util.js';
import { floatOf, fromFloatOf, occurrencesOf, startFloatOf, zoneOf } from './occurrences.js';
import { shiftUntilTime, withReadBudget } from './recurrence.js';
import type { EventRecord, Store } from './store.js';
import type { LocalEventChange } from './hooks.js';
import { DAY, parseRange, toIso } from './time.js';

export const EVENT_TRASH_TYPE = 'calendar.event';
/** Dates taken out of a repeating event ("just this one" or "this and following"). */
export const DATES_TRASH_TYPE = 'calendar.dates';

interface DatesSnapshot {
  eventId: string;
  title: string;
  which: 'one' | 'following';
  /** The first date taken out (same format as the event's start). */
  from: string;
  /** The series' rule and excluded dates before the change. */
  rrule: string | null;
  exdates: string[];
  /** Dates that had been changed on their own and went with it. */
  detached: EventRecord[];
}

interface EventSnapshot {
  event: EventRecord;
  /** Dates of the series that had been changed on their own. */
  detached: EventRecord[];
  /** Changed dates that stayed on the calendar when the series went, to be tied to it again. */
  released?: { id: string; seriesStart: string | null }[];
}

export function calendarPlatform(app: FastifyInstance, store: Store, emit: (changes: LocalEventChange[]) => void) {
  const tz = () => app.settings.get().timezone;

  /** "Sat 12 Dec" or "Sat 12 Dec, 18:30". */
  function when(e: Pick<EventRecord, 'allDay' | 'start' | 'end'>): string {
    const s = app.settings.get();
    if (e.allDay) {
      const fmt = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
      const first = fmt.format(new Date(`${e.start}T00:00:00Z`));
      return e.end === e.start ? first : `${first} – ${fmt.format(new Date(`${e.end}T00:00:00Z`))}`;
    }
    return new Intl.DateTimeFormat('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: s.timeFormat === '12h',
      timeZone: s.timezone,
    }).format(new Date(e.start));
  }

  const dayOf = (e: Pick<EventRecord, 'allDay' | 'start'>): string => (e.allDay ? e.start : localDate(tz(), new Date(e.start)));
  const urlOf = (e: EventRecord): string => {
    const day = dayOf(e);
    const today = localDate(tz());
    // A repeating event opens on today, where the calendar picks its next date.
    return `/calendar?date=${e.rrule && day < today ? today : day}&event=${encodeURIComponent(e.id)}`;
  };

  const record = (actor: Actor, action: string, e: EventRecord, summary: string, changes?: { field: string; from: string | null; to: string | null }[]) =>
    app.services.activity?.record({ module: 'calendar', action, recordType: EVENT_TRASH_TYPE, recordId: e.id, summary, changes, url: action === 'deleted' ? null : urlOf(e), actor });

  /** A category deleted since the snapshot was taken is left off. */
  const fix = (e: EventRecord): EventRecord => ({ ...e, categoryId: e.categoryId && store.category(e.categoryId) ? e.categoryId : null });

  /*
   * Putting back follows the rule for deleting: a child brings back only what they could have deleted themselves (what
   * they made or are named on), and nothing with a group booking when the event itself went.
   */
  type Viewer = { role: SessionRole; memberId: ID | null };
  const mayPutBack = (viewer: Viewer, records: EventRecord[]): boolean =>
    viewer.role !== 'child' || records.every((e) => mayDeleteEvent(e, viewer));
  const someChildMay = (records: EventRecord[]): boolean =>
    app.listMembers().some((m) => m.role === 'child' && mayPutBack({ role: 'child', memberId: m.id }, records));
  const onlyGrownUps = () => forbidden('Only a grown-up can put this back');

  /* Recently deleted: a whole event (and the dates of it that had been changed on their own) comes back as it was. */
  app.services.trash?.handler(EVENT_TRASH_TYPE, {
    module: 'calendar',
    restore(snapshot, viewer) {
      const s = snapshot as EventSnapshot;
      if (!s?.event?.id) throw httpError(409, 'broken', 'This event can’t be put back');
      const records = [s.event, ...(s.detached ?? [])];
      if (!mayPutBack(viewer, records) || (viewer.role === 'child' && records.some((e) => e.booking))) throw onlyGrownUps();
      for (const e of [s.event, ...(s.detached ?? [])]) {
        if (store.event(e.id)) throw httpError(409, 'already_exists', `“${s.event.title}” is already on the calendar`);
      }
      const household = tz();
      const restored = [fix(s.event), ...(s.detached ?? []).map(fix)];
      for (const e of restored) store.saveEvent(e, household);
      for (const r of s.released ?? []) {
        const e = store.event(r.id);
        if (e && !e.seriesId) store.saveEvent({ ...e, seriesId: s.event.id, seriesStart: r.seriesStart }, household);
      }
      // Told after the restore has been committed, as a brand-new event (Google sync puts it back there too).
      queueMicrotask(() => {
        emit(restored.map((event, i): LocalEventChange => (i === 0 ? { kind: 'saved', event, previous: null } : { kind: 'saved', event, previous: null, parentId: s.event.id })));
        app.bus.publish('events');
      });
    },
  });

    /* Recently deleted: dates taken out of a series come back into it (the series itself must still be there). */
  app.services.trash?.handler(DATES_TRASH_TYPE, {
    module: 'calendar',
    restore(snapshot, viewer) {
      const s = snapshot as DatesSnapshot;
      if (!s?.eventId || !s.from) throw httpError(409, 'broken', 'These dates can’t be put back');
      const current = store.event(s.eventId);
      if (!current) throw httpError(409, 'series_gone', `“${s.title}” itself has been deleted. Put that back first.`);
      const detachedThen = s.detached ?? [];
      if (!mayPutBack(viewer, [current, ...detachedThen]) || (viewer.role === 'child' && detachedThen.some((e) => e.booking))) throw onlyGrownUps();
      const household = tz();

      // The series may have been moved to another time since: the same days are meant, at the time it has now.
      const timeOfDay = (float: number): number => ((float % DAY) + DAY) % DAY;
      const floatWas = (x: string): number => floatOf({ allDay: !x.includes('T'), tz: current.tz }, x, household);
      const newTime = timeOfDay(startFloatOf(current, household));
      const nowAt = (x: string): string => fromFloatOf(current, floatWas(x) - timeOfDay(floatWas(x)) + newTime, household);
      const dayOfDate = (x: string): string => (x.includes('T') ? localDate(zoneOf(current, household), new Date(x)) : x);

      const from = nowAt(s.from);
      const before = (x: string) => (current.allDay ? x < from : Date.parse(x) < Date.parse(from));
      let exdates: string[];
      if (s.which === 'one') {
        let back = current.exdates.filter((x) => x === s.from);
        if (back.length === 0) back = current.exdates.filter((x) => dayOfDate(x) === dayOfDate(s.from));
        if (back.length === 0 && !(s.detached ?? []).length) {
          throw httpError(409, 'dates_changed', `“${s.title}” has changed since, so this date can’t be put back.`);
        }
        exdates = current.exdates.filter((x) => !back.includes(x));
      } else {
        exdates = [...new Set([...current.exdates.filter(before), ...(s.exdates ?? []).map(nowAt).filter((x) => !before(x))])].sort();
      }
      const next: EventRecord = {
        ...current,
        exdates,
        rrule: s.which === 'following' && s.rrule ? shiftUntilTime(s.rrule, floatWas(s.from), floatWas(from)) : current.rrule,
        updatedAt: toIso(Date.now()),
      };
      store.saveEvent(next, household);
      const detached = (s.detached ?? []).filter((d) => !store.event(d.id));
      for (const d of detached) store.saveEvent(fix(d), household);
      queueMicrotask(() => {
        emit([{ kind: 'saved', event: next, previous: current }, ...detached.map((event): LocalEventChange => ({ kind: 'saved', event, previous: null, parentId: current.id }))]);
        app.bus.publish('events');
      });
    },
  });

  /* Search: event titles and places (never descriptions). */
  const searchStmt = app.db.prepare(
    `SELECT * FROM calendar_events WHERE title LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\' ORDER BY start_ms DESC LIMIT 60`,
  );
  /*
   * A person's name ("Finn") also finds their upcoming events: the next 60 days, soonest first. (A repeating event's
   * end_ms is that of its last date, so series that have ended are left out here.)
   */
  const personStmt = app.db.prepare(
    `SELECT calendar_events.id FROM calendar_events, json_each(calendar_events.member_ids) AS m
     WHERE m.value = ? AND end_ms >= ? AND start_ms < ? ORDER BY start_ms LIMIT 500`,
  );

  /** These events in order of their next date in the next 60 days (those with none are left out), at most 20. */
  function soonest(ids: { id: string }[], now: number): { id: string }[] {
    const household = tz();
    const range = parseRange(household, new Date(now).toISOString(), new Date(now + 60 * DAY).toISOString(), true);
    const next: { id: string; at: number }[] = [];
    withReadBudget(() => {
      for (const { id } of ids) {
        const e = store.event(id);
        const first = e && occurrencesOf(e, range, household, 1)[0];
        if (first) next.push({ id, at: Date.parse(first.occurrenceStart) });
      }
    });
    return next.sort((a, b) => a.at - b.at).slice(0, 20);
  }

  app.services.search?.provider('calendar', (q) => {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = searchStmt.all(like, like) as { id: string }[];
    const word = q.trim().toLowerCase();
    const person = word.length >= 2 ? app.listMembers().find((m) => m.name.trim().toLowerCase() === word || m.name.trim().toLowerCase().split(/\s+/)[0] === word) : undefined;
    if (person) {
      const now = Date.now();
      const seen = new Set(rows.map((r) => r.id));
      for (const r of soonest(personStmt.all(person.id, now, now + 60 * DAY) as { id: string }[], now)) if (!seen.has(r.id)) rows.push(r);
    }
    const out: SearchHit[] = [];
    for (const row of rows) {
      const e = store.event(row.id);
      if (!e) continue;
      out.push({
        module: 'calendar',
        type: 'event',
        id: e.id,
        title: e.title,
        subtitle: [e.rrule ? `Repeats · from ${when(e)}` : when(e), e.location].filter(Boolean).join(' · '),
        url: urlOf(e),
        date: dayOf(e),
      });
    }
    return out;
  });

  return {
    created(actor: Actor, e: EventRecord) {
      record(actor, 'created', e, `${whoDid(app, actor)} added “${e.title}” to the calendar`, [{ field: 'When', from: null, to: when(e) }]);
    },
    updated(actor: Actor, before: EventRecord, after: EventRecord, note?: string) {
      const changes = [
        { field: 'Title', from: before.title, to: after.title },
        { field: 'When', from: when(before), to: when(after) },
        { field: 'Where', from: before.location || null, to: after.location || null },
      ].filter((c) => c.from !== c.to);
      record(actor, 'updated', after, `${whoDid(app, actor)} changed ${note ? `${note} of ` : ''}“${after.title}”`, changes);
    },
    /** Returns the Recently deleted id, for an Undo button. */
    deleted(actor: Actor, e: EventRecord, detached: EventRecord[], released: EventRecord[]): string | null {
      const snapshot: EventSnapshot = { event: e, detached, released: released.map(({ id, seriesStart }) => ({ id, seriesStart })) };
      const records = [e, ...detached];
      const childrenMayRestore = !records.some((r) => r.booking) && someChildMay(records);
      const trashId = app.services.trash?.put({ recordType: EVENT_TRASH_TYPE, recordId: e.id, title: e.title, snapshot, actor, childrenMayRestore }) ?? null;
      record(actor, 'deleted', e, `${whoDid(app, actor)} deleted “${e.title}” from the calendar`, [{ field: 'When', from: when(e), to: null }]);
      return trashId;
    },
    /** `before` is the series as it was; returns the Recently deleted id, for an Undo button. */
    removedDates(actor: Actor, before: EventRecord, which: 'one' | 'following', from: string, detached: EventRecord[]): string | null {
      const day = when({ allDay: before.allDay, start: from, end: from });
      const snapshot: DatesSnapshot = { eventId: before.id, title: before.title, which, from, rrule: before.rrule, exdates: before.exdates, detached };
      const trashId =
        app.services.trash?.put({
          recordType: DATES_TRASH_TYPE,
          recordId: `${before.id}:${from}`,
          title: which === 'one' ? `${before.title} (${day})` : `${before.title} (from ${day})`,
          snapshot,
          actor,
          childrenMayRestore: !detached.some((r) => r.booking) && someChildMay([before, ...detached]),
        }) ?? null;
      record(actor, 'updated', before, which === 'one' ? `${whoDid(app, actor)} removed ${day} from “${before.title}”` : `${whoDid(app, actor)} stopped “${before.title}” from ${day}`);
      return trashId;
    },
  };
}

export type CalendarPlatform = ReturnType<typeof calendarPlatform>;
