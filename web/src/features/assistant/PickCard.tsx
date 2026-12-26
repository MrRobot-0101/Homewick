import { Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { Clock, ExternalLink, MapPin, Navigation, ShieldCheck, Sparkles, Ticket, Utensils } from 'lucide-react';
import type { AssistantAction, EmberPick, EmberPickPlace, EmberPickPlan } from '@homewick/shared';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { clockLabel, planTotalLabel } from '../discover/plan/format';
import { safeUrl, shortDay } from '../discover/format';
import { PROVIDER_CREDITS, PublisherCredits } from '../discover/ProviderCredits';
import { useLocalEvent } from '../discover/local/data';
import { localDays, localPrice, localTimes } from '../discover/local/format';
// The card is also drawn in Plan my day's timeline, which may load before the chat.
import './assistant.css';

/**
 * "Ember picks, app shows" (0.9.3): one thing Ember suggested, drawn by the app from its own data. Ember's words are
 * only the "why" line, labelled as Ember's. An event is the Discover listing itself, read live by id: its exact title,
 * times, price, source and the provider's credit and link (Data Thistle's logo and "Add or update an event"). When the
 * listing has gone (expired from the provider's permitted cache), the card says so. A place shows its open-data facts.
 *
 * 0.9.4: an event card shows the showing Ember chose (the day and time it suggested, from the listing's own times)
 * with the day's other times, not the listing's first showing. A plan card shows one Plan my day option: its times,
 * stops and total, so every figure Ember mentions is on screen; a listing stop in it is that listing's own card.
 */
export function PickCard({ action }: { action: AssistantAction }) {
  const pick = action.pick;
  if (!pick) return null;
  return (
    <li className="ember-pick">
      {pick.type === 'event' && pick.eventId ? <EventPick id={pick.eventId} showing={pick.showing ?? null} /> : pick.type === 'plan' && pick.plan ? <PlanPick plan={pick.plan} url={action.url} /> : pick.place ? <PlacePick place={pick.place} /> : null}
      {pick.why && (
        <p className="ember-pick__why">
          <Sparkles size={14} aria-hidden="true" /> <span className="sr-only">Ember says: </span>
          {pick.why}
        </p>
      )}
    </li>
  );
}

/**
 * The chosen showing in words: "Sat 19 Dec · 14:30 (also 18:00)", or "Sat 19 Dec · time not listed for this day" when
 * the listing gives none. Null when there is no showing, or it is outside the listing's dates (then the listing's own
 * dates are shown).
 */
export function showingText(showing: EmberPick['showing'], e: { startDate: string; endDate: string }, today: string, fmt: (d: Date | string) => string): string | null {
  if (!showing || showing.date < e.startDate || showing.date > e.endDate) return null;
  const day = shortDay(showing.date, today);
  const at = (t: string) => fmt(parseISO(`${showing.date}T${t}:00`)).trim();
  if (!showing.times.length) return `${day} · time not listed for this day`;
  const [first, ...more] = showing.times;
  return `${day} · ${at(first!)}${more.length ? ` (also ${more.slice(0, 5).map(at).join(', ')})` : ''}`;
}

export function EventPick({ id, showing = null, compact = false }: { id: string; showing?: EmberPick['showing']; compact?: boolean }) {
  const q = useLocalEvent(id);
  const fmt = useTimeFormatter();
  if (q.isLoading) return <p className="ember-pick__gone muted">Loading the listing…</p>;
  const e = q.data;
  if (!e) return <p className="ember-pick__gone muted">This listing is no longer available.</p>;
  const today = format(new Date(), 'yyyy-MM-dd');
  const price = localPrice(e);
  const chosen = showingText(showing, e, today, fmt);
  const time = localTimes(e, fmt);
  const runs = e.startDate !== e.endDate ? localDays(e, today) : null;
  const book = safeUrl(e.bookingUrl ?? e.url);
  const where = [e.venue, e.town && !e.venue.includes(e.town) ? e.town : null].filter(Boolean).join(' · ');
  return (
    <>
      <Link className="ember-pick__title" to={`/discover/event/${encodeURIComponent(e.id)}`}>
        {e.title}
      </Link>
      <ul className="ember-pick__meta">
        <li>
          <Clock size={14} aria-hidden="true" /> {chosen ?? [localDays(e, today), time].filter(Boolean).join(' · ')}
        </li>
        {chosen && runs && !compact && <li className="muted">Runs {runs.replace(/^On now · /, 'now, ')}</li>}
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
      {e.publisherCredits && (
        <p className="ember-pick__credit muted">
          <PublisherCredits credits={e.publisherCredits} />
        </p>
      )}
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

/** One Plan my day option, as the planner worked it out. A listing stop is the listing's own card. */
function PlanPick({ plan: p, url }: { plan: EmberPickPlan; url: string }) {
  const today = format(new Date(), 'yyyy-MM-dd');
  const tf = useSettings()?.timeFormat ?? '24h';
  return (
    <>
      <Link className="ember-pick__title" to={url}>
        {p.title ?? 'A plan with a local listing'}
      </Link>
      <ul className="ember-pick__meta">
        <li>
          <Navigation size={14} aria-hidden="true" /> {shortDay(p.date, today)} · leave {clockLabel(p.leaveAt, tf)} · home {clockLabel(p.returnAt, tf)}
        </li>
        <li>
          <Ticket size={14} aria-hidden="true" /> {planTotalLabel(p.total)}
          {/^£[\d.,]+$/.test(p.total) && p.unknownCosts ? ` · ${p.unknownCosts} ${p.unknownCosts === 1 ? 'cost' : 'costs'} not known` : ''}
        </li>
      </ul>
      <ol className="ember-pick__stops">
        {p.stops.map((s, i) => (
          <li key={i}>
            <span className="ember-pick__stoptime">
              {clockLabel(s.start, tf)}–{clockLabel(s.end, tf)}
            </span>
            {s.eventId ? (
              <div className="ember-pick__stoplisting">
                <EventPick id={s.eventId} showing={s.showing ? { date: p.date, times: [s.showing] } : null} compact />
              </div>
            ) : (
              <span>
                {s.kind === 'meal' && <Utensils size={14} aria-hidden="true" />} {s.title ?? 'A stop from local listings (see the plan)'}
                {s.cost ? ` · ${s.cost}` : ''}
                {s.hoursNote && /not listed|not known/.test(s.hoursNote) ? <small className="muted"> · {s.hoursNote}</small> : null}
              </span>
            )}
          </li>
        ))}
      </ol>
      <p className="ember-pick__source muted">Nothing is booked. Open the plan to check it and add it to the calendar.</p>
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
