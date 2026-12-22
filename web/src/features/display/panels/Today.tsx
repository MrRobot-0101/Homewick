import { useMemo, type CSSProperties } from 'react';
import { format, parseISO } from 'date-fns';
import { CalendarOff, MapPin, Sunrise } from 'lucide-react';
import clsx from 'clsx';
import type { Category, EventOccurrence, ID, IsoDate, ListWithItems, Member } from '@homewick/shared';
import { useCategories, useMemberMap, useTimeFormatter } from '../../../lib/hooks';
import { countDay, dueTomorrow, todayMeta, tomorrowOrder } from '../counts';
import { untilText } from '../eventText';
import { useFitSteps } from '../fit';
import { useOpenEvent } from '../openEvent';
import { addDaysIso, coversWholeDay, minutesAt, occDays, occEnd, occStart, occursOn, sortForDay, useMinute, useZone } from '../time';
import { EventDetails, OpenButton } from './EventDetails';
import { Faces, Panel, Quiet } from './Panel';

type Phase = 'done' | 'now' | 'next' | 'later';

/** How many days ahead a tall Today panel may look when it has room to spare. */
const LOOK_AHEAD_DAYS = 3;

type Item =
  | { t: 'chips'; key: string; events: EventOccurrence[] }
  | { t: 'event'; key: string; ev: EventOccurrence; phase: Phase; day: IsoDate }
  | { t: 'note'; key: string; text: string }
  | { t: 'heading'; key: string; text: string; sub: string }
  | { t: 'tomorrow'; key: string; ev: EventOccurrence; day: IsoDate };

/** Making room never takes away the event somebody has just opened (nor the heading it is under). */
export function keepOpen<T extends { t: string; key: string }>(items: T[], full: T[], open: string | null): T[] {
  const at = full.findIndex((it) => it.key === open);
  if (at < 0 || items.includes(full[at]!)) return items;
  let heading = full[at]!.t === 'tomorrow' ? at : -1;
  while (heading >= 0 && full[heading]!.t !== 'heading') heading -= 1;
  return full.filter((it, i) => i === at || i === heading || items.includes(it));
}

function peopleOf(ev: EventOccurrence, members: Map<ID, Member>): Member[] {
  return ev.memberIds.map((id) => members.get(id)).filter((m): m is Member => Boolean(m));
}

function EventRow({
  ev,
  phase,
  day,
  now,
  compact,
  dense,
  tight,
  categories,
  members,
  fmt,
  zone,
  open,
  onToggle,
}: {
  ev: EventOccurrence;
  phase: Phase;
  day: IsoDate;
  now: number;
  compact?: boolean;
  /** One line only: no place, no end time. Used when the day is too full to show every event in full. */
  dense?: boolean;
  /** One line even for what is on now and next: the "Now" / "in 25 min" badge moves in beside the title. */
  tight?: boolean;
  categories: Map<ID, Category>;
  members: Map<ID, Member>;
  fmt: (d: Date | string) => string;
  /** The household's time zone. */
  zone: string | undefined;
  /** Tapped: shown in full, whatever the panel is squeezed to. */
  open: boolean;
  /** Left out for an all-day chip's details: the chip itself is the button. */
  onToggle?: () => void;
}) {
  const aboutId = `wd-today-${ev.occurrenceId}-${day}`;
  const category = ev.categoryId ? categories.get(ev.categoryId) : undefined;
  const start = occStart(ev);
  const end = occEnd(ev);
  const { first, last } = occDays(ev, zone);
  const wholeDay = coversWholeDay(ev, day, zone);
  const startedEarlier = first < day;
  const endsToday = last === day;
  const small = !open && (compact || dense || tight);
  const sub = open || dense || tight ? '' : ev.location || (compact ? '' : (category?.name ?? ''));

  const badge =
    open || wholeDay || startedEarlier ? null : phase === 'now' ? (
      <span className="wd-ev__badge wd-ev__badge--now">Now</span>
    ) : phase === 'next' ? (
      <span className="wd-ev__badge">{untilText(start.getTime() - now)}</span>
    ) : null;

  return (
    <div
      className={clsx('wd-ev', `is-${phase}`, small && 'wd-ev--compact', !open && tight && 'wd-ev--tight', open && 'is-open')}
      style={{ '--c': category?.color ?? 'var(--text-3)' } as CSSProperties}
    >
      {onToggle && <OpenButton about={ev.title} open={open} controls={aboutId} onToggle={onToggle} />}
      <div className="wd-ev__time">
        {wholeDay ? (
          <b>All day</b>
        ) : startedEarlier ? (
          <>
            <i>until</i>
            <b>{fmt(end)}</b>
          </>
        ) : (
          <>
            <b>{fmt(start)}</b>
            {!tight && badge}
            {!badge && !small && !open && endsToday && end.getTime() > start.getTime() && <i>{fmt(end)}</i>}
          </>
        )}
      </div>
      <span className="wd-ev__bar" />
      <div className="wd-ev__main">
        <p className="wd-ev__title">{ev.title}</p>
        {tight && badge}
        {sub && (
          <p className="wd-ev__sub">
            {ev.location && <MapPin aria-hidden />}
            <span>{sub}</span>
          </p>
        )}
        {open && <EventDetails id={aboutId} ev={ev} />}
      </div>
      {!open && <Faces members={peopleOf(ev, members)} size={small ? 3.4 : 4.2} max={4} />}
    </div>
  );
}

/**
 * Today's plans: all-day things as chips, then the timed events in order with
 * the current one and the next one picked out. In the evening it looks ahead
 * to tomorrow as well.
 */
export function TodayPanel({
  day,
  events,
  unavailable,
  loading,
  hideBirthdays,
  lists = [],
}: {
  day: IsoDate;
  events: EventOccurrence[];
  /** The calendar could not be loaded at all. */
  unavailable: boolean;
  loading: boolean;
  /** The clock already announces birthdays; don't say it twice. */
  hideBirthdays: boolean;
  /** The lists this display shows: open items due tomorrow are brought forward in the evening. */
  lists?: ListWithItems[];
}) {
  const now = useMinute();
  const zone = useZone();
  const fmt = useTimeFormatter(zone);
  const members = useMemberMap();
  const categoryList = useCategories();
  const categories = useMemo(() => new Map(categoryList.map((c) => [c.id, c])), [categoryList]);
  const evening = minutesAt(now, zone) >= 18 * 60;
  const tomorrow = addDaysIso(day, 1);
  const { open, toggle } = useOpenEvent('today');

  const base = useMemo(() => {
    const todays = events.filter((e) => occursOn(e, day, zone)).sort(sortForDay(day, zone));
    const chips = todays.filter((e) => coversWholeDay(e, day, zone) && !(hideBirthdays && e.source === 'birthday'));
    const timed = todays.filter((e) => !coversWholeDay(e, day, zone));

    let nextTaken = false;
    const phased = timed.map((ev) => {
      const start = occStart(ev).getTime();
      const end = Math.max(occEnd(ev).getTime(), start + 60_000);
      let phase: Phase = 'later';
      if (end <= now) phase = 'done';
      else if (start <= now) phase = 'now';
      else if (!nextTaken) {
        phase = 'next';
        nextTaken = true;
      }
      return { ev, phase };
    });
    const doneCount = phased.filter((p) => p.phase === 'done').length;
    const nothingToday = chips.length === 0 && timed.length === 0;

    const tail: Item[] = [];
    // Tomorrow's first appointment leads, so a long list of all-day things cannot push it off the screen.
    const next = tomorrowOrder(events, tomorrow, zone);
    const kit = evening ? dueTomorrow(lists, tomorrow) : [];
    if (evening) {
      if (nothingToday) tail.push({ t: 'note', key: 'today-none', text: 'Nothing in the diary today' });
      tail.push({ t: 'heading', key: 'tomorrow', text: 'Tomorrow', sub: format(parseISO(tomorrow), 'EEEE d MMMM') });
      if (next.length === 0) tail.push({ t: 'note', key: 'tomorrow-none', text: 'Nothing planned yet' });
      if (kit.length) tail.push({ t: 'note', key: 'tomorrow-kit', text: `Get ready: ${kit.join(', ')}` });
      next.forEach((ev) => tail.push({ t: 'tomorrow', key: `t-${ev.occurrenceId}`, ev, day: tomorrow }));
    }
    /*
     * Look-ahead for a tall panel: tomorrow (earlier in the day; the evening shows it anyway) and then the next
     * couple of days, each shown only when all of it fits. The furthest day gives way first (see the fitting below).
     */
    const spare: Item[][] = [];
    if (!nothingToday || evening) {
      for (let ahead = evening ? 2 : 1; ahead <= LOOK_AHEAD_DAYS; ahead++) {
        const date = addDaysIso(day, ahead);
        const on = events.filter((e) => occursOn(e, date, zone)).sort(sortForDay(date, zone));
        if (on.length === 0) continue;
        const d = parseISO(date);
        spare.push([
          ahead === 1
            ? { t: 'heading', key: `ahead-${date}`, text: 'Tomorrow', sub: format(d, 'EEEE d MMMM') }
            : { t: 'heading', key: `ahead-${date}`, text: format(d, 'EEEE'), sub: format(d, 'd MMMM') },
          ...on.map((ev): Item => ({ t: 'tomorrow', key: `a-${date}-${ev.occurrenceId}`, ev, day: date })),
        ]);
      }
    }
    const counts = countDay(events, day, (ev) => Math.max(occEnd(ev).getTime(), occStart(ev).getTime() + 60_000) <= now, zone);
    return { chips, phased, doneCount, tail, spare, counts, empty: nothingToday && !evening };
  }, [events, day, tomorrow, now, evening, hideBirthdays, lists, zone]);

  /*
   * Fitting, roomiest first: show everything; if that overflows, fold away
   * finished events one at a time (earliest first) so what is still to come
   * keeps its room; then squeeze the later events down to one line each, then
   * the current and next ones too; and only then trim from the end with
   * "+N more".
   */
  const { chips, phased, doneCount, tail, spare, counts, empty } = base;
  const fullLength = (chips.length ? 1 : 0) + phased.length + tail.length;
  // The first steps drop the look-ahead days, furthest first; only then does today itself start to give way.
  const extra = spare.length;
  const maxStep = extra + Math.min(30, doneCount + 2 + Math.max(0, fullLength - doneCount - 1));
  const { ref, step: rawStep } = useFitSteps<HTMLDivElement>(maxStep, `${day}|${evening ? 1 : 0}|${chips.length}|${phased.length}|${doneCount}|${tail.length}|${spare.map((g) => g.length).join(',')}|${open ?? ''}`);
  const aheadDays = Math.max(0, extra - rawStep);
  const step = Math.max(0, rawStep - extra);
  const fold = Math.min(step, doneCount);
  const dense = step > doneCount;
  const tight = step > doneCount + 1;
  const trim = Math.max(0, step - doneCount - 2);

  const head: Item[] = chips.length ? [{ t: 'chips', key: 'chips', events: chips }] : [];
  const timed = phased.map(({ ev, phase }): Item => ({ t: 'event', key: ev.occurrenceId, ev, phase, day }));
  const all: Item[] = [...head, ...timed.slice(fold), ...tail, ...spare.slice(0, aheadDays).flat()];
  let shown = Math.max(1, all.length - trim);
  // Never end on a heading with nothing beneath it.
  while (trim > 0 && shown > 1 && all[shown - 1]!.t === 'heading') shown -= 1;
  const items = keepOpen(all.slice(0, shown), [...head, ...timed, ...tail, ...spare.flat()], open);
  const hiddenCount = all.filter((it) => !items.includes(it)).length;

  // One count for the heading, the same visible events the briefing counts: timed and all-day apart.
  const meta = todayMeta(counts, timed.slice(0, fold).filter((it) => !items.includes(it)).length);

  const renderItem = (it: Item) => {
    switch (it.t) {
      case 'chips': {
        const opened = it.events.find((ev) => open === `chip-${ev.occurrenceId}`);
        return (
          <>
            <div className="wd-chips">
              {it.events.map((ev) => {
                const category = ev.categoryId ? categories.get(ev.categoryId) : undefined;
                return (
                  <span className={clsx('wd-chip', ev === opened && 'is-open')} key={ev.occurrenceId} style={{ '--c': category?.color ?? 'var(--accent-2)' } as CSSProperties}>
                    <OpenButton about={ev.title} open={ev === opened} controls={`wd-today-${ev.occurrenceId}-${day}`} onToggle={() => toggle(`chip-${ev.occurrenceId}`)} />
                    <span className="wd-chip__dot" />
                    <span className="wd-chip__text">{ev.title}</span>
                    <Faces members={peopleOf(ev, members)} size={3} max={3} />
                  </span>
                );
              })}
            </div>
            {/* A tap on the details closes them too; the keyboard and a screen reader use the chip. */}
            {opened && (
              <div onClick={() => toggle(`chip-${opened.occurrenceId}`)}>
                <EventRow ev={opened} phase="later" day={day} now={now} categories={categories} members={members} fmt={fmt} zone={zone} open />
              </div>
            )}
          </>
        );
      }
      case 'event':
        return (
          <EventRow
            ev={it.ev}
            phase={it.phase}
            day={it.day}
            now={now}
            dense={dense && it.phase === 'later'}
            tight={tight && it.phase !== 'later'}
            categories={categories}
            members={members}
            fmt={fmt}
            zone={zone}
            open={open === it.key}
            onToggle={() => toggle(it.key)}
          />
        );
      case 'note':
        return <p className="wd-today__note">{it.text}</p>;
      case 'heading':
        return (
          <h3 className="wd-today__heading">
            {it.text} <span>{it.sub}</span>
          </h3>
        );
      case 'tomorrow':
        return <EventRow ev={it.ev} phase="later" day={it.day} now={now} compact dense={dense} categories={categories} members={members} fmt={fmt} zone={zone} open={open === it.key} onToggle={() => toggle(it.key)} />;
    }
  };

  if (unavailable) {
    return (
      <Panel name="today" title="Today">
        <Quiet icon={<CalendarOff aria-hidden />}>The calendar isn’t available just now</Quiet>
      </Panel>
    );
  }

  return (
    <Panel name="today" title="Today" meta={meta}>
      {loading ? null : empty ? (
        <Quiet icon={<Sunrise aria-hidden />}>Nothing in the diary today</Quiet>
      ) : (
        <div className="wd-fit wd-today" ref={ref}>
          {items.map((it) => (
            <div className="wd-fit__item" key={it.key}>
              {renderItem(it)}
            </div>
          ))}
          {hiddenCount > 0 && (
            <div className="wd-fit__item">
              <span className="wd-more">+{hiddenCount} more</span>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
