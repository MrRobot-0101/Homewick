import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { addDays, differenceInCalendarDays, format, parseISO } from 'date-fns';
import type { AgendaItem, EventOccurrence } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useMealsToday } from './areas';
import { HomeCard, SkeletonCard } from './parts';
import { isoDate } from './time';

const DAYS_AHEAD = 21;
const MAX_ROWS = 6;

function when(item: AgendaItem, now: Date): string {
  const days = differenceInCalendarDays(parseISO(item.date), now);
  if (days <= 0) return item.endDate && item.endDate > item.date ? 'Now' : 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 7) return format(parseISO(item.date), 'EEEE');
  return format(parseISO(item.date), 'EEE d MMM');
}

/**
 * Dated things from every part of Homewick — a vet visit, an MOT, a birthday, a holiday payment —
 * in one list. The server only sends what this person may see.
 *
 * While the "Today's plans" card is on the page it already lists the calendar for today and tomorrow,
 * so anything the calendar shows on those two days is left out here (by its event when the item names
 * one, else on the server's word that the calendar has it). Later days keep everything.
 */
export function ComingUp({ now, dinnerCardOn = false, agendaCardOn = false }: { now: Date; dinnerCardOn?: boolean; agendaCardOn?: boolean }) {
  const from = isoDate(now);
  const to = isoDate(addDays(now, DAYS_AHEAD));
  const tomorrow = isoDate(addDays(now, 1));
  const q = useQuery({
    queryKey: ['agenda', from, to],
    queryFn: () => api.get<AgendaItem[]>(`/api/agenda${qs({ from, to })}`),
    staleTime: 5 * 60_000,
  });
  // The same request (and cache entry) as the "Today's plans" card.
  const calendar = useQuery({
    queryKey: ['events', 'home', from, tomorrow],
    queryFn: () => api.get<EventOccurrence[]>(`/api/events${qs({ from, to: tomorrow })}`),
    enabled: agendaCardOn,
    staleTime: 60_000,
  });

  // Food the dinner card is already saying to use up is not repeated here (the meals area reports it as "expiry-<item id>").
  const useUp = useMealsToday(dinnerCardOn)?.expiringSoon;

  if (q.isPending) return <SkeletonCard rows={3} />;
  const onDinnerCard = new Set(dinnerCardOn && Array.isArray(useUp) ? useUp.map((i) => `expiry-${i.id}`) : []);
  const shownOnCalendar = agendaCardOn && Array.isArray(calendar.data) ? new Set(calendar.data.map((e) => e.id)) : null;
  const onPlansCard = (item: AgendaItem): boolean => {
    if (!shownOnCalendar || item.date > tomorrow) return false;
    if (item.eventId) return shownOnCalendar.has(item.eventId);
    return item.onCalendar === true;
  };
  const items = Array.isArray(q.data) ? q.data.filter((item) => !(item.module === 'meals' && onDinnerCard.has(item.id)) && !onPlansCard(item)) : [];
  if (items.length === 0) return null;

  const rows = items.slice(0, MAX_ROWS);
  const more = items.length - rows.length;
  return (
    <HomeCard title="Coming up" meta={more > 0 ? `and ${more} more` : undefined}>
      <ul className="home-coming">
        {rows.map((item) => (
          <li key={`${item.module}:${item.id}:${item.date}`}>
            <Link to={item.url} className="home-coming__row">
              <span className="home-coming__icon" aria-hidden>
                {item.icon}
              </span>
              <span className="home-coming__text">
                <strong>{item.title}</strong>
                {item.detail && <span>{item.detail}</span>}
              </span>
              <span className="home-coming__when">
                {when(item, now)}
                {item.time && ` · ${item.time}`}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </HomeCard>
  );
}
