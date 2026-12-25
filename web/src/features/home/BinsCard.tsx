import { type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { differenceInCalendarDays, format, parseISO } from 'date-fns';
import { Trash2 } from 'lucide-react';
import clsx from 'clsx';
import type { BinCollection, IsoDate } from '@homewick/shared';
import { api, qs } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { HomeCard, Skeleton } from './parts';
import { isoDate } from './time';
import { CollectionNotes } from './CollectionNotes';
import { PutOutControl } from './PutOutControl';
import type { Collection } from './binsOut';
import { isHeld } from '../../lib/outbox';
import { toastError } from '../../ui';

/** From late afternoon, tomorrow's collection becomes tonight's job. */
const PUT_OUT_FROM_HOUR = 16;

interface Phrase {
  title: string;
  sub: string;
  urgent: boolean;
}

export function phrase(date: IsoDate, now: Date, putOut = false): Phrase {
  const d = parseISO(date);
  const days = differenceInCalendarDays(d, now);
  if (days <= 0) return { title: 'Today', sub: 'It’s collection day', urgent: !putOut && now.getHours() < 10 };
  if (days === 1 && putOut) return { title: 'Tomorrow', sub: format(d, 'EEEE d MMM'), urgent: false };
  if (days === 1) {
    return now.getHours() >= PUT_OUT_FROM_HOUR
      ? { title: 'Tonight — put them out', sub: `Collected tomorrow, ${format(d, 'EEEE d MMM')}`, urgent: true }
      : { title: 'Tomorrow', sub: 'Put them out tonight', urgent: false };
  }
  if (days < 7) return { title: format(d, 'EEEE'), sub: `In ${days} days · ${format(d, 'd MMM')}`, urgent: false };
  return { title: format(d, 'EEEE d MMM'), sub: `In ${days} days`, urgent: false };
}

function BinChips({ bins }: { bins: BinCollection['bins'] }) {
  return (
    <ul className="home-bins__chips">
      {bins.map((b) => (
        <li key={b.id} className="home-bin" style={{ '--bin-color': b.color } as CSSProperties}>
          <span className="home-bin__lid" aria-hidden />
          {b.icon && <span aria-hidden>{b.icon}</span>}
          <span>{b.name}</span>
        </li>
      ))}
    </ul>
  );
}

/** The next bin collection: which bins, and when to put them out. */
export function BinsCard({ now }: { now: Date }) {
  const { isAdult, me } = useAuth();
  const q = useQuery({
    queryKey: ['bins', 'home', 'upcoming', 14],
    queryFn: () => api.get<BinCollection[]>(`/api/bins/upcoming${qs({ days: 14 })}`),
    staleTime: 5 * 60_000,
  });

  if (q.isPending) {
    return (
      <HomeCard title="Bins">
        <div className="home-skel-card" role="status" aria-label="Loading">
          <Skeleton width="55%" height={20} />
          <Skeleton width="80%" height={30} radius="var(--radius-full)" />
        </div>
      </HomeCard>
    );
  }
  if (!Array.isArray(q.data)) return null;

  const today = isoDate(now);
  const upcoming = q.data.filter((c) => c.date >= today && c.bins.length > 0).sort((a, b) => a.date.localeCompare(b.date));
  const [next, after] = upcoming;

  if (!next) {
    // Nothing in the next fortnight usually means bins have not been set up; only adults can do that.
    if (!isAdult) return null;
    return (
      <Link to="/settings/bins" className="home-nudge">
        <span className="home-nudge__icon">
          <Trash2 size={20} aria-hidden />
        </span>
        <span className="home-nudge__text">
          <strong>No bin days coming up</strong>
          <span>Add your bins in Settings.</span>
        </span>
      </Link>
    );
  }

  const p = phrase(next.date, now, Boolean(next.putOut));
  return (
    <HomeCard title="Bins" className={clsx('home-bins', p.urgent && 'is-urgent')}>
      <div className="home-bins__when">
        <strong>{p.title}</strong>
        <span>
          {p.sub}
          {(next.moved || next.notes?.some((n) => n.kind === 'council_moved')) && ' · changed from the usual day'}
        </span>
      </div>
      <BinChips bins={next.bins} />
      <PutOutControl collection={next as Collection} now={now} by={me?.id ?? null} variant="home" onError={(err) => !isHeld(err) && toastError(err)} />
      <CollectionNotes notes={next.notes} />
      {after && (
        <p className="home-bins__then">
          <span>Then {format(parseISO(after.date), 'EEEE d MMM')}:</span> {after.bins.map((b) => b.name).join(', ')}
        </p>
      )}
      {after && <CollectionNotes notes={after.notes?.filter((n) => n.kind !== 'bank_holiday')} />}
    </HomeCard>
  );
}
