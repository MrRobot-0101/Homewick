import type { CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { ChevronRight } from 'lucide-react';
import type { TripSummary } from '@hearth/shared';
import { useTimeFormatter } from '../../lib/hooks';
import { Card } from '../../ui';
import { inDays, pounds, useNextTrip } from './areas';

/** The countdown starts two months out; before that a trip is just a date in the diary. */
const SHOW_FROM_DAYS = 60;
const MAX_ENTRIES = 4;

function dates(trip: TripSummary): string {
  if (!trip.startDate || !trip.endDate) return '';
  const a = parseISO(trip.startDate);
  const b = parseISO(trip.endDate);
  if (trip.startDate === trip.endDate) return format(a, 'EEE d MMM');
  return `${format(a, a.getMonth() === b.getMonth() ? 'EEE d' : 'EEE d MMM')} – ${format(b, 'EEE d MMM')}`;
}

/**
 * The next trip: a countdown in sleeps while it is on the way, and today's plan once the family
 * is away. Money (a balance to pay) is only ever sent to adults, so only they see that line.
 */
export function TripCard() {
  const clock = useTimeFormatter();
  const data = useNextTrip();
  const trip = data?.trip;
  if (!data || !trip) return null;

  const away = trip.phase === 'now';
  const days = trip.daysUntil;
  if (!away && (trip.phase !== 'upcoming' || days === null || days > SHOW_FROM_DAYS)) return null;

  const where = [trip.destination, trip.country].filter(Boolean).join(', ');
  const to = `/trips/${encodeURIComponent(trip.id)}`;
  const style = { '--trip': trip.color } as CSSProperties;
  const hhmm = (time: string) => clock(new Date(`${data.today}T${time}:00`));

  if (away) {
    const entries = (Array.isArray(data.todayEntries) ? data.todayEntries : []).slice(0, MAX_ENTRIES);
    const more = (data.todayEntries?.length ?? 0) - entries.length;
    const length = trip.nights !== null ? trip.nights + 1 : null;
    return (
      <Card className="home-card home-trip" style={style}>
        <Link to={to} className="home-trip__head">
          <span className="home-trip__emoji" aria-hidden>
            {trip.emoji}
          </span>
          <span className="home-trip__text">
            <strong>{trip.name}</strong>
            <span>{[trip.dayNumber ? `Day ${trip.dayNumber}${length ? ` of ${length}` : ''}` : 'On holiday', where].filter(Boolean).join(' · ')}</span>
          </span>
          <ChevronRight size={18} aria-hidden className="home-trip__go" />
        </Link>
        {entries.length > 0 ? (
          <ul className="home-trip__plan">
            {entries.map((e) => (
              <li key={e.key}>
                <span className="home-trip__time">{e.time ? hhmm(e.time) : 'Today'}</span>
                <span aria-hidden>{e.icon}</span>
                <span className="home-trip__what">
                  <strong>{e.title}</strong>
                  {(e.detail || e.place) && <span>{e.detail || e.place}</span>}
                </span>
              </li>
            ))}
            {more > 0 && <li className="home-trip__more">and {more} more today</li>}
          </ul>
        ) : (
          <p className="home-trip__free">Nothing planned for today — a free day.</p>
        )}
      </Card>
    );
  }

  const sleeps = days ?? 0;
  const packing = trip.packing?.mine ?? trip.packing;
  const packLine = sleeps <= 14 && packing && packing.total > 0 ? `${packing.packed} of ${packing.total} packed` : null;
  const deadline = trip.deadlines?.find((d) => d.kind === 'balance' && d.amount !== null && d.daysLeft !== null && d.daysLeft <= 30) ?? null;
  const paperwork = trip.documentWarnings?.[0] ?? null;

  return (
    <Card className="home-card home-trip" style={style}>
      <Link to={to} className="home-trip__head">
        {sleeps > 0 ? (
          <span className="home-trip__count">
            <b>{sleeps}</b>
            <i>{sleeps === 1 ? 'sleep to go' : 'sleeps to go'}</i>
          </span>
        ) : (
          <span className="home-trip__emoji" aria-hidden>
            {trip.emoji}
          </span>
        )}
        <span className="home-trip__text">
          <strong>
            {sleeps > 0 && <span aria-hidden>{trip.emoji} </span>}
            {trip.name}
          </strong>
          {sleeps === 0 && <span>Today is the day</span>}
          {where && <span>{where}</span>}
          <span>{dates(trip)}</span>
        </span>
        <ChevronRight size={18} aria-hidden className="home-trip__go" />
      </Link>
      {(packLine || deadline || paperwork) && (
        <ul className="home-trip__notes">
          {packLine && <li>🧳 {packLine}</li>}
          {deadline && (
            <li>
              💷 {pounds(deadline.amount!)} to pay for {deadline.title} {deadline.daysLeft! < 0 ? `— was due ${inDays(deadline.daysLeft!)}` : inDays(deadline.daysLeft!)}
            </li>
          )}
          {paperwork && <li>🛂 {paperwork.title}</li>}
        </ul>
      )}
    </Card>
  );
}
