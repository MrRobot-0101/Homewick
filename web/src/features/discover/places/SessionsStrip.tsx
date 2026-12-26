import { addDays, format } from 'date-fns';
import { Link } from 'react-router-dom';
import { useTimeFormatter } from '../../../lib/hooks';
import { useLocalEvents } from '../local/data';
import { localDays, localTimes, placeOf } from '../local/format';
import { PublisherCredits } from '../ProviderCredits';
import { formatDistance } from '../format';

/** Fewer than this and the strip is not worth its room. */
const WORTH_SHOWING = 3;
const NEAR_KM = 15;

/** The strip's heading, for the link to it near the top of the page. */
export const SESSIONS_TITLE = 'places-sessions-title';

/** This week's family sessions near home, or null when there are too few to show. */
export function useSessionsThisWeek() {
  const today = format(new Date(), 'yyyy-MM-dd');
  const list = useLocalEvents({ sessions: 'only', category: 'family', from: today, to: format(addDays(new Date(), 6), 'yyyy-MM-dd'), maxDistanceKm: NEAR_KM, group: true, lead: 'earliest', limit: 4 });
  // A card is one thing at one venue, however many days it is on.
  return list.data && list.data.total >= WORTH_SHOWING ? { today, events: list.data.events } : null;
}

/** "Classes and sessions this week": up to four family ones near home, and the way to the rest. */
export function SessionsStrip({ units }: { units: 'metric' | 'imperial' }) {
  const fmt = useTimeFormatter();
  const week = useSessionsThisWeek();
  if (!week) return null;
  return (
    <section className="places-sessions" aria-labelledby={SESSIONS_TITLE}>
      <h2 id={SESSIONS_TITLE} className="places-heading" tabIndex={-1}>
        Classes and sessions this week
      </h2>
      <ul>
        {week.events.map((e) => (
          <li key={e.id}>
            <Link className="places-sessions__name" to={`/discover/event/${encodeURIComponent(e.id)}`}>
              {e.title}
            </Link>
            <span>{[localDays(e, week.today), localTimes(e, fmt), placeOf(e.venue, e.town), formatDistance(e.distanceKm, units)].filter(Boolean).join(' · ')}</span>
            <span className="muted places-credit">
              <PublisherCredits credits={e.publisherCredits} />
            </span>
          </li>
        ))}
      </ul>
      <p className="muted">Check and book with the venue.</p>
      <Link className="h-btn h-btn--secondary h-btn--md" to="/discover?sessions=1">
        See all classes and sessions
      </Link>
    </section>
  );
}
