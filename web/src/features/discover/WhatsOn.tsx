import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import { CalendarDays, CalendarPlus, CalendarSearch, Clock, ExternalLink, MapPin, Ticket } from 'lucide-react';
import type { IsoDate, NearbyEvent, NearbyEventCategory } from '@hearth/shared';
import { useAuth } from '../../lib/auth';
import { useSettings, useTimeFormatter } from '../../lib/hooks';
import { Button, Card, EmptyState, Field, LoadingBlock, TextInput } from '../../ui';
import { CoverImage } from './CoverImage';
import { useNearbyEvents } from './data';
import { draftFromEvent, type CalendarDraft } from './drafts';
import { FilterChips } from './FilterChips';
import { EVENT_CATEGORY_EMOJI, EVENT_CATEGORY_LABEL, RANGE_KEYS, formatDistance, isIsoDate, priceRange, rangeFor, safeUrl, shortDay, toIso, type RangeKey } from './format';
import { QueryError } from './states';
import { oneOf, useUrlState } from './urlState';

type CategoryFilter = 'all' | Exclude<NearbyEventCategory, 'other'>;
const CATEGORY_FILTERS: readonly CategoryFilter[] = ['all', 'musical', 'theatre', 'music', 'comedy', 'family', 'sport', 'festival', 'film'];
const CATEGORY_OPTIONS: { value: CategoryFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'musical', label: 'Musicals' },
  { value: 'theatre', label: 'Theatre' },
  { value: 'music', label: 'Music' },
  { value: 'comedy', label: 'Comedy' },
  { value: 'family', label: 'Family' },
  { value: 'sport', label: 'Sport' },
  { value: 'festival', label: 'Festivals' },
  { value: 'film', label: 'Film' },
];

const RANGE_OPTIONS: { value: RangeKey; label: string }[] = [
  { value: 'weekend', label: 'This weekend' },
  { value: 'week', label: 'Next 7 days' },
  { value: 'month', label: 'This month' },
  { value: 'custom', label: 'Pick dates' },
];

function rangeText(from: IsoDate, to: IsoDate, today: IsoDate): string {
  if (from === to) return shortDay(from, today);
  const a = parseISO(from);
  const b = parseISO(to);
  const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
  return `${format(a, sameMonth ? 'EEE d' : 'EEE d MMM')} – ${format(b, 'EEE d MMM')}`;
}

export function WhatsOn({ onAdd }: { onAdd: (draft: CalendarDraft) => void }) {
  const { isAdmin } = useAuth();
  const settings = useSettings();
  const [params, setParams] = useUrlState();
  const today = toIso(new Date());

  const range = oneOf(params.get('range'), RANGE_KEYS, 'week');
  const category = oneOf(params.get('category'), CATEGORY_FILTERS, 'all');

  const preset = rangeFor(range === 'custom' ? 'week' : range);
  const rawFrom = params.get('from');
  const rawTo = params.get('to');
  const from = range === 'custom' && isIsoDate(rawFrom) ? rawFrom : preset.from;
  const toCandidate = range === 'custom' ? (isIsoDate(rawTo) ? rawTo : isIsoDate(rawFrom) ? rawFrom : preset.to) : preset.to;
  const to = toCandidate < from ? from : toCandidate;

  const events = useNearbyEvents(from, to, category === 'all' ? null : category);

  const sorted = useMemo(() => [...(events.data ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start)), [events.data]);

  const pickRange = (next: RangeKey) => {
    if (next === 'custom') setParams({ range: 'custom', from, to });
    else setParams({ range: next === 'week' ? null : next, from: null, to: null });
  };

  const count = events.data?.length ?? 0;
  const ticketmasterOff = settings !== undefined && !settings.integrationStatus.ticketmaster;

  return (
    <div className="dsc-tab">
      <div className="dsc-filters">
        <FilterChips label="When" options={RANGE_OPTIONS} value={range} onChange={pickRange} />
        {range === 'custom' && (
          <div className="dsc-dates">
            <Field label="From">
              <TextInput type="date" value={from} min={today} onChange={(e) => isIsoDate(e.target.value) && setParams({ from: e.target.value, to: to < e.target.value ? e.target.value : to })} />
            </Field>
            <Field label="To">
              <TextInput type="date" value={to} min={from} onChange={(e) => isIsoDate(e.target.value) && setParams({ to: e.target.value < from ? from : e.target.value })} />
            </Field>
          </div>
        )}
        <FilterChips label="Category" options={CATEGORY_OPTIONS} value={category} onChange={(v) => setParams({ category: v === 'all' ? null : v })} />
      </div>

      {events.isPending ? (
        <LoadingBlock label="Looking for what's on…" />
      ) : events.isError ? (
        <QueryError title="Couldn't load what's on" error={events.error} onRetry={() => events.refetch()} retrying={events.isFetching} />
      ) : count === 0 ? (
        ticketmasterOff ? (
          <EmptyState
            icon={<Ticket size={40} strokeWidth={1.5} />}
            title="Shows and gigs near you"
            body={
              isAdmin
                ? `Homewick can list musicals, theatre, gigs and family shows near ${settings?.locationName || 'home'} using Ticketmaster. Add a free API key to switch it on.`
                : `Homewick can list musicals, theatre, gigs and family shows near ${settings?.locationName || 'home'}, but it hasn't been switched on yet. Ask a family admin to add a free Ticketmaster key in Settings.`
            }
            action={
              isAdmin ? (
                <Link className="h-btn h-btn--primary h-btn--md" to="/settings/integrations">
                  <span>Add a Ticketmaster key</span>
                </Link>
              ) : undefined
            }
          />
        ) : (
          <EmptyState
            icon={<CalendarSearch size={40} strokeWidth={1.5} />}
            title="Nothing listed for these dates"
            body={category === 'all' ? `We couldn't find anything on nearby for ${rangeText(from, to, today)}. Try a longer stretch.` : `No ${CATEGORY_OPTIONS.find((c) => c.value === category)?.label.toLowerCase()} nearby for ${rangeText(from, to, today)}. Try all categories or a longer stretch.`}
            action={
              category !== 'all' ? (
                <Button onClick={() => setParams({ category: null })}>Show all categories</Button>
              ) : range !== 'month' ? (
                <Button onClick={() => pickRange('month')}>Look at this month</Button>
              ) : undefined
            }
          />
        )
      ) : (
        <>
          <p className="dsc-count muted" aria-live="polite">
            {count} {count === 1 ? 'thing' : 'things'} on · {rangeText(from, to, today)}
          </p>
          <ul className="dsc-grid dsc-grid--events">
            {sorted.map((ev) => (
              <li key={ev.id}>
                <EventCard event={ev} today={today} units={settings?.units ?? 'metric'} onAdd={() => onAdd(draftFromEvent(ev))} />
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function EventCard({ event: ev, today, units, onAdd }: { event: NearbyEvent; today: IsoDate; units: 'metric' | 'imperial'; onAdd: () => void }) {
  const fmtTime = useTimeFormatter();
  const start = new Date(ev.start);
  const hasTime = !Number.isNaN(start.getTime()) && format(start, 'HH:mm') !== '00:00';
  const day = isIsoDate(ev.date) ? shortDay(ev.date, today) : null;
  const when = [day, hasTime ? fmtTime(start).trim() : null].filter(Boolean).join(' · ');
  const where = [ev.venue, ev.city].filter(Boolean).join(' · ');
  const distance = formatDistance(ev.distanceKm, units);
  const price = priceRange(ev.priceFrom, ev.priceTo, ev.currency);
  const url = safeUrl(ev.url);

  return (
    <Card padded={false} className="dsc-card dsc-event">
      <CoverImage src={ev.imageUrl} emoji={EVENT_CATEGORY_EMOJI[ev.category] ?? EVENT_CATEGORY_EMOJI.other} tint="accent" className="dsc-event__cover">
        {day && (
          <span className="dsc-pill dsc-pill--date" aria-hidden="true">
            <CalendarDays size={14} />
            {day}
          </span>
        )}
      </CoverImage>
      <div className="dsc-card__body dsc-event__body">
        <span className="dsc-kicker">{EVENT_CATEGORY_LABEL[ev.category] ?? EVENT_CATEGORY_LABEL.other}</span>
        <h3 className="dsc-card__title">{ev.title}</h3>
        <ul className="dsc-meta">
          {when && (
            <li className="dsc-meta__when">
              <Clock size={15} aria-hidden="true" />
              <span>{when}</span>
            </li>
          )}
          {(where || distance) && (
            <li>
              <MapPin size={15} aria-hidden="true" />
              <span>
                {where}
                {where && distance ? ' · ' : ''}
                {distance && <span className="dsc-meta__soft">{distance}</span>}
              </span>
            </li>
          )}
          {price && (
            <li>
              <Ticket size={15} aria-hidden="true" />
              <span className="tabular">{price}</span>
            </li>
          )}
        </ul>
      </div>
      <div className="dsc-card__actions dsc-event__actions">
        {url && (
          <a className="h-btn h-btn--primary h-btn--md" href={url} target="_blank" rel="noopener noreferrer">
            <span>Tickets</span>
            <ExternalLink size={14} aria-hidden="true" />
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        <Button icon={<CalendarPlus size={18} />} onClick={onAdd}>
          Add to calendar
        </Button>
      </div>
    </Card>
  );
}
