import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import { addDays, addMonths, endOfWeek, format, isSameMonth, startOfWeek } from 'date-fns';
import type { DecorLookup } from './data';
import { dayKey, occAriaLabel, parseDay, shortTime, type Occ, type TimeFormatter, type ViewRange, type WeekStart } from './dates';
import { dayKeys, layoutLanes, weeksOf, type LaneSegment } from './layout';
import { DecorMarks, decorSummary, eventColor, showHolidayLabel } from './parts';

interface MonthViewProps {
  range: ViewRange;
  /** Any day in the month being shown. */
  month: Date;
  selectedKey: string;
  todayKey: string;
  today: Date;
  occs: Occ[];
  byDay: Map<string, Occ[]>;
  decor: DecorLookup;
  /** Phone layout: dots and thin bars in the cells (the day's events are listed underneath by the page). */
  compact: boolean;
  weekStartsOn: WeekStart;
  fmt: TimeFormatter;
  /** Move the selection (and the visible month, if needed) to a day. */
  onSelect: (day: string) => void;
  onAdd: (day: string) => void;
  onOpen: (occ: Occ) => void;
  onShowDay: (day: string) => void;
}

/* Cell geometry for the roomy layout (px). Kept here so the slot maths and the CSS agree. */
const CELL_HEAD = 30;
const SLOT = 26; // chips are SLOT - 2 = 24px tall: the smallest comfortable tap size
const COMPACT_LANES = 2;
const MAX_DOTS = 4;

/** Set by keyboard navigation so focus follows the selection, even when the month re-renders. */
let pendingFocus: string | null = null;

export function MonthView({ range, month, selectedKey, todayKey, today, occs, byDay, decor, compact, weekStartsOn, fmt, onSelect, onAdd, onOpen, onShowDay }: MonthViewProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const weeksRef = useRef<HTMLDivElement>(null);
  const weeks = useMemo(() => weeksOf(range.days), [range.days]);
  const [slots, setSlots] = useState(3);

  // How many event rows fit in a week at the current height.
  useLayoutEffect(() => {
    const el = weeksRef.current;
    if (!el || compact) return;
    const measure = () => {
      const rowHeight = el.clientHeight / weeks.length;
      setSlots(Math.max(1, Math.min(10, Math.floor((rowHeight - CELL_HEAD - 3) / SLOT))));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [compact, weeks.length]);

  useEffect(() => {
    if (pendingFocus !== selectedKey) return;
    pendingFocus = null;
    gridRef.current?.querySelector<HTMLElement>(`[data-day="${selectedKey}"]`)?.focus();
  }, [selectedKey, range]);

  // The roving tab stop: the selected day when visible, otherwise the first of the month.
  const rangeStart = dayKey(range.start);
  const rangeEnd = dayKey(range.end);
  const tabKey = selectedKey >= rangeStart && selectedKey <= rangeEnd ? selectedKey : dayKey(new Date(month.getFullYear(), month.getMonth(), 1));

  // A day with events opens its full list (titles are cut short in the grid); an empty day goes straight to adding one.
  const openDay = (day: string) => ((byDay.get(day)?.length ?? 0) > 0 ? onShowDay(day) : onAdd(day));

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, day: string) => {
    const d = parseDay(day);
    let next: Date | null = null;
    switch (e.key) {
      case 'ArrowLeft':
        next = addDays(d, -1);
        break;
      case 'ArrowRight':
        next = addDays(d, 1);
        break;
      case 'ArrowUp':
        next = addDays(d, -7);
        break;
      case 'ArrowDown':
        next = addDays(d, 7);
        break;
      case 'Home':
        next = startOfWeek(d, { weekStartsOn });
        break;
      case 'End':
        next = endOfWeek(d, { weekStartsOn });
        break;
      case 'PageUp':
        next = addMonths(d, -1);
        break;
      case 'PageDown':
        next = addMonths(d, 1);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        openDay(day);
        return;
      default:
        return;
    }
    e.preventDefault();
    const key = dayKey(next);
    pendingFocus = key;
    onSelect(key);
  };

  const weekdayLabels = weeks[0] ?? [];
  const gridStyle = { '--cal-cell-head': `${CELL_HEAD}px`, '--cal-slot': `${SLOT}px` } as CSSProperties;

  return (
    <div className={clsx('cal-month', compact ? 'cal-month--compact' : 'cal-month--roomy')} role="grid" aria-label={format(month, 'MMMM yyyy')} ref={gridRef} style={gridStyle}>
      <div className="cal-month__weekdays" role="row">
        {weekdayLabels.map((d) => (
          <div key={d.getDay()} role="columnheader" aria-label={format(d, 'EEEE')} className={clsx(d.getDay() === 0 || d.getDay() === 6 ? 'is-weekend' : undefined)}>
            {format(d, compact ? 'EEEEE' : 'EEE')}
          </div>
        ))}
      </div>
      <div className="cal-month__weeks" ref={weeksRef}>
        {weeks.map((week) => {
          const keys = dayKeys(week);
          const layout = layoutLanes(keys, occs, compact);
          const overflow = !compact && layout.laneCount > slots;
          const visibleLanes = compact ? COMPACT_LANES : overflow ? Math.max(0, slots - 1) : layout.laneCount;
          const visible: LaneSegment[] = [];
          const hidden: Occ[][] = keys.map(() => []);
          for (const seg of layout.segments) {
            if (seg.lane < visibleLanes) visible.push(seg);
            else for (let c = seg.col; c < seg.col + seg.span; c++) hidden[c].push(seg.occ);
          }
          const rows = compact ? undefined : `var(--cal-cell-head) repeat(${Math.max(slots, 1)}, var(--cal-slot)) minmax(0, 1fr)`;

          // Everything for a day sits in that day's cell (grid > row > gridcell), so the ARIA grid stays valid.
          // The cell itself is `display: contents`, so its parts still lay out on the week's CSS grid.
          const segsByCol: LaneSegment[][] = keys.map(() => []);
          for (const seg of visible) segsByCol[seg.col].push(seg);

          return (
            <div key={keys[0]} className="cal-mweek" role="row" style={rows ? { gridTemplateRows: rows } : undefined}>
              {week.map((d, i) => {
                const key = keys[i];
                const list = byDay.get(key) ?? [];
                const dec = decor(key);
                const outside = !isSameMonth(d, month);
                const isToday = key === todayKey;
                const holiday = dec?.holidays[0];
                const firstOfMonth = !compact && d.getDate() === 1;
                const label = monthDayName(d, firstOfMonth, isToday, list.length, decorSummary(dec));
                return (
                  <div key={key} role="gridcell" className="cal-mcell" aria-selected={key === selectedKey}>
                    <div
                      role="button"
                      data-day={key}
                      tabIndex={key === tabKey ? 0 : -1}
                      aria-current={isToday ? 'date' : undefined}
                      className={clsx(
                        'cal-day',
                        outside && 'is-outside',
                        isToday && 'is-today',
                        key === selectedKey && 'is-selected',
                        (d.getDay() === 0 || d.getDay() === 6) && 'is-weekend',
                        holiday && (holiday.type === 'bank' ? 'is-bank' : 'is-school'),
                      )}
                      style={{ gridColumn: i + 1 }}
                      onClick={() => (compact ? onSelect(key) : openDay(key))}
                      onKeyDown={(e) => onKeyDown(e, key)}
                    >
                      {/* The marks are a glance at what the name below says in words. */}
                      <span className="cal-day__head" aria-hidden="true">
                        <span className="cal-day__num">{firstOfMonth ? format(d, 'd MMM') : d.getDate()}</span>
                        {!compact && holiday && showHolidayLabel(holiday, key, i) && (
                          <span className="cal-day__holiday" title={holiday.name}>
                            {holiday.name}
                          </span>
                        )}
                        <DecorMarks decor={dec} weather={!compact} />
                      </span>
                      <span className="sr-only">{label}</span>
                    </div>

                    {compact
                      ? segsByCol[i].map((seg) => (
                          <span
                            key={seg.occ.occurrenceId}
                            aria-hidden="true"
                            className={clsx('cal-mbar', seg.continuesBefore && 'is-cont-before', seg.continuesAfter && 'is-cont-after')}
                            style={{ ...eventColor(seg.occ.color), gridColumn: `${seg.col + 1} / span ${seg.span}`, gridRow: seg.lane + 2 }}
                          />
                        ))
                      : segsByCol[i].map((seg) => {
                          const time = seg.occ.banner ? null : shortTime(fmt, seg.occ.s);
                          const title = seg.occ.title || 'Untitled event';
                          return (
                            <button
                              key={seg.occ.occurrenceId}
                              type="button"
                              className={clsx('cal-mevent', seg.occ.banner ? 'cal-mevent--bar' : 'cal-mevent--timed', seg.continuesBefore && 'is-cont-before', seg.continuesAfter && 'is-cont-after')}
                              style={{ ...eventColor(seg.occ.color), gridColumn: `${seg.col + 1} / span ${seg.span}`, gridRow: seg.lane + 2 }}
                              onClick={() => onOpen(seg.occ)}
                              aria-label={occAriaLabel(seg.occ, fmt, today, [time, title])}
                              title={seg.occ.title}
                            >
                              {time !== null && (
                                <>
                                  <span className="cal-mevent__dot" aria-hidden="true" />
                                  <span className="cal-mevent__time tabular">{time}</span>{' '}
                                </>
                              )}
                              <span className="cal-mevent__title">{title}</span>
                            </button>
                          );
                        })}

                    {compact ? (
                      <MonthDots occs={[...hidden[i], ...list.filter((o) => !o.banner)]} column={i} />
                    ) : (
                      hidden[i].length > 0 && (
                        <button
                          type="button"
                          className="cal-more"
                          style={{ gridColumn: i + 1, gridRow: visibleLanes + 2 }}
                          onClick={() => onShowDay(key)}
                          aria-label={`${hidden[i].length} more event${hidden[i].length === 1 ? '' : 's'} on ${format(d, 'EEEE d MMMM')}`}
                        >
                          +{hidden[i].length} more
                        </button>
                      )
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The phone grid's dots for a day: one per event, up to a few (screen readers get the count in the day's name). */
function MonthDots({ occs, column }: { occs: Occ[]; column: number }) {
  if (!occs.length) return null;
  const shown = occs.length > MAX_DOTS ? occs.slice(0, MAX_DOTS - 1) : occs;
  return (
    <span className="cal-mdots" aria-hidden="true" style={{ gridColumn: column + 1 }}>
      {shown.map((o) => (
        <span key={o.occurrenceId} className="cal-mdot" style={eventColor(o.color)} />
      ))}
      {occs.length > shown.length && <span className="cal-mdots__more">+</span>}
    </span>
  );
}

/**
 * A month day's accessible name: "Monday 7 December 2026, today, 4 events, …". It contains the number
 * shown in the cell ("7", or "1 Dec" on the first of the month in the roomy grid).
 */
function monthDayName(d: Date, firstOfMonth: boolean, isToday: boolean, events: number, decor: string[]): string {
  return [format(d, firstOfMonth ? 'EEEE d MMM yyyy' : 'EEEE d MMMM yyyy'), isToday ? 'today' : null, events ? `${events} event${events === 1 ? '' : 's'}` : 'no events', ...decor]
    .filter(Boolean)
    .join(', ');
}
