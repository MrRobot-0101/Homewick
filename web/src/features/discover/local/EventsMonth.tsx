import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { addMonths, format, parseISO } from 'date-fns';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { IsoDate, LocalEvent } from '@homewick/shared';
import { IconButton, LoadingBlock } from '../../../ui';
import { shortDay } from '../format';
import { LocalEventCard } from './LocalEventCard';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** Runs longer than this are listed under the chosen day, not drawn in every cell. */
const LONG_RUN_DAYS = 3;

const spanDays = (e: LocalEvent) => Math.round((parseISO(e.endDate).getTime() - parseISO(e.startDate).getTime()) / 86_400_000) + 1;

/** Calendar view of local events: a month grid (tap a day to see what's on), Monday first. */
export function EventsMonth({
  month,
  onMonth,
  events,
  loading,
  today,
  units,
  onAdd,
}: {
  month: string;
  onMonth: (m: string) => void;
  events: LocalEvent[];
  loading: boolean;
  today: IsoDate;
  units: 'metric' | 'imperial';
  onAdd: (e: LocalEvent) => void;
}) {
  const first = parseISO(`${month}-01`);
  const daysInMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  const lead = (first.getDay() + 6) % 7;
  const dayKeys = Array.from({ length: daysInMonth }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
  const [chosen, setChosen] = useState<IsoDate | null>(null);
  const selected = chosen && chosen.startsWith(month) ? chosen : today.startsWith(month) ? today : dayKeys[0];

  const byDay = useMemo(() => {
    const short = new Map<string, LocalEvent[]>();
    const all = new Map<string, LocalEvent[]>();
    for (const e of events) {
      const isShort = spanDays(e) <= LONG_RUN_DAYS;
      for (const d of dayKeys) {
        if (d < e.startDate || d > e.endDate) continue;
        all.set(d, [...(all.get(d) ?? []), e]);
        if (isShort) short.set(d, [...(short.get(d) ?? []), e]);
      }
    }
    return { short, all };
  }, [events, dayKeys]);

  const dayEvents = [...(byDay.all.get(selected) ?? [])].sort((a, b) => spanDays(a) - spanDays(b) || a.start.localeCompare(b.start));
  const shown = dayEvents.filter((e) => spanDays(e) <= LONG_RUN_DAYS);
  const runs = dayEvents.filter((e) => spanDays(e) > LONG_RUN_DAYS);
  const step = (n: number) => onMonth(format(addMonths(first, n), 'yyyy-MM'));
  const canGoBack = month > today.slice(0, 7);

  return (
    <div className="lev-month">
      <div className="lev-month__head">
        <IconButton label="Previous month" onClick={() => step(-1)} disabled={!canGoBack}>
          <ChevronLeft size={22} />
        </IconButton>
        <h2 className="lev-month__title">{format(first, 'MMMM yyyy')}</h2>
        <IconButton label="Next month" onClick={() => step(1)}>
          <ChevronRight size={22} />
        </IconButton>
      </div>
      <div className="lev-grid" role="grid" aria-label={`Local events in ${format(first, 'MMMM yyyy')}`}>
        {WEEKDAYS.map((w) => (
          <span key={w} className="lev-grid__wd" aria-hidden="true">
            {w}
          </span>
        ))}
        {Array.from({ length: lead }, (_, i) => (
          <span key={`pad-${i}`} className="lev-grid__pad" aria-hidden="true" />
        ))}
        {dayKeys.map((d) => {
          const s = byDay.short.get(d) ?? [];
          const n = byDay.all.get(d)?.length ?? 0;
          const past = d < today;
          return (
            <button
              key={d}
              type="button"
              className={clsx('lev-day', d === selected && 'is-selected', d === today && 'is-today', past && 'is-past')}
              aria-pressed={d === selected}
              aria-label={`${shortDay(d, today)}: ${n ? `${n} event${n === 1 ? '' : 's'}` : 'nothing listed'}`}
              onClick={() => setChosen(d)}
            >
              <span className="lev-day__num">{Number(d.slice(8))}</span>
              {s.slice(0, 2).map((e) => (
                <span key={e.id} className={clsx('lev-day__ev', e.status === 'cancelled' && 'is-cancelled')}>
                  {e.title}
                </span>
              ))}
              {s.length > 2 && <span className="lev-day__more">+{s.length - 2}</span>}
              {n > 0 && <span className="lev-day__dot" aria-hidden="true">{n}</span>}
            </button>
          );
        })}
      </div>

      {loading ? (
        <LoadingBlock label="Looking for what's on…" />
      ) : (
        <section className="lev-month__day" aria-live="polite">
          <h3 className="dsc-heading">{shortDay(selected, today)}</h3>
          {dayEvents.length === 0 && <p className="muted">Nothing listed for this day.</p>}
          {shown.length > 0 && (
            <ul className="dsc-grid dsc-grid--events">
              {shown.map((e) => (
                <li key={e.id}>
                  <LocalEventCard event={e} today={today} units={units} onAdd={onAdd} />
                </li>
              ))}
            </ul>
          )}
          {runs.length > 0 && (
            <>
              <h4 className="lev-month__runs">Also running ({runs.length})</h4>
              <ul className="dsc-grid dsc-grid--events">
                {runs.map((e) => (
                  <li key={e.id}>
                    <LocalEventCard event={e} today={today} units={units} onAdd={onAdd} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>
      )}
    </div>
  );
}
