import { useEffect, useRef, type ComponentProps, type CSSProperties, type ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { CloudOff, Lock } from 'lucide-react';
import type { CostKind, ID, Member } from '@homewick/shared';
import { useMembers } from '../../lib/hooks';
import { useFeature } from '../../lib/licence';
import { Avatar, Button, EmptyState, LoadingBlock, Page, TextInput } from '../../ui';
import { gbp, gbp0 } from './format';
import './money.css';

/* ───────── Page frame ───────── */

const TABS: { to: string; label: string; end?: boolean }[] = [
  { to: '/money', label: 'Overview', end: true },
  { to: '/money/budget', label: 'Budget' },
  { to: '/money/upcoming', label: 'Upcoming' },
  { to: '/money/costs', label: 'Running costs' },
  { to: '/money/subscriptions', label: 'Subscriptions' },
  { to: '/money/contracts', label: 'Price rises' },
  { to: '/money/shared', label: 'Shared' },
  { to: '/money/goals', label: 'Savings' },
  { to: '/money/forecast', label: 'Forecast' },
];

export function MoneyNav() {
  const ref = useRef<HTMLElement>(null);
  const { pathname } = useLocation();
  // On a phone the tabs scroll sideways: bring the one for this page into view.
  useEffect(() => {
    const nav = ref.current;
    const active = nav?.querySelector<HTMLElement>('.is-active');
    if (nav && active) nav.scrollLeft = active.offsetLeft - nav.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2;
  }, [pathname]);
  return (
    <nav className="money-nav" aria-label="Money sections" ref={ref}>
      {TABS.map((t) => (
        <NavLink key={t.to} to={t.to} end={t.end} className={({ isActive }) => clsx('money-nav__tab', isActive && 'is-active')}>
          {t.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Every Money screen: the title row, the section tabs, then the content. */
export function MoneyPage({ title = 'Money', subtitle, actions, children, nav = true }: { title?: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode; nav?: boolean }) {
  return (
    <Page title={title} subtitle={subtitle} actions={actions} className="money">
      {nav && <MoneyNav />}
      {children}
    </Page>
  );
}

export function LoadError({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<CloudOff size={40} aria-hidden="true" />}
      title={`Couldn't load ${what}`}
      body={error instanceof Error ? error.message : 'Something went wrong.'}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/** Loading / error / data in one place. */
export function Loaded<T>({ query, what, children }: { query: { data: T | undefined; isPending: boolean; error: unknown; refetch: () => unknown }; what: string; children: (data: T) => ReactNode }) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.isPending) return <LoadingBlock label={`Loading ${what}…`} />;
  return <LoadError what={what} error={query.error} onRetry={() => void query.refetch()} />;
}

/** The plain statement that nothing here talks to a bank. */
export function NoBankNote() {
  return (
    <p className="money-nobank">
      <Lock size={15} aria-hidden />
      <span>Homewick never connects to your bank.</span>
    </p>
  );
}

/* ───────── Small pieces ───────── */

export type Tone = 'good' | 'warning' | 'danger' | 'accent' | 'quiet' | 'info';
export function Pill({ tone = 'quiet', children, icon }: { tone?: Tone; children: ReactNode; icon?: ReactNode }) {
  return (
    <span className={clsx('money-pill', `money-pill--${tone}`)}>
      {icon}
      {children}
    </span>
  );
}

/**
 * How firm a figure is, in a word, for anything that is not a plain bill: "Estimate" (worked out by
 * Homewick), "Planned" (intended, could change) or "Budget" (a spending limit set elsewhere, such as
 * the weekly food budget in Meals). Bills and contracts get no pill.
 */
export const KIND_PILL: Record<CostKind, { label: string; tone: Tone; meaning: string } | null> = {
  committed: null,
  estimated: { label: 'Estimate', tone: 'info', meaning: 'Worked out by Homewick, not a bill' },
  planned: { label: 'Planned', tone: 'accent', meaning: 'Intended — could still change' },
  allowance: { label: 'Budget', tone: 'quiet', meaning: 'A spending limit you set; real spending is counted instead' },
};
export function KindPill({ kind, overdue }: { kind: CostKind; overdue?: boolean }) {
  const pill = KIND_PILL[kind];
  return (
    <>
      {overdue && <Pill tone="danger">Overdue</Pill>}
      {pill && (
        <span title={pill.meaning}>
          <Pill tone={pill.tone}>{pill.label}</Pill>
        </span>
      )}
    </>
  );
}

/** A headline figure with its label. */
export function Stat({ label, value, note, tone }: { label: ReactNode; value: ReactNode; note?: ReactNode; tone?: 'good' | 'danger' }) {
  return (
    <div className={clsx('money-stat', tone && `money-stat--${tone}`)}>
      <span className="money-stat__label">{label}</span>
      <strong className="money-stat__value tabular">{value}</strong>
      {note && <span className="money-stat__note">{note}</span>}
    </div>
  );
}

/** A soft emoji tile, like a category icon. */
export function Tile({ children, size = 'md' }: { children: ReactNode; size?: 'sm' | 'md' | 'lg' }) {
  return (
    <span className={clsx('money-tile', `money-tile--${size}`)} aria-hidden>
      {children}
    </span>
  );
}

/* ───────── Charts (hand-rolled; colours come from the tokens) ───────── */

export interface Segment {
  key: string;
  label: string;
  value: number;
  /** Which token colour the mark wears. */
  tone: 'accent' | 'accent2' | 'good' | 'danger' | 'neutral' | 'info';
}

/**
 * One horizontal bar split into parts (a 2px gap between them), with a legend underneath that
 * carries the names and figures so nothing depends on colour alone.
 */
export function SplitBar({ segments, legend = true, total, label }: { segments: Segment[]; legend?: boolean; total?: number; label: string }) {
  const shown = segments.filter((s) => s.value > 0);
  const sum = total ?? shown.reduce((a, s) => a + s.value, 0);
  return (
    <div className="money-split">
      <div className="money-split__bar" role="img" aria-label={`${label}: ${shown.map((s) => `${s.label} ${gbp(s.value)}`).join(', ') || 'nothing yet'}`}>
        {shown.map((s) => (
          <span key={s.key} className={clsx('money-split__seg', `money-fill--${s.tone}`)} style={{ flexGrow: sum > 0 ? s.value / sum : 0 }} title={`${s.label}: ${gbp(s.value)}`} />
        ))}
      </div>
      {legend && (
        <ul className="money-legend">
          {segments.map((s) => (
            <li key={s.key}>
              <span className={clsx('money-legend__key', `money-fill--${s.tone}`)} aria-hidden />
              <span>{s.label}</span>
              <strong className="tabular">{gbp(s.value)}</strong>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * A budget meter: how much of a limit is used. `firm` and `soft` are the two parts of what is used
 * (regular costs, then spending or estimates); past the limit the bar turns to the "over" state,
 * which the caller also says in words. Without a limit, pass `max` to compare it with its neighbours.
 */
export function Meter({ firm, soft = 0, limit, label, max }: { firm: number; soft?: number; limit: number | null; label: string; max?: number }) {
  const used = firm + soft;
  // With no limit there is nothing to fill towards, so the bar is drawn against `max` (the largest of its neighbours).
  const scale = Math.max(limit ?? max ?? 0, used, 0.01);
  const over = limit !== null && used > limit;
  const pct = (n: number) => `${Math.max(0, Math.min(100, (n / scale) * 100))}%`;
  return (
    <div className={clsx('money-meter', over && 'is-over')} role="img" aria-label={`${label}: ${gbp(used)} used${limit !== null ? ` of ${gbp(limit)}` : ''}`}>
      <span className="money-meter__track">
        {firm > 0 && <span className="money-meter__fill money-fill--accent" style={{ width: pct(firm) }} title={`Regular costs: ${gbp(firm)}`} />}
        {soft > 0 && <span className="money-meter__fill money-fill--accent2" style={{ width: pct(soft) }} title={`Spending and estimates: ${gbp(soft)}`} />}
      </span>
      {over && limit !== null && <span className="money-meter__limit" style={{ left: pct(limit) }} title={`Budget: ${gbp(limit)}`} />}
    </div>
  );
}

/** A row in a "biggest first" bar list: name, a thin bar scaled to the largest, the figure. */
export function BarRow({ label, value, max, icon, note, to }: { label: ReactNode; value: number; max: number; icon?: ReactNode; note?: ReactNode; to?: string }) {
  const body = (
    <>
      {icon}
      <span className="money-barrow__main">
        <span className="money-barrow__head">
          <span className="money-barrow__label">{label}</span>
          <strong className="tabular">{gbp(value)}</strong>
        </span>
        <span className="money-barrow__track" aria-hidden>
          <span className="money-barrow__fill money-fill--accent" style={{ width: `${max > 0 ? Math.max(1.5, (value / max) * 100) : 0}%` }} />
        </span>
        {note && <span className="money-barrow__note">{note}</span>}
      </span>
    </>
  );
  return to ? (
    <NavLink to={to} className="money-barrow money-barrow--link">
      {body}
    </NavLink>
  ) : (
    <div className="money-barrow">{body}</div>
  );
}

/** A progress ring with something in the middle. */
export function Ring({ percent, size = 96, stroke = 9, tone = 'accent', children, label }: { percent: number; size?: number; stroke?: number; tone?: 'accent' | 'good'; children?: ReactNode; label: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const shown = Math.max(0, Math.min(100, percent));
  return (
    <span className="money-ring" style={{ width: size, height: size }} role="img" aria-label={label}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
        <circle className="money-ring__track" cx={size / 2} cy={size / 2} r={r} strokeWidth={stroke} fill="none" />
        {shown > 0 && (
          <circle
            className={clsx('money-ring__value', `money-ring__value--${tone}`)}
            cx={size / 2}
            cy={size / 2}
            r={r}
            strokeWidth={stroke}
            fill="none"
            strokeLinecap="round"
            strokeDasharray={`${(shown / 100) * c} ${c}`}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}
          />
        )}
      </svg>
      <span className="money-ring__inside">{children}</span>
    </span>
  );
}

/* ───────── Form helpers ───────── */

/** A pounds box: big, numeric keypad on phones. Holds text; parse with `parseAmount`. */
export function AmountInput({ value, onChange, placeholder = '0.00', autoFocus, id, allowNegative }: { value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; id?: string; allowNegative?: boolean }) {
  return (
    <span className="money-amount">
      <span aria-hidden>£</span>
      <TextInput
        id={id}
        inputMode={allowNegative ? 'text' : 'decimal'}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
      />
    </span>
  );
}

/** Choose people from a set of members (adults only by default). Empty = nobody chosen. */
export function PeoplePicker({ value, onChange, adultsOnly = true, single, label, former = [] }: { value: ID[]; onChange: (ids: ID[]) => void; adultsOnly?: boolean; single?: boolean; label: string; former?: ID[] }) {
  const members = useMembers().filter((m) => !adultsOnly || m.role !== 'child');
  const toggle = (id: ID) => {
    if (single) onChange(value.includes(id) ? [] : [id]);
    else onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id]);
  };
  return (
    <div className="h-memberpicker" role="group" aria-label={label}>
      {members.map((m) => (
        <button
          key={m.id}
          type="button"
          aria-pressed={value.includes(m.id)}
          className={clsx('h-memberpicker__item', value.includes(m.id) && 'is-selected')}
          style={{ '--member-color': m.color } as CSSProperties}
          onClick={() => toggle(m.id)}
        >
          <Avatar member={m} size={36} />
          <span>{m.name}</span>
        </button>
      ))}
      {/* People no longer in the list who are already part of what is being edited. */}
      {former.map((id) => (
        <button key={id} type="button" aria-pressed={value.includes(id)} className={clsx('h-memberpicker__item', value.includes(id) && 'is-selected')} onClick={() => toggle(id)}>
          <Avatar member={null} size={36} />
          <span>Former member</span>
        </button>
      ))}
    </div>
  );
}

/** A person by name; someone who has left the household shows as "Former member" (their history stays). */
export function PersonName({ member, fallback = 'Former member' }: { member: Member | undefined; fallback?: string }) {
  return (
    <span className="money-person">
      <Avatar member={member ?? null} size={22} /> {member?.name ?? fallback}
    </span>
  );
}

/** Adults in the household (the people money is shared between). */
export function useAdults(): Member[] {
  return useMembers().filter((m) => m.role !== 'child');
}

/** Whether Money can be changed here: on Free what is saved stays readable, but adding and changing it is Plus. */
export function useCanChangeMoney(): boolean {
  const { access, loading } = useFeature('money.budget');
  return loading || access === 'full';
}

/** The third figure: "Left over" or "Short by" — but only once what comes in is known, or it is only the bills. */
export function LeftOverStat({ income, left, note }: { income: number; left: number; note?: ReactNode }) {
  if (income <= 0) return <Stat label="Left over" value="—" note="Needs what comes in" />;
  const short = left < 0;
  return <Stat label={short ? 'Short by' : 'Left over'} value={gbp0(Math.abs(left))} tone={short ? 'danger' : 'good'} note={note} />;
}

/** A button that adds or changes something in Money: not shown on Free, where saving would be refused (the note at the top says why). */
export function ChangeButton(props: ComponentProps<typeof Button>) {
  return useCanChangeMoney() ? <Button {...props} /> : null;
}
