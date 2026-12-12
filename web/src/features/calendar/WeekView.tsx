import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import clsx from 'clsx';
import { format } from 'date-fns';
import { useMembers } from '../../lib/hooks';
import { AvatarStack } from '../../ui';
import type { DecorLookup } from './data';
import { dayKey, minutesOfDay, occAriaLabel, shortTime, type Occ, type TimeFormatter, type ViewRange } from './dates';
import { capColumns, dayKeys, layoutDayColumns, layoutLanes, MIN_BLOCK_MINUTES, MIN_EVENT_WIDTH_PX, type LaneSegment } from './layout';
import { DecorMarks, decorSummary, eventColor, showHolidayLabel } from './parts';

interface WeekViewProps {
  range: ViewRange;
  todayKey: string;
  today: Date;
  now: Date;
  occs: Occ[];
  decor: DecorLookup;
  fmt: TimeFormatter;
  hour12: boolean;
  onAdd: (init: { date: string; time?: string; allDay?: boolean }) => void;
  onOpen: (occ: Occ) => void;
  onShowDay: (day: string) => void;
}

const HOURS = Array.from({ length: 24 }, (_, h) => h);
const pad = (n: number) => String(n).padStart(2, '0');

function hourLabel(h: number, hour12: boolean): string {
  if (!hour12) return `${pad(h)}:00`;
  if (h === 0) return '12 am';
  if (h === 12) return '12 pm';
  return h < 12 ? `${h} am` : `${h - 12} pm`;
}

/** Offset down the time grid for a number of minutes after midnight. */
const offset = (minutes: number) => `calc(var(--cal-hour) * ${(minutes / 60).toFixed(4)})`;

export function WeekView({ range, todayKey, today, now, occs, decor, fmt, hour12, onAdd, onOpen, onShowDay }: WeekViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const members = useMembers();
  // How tall the sticky day header is, so an event that started above the scrolled area keeps its title in view.
  useLayoutEffect(() => {
    const top = topRef.current;
    const el = scrollRef.current;
    if (!top || !el) return;
    const set = () => el.style.setProperty('--cal-top', `${top.offsetHeight}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(top);
    return () => ro.disconnect();
  }, []);
  const keys = useMemo(() => dayKeys(range.days), [range.days]);
  const few = keys.length <= 3;
  const maxLanes = few ? 2 : 3;

  const banners = useMemo(() => layoutLanes(keys, occs, true), [keys, occs]);
  // How many events fit side by side in a day column and stay big enough to tap (measured; unlimited until then).
  const [maxCols, setMaxCols] = useState(Infinity);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const col = grid?.querySelector<HTMLElement>('.cal-week__col');
    if (!grid || !col) return;
    const measure = () => {
      const width = col.getBoundingClientRect().width;
      if (width > 0) setMaxCols(Math.max(1, Math.floor(width / MIN_EVENT_WIDTH_PX)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(col);
    return () => ro.disconnect();
  }, [keys.length]);
  const columns = useMemo(() => keys.map((k) => capColumns(layoutDayColumns(k, occs), maxCols)), [keys, occs, maxCols]);

  const overflow = banners.laneCount > maxLanes;
  const visibleLanes = overflow ? maxLanes - 1 : banners.laneCount;
  const visible: LaneSegment[] = [];
  const hidden = keys.map(() => 0);
  for (const seg of banners.segments) {
    if (seg.lane < visibleLanes) visible.push(seg);
    else for (let c = seg.col; c < seg.col + seg.span; c++) hidden[c]++;
  }
  const bannerRows = Math.max(1, visibleLanes + (overflow ? 1 : 0));
  // With any bars showing, one spare lane underneath keeps each day's "add an all-day event" area clear to tap.
  const spareLane = banners.segments.length > 0;

  // Start scrolled to a useful time: a little before now when today is showing, otherwise the morning.
  const showsToday = keys.includes(todayKey);
  const rangeId = keys[0];
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const grid = gridRef.current;
    if (!el || !grid) return;
    const hour = showsToday ? Math.max(0, Math.min(new Date().getHours() - 2, 16)) : 7;
    // The page sizes this scroller just after we render, so wait until there is something to scroll.
    const apply = () => {
      if (el.scrollHeight <= el.clientHeight + 1) return false;
      // A few pixels short, so the first hour label is not tucked under the sticky header.
      el.scrollTop = Math.max(0, (grid.offsetHeight / 24) * hour - 12);
      return true;
    };
    if (apply()) return;
    const ro = new ResizeObserver(() => {
      if (apply()) ro.disconnect();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [rangeId, showsToday]);

  const onColumnClick = (e: MouseEvent<HTMLDivElement>, day: string) => {
    if (e.target !== e.currentTarget) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const minutes = ((e.clientY - rect.top) / rect.height) * 1440;
    const snapped = Math.max(0, Math.min(23 * 60 + 30, Math.floor(minutes / 30) * 30));
    onAdd({ date: day, time: `${pad(Math.floor(snapped / 60))}:${pad(snapped % 60)}` });
  };

  const nowMinutes = minutesOfDay(now);

  return (
    <div className={clsx('cal-week', few && 'cal-week--few')} style={{ '--cal-cols': keys.length } as CSSProperties}>
      <div className="cal-week__scroll" ref={scrollRef}>
        <div className="cal-week__top" ref={topRef}>
          <div className="cal-week__head">
            <div className="cal-week__gutter" aria-hidden="true" />
            {range.days.map((d, i) => {
              const key = keys[i];
              const dec = decor(key);
              const holiday = dec?.holidays[0];
              // Named in words that start with what it shows ("Mon 7"); the marks under it are said in full instead.
              const label = [format(d, 'EEE d MMMM'), key === todayKey ? 'today' : null, ...decorSummary(dec), 'show the day'].filter(Boolean).join(', ');
              return (
                <button key={key} type="button" className={clsx('cal-week__dayhead', key === todayKey && 'is-today', holiday && (holiday.type === 'bank' ? 'is-bank' : 'is-school'))} onClick={() => onShowDay(key)}>
                  <span className="sr-only">{label}</span>
                  <span className="cal-week__dow" aria-hidden="true">{format(d, 'EEE')}</span>
                  <span className="cal-week__date" aria-hidden="true">{format(d, 'd')}</span>
                  <span className="cal-week__decor" aria-hidden="true">
                    <DecorMarks decor={dec} />
                    {holiday && showHolidayLabel(holiday, key, i) && (
                      <span className="cal-week__holiday" title={holiday.name}>
                        {holiday.name}
                      </span>
                    )}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="cal-week__allday">
            <div className="cal-week__gutter cal-week__gutter--label">All day</div>
            <div className="cal-week__banners" style={{ gridTemplateRows: `repeat(${bannerRows + (spareLane ? 1 : 0)}, var(--cal-banner))` }}>
              {keys.map((key, i) => (
                <button key={key} type="button" className="cal-week__allslot" style={{ gridColumn: i + 1 }} onClick={() => onAdd({ date: key, allDay: true })} aria-label={`Add an all-day event on ${format(range.days[i], 'EEEE d MMMM')}`} />
              ))}
              {visible.map((seg) => (
                <button
                  key={seg.occ.occurrenceId}
                  type="button"
                  className={clsx('cal-mevent cal-mevent--bar', seg.continuesBefore && 'is-cont-before', seg.continuesAfter && 'is-cont-after')}
                  style={{ ...eventColor(seg.occ.color), gridColumn: `${seg.col + 1} / span ${seg.span}`, gridRow: seg.lane + 1 }}
                  onClick={() => onOpen(seg.occ)}
                  aria-label={occAriaLabel(seg.occ, fmt, today)}
                  title={seg.occ.title}
                >
                  <span className="cal-mevent__title">
                        {seg.occ.title || 'Untitled event'}
                  </span>
                </button>
              ))}
              {keys.map((key, i) =>
                hidden[i] ? (
                  <button key={`more-${key}`} type="button" className="cal-more" style={{ gridColumn: i + 1, gridRow: visibleLanes + 1 }} onClick={() => onShowDay(key)} aria-label={`${hidden[i]} more all-day event${hidden[i] === 1 ? '' : 's'} on ${format(range.days[i], 'EEEE d MMMM')}`}>
                    +{hidden[i]} more
                  </button>
                ) : null,
              )}
            </div>
          </div>
        </div>

        <div className="cal-week__grid" ref={gridRef}>
          <div className="cal-week__hours" aria-hidden="true">
            {HOURS.map((h) => (
              <span key={h} style={{ top: offset(h * 60) }}>
                {h === 0 ? '' : hourLabel(h, hour12)}
              </span>
            ))}
          </div>
          {keys.map((key, i) => (
            <div key={key} className={clsx('cal-week__col', key === todayKey && 'is-today', (range.days[i].getDay() === 0 || range.days[i].getDay() === 6) && 'is-weekend')} onClick={(e) => onColumnClick(e, key)}>
              {columns[i].blocks.map((b) => {
                const length = Math.max(b.endMin - b.startMin, MIN_BLOCK_MINUTES);
                const top = Math.min(b.startMin, 1440 - MIN_BLOCK_MINUTES);
                const short = length < 50;
                const tall = length >= 90;
                const left = (100 / b.cols) * b.col;
                const width = b.wide ? 100 - left : 100 / b.cols;
                const title = b.occ.title || 'Untitled event';
                const time = `${shortTime(fmt, b.occ.s)}${!short && b.occ.e.getTime() !== b.occ.s.getTime() ? ` – ${shortTime(fmt, b.occ.e)}` : ''}`;
                const faces = tall && b.cols <= 2 ? members.filter((m) => b.occ.memberIds.includes(m.id)).length : 0;
                return (
                  <button
                    key={b.occ.occurrenceId}
                    type="button"
                    className={clsx('cal-tevent', short && 'is-short', b.wide && b.col < b.cols - 1 && 'is-tucked', b.continuesBefore && 'is-cont-before', b.continuesAfter && 'is-cont-after')}
                    style={{ ...eventColor(b.occ.color), top: offset(top), height: offset(length), left: `${left}%`, width: `${width}%`, zIndex: b.col + 1 }}
                    onClick={() => onOpen(b.occ)}
                    aria-label={occAriaLabel(b.occ, fmt, today, [title, time, tall && b.occ.location, faces > 3 && `+${faces - 3}`])}
                    title={b.occ.title}
                  >
                    <span className="cal-tevent__body">
                      <span className="cal-tevent__title">{title}</span>{' '}
                      <span className="cal-tevent__time tabular">{time}</span>{' '}
                      {tall && b.occ.location && <span className="cal-tevent__loc">{b.occ.location}</span>}{' '}
                      {tall && b.cols <= 2 && b.occ.memberIds.length > 0 && (
                        <span className="cal-tevent__who">
                          <AvatarStack memberIds={b.occ.memberIds} size={18} max={3} />
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
              {columns[i].more.map((m) => (
                <button
                  key={`more-${m.startMin}`}
                  type="button"
                  className="cal-tmore"
                  style={{ top: offset(Math.min(m.startMin, 1440 - MIN_BLOCK_MINUTES)), height: offset(MIN_BLOCK_MINUTES), left: `${(100 / m.cols) * m.col}%`, width: `${100 / m.cols}%` }}
                  onClick={() => onShowDay(key)}
                  aria-label={`${m.count} more event${m.count === 1 ? '' : 's'} at this time on ${format(range.days[i], 'EEEE d MMMM')}`}
                >
                  <span className="cal-tmore__body">+{m.count}</span>
                </button>
              ))}
              {key === todayKey && dayKey(now) === key && <div className="cal-now" style={{ top: offset(nowMinutes) }} aria-hidden="true" />}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
