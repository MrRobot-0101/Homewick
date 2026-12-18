import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import { Check, Lock, Star } from 'lucide-react';
import type { ChoreOccurrence, Member } from '@homewick/shared';
import { Avatar } from '../../ui';

/** Confetti pieces thrown out from the tick button: angle (degrees), distance (px), spin (degrees), colour slot. */
const CONFETTI = Array.from({ length: 12 }, (_, i) => {
  const angle = i * 30 + (i % 2 ? 11 : -7);
  const distance = 38 + ((i * 17) % 26);
  const rad = (angle * Math.PI) / 180;
  return {
    dx: Math.round(Math.cos(rad) * distance),
    dy: Math.round(Math.sin(rad) * distance),
    rot: (i % 2 ? 1 : -1) * (120 + i * 25),
    slot: i % 5,
    round: i % 3 === 0,
  };
});

/** The little party that plays when a chore is ticked. Purely decorative; hidden when motion is reduced. */
export function Burst({ points }: { points: number }) {
  return (
    <span className="chore-burst" aria-hidden="true">
      {CONFETTI.map((c, i) => (
        <i
          key={i}
          className={clsx('chore-burst__bit', `chore-burst__bit--${c.slot}`, c.round && 'chore-burst__bit--round')}
          style={{ '--dx': `${c.dx}px`, '--dy': `${c.dy}px`, '--rot': `${c.rot}deg` } as CSSProperties}
        />
      ))}
      {points > 0 && <span className="chore-burst__points">+{points}</span>}
    </span>
  );
}

export function PointsPill({ value }: { value: number }) {
  return (
    <span className="chore-points" title={value === 1 ? '1 point' : `${value} points`}>
      <Star size={13} strokeWidth={2.5} aria-hidden="true" />
      <span className="tabular">{value}</span>
      <span className="sr-only">{value === 1 ? 'point' : 'points'}</span>
    </span>
  );
}

interface TickProps {
  occ: ChoreOccurrence;
  canTick: boolean;
  /** Why it can't be ticked here ("This is Maya's job"), said instead of "Mark … as done". */
  lockedReason?: string;
  celebrate: boolean;
  onToggle: () => void;
  size?: 'md' | 'lg';
}

/** The big round tick. Pressed = done; tapping again undoes it. */
export function TickButton({ occ, canTick, lockedReason, celebrate, onToggle, size = 'lg' }: TickProps) {
  const icon = size === 'lg' ? 28 : 22;
  const locked = lockedReason ?? 'Only a grown-up can tick this one';
  return (
    <button
      type="button"
      className={clsx('chore-tick', `chore-tick--${size}`, occ.done && 'is-done', celebrate && 'is-celebrating')}
      aria-pressed={occ.done}
      aria-label={!canTick ? `${occ.title}: ${occ.done ? 'done' : locked}` : occ.done ? `${occ.title}: done. Tap to undo` : `Mark ${occ.title} as done`}
      title={!canTick ? locked : occ.done ? 'Undo' : 'Mark as done'}
      disabled={!canTick}
      onClick={onToggle}
    >
      {!canTick && !occ.done ? <Lock size={icon - 8} aria-hidden="true" /> : <Check size={icon} strokeWidth={3} aria-hidden="true" />}
      {celebrate && <Burst points={occ.points} />}
    </button>
  );
}

interface CardProps extends Omit<TickProps, 'size'> {
  /** Extra line under the title, e.g. "From Friday" or the assignee. */
  note?: ReactNode;
  /** Show who it belongs to (used where cards are not already grouped by person). */
  assignee?: Member | null;
  doneBy?: Member | null;
  overdue?: boolean;
  /** Set for a few seconds after a tick: shows a plain "Undo" button beside the tick. */
  onUndo?: () => void;
}

/** One chore on one day: emoji, title, points, and a big tick. */
export function ChoreCard({ occ, canTick, lockedReason, celebrate, onToggle, note, assignee, doneBy, overdue, onUndo }: CardProps) {
  return (
    <li className={clsx('chore-card', occ.done && 'is-done', overdue && !occ.done && 'is-overdue')}>
      <span className="chore-card__icon" aria-hidden="true">
        {occ.icon}
      </span>
      <div className="chore-card__body">
        <span className="chore-card__title">{occ.title}</span>
        <div className="chore-card__meta">
          <PointsPill value={occ.points} />
          {assignee !== undefined && (
            <span className="chore-card__who">
              <Avatar member={assignee} size={20} />
              {assignee ? assignee.name : 'Anyone'}
            </span>
          )}
          {occ.done && doneBy ? (
            <span className="chore-card__note">Done by {doneBy.name}</span>
          ) : note ? (
            <span className="chore-card__note">{note}</span>
          ) : !canTick && lockedReason ? (
            <span className="chore-card__note" aria-hidden="true">
              {lockedReason}
            </span>
          ) : null}
        </div>
      </div>
      {onUndo && (
        <button type="button" className="chore-card__undo" onClick={onUndo}>
          Undo
        </button>
      )}
      <TickButton occ={occ} canTick={canTick} lockedReason={lockedReason} celebrate={celebrate} onToggle={onToggle} />
    </li>
  );
}
