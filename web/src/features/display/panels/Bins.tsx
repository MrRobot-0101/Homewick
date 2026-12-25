import type { CSSProperties } from 'react';
import { format, parseISO } from 'date-fns';
import { CalendarClock, Trash2 } from 'lucide-react';
import clsx from 'clsx';
import type { BinCollection, IsoDate } from '@homewick/shared';
import { nextBins } from '../bins';
import { useSettings } from '../../../lib/hooks';
import { useHour } from '../time';
import { showNotice } from '../kiosk';
import { PutOutControl } from '../../home/PutOutControl';
import type { Collection } from '../../home/binsOut';
import { CollectionNotes } from '../../home/CollectionNotes';

/** The next bin collection as a slim strip, loud only when someone needs to do something about it. */
export function BinsPanel({ day, collections }: { day: IsoDate; collections: BinCollection[] }) {
  const hour = useHour();
  const lookOnly = useSettings()?.display.lookOnly === true;
  const found = nextBins(collections, day, hour);
  if (!found) return null;
  const { next, after, inDays, tonight, urgent } = found;

  const date = parseISO(next.date);
  const today = inDays === 0;

  let title: string;
  let sub: string;
  if (today) {
    title = 'Bin day today';
    sub = urgent ? 'Make sure they’re out' : format(date, 'EEEE d MMMM');
  } else if (tonight) {
    title = 'Put the bins out tonight';
    sub = `Collected tomorrow, ${format(date, 'EEEE')}`;
  } else if (inDays === 1) {
    title = 'Bins tomorrow';
    sub = format(date, 'EEEE d MMMM');
  } else {
    title = `Bins on ${format(date, 'EEEE')}`;
    sub = inDays < 7 ? `In ${inDays} days · ${format(date, 'd MMMM')}` : format(date, 'd MMMM');
  }

  return (
    <section className={clsx('wd-bins', urgent && 'is-urgent')} aria-label="Bin collection">
      <span className="wd-bins__icon">
        <Trash2 aria-hidden />
      </span>
      <div className="wd-bins__text">
        <p className="wd-bins__title">{title}</p>
        <p className="wd-bins__sub">
          {next.moved && <CalendarClock aria-hidden />}
          <span>
            {sub}
            {next.moved || next.notes?.some((n) => n.kind === 'council_moved') ? ' · changed day' : ''}
          </span>
        </p>
      </div>
      <div className="wd-bins__right">
        <ul className="wd-bins__chips">
          {next.bins.map((b) => (
            <li className="wd-bin" key={b.id} style={{ '--bin': b.color } as CSSProperties}>
              <span className="wd-bin__lid" />
              <span className="wd-bin__name">{b.name}</span>
            </li>
          ))}
        </ul>
        <PutOutControl collection={next as Collection} now={new Date(`${day}T12:00:00`)} by={null} variant="wall" readOnly={lookOnly} onError={(_err, out) => showNotice(out ? 'Couldn’t mark the bins as put out — try again in a moment' : 'Couldn’t undo that — try again in a moment')} />
        {after && (
          <p className="wd-bins__after">
            Then {format(parseISO(after.date), 'EEE d MMM')}: {after.bins.map((b) => b.name).join(', ')}
          </p>
        )}
      </div>
      <CollectionNotes notes={next.notes} links={false} className="wd-bins__notes" />
    </section>
  );
}
