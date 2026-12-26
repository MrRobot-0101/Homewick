import { CalendarClock, ExternalLink, Landmark, TriangleAlert } from 'lucide-react';
import clsx from 'clsx';
import type { CollectionNote } from '@homewick/shared';
import { safeHref } from '../../lib/safeLink';
import './collection-notes.css';

const LINK_LABEL: Record<CollectionNote['kind'], string> = {
  council_moved: 'Read the council’s notice',
  council_unclear: 'Read the council’s notice',
  bank_holiday: 'Check the council’s page',
};

/**
 * What to tell the household about a collection day beyond its date: an official council notice that moved it, a warning
 * that the council has published changes Homewick cannot apply, or a bank holiday caution. Plain words; a link to the
 * council's page when there is one. `links: false` for a wall display, which nobody can tap.
 */
export function CollectionNotes({ notes, links = true, className }: { notes: CollectionNote[] | undefined; links?: boolean; className?: string }) {
  if (!notes?.length) return null;
  return (
    <ul className={clsx('coll-notes', className)}>
      {notes.map((n) => (
        <li key={`${n.kind}|${n.text}`} className={clsx('coll-note', `coll-note--${n.kind}`)}>
          <span className="coll-note__icon" aria-hidden>
            {n.kind === 'council_moved' ? <CalendarClock size={16} /> : n.kind === 'council_unclear' ? <TriangleAlert size={16} /> : <Landmark size={16} />}
          </span>
          <span className="coll-note__body">
            {n.kind !== 'bank_holiday' && n.binNames?.length ? <strong>{n.binNames.join(', ')}: </strong> : null}
            <span>{n.text}</span>
            {links && n.url && safeHref(n.url, '') !== '' && (
              <>
                {' '}
                <a href={safeHref(n.url)} target="_blank" rel="noopener noreferrer" className="coll-note__link">
                  {LINK_LABEL[n.kind]} <ExternalLink size={12} aria-hidden />
                </a>
              </>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
