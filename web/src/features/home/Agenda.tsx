import { useMemo, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';
import { addDays, differenceInMinutes, format } from 'date-fns';
import { CalendarPlus, CloudOff, MapPin, Repeat, Sunrise } from 'lucide-react';
import clsx from 'clsx';
import type { Category, EventOccurrence, ID, IsoDate } from '@hearth/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useCategories, useTimeFormatter } from '../../lib/hooks';
import { AvatarStack, Button, EmptyState } from '../../ui';
import { HomeCard, SkeletonCard } from './parts';
import { isoDate, occursOn } from './time';

const TOMORROW_PEEK = 3;

const eventUrl = (ev: EventOccurrence, day: IsoDate) => `/calendar${qs({ event: ev.id, date: day })}`;
const isMine = (ev: EventOccurrence, meId: ID | undefined) => ev.memberIds.length === 0 || (meId !== undefined && ev.memberIds.includes(meId));

function colourStyle(ev: EventOccurrence, categories: Map<ID, Category>): CSSProperties | undefined {
  const colour = ev.categoryId ? categories.get(ev.categoryId)?.color : undefined;
  return colour ? ({ '--ev-color': colour } as CSSProperties) : undefined;
}

/** All-day first, then by start time. */
function forDay(events: EventOccurrence[], day: IsoDate): { allDay: EventOccurrence[]; timed: EventOccurrence[] } {
  const on = events.filter((e) => occursOn(e, day));
  return {
    allDay: on.filter((e) => e.allDay),
    timed: on.filter((e) => !e.allDay).sort((a, b) => a.occurrenceStart.localeCompare(b.occurrenceStart)),
  };
}

function TimedRow({ ev, day, now, isNext, categories, meId }: { ev: EventOccurrence; day: IsoDate; now: Date; isNext: boolean; categories: Map<ID, Category>; meId: ID | undefined }) {
  const fmt = useTimeFormatter();
  const start = new Date(ev.occurrenceStart);
  const end = new Date(ev.occurrenceEnd);
  const startsToday = isoDate(start) === day;
  const endsToday = isoDate(end) === day;
  const hasLength = end.getTime() > start.getTime();
  const past = (hasLength ? end : start).getTime() <= now.getTime();
  const live = hasLength && start.getTime() <= now.getTime() && !past;
  const minsAway = differenceInMinutes(start, now);
  const soon = isNext && !live && minsAway > 0 && minsAway <= 60;

  return (
    <li>
      <Link to={eventUrl(ev, day)} className={clsx('home-ev', !isMine(ev, meId) && 'is-other', past && 'is-past', live && 'is-live')} style={colourStyle(ev, categories)}>
        <span className="home-ev__time tabular">
          <span className="home-ev__start">{startsToday ? fmt(start).trim() : 'Ongoing'}</span>
          {hasLength && <span className="home-ev__end">{endsToday ? fmt(end).trim() : startsToday ? 'overnight' : 'all day'}</span>}
        </span>
        <span className="home-ev__bar" aria-hidden />
        <span className="home-ev__body">
          <span className="home-ev__title">
            {ev.title}
            {ev.isRecurring && <Repeat size={12} className="home-ev__repeat" aria-label="Repeats" />}
          </span>
          {(ev.location || live || soon) && (
            <span className="home-ev__meta">
              {live && <span className="home-ev__badge home-ev__badge--live">Now</span>}
              {soon && <span className="home-ev__badge">in {minsAway} min</span>}
              {ev.location && (
                <span className="home-ev__place">
                  <MapPin size={13} aria-hidden />
                  <span>{ev.location}</span>
                </span>
              )}
            </span>
          )}
        </span>
        <AvatarStack memberIds={ev.memberIds} size={26} max={3} />
      </Link>
    </li>
  );
}

function AllDayChips({ events, day, categories, meId }: { events: EventOccurrence[]; day: IsoDate; categories: Map<ID, Category>; meId: ID | undefined }) {
  return (
    <ul className="home-allday" aria-label="All day">
      {events.map((ev) => {
        const icon = ev.source === 'birthday' ? '🎂' : ev.categoryId ? categories.get(ev.categoryId)?.icon : undefined;
        return (
          <li key={ev.occurrenceId}>
            <Link to={eventUrl(ev, day)} className={clsx('home-allday__chip', !isMine(ev, meId) && 'is-other')} style={colourStyle(ev, categories)}>
              {icon ? <span aria-hidden>{icon}</span> : <span className="home-allday__dot" aria-hidden />}
              <span className="home-allday__title">{ev.title}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

/** Today's timeline, with all-day things as chips above it and a short look at tomorrow below. */
export function Agenda({ now }: { now: Date }) {
  const { me } = useAuth();
  const navigate = useNavigate();
  const fmt = useTimeFormatter();
  const categoryList = useCategories();
  const categories = useMemo(() => new Map(categoryList.map((c) => [c.id, c])), [categoryList]);

  const today = isoDate(now);
  const tomorrow = isoDate(addDays(now, 1));
  // One request covers today and the "Tomorrow" peek; each day is then picked out locally.
  const q = useQuery({
    queryKey: ['events', 'home', today, tomorrow],
    queryFn: () => api.get<EventOccurrence[]>(`/api/events${qs({ from: today, to: tomorrow })}`),
  });

  const events = useMemo(() => (Array.isArray(q.data) ? q.data : []), [q.data]);
  const todays = useMemo(() => forDay(events, today), [events, today]);
  const tomorrows = useMemo(() => forDay(events, tomorrow), [events, tomorrow]);

  if (q.isPending) return <SkeletonCard rows={3} titleWidth={84} />;

  if (!q.data) {
    return (
      <HomeCard title="Today" link={{ to: '/calendar', label: 'Calendar' }}>
        <p className="home-quiet">
          <CloudOff size={18} aria-hidden />
          <span>Can’t load today’s plans just now. They’ll appear here as soon as the calendar is back.</span>
        </p>
      </HomeCard>
    );
  }

  const nextUp = todays.timed.find((e) => new Date(e.occurrenceStart).getTime() > now.getTime());
  const todayCount = todays.allDay.length + todays.timed.length;
  const tomorrowAll = [...tomorrows.allDay, ...tomorrows.timed];
  const tomorrowHidden = tomorrowAll.length - TOMORROW_PEEK;
  const tomorrowUrl = `/calendar${qs({ date: tomorrow })}`;

  return (
    <HomeCard title="Today" meta={todayCount > 0 ? `${todayCount} ${todayCount === 1 ? 'thing' : 'things'} on` : undefined} link={{ to: '/calendar', label: 'Calendar' }} className="home-agenda">
      {todayCount === 0 ? (
        <EmptyState
          icon={<Sunrise size={36} strokeWidth={1.5} aria-hidden />}
          title="Nothing on today"
          body="A clear day. Enjoy it, or plan something."
          action={
            <Button variant="primary" icon={<CalendarPlus size={18} />} onClick={() => navigate('/calendar?new=1')}>
              Add event
            </Button>
          }
        />
      ) : (
        <>
          {todays.allDay.length > 0 && <AllDayChips events={todays.allDay} day={today} categories={categories} meId={me?.id} />}
          {todays.timed.length > 0 ? (
            <ol className="home-timeline">
              {todays.timed.map((ev) => (
                <TimedRow key={ev.occurrenceId} ev={ev} day={today} now={now} isNext={ev === nextUp} categories={categories} meId={me?.id} />
              ))}
            </ol>
          ) : (
            <p className="home-agenda__none muted">Nothing at a set time today.</p>
          )}
        </>
      )}

      {tomorrowAll.length > 0 && (
        <section className="home-tomorrow" aria-label="Tomorrow">
          <header className="home-tomorrow__head">
            <h3>
              Tomorrow <span>{format(addDays(now, 1), 'EEE d MMM')}</span>
            </h3>
            {tomorrowHidden > 0 && (
              <Link to={tomorrowUrl} className="home-tomorrow__more">
                +{tomorrowHidden} more
              </Link>
            )}
          </header>
          <ul className="home-tomorrow__list">
            {tomorrowAll.slice(0, TOMORROW_PEEK).map((ev) => (
              <li key={ev.occurrenceId}>
                <Link to={eventUrl(ev, tomorrow)} className={clsx('home-peek', !isMine(ev, me?.id) && 'is-other')} style={colourStyle(ev, categories)}>
                  <span className="home-peek__time tabular">{ev.allDay ? 'All day' : isoDate(new Date(ev.occurrenceStart)) === tomorrow ? fmt(ev.occurrenceStart).trim() : 'Ongoing'}</span>
                  <span className="home-peek__dot" aria-hidden />
                  <span className="home-peek__title">{ev.title}</span>
                  <AvatarStack memberIds={ev.memberIds} size={22} max={3} />
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </HomeCard>
  );
}
