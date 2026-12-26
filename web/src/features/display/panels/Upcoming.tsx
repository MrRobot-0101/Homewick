import { useLayoutEffect, useMemo, useRef, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import { format, getDay, parseISO } from 'date-fns';
import { Star } from 'lucide-react';
import clsx from 'clsx';
import type { AgendaItem, EventOccurrence, Holiday, IsoDate } from '@homewick/shared';
import { useCategories, useTimeFormatter } from '../../../lib/hooks';
import { agendaExtras } from '../agenda';
import { daysUntilText } from '../eventText';
import { hasTouch } from '../../auth/PinPad';
import { useFitSteps } from '../fit';
import { useOpenEvent } from '../openEvent';
import { addDaysIso, coversWholeDay, minutesAt, occDays, occEnd, occStart, occursOn, parseHm, sortForDay, useZone } from '../time';
import { EventDetails, OpenButton, openNearest } from './EventDetails';
import { Panel, Quiet } from './Panel';

/** One line on a day: a calendar event, or something dated from another part of Homewick (a vet visit, a birthday). */
interface Entry {
  key: string;
  title: string;
  /** Shown before the title; null for whole-day things. */
  time: string | null;
  /** Calendar events carry their category's colour as a dot… */
  color?: string;
  /** …household items carry their own emoji instead. */
  icon?: string;
  /** The calendar event, for its details once the day is opened. */
  ev?: EventOccurrence;
}

interface DayRow {
  date: IsoDate;
  /** Today's row only lists what the Today panel does not: household items, never calendar events. */
  today: boolean;
  weekend: boolean;
  /** Any holiday covers this day (tints the label). */
  holiday: boolean;
  /** Holiday names to spell out on this row (a school holiday is named once, on its first visible day). */
  holidayNames: { name: string; type: Holiday['type'] }[];
  events: Entry[];
}

const MAX_PER_DAY = 3;

/**
 * How much to show at a given fitting step, roomiest first:
 *   step 0   every day (empty ones included), up to three events each;
 *   step 1   only the days with something on;
 *   then     one event line fewer per step, always taken from the fullest day ("+N" says what was cut);
 *   finally  drop days from the far end.
 */
function density(days: DayRow[], busy: DayRow[], step: number): { rows: DayRow[]; caps: Map<IsoDate, number>; dropped: number } {
  const caps = new Map<IsoDate, number>(days.map((d) => [d.date, Math.min(d.events.length, MAX_PER_DAY)]));
  if (step === 0) return { rows: days, caps, dropped: 0 };
  let left = step - 1;
  while (left > 0) {
    let fullest: DayRow | undefined;
    for (const d of busy) if ((caps.get(d.date) ?? 0) > 1 && (caps.get(d.date) ?? 0) >= (fullest ? caps.get(fullest.date)! : 0)) fullest = d;
    if (!fullest) break;
    caps.set(fullest.date, caps.get(fullest.date)! - 1);
    left -= 1;
  }
  const dropped = Math.min(left, Math.max(0, busy.length - 1));
  return { rows: busy.slice(0, busy.length - dropped), caps, dropped };
}

/**
 * The same with one day opened: all its events are listed, and the other days make room for them.
 *   step 0   every day; step 1 only the days with something on; step 2 one line for each other day;
 *   then     drop the other days from the far end, and last of all cut the opened day's own events.
 */
export function densityOpen<D extends { date: IsoDate; events: readonly unknown[] }>(days: D[], busy: D[], open: D, step: number): { rows: D[]; caps: Map<IsoDate, number>; dropped: number } {
  const others = busy.filter((d) => d !== open);
  const left = Math.max(0, step - 2);
  const dropped = Math.min(left, others.length);
  const kept = others.slice(0, others.length - dropped);
  const caps = new Map<IsoDate, number>(days.map((d) => [d.date, Math.min(d.events.length, step < 2 ? MAX_PER_DAY : 1)]));
  caps.set(open.date, Math.max(1, open.events.length - (left - dropped)));
  return { rows: step === 0 ? days : busy.filter((d) => d === open || kept.includes(d)), caps, dropped };
}

/** The first `cap` of an opened day's events, with the one being read always among them. */
export function keepRead<E extends { key: string }>(events: E[], cap: number, reading: string): E[] {
  const first = events.slice(0, cap);
  const read = events.find((e) => e.key === reading);
  return !read || first.includes(read) ? first : [...first.slice(0, cap - 1), read];
}

/** The event nearest to the finger. The keyboard has no place on the row: it starts with the first. */
function tapped(e: MouseEvent<HTMLButtonElement>, events: Entry[]): string {
  const away = (el: Element) => {
    const box = el.getBoundingClientRect();
    return Math.abs(e.clientY - (box.top + box.bottom) / 2);
  };
  const lines = e.detail === 0 ? [] : Array.from(e.currentTarget.parentElement?.querySelectorAll('.wd-up__ev') ?? []);
  const nearest = lines.reduce((best, el, i) => (away(el) < away(lines[best]!) ? i : best), 0);
  return events[nearest]!.key;
}

/** One line for an event: its colour or emoji, its time and its name. */
function EntryLine({ entry, time, extra = 0 }: { entry: Entry; time: boolean; extra?: number }) {
  return (
    <p className="wd-up__ev" style={entry.color ? ({ '--c': entry.color } as CSSProperties) : undefined}>
      {entry.icon ? (
        <span className="wd-up__icon" aria-hidden>
          {entry.icon}
        </span>
      ) : (
        <span className="wd-up__dot" />
      )}
      {time && entry.time && <time>{entry.time}</time>}
      <span className="wd-up__title">{entry.title}</span>
      {extra > 0 && <span className="wd-up__extra">+{extra}</span>}
    </p>
  );
}

/** One event of an opened day. When the day closes while the keyboard is on it, the keyboard goes back to the day. */
function DayEvent({ open, children }: { open: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    return () => {
      if (el?.contains(document.activeElement)) el.closest('.wd-up__day')?.querySelector<HTMLElement>('.wd-open')?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className={clsx('wd-up__one', open && 'is-open')} ref={ref}>
      {children}
    </div>
  );
}

/**
 * The seven days after today at a glance: the calendar, plus dated things from the household areas
 * that the calendar does not already show (`agenda.ts` decides which). Anything of that kind dated
 * today gets a "Today" line at the top, since the Today panel only knows the calendar.
 */
export function UpcomingPanel({
  day,
  events,
  calendarLoaded,
  agenda,
  holidays,
  wide,
}: {
  day: IsoDate;
  events: EventOccurrence[];
  /** False while the calendar has not arrived: nothing is then assumed to be on it. */
  calendarLoaded: boolean;
  agenda: AgendaItem[];
  holidays: Holiday[];
  wide: boolean;
}) {
  const zone = useZone();
  const fmt = useTimeFormatter(zone);
  // An "HH:mm" is already household time: written as a time on this screen and read back the same way.
  const fmtHm = useTimeFormatter();
  const categoryList = useCategories();
  const categories = useMemo(() => new Map(categoryList.map((c) => [c.id, c])), [categoryList]);

  const days = useMemo<DayRow[]>(() => {
    const named = new Set<string>();
    const extras = agendaExtras(agenda, calendarLoaded ? events : undefined, holidays, day, addDaysIso(day, 7), zone);
    // A household item with no time of day goes after the day's calendar events: when a busy day has to be cut short, it goes first.
    const minutes = (time: string | null) => (time ? (parseHm(time) ?? 0) : 24 * 60);
    const extraEntries = (date: IsoDate): (Entry & { at: number })[] =>
      (extras.get(date) ?? []).map((item) => ({
        key: `a:${item.module}:${item.id}`,
        title: item.title,
        time: item.time && parseHm(item.time) !== null ? fmtHm(new Date(`${date}T${item.time.padStart(5, '0')}:00`)) : null,
        icon: item.icon || '•',
        at: minutes(item.time),
      }));

    const rows: DayRow[] = [];
    const todays = extraEntries(day);
    if (todays.length) {
      rows.push({ date: day, today: true, weekend: false, holiday: false, holidayNames: [], events: todays.sort((a, b) => a.at - b.at) });
    }
    for (let i = 1; i <= 7; i++) {
      const date = addDaysIso(day, i);
      const todays = holidays.filter((h) => h.date <= date && date <= (h.endDate || h.date));
      const holidayNames = todays
        .filter((h) => {
          const id = `${h.type}|${h.name}|${h.date}`;
          if (h.type === 'school' && named.has(id)) return false;
          named.add(id);
          return true;
        })
        .map((h) => ({ name: h.name, type: h.type }));
      const dow = getDay(parseISO(date));
      // Calendar events in their usual order (whole-day first, then by time), household items slotted in by time.
      const fromCalendar = events
        .filter((e) => occursOn(e, date, zone))
        .sort(sortForDay(date, zone))
        .map((ev): Entry & { at: number } => {
          const whole = coversWholeDay(ev, date, zone);
          const start = occStart(ev);
          // On a later day of something that runs past midnight, what matters is when it ends (as in Today).
          const startedEarlier = occDays(ev, zone).first < date;
          return {
            key: ev.occurrenceId,
            title: ev.title,
            time: whole ? null : startedEarlier ? `until ${fmt(occEnd(ev))}` : fmt(start),
            color: (ev.categoryId ? categories.get(ev.categoryId)?.color : undefined) ?? 'var(--text-3)',
            at: whole ? -1 : startedEarlier ? 0 : minutesAt(start.getTime(), zone),
            ev,
          };
        });
      const merged = [...fromCalendar, ...extraEntries(date)].map((e, order) => ({ e, order })).sort((a, b) => a.e.at - b.e.at || a.order - b.order);
      rows.push({
        date,
        today: false,
        weekend: dow === 0 || dow === 6,
        holiday: todays.length > 0,
        holidayNames,
        events: merged.map((m) => m.e),
      });
    }
    return rows;
  }, [day, events, calendarLoaded, agenda, holidays, categories, fmt, fmtHm, zone]);

  const busy = days.filter((d) => d.events.length > 0 || d.holidayNames.length > 0);
  const trimmable = busy.reduce((n, d) => n + Math.max(0, Math.min(d.events.length, MAX_PER_DAY) - 1), 0);
  const { open, toggle } = useOpenEvent('upcoming');
  // "<day>|<event>": the day is opened, and that event is the one shown in full.
  const reading = open?.slice(11) ?? '';
  const openDay = open ? busy.find((d) => d.date === open.slice(0, 10) && d.events.some((e) => e.key === reading)) : undefined;
  const maxStep = openDay ? Math.min(40, busy.length + openDay.events.length) : Math.min(30, 1 + trimmable + Math.max(0, busy.length - 1));
  const signature = days.map((d) => `${d.events.length}.${d.holidayNames.length}`).join(',');
  const { ref, step } = useFitSteps<HTMLDivElement>(maxStep, `${day}|${signature}|${wide ? 1 : 0}|${openDay ? open : ''}`, !openDay && hasTouch());
  const { rows, caps, dropped } = openDay ? densityOpen(days, busy, openDay, step) : density(days, busy, step);

  return (
    <Panel name="upcoming" title="Coming up" meta="Next 7 days">
      {busy.length === 0 ? (
        <Quiet>A clear week ahead</Quiet>
      ) : (
        <div ref={ref} className={clsx('wd-up', wide && 'wd-up--wide')} onClick={openNearest}>
          {rows.map((d) => {
            const opened = d === openDay;
            const cap = caps.get(d.date) ?? MAX_PER_DAY;
            const shown = opened ? keepRead(d.events, cap, reading) : d.events.slice(0, cap);
            const extra = d.events.length - shown.length;
            const date = parseISO(d.date);
            const aboutId = `wd-up-${d.date}`;
            return (
              <div className={clsx('wd-up__day', d.weekend && 'is-weekend', d.holiday && 'is-holiday', d.events.length > 0 && 'can-open', opened && 'is-open')} key={d.date}>
                {d.events.length > 0 && <OpenButton about={d.today ? 'today' : format(date, 'EEEE d MMMM')} open={opened} controls={aboutId} onToggle={(e) => toggle(opened ? open! : `${d.date}|${tapped(e, shown)}`)} />}
                <div className="wd-up__label">
                  {d.today ? (
                    <b>Today</b>
                  ) : (
                    <>
                      <b>{format(date, 'EEE')}</b>
                      <i>{format(date, 'd')}</i>
                    </>
                  )}
                </div>
                <div className="wd-up__events" id={aboutId}>
                  {d.holidayNames.map((h) => (
                    <p className={clsx('wd-up__hol', `wd-up__hol--${h.type}`)} key={h.name}>
                      <Star aria-hidden />
                      <span>{h.name}</span>
                    </p>
                  ))}
                  {!opened && shown.map((entry, i) => <EntryLine key={entry.key} entry={entry} time extra={i === shown.length - 1 ? extra : 0} />)}
                  {opened &&
                    shown.map((entry) => {
                      const read = entry.key === reading;
                      const entryId = `${aboutId}-${entry.key}`;
                      return (
                        <DayEvent open={read} key={entry.key}>
                          <OpenButton about={entry.title} open={read} controls={entryId} onToggle={() => toggle(`${d.date}|${entry.key}`)} />
                          <EntryLine entry={entry} time={!read} />
                          {read && entry.ev && <EventDetails id={entryId} ev={entry.ev} />}
                          {read && !entry.ev && (
                            <div className="wd-about" id={entryId}>
                              <p>
                                <span className="wd-about__when">
                                  {entry.time && `${entry.time} · `}
                                  <b>{daysUntilText(d.date, day)}</b>
                                </span>
                              </p>
                            </div>
                          )}
                        </DayEvent>
                      );
                    })}
                  {opened && extra > 0 && <p className="wd-more">+{extra} more</p>}
                  {d.events.length === 0 && d.holidayNames.length === 0 && <p className="wd-up__none">Nothing planned</p>}
                </div>
              </div>
            );
          })}
          {dropped > 0 && (
            <p className="wd-more wd-up__more">
              +{dropped} more {dropped === 1 ? 'day' : 'days'}
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}
