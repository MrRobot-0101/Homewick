/**
 * The calendar's part in the household platform: activity lines, Recently deleted and search.
 * Events are for the whole family, so none of these carry restrictions.
 */
import type { FastifyInstance } from 'fastify';
import type { SearchHit } from '@homewick/shared';
import type { Actor } from '../../core/types.js';
import { whoDid } from '../../core/platform/names.js';
import { httpError, localDate } from '../../core/util.js';
import type { EventRecord, Store } from './store.js';
import type { LocalEventChange } from './hooks.js';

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

  /* Recently deleted: a whole event (and the dates of it that had been changed on their own) comes back as it was. */
  app.services.trash?.handler(EVENT_TRASH_TYPE, {
    module: 'calendar',
    restore(snapshot) {
      const s = snapshot as EventSnapshot;
      if (!s?.event?.id) throw httpError(409, 'broken', 'This event can’t be put back');
      for (const e of [s.event, ...(s.detached ?? [])]) {
        if (store.event(e.id)) throw httpError(409, 'already_exists', `“${s.event.title}” is already on the calendar`);
      }
      const household = tz();
      const fix = (e: EventRecord): EventRecord => ({ ...e, categoryId: e.categoryId && store.category(e.categoryId) ? e.categoryId : null });
      const restored = [fix(s.event), ...(s.detached ?? []).map(fix)];
      for (const e of restored) store.saveEvent(e, household);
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
    restore(snapshot) {
      const s = snapshot as DatesSnapshot;
      if (!s?.eventId || !s.from) throw httpError(409, 'broken', 'These dates can’t be put back');
      const current = store.event(s.eventId);
      if (!current) throw httpError(409, 'series_gone', `“${s.title}” itself has been deleted. Put that back first.`);
      const before = (x: string) => (current.allDay ? x < s.from : Date.parse(x) < Date.parse(s.from));
      const next: EventRecord = {
        ...current,
        exdates: s.which === 'one' ? current.exdates.filter((x) => x !== s.from) : [...new Set([...current.exdates.filter(before), ...(s.exdates ?? []).filter((x) => !before(x))])].sort(),
        rrule: s.which === 'following' && s.rrule ? s.rrule : current.rrule,
        updatedAt: new Date().toISOString(),
      };
      const household = tz();
      store.saveEvent(next, household);
      const detached = (s.detached ?? []).filter((d) => !store.event(d.id));
      for (const d of detached) store.saveEvent(d, household);
      queueMicrotask(() => {
        emit([{ kind: 'saved', event: next, previous: current }, ...detached.map((event): LocalEventChange => ({ kind: 'saved', event, previous: null, parentId: current.id }))]);
        app.bus.publish('events');
      });
    },
  });

  /* Search: event titles and places (never descriptions). */
  const searchStmt = app.db.prepare(
    `SELECT * FROM calendar_events WHERE (title LIKE ? ESCAPE '\\' OR location LIKE ? ESCAPE '\\') AND series_id IS NULL ORDER BY start_ms DESC LIMIT 60`,
  );
  /* A person's name ("Finn") also finds their upcoming events: the next 60 days, soonest first. */
  const personStmt = app.db.prepare(
    `SELECT calendar_events.id FROM calendar_events, json_each(calendar_events.member_ids) AS m
     WHERE m.value = ? AND series_id IS NULL AND (rrule IS NOT NULL OR (end_ms >= ? AND start_ms < ?)) ORDER BY start_ms LIMIT 20`,
  );
  app.services.search?.provider('calendar', (q) => {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = searchStmt.all(like, like) as { id: string }[];
    const word = q.trim().toLowerCase();
    const person = word.length >= 2 ? app.listMembers().find((m) => m.name.trim().toLowerCase() === word || m.name.trim().toLowerCase().split(/\s+/)[0] === word) : undefined;
    if (person) {
      const now = Date.now();
      const seen = new Set(rows.map((r) => r.id));
      for (const r of personStmt.all(person.id, now, now + 60 * 86_400_000) as { id: string }[]) if (!seen.has(r.id)) rows.push(r);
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
    deleted(actor: Actor, e: EventRecord, detached: EventRecord[]): string | null {
      const trashId = app.services.trash?.put({ recordType: EVENT_TRASH_TYPE, recordId: e.id, title: e.title, snapshot: { event: e, detached } satisfies EventSnapshot, actor, childrenMayRestore: true }) ?? null;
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
          childrenMayRestore: true,
        }) ?? null;
      record(actor, 'updated', before, which === 'one' ? `${whoDid(app, actor)} removed ${day} from “${before.title}”` : `${whoDid(app, actor)} stopped “${before.title}” from ${day}`);
      return trashId;
    },
  };
}

export type CalendarPlatform = ReturnType<typeof calendarPlatform>;
