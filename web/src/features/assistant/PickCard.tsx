import { Link } from 'react-router-dom';
import { format } from 'date-fns';
import { Clock, ExternalLink, MapPin, ShieldCheck, Sparkles, Ticket } from 'lucide-react';
import type { AssistantAction, EmberPickPlace } from '@homewick/shared';
import { useTimeFormatter } from '../../lib/hooks';
import { safeUrl } from '../discover/format';
import { PROVIDER_CREDITS } from '../discover/ProviderCredits';
import { useLocalEvent } from '../discover/local/data';
import { localDays, localPrice, localTimes } from '../discover/local/format';

/**
 * "Ember picks, app shows" (0.9.3): one thing Ember suggested, drawn by the app from its own data. Ember's words are
 * only the "why" line, labelled as Ember's. An event is the Discover listing itself, read live by id: its exact title,
 * times, price, source and the provider's credit and link (Data Thistle's logo and "Add or update an event"). When the
 * listing has gone (expired from the provider's permitted cache), the card says so. A place shows its open-data facts.
 */
export function PickCard({ action }: { action: AssistantAction }) {
  const pick = action.pick;
  if (!pick) return null;
  return (
    <li className="ember-pick">
      {pick.type === 'event' && pick.eventId ? <EventPick id={pick.eventId} /> : pick.place ? <PlacePick place={pick.place} /> : null}
      {pick.why && (
        <p className="ember-pick__why">
          <Sparkles size={14} aria-hidden="true" /> <span className="sr-only">Ember says: </span>
          {pick.why}
        </p>
      )}
    </li>
  );
}

function EventPick({ id }: { id: string }) {
  const q = useLocalEvent(id);
  const fmt = useTimeFormatter();
  if (q.isLoading) return <p className="ember-pick__gone muted">Loading the listing…</p>;
  const e = q.data;
  if (!e) return <p className="ember-pick__gone muted">This listing is no longer available.</p>;
  const today = format(new Date(), 'yyyy-MM-dd');
  const price = localPrice(e);
  const time = localTimes(e, fmt);
  const book = safeUrl(e.bookingUrl ?? e.url);
  const where = [e.venue, e.town && !e.venue.includes(e.town) ? e.town : null].filter(Boolean).join(' · ');
  return (
    <>
      <Link className="ember-pick__title" to={`/discover/event/${encodeURIComponent(e.id)}`}>
        {e.title}
      </Link>
      <ul className="ember-pick__meta">
        <li>
          <Clock size={14} aria-hidden="true" /> {[localDays(e, today), time].filter(Boolean).join(' · ')}
        </li>
        {where && (
          <li>
            <MapPin size={14} aria-hidden="true" /> {where}
          </li>
        )}
        <li>
          <Ticket size={14} aria-hidden="true" /> {price ?? 'Price not listed'}
          {typeof e.ageMin === 'number' && e.ageMin > 0 ? ` · ${e.ageMin}+` : ''}
        </li>
      </ul>
      <p className="ember-pick__source muted">
        From {e.sources.map((s) => s.label).join(', ')}
        {book && (
          <>
            {' · '}
            <a href={book} target="_blank" rel="noopener noreferrer">
              Event page <ExternalLink size={12} aria-hidden="true" />
            </a>
          </>
        )}
      </p>
      {(e.credits ?? []).filter((c) => PROVIDER_CREDITS[c]).map((c) => {
        const Credit = PROVIDER_CREDITS[c]!;
        return (
          <p key={c} className="ember-pick__credit muted">
            <Credit />
          </p>
        );
      })}
    </>
  );
}

function PlacePick({ place: p }: { place: EmberPickPlace }) {
  const url = safeUrl(p.url);
  return (
    <>
      {url ? (
        <a className="ember-pick__title" href={url} target="_blank" rel="noopener noreferrer">
          {p.name}
        </a>
      ) : (
        <span className="ember-pick__title">{p.name}</span>
      )}
      <ul className="ember-pick__meta">
        <li>
          <MapPin size={14} aria-hidden="true" /> {[p.kind, p.town, p.distance].filter(Boolean).join(' · ')}
        </li>
        {p.hours && (
          <li>
            <Clock size={14} aria-hidden="true" /> {p.hours}
          </li>
        )}
        <li>
          <Ticket size={14} aria-hidden="true" /> {p.price}
        </li>
        {p.hygiene && (
          <li>
            <ShieldCheck size={14} aria-hidden="true" /> Food hygiene rating {p.hygiene.rating}
            {/^\d$/.test(p.hygiene.rating) ? ' out of 5' : ''} (rated {p.hygiene.date})
          </li>
        )}
        {p.notable && <li className="ember-pick__notable">{p.notable}</li>}
        {p.facilities.length > 0 && <li>{p.facilities.join(' · ')}</li>}
      </ul>
      {p.credits.length > 0 && <p className="ember-pick__source muted">{p.credits.join(' · ')}</p>}
    </>
  );
}
