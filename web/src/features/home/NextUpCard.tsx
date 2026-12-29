import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { addDays } from 'date-fns';
import type { EventOccurrence } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useTimeFormatter } from '../../lib/hooks';
import { nextUp } from './nextUp';
import { isoDate } from './time';

const MAX_ALL_DAY = 2;

/**
 * Directly under the greeting: "08:30 · School run · in 1 hour", tapping through to that occurrence, with
 * today's all-day reminders on their own line below. Shares the Today card's request, so it costs nothing extra.
 */
export function NextUp({ now }: { now: Date }) {
  const { me } = useAuth();
  const fmt = useTimeFormatter();
  const today = isoDate(now);
  const tomorrow = isoDate(addDays(now, 1));
  const q = useQuery({
    queryKey: ['events', 'home', today, tomorrow],
    queryFn: () => api.get<EventOccurrence[]>(`/api/events${qs({ from: today, to: tomorrow })}`),
  });
  const next = useMemo(() => (Array.isArray(q.data) ? nextUp(q.data, now, me?.id) : null), [q.data, now, me?.id]);
  if (!next) return null;

  const link = (ev: EventOccurrence, day: string) => `/calendar${qs({ event: ev.id, date: day, occ: ev.occurrenceStart })}`;
  const shown = next.allDay.slice(0, MAX_ALL_DAY);
  const more = next.allDay.length - shown.length;

  return (
    <div className="home-next">
      {next.event && (
        <Link to={link(next.event, next.day)} className="home-next__event">
          <strong className="tabular">{fmt(next.event.occurrenceStart).trim()}</strong>
          <span className="home-next__title">{next.event.title}</span>
          <span className="home-next__when">{next.when.charAt(0).toUpperCase() + next.when.slice(1)}</span>
        </Link>
      )}
      {shown.length > 0 && (
        <ul className="home-next__allday" aria-label="All day today">
          {shown.map((ev) => (
            <li key={ev.occurrenceId}>
              <Link to={link(ev, today)}>{ev.title}</Link>
            </li>
          ))}
          {more > 0 && <li className="home-next__more">and {more} more</li>}
        </ul>
      )}
    </div>
  );
}
