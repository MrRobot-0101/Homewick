import { useIdeaTap } from '../personalisation';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarCheck, CalendarDays, CalendarPlus, Clock, Eye, EyeOff, Heart, MapPin, Ticket } from 'lucide-react';
import type { IsoDate, LocalEvent } from '@homewick/shared';
import { useAuth } from '../../../lib/auth';
import { useTimeFormatter } from '../../../lib/hooks';
import { Button, Card, IconButton, useHeadingTag } from '../../../ui';
import { CoverImage } from '../CoverImage';
import { formatDistance, safeUrl, shortDay } from '../format';
import { useHideAll, useMark } from './data';
import { LOCAL_CATEGORY_EMOJI, LOCAL_CATEGORY_LABEL, STATUS_LABEL, localDays, localPrice, localTimes, mainCategory } from './format';
import { SimulatedTag } from '../../demo';

export function LocalEventCard({ event: e, today, units, onAdd }: { event: LocalEvent; today: IsoDate; units: 'metric' | 'imperial'; onAdd: (e: LocalEvent) => void }) {
  const Title = useHeadingTag();
  const { role } = useAuth();
  const canAct = role !== null && role !== 'display';
  const fmt = useTimeFormatter();
  const mark = useMark();
  const hideAll = useHideAll();
  const others = e.alsoAt ?? [];
  const venues = new Set([e.venue, ...others.map((o) => o.venue)]).size;
  const tap = useIdeaTap();
  const main = mainCategory(e);
  const time = localTimes(e, fmt);
  const where = [e.venue, e.town && !e.venue.includes(e.town) ? e.town : null].filter(Boolean).join(' · ');
  const distance = formatDistance(e.distanceKm, units);
  const price = localPrice(e);
  const status = STATUS_LABEL[e.status];
  const detail = `/discover/event/${encodeURIComponent(e.id)}`;
  const day = e.startDate === e.endDate ? shortDay(e.startDate, today) : null;
  const book = safeUrl(e.bookingUrl ?? e.url);

  return (
    <Card padded={false} className={clsx('dsc-card dsc-event lev-card', e.status === 'cancelled' && 'is-cancelled')}>
      <CoverImage src={e.imageUrl} emoji={LOCAL_CATEGORY_EMOJI[main]} tint={e.dateNight && !e.categories.includes('family') ? 'info' : 'accent'} className="dsc-event__cover">
        {day && (
          <span className="dsc-pill dsc-pill--date" aria-hidden="true">
            <CalendarDays size={14} />
            {day}
          </span>
        )}
        {status && <span className={clsx('lev-status', `lev-status--${e.status}`)}>{status}</span>}
      </CoverImage>
      <div className="dsc-card__body dsc-event__body">
        <span className="dsc-kicker">
          {LOCAL_CATEGORY_LABEL[main]}
          {e.free && main !== 'free' && <span className="lev-badge lev-badge--free">Free</span>}
          {e.dateNight && <span className="lev-badge">Date night</span>}
          {typeof e.ageMin === 'number' && e.ageMin > 0 && <span className="lev-badge">{e.ageMin}+</span>}
        </span>
        <Title className="dsc-card__title">
          <Link to={detail} onClick={() => tap(e.categories)} className="lev-card__link">
            {e.title}
          </Link>
        </Title>
        <ul className="dsc-meta">
          <li className="dsc-meta__when">
            <Clock size={15} aria-hidden="true" />
            <span>{[localDays(e, today), time].filter(Boolean).join(' · ')}</span>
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
          {others.length > 0 && (
            <li className="lev-also">
              <details>
                <summary>{venues > 1 ? `Also at ${venues - 1} other ${venues - 1 === 1 ? 'venue' : 'venues'}` : `${others.length} more ${others.length === 1 ? 'date' : 'dates'}`}</summary>
                <ul>
                  {others.map((o) => {
                    const far = formatDistance(o.distanceKm, units);
                    const place = [o.venue, o.town && !o.venue.includes(o.town) ? o.town : null].filter(Boolean).join(' · ');
                    return (
                      <li key={o.id}>
                        <Link to={`/discover/event/${encodeURIComponent(o.id)}`} onClick={() => tap(e.categories)}>
                          {place || 'Another listing'}
                        </Link>
                        <span className="muted">
                          {' · '}
                          {localDays(o, today)}
                          {far ? ` · ${o.distanceApprox ? '≈ ' : ''}${far}` : ''}
                          {o.status !== 'scheduled' && STATUS_LABEL[o.status] ? ` · ${STATUS_LABEL[o.status]}` : ''}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </details>
            </li>
          )}
        </ul>
        <p className="lev-source muted">
          From {e.sources.map((s) => s.label).join(', ')}
          <SimulatedTag label="Sample (demo)" title="Made-up demo listing, not a real event" />
        </p>
      </div>
      <div className="dsc-card__actions dsc-event__actions lev-card__actions">
        {canAct && e.status !== 'cancelled' && (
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
        <Link className="h-btn h-btn--ghost h-btn--md" to={detail} onClick={() => tap(e.categories)}>
          <span>Details</span>
        </Link>
        {canAct && (
          <span className="lev-card__icons">
            <IconButton label={e.saved ? `Unsave ${e.title}` : `Save ${e.title}`} className={clsx('lev-save', e.saved && 'is-on')} aria-pressed={e.saved} onClick={() => mark.mutate({ id: e.id, mark: 'saved', on: !e.saved })}>
              <Heart size={20} fill={e.saved ? 'currentColor' : 'none'} />
            </IconButton>
            <IconButton label={e.hidden ? `Show ${e.title} again` : others.length ? `Hide every listing of ${e.title}` : `Hide ${e.title}`} onClick={() => (others.length && !e.hidden ? hideAll.mutate([e.id, ...others.map((o) => o.id)]) : mark.mutate({ id: e.id, mark: 'hidden', on: !e.hidden }))}>
              {e.hidden ? <Eye size={20} /> : <EyeOff size={20} />}
            </IconButton>
          </span>
        )}
      </div>
    </Card>
  );
}
