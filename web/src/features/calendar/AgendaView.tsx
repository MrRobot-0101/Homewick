import { format } from 'date-fns';
import { CalendarDays, Plus } from 'lucide-react';
import clsx from 'clsx';
import { Button, EmptyState, IconButton } from '../../ui';
import type { DecorLookup } from './data';
import { dayKey, relativeDay, type Occ, type TimeFormatter, type ViewRange } from './dates';
import { DecorLine, EventRow } from './parts';

interface AgendaViewProps {
  range: ViewRange;
  todayKey: string;
  today: Date;
  byDay: Map<string, Occ[]>;
  decor: DecorLookup;
  fmt: TimeFormatter;
  /** True while the first load is still running (no rows to show yet). */
  loading: boolean;
  /** The events could not be loaded (the page says so above): never claim the calendar is empty. */
  failed: boolean;
  filtered: boolean;
  onOpen: (occ: Occ) => void;
  onAdd: (day: string) => void;
  onClearFilters: () => void;
}

export function AgendaView({ range, todayKey, today, byDay, decor, fmt, loading, failed, filtered, onOpen, onAdd, onClearFilters }: AgendaViewProps) {
  // Days worth listing: anything with events, today (so the list always has an anchor), and bank holidays.
  const days = range.days.filter((d) => {
    const key = dayKey(d);
    if (byDay.get(key)?.length) return true;
    if (key === todayKey) return true;
    const dec = decor(key);
    // Bills only when a grown-up has turned the Bills layer on.
    return Boolean(dec?.holidays.some((h) => h.type === 'bank') || dec?.bills?.length || dec?.offers?.length || dec?.localEvents?.length);
  });
  const anyBills = range.days.some((d) => Boolean(decor(dayKey(d))?.bills?.length || decor(dayKey(d))?.offers?.length || decor(dayKey(d))?.localEvents?.length));
  const anyEvents = byDay.size > 0 || anyBills;

  if (!anyEvents && failed) return <div className="cal-agenda" />;

  if (!anyEvents && !loading) {
    return (
      <div className="cal-agenda">
        <EmptyState
          icon={<CalendarDays size={40} />}
          title={filtered ? 'Nothing matches these filters' : 'Nothing planned'}
          body={filtered ? 'There are no events for the people and categories you have picked in the next two months.' : `The next two months from ${format(range.start, 'd MMMM')} are wide open.`}
          action={
            filtered ? (
              <Button onClick={onClearFilters}>Clear filters</Button>
            ) : (
              <Button variant="primary" icon={<Plus size={18} />} onClick={() => onAdd(dayKey(range.start))}>
                Add an event
              </Button>
            )
          }
        />
      </div>
    );
  }

  return (
    <div className="cal-agenda">
      {days.map((d) => {
        const key = dayKey(d);
        const list = byDay.get(key) ?? [];
        const relative = relativeDay(key, todayKey);
        const dec = decor(key);
        return (
          <section key={key} className={clsx('cal-agenda__day', key === todayKey && 'is-today')} aria-label={format(d, 'EEEE d MMMM')}>
            <header className="cal-agenda__head">
              <div className="cal-agenda__date" aria-hidden="true">
                <span className="cal-agenda__dow">{format(d, 'EEE')}</span>
                <span className="cal-agenda__num">{format(d, 'd')}</span>
              </div>
              <div className="cal-agenda__titles">
                <h2>{relative ?? format(d, 'EEEE')}</h2>
                <span className="muted">{format(d, d.getFullYear() === today.getFullYear() ? 'd MMMM' : 'd MMMM yyyy')}</span>
              </div>
              <IconButton label={`Add an event on ${format(d, 'EEEE d MMMM')}`} onClick={() => onAdd(key)}>
                <Plus size={20} />
              </IconButton>
            </header>
            <DecorLine decor={dec} />
            {list.length ? (
              <ul className="cal-rows">
                {list.map((o) => (
                  <li key={o.occurrenceId}>
                    <EventRow occ={o} day={key} fmt={fmt} today={today} onOpen={onOpen} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="cal-agenda__none muted">{loading ? 'Loading…' : key === todayKey ? 'Nothing on today.' : 'Nothing planned.'}</p>
            )}
          </section>
        );
      })}
    </div>
  );
}
