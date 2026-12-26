import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { CalendarCheck, CalendarPlus, EyeOff, Heart } from 'lucide-react';
import type { IsoDate, LocalEvent } from '@homewick/shared';
import { useTimeFormatter } from '../../../lib/hooks';
import { Button, IconButton, Modal } from '../../../ui';
import { formatDistance, safeUrl } from '../format';
import { PROVIDER_CREDITS, PublisherCredits } from '../ProviderCredits';
import { useHideListings, useMark } from './data';
import { STATUS_LABEL, hideBatch, listingsOf, localDays, localPrice, localTimes, placeOf } from './format';
import { rememberScroll } from './scroll';

/**
 * "Choose showing": every listing of a film, class or show on one card, each with its own format, time, venue, town,
 * price and source credit. Add, Save and Hide act on the one listing chosen; "Hide all" is one request for the lot.
 */
export function ShowingsSheet({ event, today, units, onAdd, onClose }: { event: LocalEvent; today: IsoDate; units: 'metric' | 'imperial'; onAdd: (e: LocalEvent) => void; onClose: () => void }) {
  const fmt = useTimeFormatter();
  const mark = useMark();
  const hide = useHideListings();
  const all = listingsOf(event);
  const batch = hideBatch(all);
  return (
    <Modal
      open
      onClose={onClose}
      title={event.title}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Close
          </Button>
          <Button
            icon={<EyeOff size={18} />}
            loading={hide.isPending}
            onClick={() =>
              hide.mutate({ ids: batch.ids, on: true }, { onSuccess: onClose })
            }
          >
            {batch.label}
          </Button>
        </>
      }
    >
      <ul className="lev-showings" aria-label={`${all.length} showings`}>
        {all.map((l) => {
          const time = localTimes(l, fmt);
          const distance = formatDistance(l.distanceKm, units);
          const price = localPrice(l);
          const status = STATUS_LABEL[l.status];
          const detail = `/discover/event/${encodeURIComponent(l.id)}`;
          return (
            <li key={l.id} className={clsx('lev-showing', l.status === 'cancelled' && 'is-cancelled')}>
              <div className="lev-showing__text">
                <p className="lev-showing__when">
                  {[localDays(l, today), time].filter(Boolean).join(' · ')}
                  {l.format && <span className="lev-badge">{l.format}</span>}
                  {status && <span className="lev-badge">{status}</span>}
                </p>
                <p className="lev-showing__where">
                  {placeOf(l.venue, l.town) || 'Another listing'}
                  {distance ? <span className="dsc-meta__soft">{` · ${l.distanceApprox ? '≈ ' : ''}${distance}`}</span> : null}
                </p>
                {price && <p className="lev-showing__price tabular">{price}</p>}
                <p className="lev-source muted">
                  From{' '}
                  {l.sources.map((s, i) => (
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
                  {(l.credits ?? []).filter((c) => PROVIDER_CREDITS[c]).map((c) => {
                    const Credit = PROVIDER_CREDITS[c]!;
                    return (
                      <span key={c}>
                        {' · '}
                        <Credit />
                      </span>
                    );
                  })}
                </p>
                {l.publisherCredits && (
                  <p className="lev-source muted">
                    <PublisherCredits credits={l.publisherCredits} />
                  </p>
                )}
              </div>
              <div className="lev-showing__actions">
                {l.status !== 'cancelled' &&
                  (l.calendarEventId ? (
                    <Link className="h-btn h-btn--secondary h-btn--md" to={`/calendar?date=${l.startDate}`}>
                      <CalendarCheck size={18} aria-hidden="true" />
                      <span>On calendar</span>
                    </Link>
                  ) : (
                    <Button icon={<CalendarPlus size={18} />} onClick={() => (onClose(), onAdd(l))}>
                      Add
                    </Button>
                  ))}
                <Link className="h-btn h-btn--ghost h-btn--md" to={detail} onClick={rememberScroll}>
                  <span>Details</span>
                </Link>
                <IconButton label={l.saved ? `Unsave the ${localDays(l, today)} showing at ${l.venue}` : `Save the ${localDays(l, today)} showing at ${l.venue}`} className={clsx('lev-save', l.saved && 'is-on')} aria-pressed={l.saved} onClick={() => mark.mutate({ id: l.id, mark: 'saved', on: !l.saved })}>
                  <Heart size={20} fill={l.saved ? 'currentColor' : 'none'} />
                </IconButton>
                <Button variant="ghost" icon={<EyeOff size={18} />} disabled={hide.isPending} onClick={() => hide.mutate({ ids: [l.id], on: true }, { onSuccess: all.length > 1 ? undefined : onClose })}>
                  Hide this showing
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
