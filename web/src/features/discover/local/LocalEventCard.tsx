import { useState } from 'react';
import { useIdeaTap } from '../personalisation';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarCheck, CalendarPlus, Clock, Eye, EyeOff, Heart, ListChecks, MapPin, Ticket } from 'lucide-react';
import type { IsoDate, LocalEvent } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useTimeFormatter } from '../../../lib/hooks';
import { Button, Card, IconButton, useHeadingTag } from '../../../ui';
import { CoverImage } from '../CoverImage';
import { formatDistance, safeUrl } from '../format';
import { PROVIDER_CREDITS, PublisherCredits } from '../ProviderCredits';
import { useHideListings, useMark } from './data';
import { LOCAL_CATEGORY_EMOJI, LOCAL_CATEGORY_LABEL, STATUS_LABEL, localDays, localPrice, localTimes, mainCategory, placeCount, placeOf } from './format';
import { rememberScroll } from './scroll';
import { ShowingsSheet } from './ShowingsSheet';
import { SimulatedTag } from '../../demo';

export function LocalEventCard({ event: e, today, units, onAdd }: { event: LocalEvent; today: IsoDate; units: 'metric' | 'imperial'; onAdd: (e: LocalEvent) => void }) {
  const Title = useHeadingTag();
  const { role } = useAuth();
  const canAct = role !== null && role !== 'display';
  const fmt = useTimeFormatter();
  const mark = useMark();
  const hide = useHideListings();
  const [choosing, setChoosing] = useState(false);
  const others = e.alsoAt ?? [];
  const several = others.length > 0;
  const venues = placeCount(e);
  const tap = useIdeaTap();
  const main = mainCategory(e);
  const time = localTimes(e, fmt);
  const where = placeOf(e.venue, e.town);
  const distance = formatDistance(e.distanceKm, units);
  const price = localPrice(e);
  const status = STATUS_LABEL[e.status];
  const detail = `/discover/event/${encodeURIComponent(e.id)}`;
  const book = safeUrl(e.bookingUrl ?? e.url);

  return (
    <Card padded={false} className={clsx('dsc-card dsc-event lev-card', e.status === 'cancelled' && 'is-cancelled')}>
      <CoverImage src={e.imageUrl} emoji={LOCAL_CATEGORY_EMOJI[main]} tint={e.dateNight && !e.categories.includes('family') ? 'info' : 'accent'} className="dsc-event__cover">
        {status && <span className={clsx('lev-status', `lev-status--${e.status}`)}>{status}</span>}
      </CoverImage>
      <div className="dsc-card__body dsc-event__body">
        <span className="dsc-kicker">
          {LOCAL_CATEGORY_LABEL[main]}
          {e.dateNight && <span className="lev-badge">Date night</span>}
          {typeof e.ageMin === 'number' && e.ageMin > 0 && <span className="lev-badge">{e.ageMin}+</span>}
        </span>
        <Title className="dsc-card__title">
          <Link to={detail} onClick={() => (tap(e.categories), rememberScroll())} className="lev-card__link">
            {e.title}
          </Link>
        </Title>
        <ul className="dsc-meta">
          <li className="dsc-meta__when">
            <Clock size={15} aria-hidden="true" />
            <span>
              {[localDays(e, today), time].filter(Boolean).join(' · ')}
              {e.format && <span className="lev-badge">{e.format}</span>}
            </span>
          </li>
          {(where || distance) && (
            <li>
              <MapPin size={15} aria-hidden="true" />
              <span>
                {where}
                {where && distance ? ' · ' : ''}
                {distance && (
                  <span className="dsc-meta__soft">
                    {e.distanceApprox ? '≈ ' : ''}
                    {distance}
                  </span>
                )}
              </span>
            </li>
          )}
          {price && (
            <li>
              <Ticket size={15} aria-hidden="true" />
              <span className="tabular">{price}</span>
            </li>
          )}
          {several && (
            <li className="lev-also">
              <ListChecks size={15} aria-hidden="true" />
              <span>
                {others.length + 1} {e.session ? 'dates' : 'showings'}{venues > 1 ? ` at ${venues} venues` : ''}
              </span>
            </li>
          )}
        </ul>
        <p className="lev-source muted">
          From{' '}
          {e.sources.map((s, i) => (
            <span key={s.sourceId}>
              {i > 0 && ', '}
              {safeUrl(s.url) ? (
                <a href={safeUrl(s.url)!} target="_blank" rel="noopener noreferrer">
                  {s.label}
                </a>
              ) : (
                s.label
              )}
            </span>
          ))}
          {(e.credits ?? []).filter((c) => PROVIDER_CREDITS[c]).map((c) => {
            const Credit = PROVIDER_CREDITS[c]!;
            return (
              <span key={c}>
                {' · '}
                <Credit />
              </span>
            );
          })}
          <SimulatedTag label="Sample (demo)" title="Made-up demo listing, not a real event" />
        </p>
        {e.publisherCredits && (
          <p className="lev-source muted">
            <PublisherCredits credits={e.publisherCredits} />
          </p>
        )}
      </div>
      <div className="dsc-card__actions dsc-event__actions lev-card__actions">
        {canAct && several && (
          <Button icon={<ListChecks size={18} />} onClick={() => setChoosing(true)}>
            {e.session ? 'All dates' : 'Choose showing'}
          </Button>
        )}
        {canAct && !several && e.status !== 'cancelled' && (
          e.calendarEventId ? (
            <Link className="h-btn h-btn--secondary h-btn--md" to={`/calendar?date=${e.startDate}`}>
              <CalendarCheck size={18} aria-hidden="true" />
              <span>On calendar</span>
            </Link>
          ) : (
            <Button icon={<CalendarPlus size={18} />} onClick={() => onAdd(e)}>
              Add
            </Button>
          )
        )}
        {!canAct && book && (
          <a className="h-btn h-btn--secondary h-btn--md" href={book} target="_blank" rel="noopener noreferrer">
            <span>Official page</span>
          </a>
        )}
        <Link className="h-btn h-btn--ghost h-btn--md" to={detail} onClick={() => (tap(e.categories), rememberScroll())}>
          <span>Details</span>
        </Link>
        {canAct && !several && (
          <span className="lev-card__icons">
            <IconButton label={e.saved ? `Unsave ${e.title}` : `Save ${e.title}`} className={clsx('lev-save', e.saved && 'is-on')} aria-pressed={e.saved} onClick={() => mark.mutate({ id: e.id, mark: 'saved', on: !e.saved })}>
              <Heart size={20} fill={e.saved ? 'currentColor' : 'none'} />
            </IconButton>
            <IconButton label={e.hidden ? `Show ${e.title} again` : `Hide ${e.title}`} onClick={() => hide.mutate({ ids: [e.id], on: !e.hidden })}>
              {e.hidden ? <Eye size={20} /> : <EyeOff size={20} />}
            </IconButton>
          </span>
        )}
      </div>
      {choosing && <ShowingsSheet event={e} today={today} units={units} onAdd={onAdd} onClose={() => setChoosing(false)} />}
    </Card>
  );
}
