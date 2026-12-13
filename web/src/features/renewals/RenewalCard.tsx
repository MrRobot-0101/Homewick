import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { Check, ExternalLink, Pencil, RefreshCw, Scale } from 'lucide-react';
import type { RenewalView } from '@homewick/shared';
import { AvatarStack, Button, IconButton } from '../../ui';
import { dateLabel, dueLabel, priceLine } from './format';
import { compareLabel, isOfficialKind } from './kinds';
import { KindIcon, StagePill } from './parts';

interface Props {
  renewal: RenewalView;
  onCompare: (r: RenewalView) => void;
  onRenewed: (r: RenewalView) => void;
  onEdit: (r: RenewalView) => void;
  /** Archived cards offer "Restore" instead of the usual actions. */
  onRestore?: (r: RenewalView) => void;
}

/** One renewal in the timeline: what, who with, when, how much, what to do about it. */
export function RenewalCard({ renewal: r, onCompare, onRenewed, onEdit, onRestore }: Props) {
  const price = priceLine(r);
  const attention = !r.archived && r.stage !== 'ok';
  return (
    <article className={clsx('rnw-card', `rnw-card--${r.archived ? 'archived' : r.stage}`)}>
      <Link to={`/renewals/${r.id}`} className="rnw-card__main">
        <KindIcon kind={r.kind} />
        <span className="rnw-card__text">
          <span className="rnw-card__top">
            <strong className="rnw-card__title">{r.title}</strong>
            <StagePill kind={r.kind} stage={r.stage} archived={r.archived} autoRenews={r.autoRenews} />
          </span>
          <span className="rnw-card__meta">
            {[r.provider, price].filter(Boolean).join(' · ') || 'No price noted yet'}
            {r.autoRenews && !r.archived && (
              <span className="rnw-card__auto">
                <RefreshCw size={12} aria-hidden /> renews by itself
              </span>
            )}
          </span>
          <span className="rnw-card__when">
            <time dateTime={r.renewalDate}>{dateLabel(r.renewalDate)}</time>
            {!r.archived && <span className="rnw-card__due">{dueLabel(r.daysLeft)}</span>}
            {r.memberIds.length > 0 && <AvatarStack memberIds={r.memberIds} size={22} max={3} />}
          </span>
        </span>
      </Link>
      {!r.archived && <p className={clsx('rnw-card__tip', !attention && 'is-quiet')}>{r.tip}</p>}
      <div className="rnw-card__actions">
        {r.archived ? (
          onRestore && <Button onClick={() => onRestore(r)}>Restore</Button>
        ) : (
          <>
            {r.compareLinks.length > 0 && (
              <Button variant={attention ? 'primary' : 'secondary'} icon={isOfficialKind(r.kind) ? <ExternalLink size={18} /> : <Scale size={18} />} onClick={() => onCompare(r)}>
                {compareLabel(r.kind)}
              </Button>
            )}
            {/* "All set" months away: no one-tap "Renewed" to hit by mistake (it stays on the detail page). */}
            {r.stage !== 'ok' && (
              <Button icon={<Check size={18} />} onClick={() => onRenewed(r)}>
                Renewed
              </Button>
            )}
          </>
        )}
        <IconButton label={`Edit ${r.title}`} className="rnw-card__edit" onClick={() => onEdit(r)}>
          <Pencil size={18} />
        </IconButton>
      </div>
    </article>
  );
}
