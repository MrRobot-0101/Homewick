import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronLeft } from 'lucide-react';
import type { ID, Pet } from '@hearth/shared';
import { ApiRequestError } from '../../lib/api';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, EmptyState } from '../../ui';

/** The pet's emoji on a disc of its colour. */
export function PetAvatar({ pet, size = 'md' }: { pet: Pick<Pet, 'emoji' | 'color'> | { emoji: string; color?: string }; size?: 'sm' | 'md' | 'lg' | 'xl' }) {
  return (
    <span className={clsx('pets-avatar', `pets-avatar--${size}`)} style={pet.color ? ({ '--pets-color': pet.color } as CSSProperties) : undefined} aria-hidden>
      {pet.emoji}
    </span>
  );
}

export type Tone = 'good' | 'warning' | 'danger' | 'accent' | 'quiet';
export function Pill({ tone = 'quiet', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={clsx('pets-pill', `pets-pill--${tone}`)}>{children}</span>;
}

/** A family member's name with their little avatar; "Someone" when it was ticked without saying who. */
export function Who({ memberId, fallback = 'Someone' }: { memberId: ID | null; fallback?: string }) {
  const member = useMemberMap().get(memberId ?? '');
  if (!member) return <span className="pets-who">{fallback}</span>;
  return (
    <span className="pets-who">
      <Avatar member={member} size={20} />
      {member.name}
    </span>
  );
}
export function useMemberName(): (id: ID | null, fallback?: string) => string {
  const members = useMemberMap();
  return (id, fallback = 'someone') => members.get(id ?? '')?.name ?? fallback;
}

export function BackLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="pets-back">
      <ChevronLeft size={18} aria-hidden /> {children}
    </Link>
  );
}

export function LoadError({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  const offline = error instanceof ApiRequestError && error.status === 0;
  return (
    <EmptyState
      icon="🐾"
      title={`Couldn't load ${what}`}
      body={offline ? "Homewick can't be reached just now. Check your connection and try again." : error instanceof Error ? error.message : 'Something went wrong.'}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/** A label and its value, for the fact lists on a profile. Renders nothing when there is no value. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '' || children === false) return null;
  return (
    <div className="pets-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** One row in a list: icon, two lines of text, something on the right. */
export function Row({ icon, title, sub, right, tone, onClick }: { icon?: ReactNode; title: ReactNode; sub?: ReactNode; right?: ReactNode; tone?: Tone; onClick?: () => void }) {
  const body = (
    <>
      {icon && <span className="pets-row__icon">{icon}</span>}
      <span className="pets-row__text">
        <span className="pets-row__title">{title}</span>
        {sub && <span className="pets-row__sub">{sub}</span>}
      </span>
    </>
  );
  return (
    <li className={clsx('pets-row', tone && `pets-row--${tone}`)}>
      {onClick ? (
        <button type="button" className="pets-row__main pets-row__main--button" onClick={onClick}>
          {body}
        </button>
      ) : (
        <div className="pets-row__main">{body}</div>
      )}
      {right && <span className="pets-row__right">{right}</span>}
    </li>
  );
}
