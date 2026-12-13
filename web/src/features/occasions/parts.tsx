import { useEffect, useId, useRef, type CSSProperties, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import clsx from 'clsx';
import { CloudOff } from 'lucide-react';
import type { GiftMoney, GiftRecipient, ID, OccasionPerson } from '@homewick/shared';
import { useAuth } from '../../lib/auth';
import { useMembers } from '../../lib/hooks';
import { Avatar, Button, EmptyState, TextInput } from '../../ui';
import { pounds, recipientKey } from './format';

/** The section tabs under the page title. Date nights are for the grown-ups. */
export function Tabs() {
  const { isAdult } = useAuth();
  const tabs = [
    { to: '/occasions', label: 'Coming up', end: true },
    { to: '/occasions/gifts', label: 'Gifts' },
    { to: '/occasions/wishlists', label: 'Wishlists' },
    ...(isAdult ? [{ to: '/occasions/dates', label: 'Date nights' }] : []),
    { to: '/occasions/bucket', label: 'Bucket list' },
  ];
  return (
    <>
      <nav className="occ-tabs" aria-label="Occasions sections">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => clsx('occ-tabs__tab', isActive && 'is-active')}>
            {t.label}
          </NavLink>
        ))}
      </nav>
    </>
  );
}

/** A labelled group of controls (chips, pickers) — like Field, but without wrapping several buttons in one <label>. */
export function Group({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <div className="h-field" role="group" aria-labelledby={id}>
      <span className="h-field__label" id={id}>
        {label}
      </span>
      {children}
      {error ? (
        <span className="h-field__error" role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="h-field__hint">{hint}</span>
      ) : null}
    </div>
  );
}

/** Pick one of a few options. Looks like the segmented control, but reads as on/off buttons, not tabs. */
export function Choice<T extends string>({ options, value, onChange, size = 'md' }: { options: { value: T; label: ReactNode }[]; value: T; onChange: (v: T) => void; size?: 'sm' | 'md' }) {
  return (
    <div className={clsx('h-segmented', `h-segmented--${size}`)}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} className={clsx(o.value === value && 'is-active')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A text box for pounds, with the £ in front. */
export function MoneyInput({ value, onChange, placeholder = '0', ...rest }: { value: string; onChange: (v: string) => void; placeholder?: string; id?: string; autoFocus?: boolean; 'aria-label'?: string }) {
  return (
    <span className="occ-money">
      <span className="occ-money__sign" aria-hidden>
        £
      </span>
      <TextInput inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} {...rest} />
    </span>
  );
}

export type Tone = 'neutral' | 'accent' | 'good' | 'warning' | 'info';
export function Pill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={clsx('occ-pill', `occ-pill--${tone}`)}>{children}</span>;
}

export function LoadError({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<CloudOff size={40} />}
      title={`Couldn’t load ${what}`}
      body="Check your connection and try again."
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/** Spent against a budget, as a bar with the words beside it (never colour alone). */
export function BudgetBar({ money, compact }: { money: GiftMoney; compact?: boolean }) {
  const { budget, spent, planned, remaining } = money;
  if (budget === null) {
    if (planned === 0) return null;
    return (
      <p className="occ-budget__line muted">
        {pounds(spent)} spent{planned > spent ? ` · ${pounds(planned)} if you buy it all` : ''}
      </p>
    );
  }
  const over = remaining !== null && remaining < 0;
  const share = budget > 0 ? Math.min(1, spent / budget) : spent > 0 ? 1 : 0;
  const plannedShare = budget > 0 ? Math.min(1, planned / budget) : 0;
  return (
    <div className={clsx('occ-budget', over && 'occ-budget--over', compact && 'occ-budget--compact')}>
      <div className="occ-budget__bar" role="img" aria-label={`${pounds(spent)} spent of a ${pounds(budget)} budget`}>
        <span className="occ-budget__planned" style={{ width: `${plannedShare * 100}%` }} />
        <span className="occ-budget__spent" style={{ width: `${share * 100}%` }} />
      </div>
      <p className="occ-budget__line">
        <strong>{pounds(spent)}</strong> of {pounds(budget)} spent
        <span className={clsx('occ-budget__left', over && 'is-over')}>{over ? `${pounds(Math.abs(remaining!))} over` : `${pounds(remaining ?? 0)} left`}</span>
      </p>
      {!compact && planned > spent && (
        <p className="occ-budget__note muted">
          {pounds(planned)} if you buy every idea{planned > budget ? ` — ${pounds(planned - budget)} over budget` : ''}
        </p>
      )}
    </div>
  );
}

/** An emoji on a soft tile. */
export function IconTile({ children, size = 'md' }: { children: ReactNode; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={clsx('occ-icon', `occ-icon--${size}`)} aria-hidden>
      {children}
    </span>
  );
}

/** Pick who a present is for: anyone in the family except yourself, or one of the people you have added. */
export function RecipientPicker({ value, onChange, people, exclude }: { value: GiftRecipient | null; onChange: (r: GiftRecipient) => void; people: OccasionPerson[]; exclude?: ID | null }) {
  const members = useMembers().filter((m) => m.id !== exclude);
  const selected = value ? recipientKey(value) : '';
  return (
    <div className="occ-chips" role="radiogroup" aria-label="Who is it for?">
      {members.map((m) => (
        <button key={m.id} type="button" role="radio" aria-checked={selected === `member:${m.id}`} className={clsx('occ-person', selected === `member:${m.id}` && 'is-selected')} style={{ '--member-color': m.color } as CSSProperties} onClick={() => onChange({ type: 'member', id: m.id })}>
          <Avatar member={m} size={26} />
          {m.name}
        </button>
      ))}
      {people.map((p) => (
        <button key={p.id} type="button" role="radio" aria-checked={selected === `person:${p.id}`} className={clsx('occ-person', selected === `person:${p.id}` && 'is-selected')} onClick={() => onChange({ type: 'person', id: p.id })}>
          <span className="occ-person__initial" aria-hidden>
            {p.name.slice(0, 1).toUpperCase()}
          </span>
          {p.name}
        </button>
      ))}
    </div>
  );
}

/** Tick members on or off (who to hide something from, who is going out). */
export function MemberChips({ value, onChange, exclude = [], label }: { value: ID[]; onChange: (ids: ID[]) => void; exclude?: (ID | null | undefined)[]; label: string }) {
  const members = useMembers().filter((m) => !exclude.includes(m.id));
  if (!members.length) return null;
  return (
    <div className="occ-chips" role="group" aria-label={label}>
      {members.map((m) => {
        const on = value.includes(m.id);
        return (
          <button key={m.id} type="button" aria-pressed={on} className={clsx('occ-person', on && 'is-selected')} style={{ '--member-color': m.color } as CSSProperties} onClick={() => onChange(on ? value.filter((id) => id !== m.id) : [...value, m.id])}>
            <Avatar member={m} size={26} />
            {m.name}
          </button>
        );
      })}
    </div>
  );
}

/** What is wrong with a form, brought into view: the forms are long on a phone and the buttons sit below them. */
export function FormError({ message }: { message: string | null }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (message) ref.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [message]);
  if (!message) return null;
  return (
    <p className="h-field__error" role="alert" ref={ref}>
      {message}
    </p>
  );
}
