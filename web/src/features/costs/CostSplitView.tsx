import { Check } from 'lucide-react';
import type { CostSplit } from '@homewick/shared';
import { Avatar, Checkbox } from '../../ui';
import { useMemberMap } from '../../lib/hooks';
import { paidSummary, poundsText, toPence } from './split';
import './costs.css';

function dueText(iso: string): string {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** Who owes what, with paid ticks. Adults can tick inline when `onTogglePaid` is given. */
export function CostSplitView({
  split,
  total,
  bookedByName,
  onTogglePaid,
  busy,
}: {
  split: CostSplit;
  total: number;
  bookedByName?: string | null;
  /** Called with the share's position and whether it is now paid. Leave out for a read-only list. */
  onTogglePaid?: (index: number, paid: boolean) => void;
  busy?: boolean;
}) {
  const members = useMemberMap();
  const totalPence = toPence(total);
  const paidPence = toPence(split.paidTotal);
  return (
    <div className="cost-view">
      <p className="cost__summary">{paidSummary(paidPence, totalPence)}</p>
      <ul className="cost__rows">
        {split.shares.map((s, i) => (
          <li key={`${s.memberId ?? s.guestId ?? 'x'}-${i}`} className="cost__row cost__row--view">
            <span className="cost__who">
              {s.memberId ? <Avatar member={members.get(s.memberId)} size={28} /> : <span className="cost__guest" aria-hidden="true">{s.name.slice(0, 1).toUpperCase()}</span>}
              <span className="cost__name">{s.name}</span>
            </span>
            <span className="cost__amount">{poundsText(toPence(s.amount))}</span>
            {onTogglePaid ? (
              <Checkbox checked={s.paid} onChange={(paid) => !busy && onTogglePaid(i, paid)} label={<span className="cost__paidlabel">{s.paid ? 'Paid' : 'Not paid'}</span>} />
            ) : (
              <span className={s.paid ? 'cost__tick is-paid' : 'cost__tick'}>
                {s.paid && <Check size={14} strokeWidth={3} aria-hidden="true" />}
                {s.paid ? 'Paid' : 'Not paid'}
              </span>
            )}
          </li>
        ))}
      </ul>
      {(bookedByName || split.dueBy) && (
        <p className="cost__note muted">
          {bookedByName && <>Booked by {bookedByName}. </>}
          {split.dueBy && <>Pay by {dueText(split.dueBy)}.</>}
        </p>
      )}
    </div>
  );
}
