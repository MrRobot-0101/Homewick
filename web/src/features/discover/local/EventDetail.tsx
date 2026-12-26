import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import { ArrowLeft, CalendarCheck, CalendarPlus, Clock, ExternalLink, Eye, EyeOff, Heart, MapPin, Ticket } from 'lucide-react';
import { useAuth } from '../../../lib/auth';
import { useSettings, useTimeFormatter } from '../../../lib/hooks';
import { Button, Card, EmptyState, LoadingBlock } from '../../../ui';
import { CoverImage } from '../CoverImage';
import { formatDistance, safeUrl, toIso } from '../format';
import { AddLocalSheet } from './AddLocalSheet';
import { useLocalEvent, useMark } from './data';
import { NorthernIrelandPostcodeCredit, PostcodeCredit, PROVIDER_CREDITS, PublisherCredits } from '../ProviderCredits';
import { LOCAL_CATEGORY_EMOJI, LOCAL_CATEGORY_LABEL, STATUS_LABEL, localDays, localPrice, localTimes, mainCategory } from './format';
import { isRefusal } from '../../../lib/api';

/** One local event: every detail we hold, where it came from, and the family's actions. */
export function EventDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { role } = useAuth();
  const canAct = role !== null && role !== 'display';
  const settings = useSettings();
  const fmt = useTimeFormatter();
  const q = useLocalEvent(id);
  const mark = useMark();
  const [adding, setAdding] = useState(false);
  const today = toIso(new Date());

  const back = (
    <Button variant="ghost" icon={<ArrowLeft size={18} />} onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/discover'))}>
      Back
    </Button>
  );

  if (q.isPending) return <LoadingBlock label="Loading the event…" />;
  if (!q.data || isRefusal(q.error))
    return (
      <div className="dsc-tab">
        {back}
        <EmptyState title="That event is no longer listed" action={<Link className="h-btn h-btn--secondary h-btn--md" to="/discover">See what's on</Link>} />
      </div>
    );

  const e = q.data;
  const main = mainCategory(e);
  const status = STATUS_LABEL[e.status];
  const time = localTimes(e, fmt);
  const price = localPrice(e);
  const distance = formatDistance(e.distanceKm, settings?.units ?? 'metric');
  const official = safeUrl(e.url);
  const booking = safeUrl(e.bookingUrl);

  return (
    <div className="dsc-tab lev-detail">
      {back}
      <Card padded={false} className={clsx('lev-detail__card', e.status === 'cancelled' && 'is-cancelled')}>
        <CoverImage src={e.imageUrl} emoji={LOCAL_CATEGORY_EMOJI[main]} tint="accent" className="lev-detail__cover">
          {status && <span className={clsx('lev-status', `lev-status--${e.status}`)}>{status}</span>}
        </CoverImage>
        <div className="lev-detail__body">
          <span className="dsc-kicker">{e.categories.map((c) => LOCAL_CATEGORY_LABEL[c]).join(' · ')}</span>
          <h2 className="lev-detail__title">{e.title}</h2>
          {e.statusNote && <p className={clsx('lev-note', `lev-note--${e.status}`)}>{e.statusNote}</p>}
          <ul className="dsc-meta lev-detail__meta">
            <li>
              <Clock size={16} aria-hidden="true" />
              <span>{[localDays(e, today), time].filter(Boolean).join(' · ')}</span>
            </li>
            {(e.venue || e.address || e.town) && (
              <li>
                <MapPin size={16} aria-hidden="true" />
                <span>
                  {[e.venue, e.address && e.address !== e.venue ? e.address : null, e.town && !`${e.venue} ${e.address}`.includes(e.town) ? e.town : null, e.postcode && !e.address.includes(e.postcode) ? e.postcode : null]
                    .filter(Boolean)
                    .join(', ')}
                  {distance && (
                    <span className="dsc-meta__soft">
                      {' · '}
                      {e.distanceApprox ? '≈ ' : ''}
                      {distance} from home
                    </span>
                  )}
                  {/* Approximate with no position of its own: worked out from the venue's postcode. */}
                  {distance && e.distanceApprox && e.latitude === null && e.postcode && (
                    <span className="muted">
                      {' · '}
                      {/^\s*BT/i.test(e.postcode) ? <NorthernIrelandPostcodeCredit /> : <PostcodeCredit />}
                    </span>
                  )}
                </span>
              </li>
            )}
            <li>
              <Ticket size={16} aria-hidden="true" />
              <span>
                {price ?? 'Price not listed'}
                {e.priceText && <span className="dsc-meta__soft"> · {e.priceText}</span>}
              </span>
            </li>
            {typeof e.ageMin === 'number' && e.ageMin > 0 && (
              <li>
                <span aria-hidden="true" className="lev-detail__age">{e.ageMin}+</span>
                <span>{e.ageMin >= 18 ? 'Adults only (the listing says 18 or over)' : `For ages ${e.ageMin} and over (the listing says)`}</span>
              </li>
            )}
          </ul>
          {e.description && <p className="lev-detail__desc">{e.description}</p>}
          <div className="lev-detail__actions">
            {booking && booking !== official && (
              <a className="h-btn h-btn--primary h-btn--md" href={booking} target="_blank" rel="noopener noreferrer">
                <span>Tickets &amp; booking</span>
                <ExternalLink size={14} aria-hidden="true" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
            {official && (
              <a className={clsx('h-btn h-btn--md', booking && booking !== official ? 'h-btn--secondary' : 'h-btn--primary')} href={official} target="_blank" rel="noopener noreferrer">
                <span>Official page</span>
                <ExternalLink size={14} aria-hidden="true" />
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
            {canAct &&
              e.status !== 'cancelled' &&
              (e.calendarEventId ? (
                <Link className="h-btn h-btn--secondary h-btn--md" to={`/calendar?date=${e.startDate}`}>
                  <CalendarCheck size={18} aria-hidden="true" />
                  <span>On the calendar</span>
                </Link>
              ) : (
                <Button icon={<CalendarPlus size={18} />} onClick={() => setAdding(true)}>
                  Add to calendar
                </Button>
              ))}
            {canAct && (
              <>
                <Button variant="ghost" icon={<Heart size={18} fill={e.saved ? 'currentColor' : 'none'} />} aria-pressed={e.saved} onClick={() => mark.mutate({ id: e.id, mark: 'saved', on: !e.saved })}>
                  {e.saved ? 'Saved' : 'Save'}
                </Button>
                <Button variant="ghost" icon={e.hidden ? <Eye size={18} /> : <EyeOff size={18} />} onClick={() => mark.mutate({ id: e.id, mark: 'hidden', on: !e.hidden })}>
                  {e.hidden ? 'Show again' : 'Hide'}
                </Button>
              </>
            )}
          </div>
          <div className="lev-detail__sources">
            <span className="muted">Listed by </span>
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
            <span className="muted"> · last changed {new Date(e.updatedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
          </div>
          {e.publisherCredits && (
            <p className="lev-detail__credit muted">
              <PublisherCredits credits={e.publisherCredits} />
            </p>
          )}
          {(e.credits ?? []).filter((c) => PROVIDER_CREDITS[c]).map((c) => {
            const Credit = PROVIDER_CREDITS[c]!;
            return (
              <p key={c} className="lev-detail__credit muted">
                <Credit />
              </p>
            );
          })}
        </div>
      </Card>
      <AddLocalSheet event={adding ? e : null} onClose={() => setAdding(false)} />
    </div>
  );
}
