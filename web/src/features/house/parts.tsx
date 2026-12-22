import { useCallback, useEffect, useRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import clsx from 'clsx';
import { ChevronLeft, CloudOff, Trash2 } from 'lucide-react';
import { useAuth } from '../../lib/auth';
import { PlusButton } from '../../lib/licence';
import { featureForPage } from '../../shell/PlusPageNote';
import { useSummary } from './api';
import { Button, EmptyState, Field, Page, Select, TextArea, TextInput } from '../../ui';
import './house.css';

/* ───────── Page frame ───────── */

const SECTIONS: { to: string; label: string; end?: boolean }[] = [
  { to: '/house', label: 'Overview', end: true },
  { to: '/house/inventory', label: 'Inventory' },
  { to: '/house/maintenance', label: 'Maintenance' },
  { to: '/house/mortgage', label: 'Mortgage' },
  { to: '/house/utilities', label: 'Bills and meters' },
  { to: '/house/contacts', label: 'Contacts' },
  { to: '/house/projects', label: 'Projects' },
  { to: '/house/emergency', label: 'Emergency' },
];
const MOVING: { to: string; label: string; end?: boolean } = { to: '/house/moving', label: 'Moving house' };

/** The strip of sections along the top of every house page (adults only; children just see the emergency page). */
export function HouseNav() {
  const { isAdult } = useAuth();
  const { pathname } = useLocation();
  const strip = useRef<HTMLElement>(null);
  // "Moving house" joins the strip while a move is under way (or you are on its page).
  const moving = useSummary(isAdult).data?.moving;
  const sections = moving || pathname.startsWith('/house/moving') ? [SECTIONS[0], MOVING, ...SECTIONS.slice(1)] : SECTIONS;
  // On a phone the strip scrolls sideways: keep the section you are in on screen.
  useEffect(() => {
    const nav = strip.current;
    const active = nav?.querySelector<HTMLElement>('.is-active');
    if (!nav || !active) return;
    nav.scrollLeft = Math.max(0, active.offsetLeft - (nav.clientWidth - active.offsetWidth) / 2);
  }, [pathname, isAdult]);
  if (!isAdult) return null;
  return (
    <nav className="house-nav" aria-label="Our home" ref={strip}>
      {sections.map((s) => (
        <NavLink key={s.to} to={s.to} end={s.end} className={({ isActive }) => clsx('house-nav__link', isActive && 'is-active')}>
          {s.label}
        </NavLink>
      ))}
    </nav>
  );
}

export function HousePage({ title, subtitle, actions, back, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; back?: { to: string; label: string }; children: ReactNode }) {
  return (
    <Page title={title} subtitle={subtitle} actions={actions} className="house">
      <HouseNav />
      {back && (
        <Link to={back.to} className="house-back">
          <ChevronLeft size={18} aria-hidden /> {back.label}
        </Link>
      )}
      {children}
    </Page>
  );
}

/* ───────── Small parts ───────── */

export type Tone = 'danger' | 'warning' | 'accent' | 'good' | 'info' | 'quiet';

export function Pill({ tone = 'quiet', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={clsx('house-pill', `house-pill--${tone}`)}>{children}</span>;
}

/** An emoji on a soft tile. */
export function IconTile({ children, size = 'md', tone }: { children: ReactNode; size?: 'sm' | 'md'; tone?: Tone }) {
  return (
    <span className={clsx('house-icon', `house-icon--${size}`, tone && `house-icon--${tone}`)} aria-hidden>
      {children}
    </span>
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

/** A label and a value on one line, for fact lists. Renders nothing when there is no value. */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  if (children === null || children === undefined || children === '' || children === false) return null;
  return (
    <div className="house-fact">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** A headline figure with a label, optionally a link. */
export function Stat({ label, value, note, to, tone }: { label: string; value: ReactNode; note?: ReactNode; to?: string; tone?: Tone }) {
  const body = (
    <>
      <span className="house-stat__label">{label}</span>
      <span className="house-stat__value">{value}</span>
      {note && <span className="house-stat__note">{note}</span>}
    </>
  );
  const className = clsx('house-stat', tone && `house-stat--${tone}`);
  return to ? (
    <Link to={to} className={clsx(className, 'house-stat--link')}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

/** A thin progress bar; goes red past 100%. */
export function Progress({ value, max, label }: { value: number; max: number; label: string }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={clsx('house-progress', value > max && 'is-over')} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}

/* ───────── Forms ───────── */

/** Form state as a flat object of strings and booleans. `set('name')` gives an onChange for that field. */
export function useFields<T extends Record<string, string | boolean>>(initial: T) {
  const [values, setValues] = useState<T>(initial);
  const set = useCallback(<K extends keyof T>(key: K) => (value: T[K]) => setValues((v) => ({ ...v, [key]: value })), []);
  return [values, set, setValues] as const;
}

interface FieldProps {
  label: ReactNode;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: ReactNode;
}
type InputExtras = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>;

export function TextField({ label, value, onChange, hint, error, ...rest }: FieldProps & InputExtras) {
  return (
    <Field label={label} hint={hint} error={error}>
      <TextInput value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
    </Field>
  );
}

export function DateField(props: FieldProps & InputExtras) {
  return <TextField type="date" {...props} />;
}

/** A number with something before it (£) or after it (%, months). */
export function NumberField({ label, value, onChange, hint, error, prefix, suffix, ...rest }: FieldProps & InputExtras & { prefix?: string; suffix?: string }) {
  return (
    <Field label={label} hint={hint} error={error}>
      <span className="house-affix">
        {prefix && <span className="house-affix__pre">{prefix}</span>}
        <TextInput inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
        {suffix && <span className="house-affix__post">{suffix}</span>}
      </span>
    </Field>
  );
}
export const MoneyField = (props: FieldProps & InputExtras) => <NumberField prefix="£" {...props} />;

export function SelectField({ label, value, onChange, hint, options }: Omit<FieldProps, 'error'> & { options: { value: string; label: string }[] }) {
  return (
    <Field label={label} hint={hint}>
      <Select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export function NotesField({ label = 'Notes', value, onChange, hint, placeholder, rows = 3 }: Omit<FieldProps, 'label' | 'error'> & { label?: ReactNode; placeholder?: string; rows?: number }) {
  return (
    <Field label={label} hint={hint}>
      <TextArea rows={rows} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
    </Field>
  );
}

/** Two fields side by side where there is room. */
export function FieldRow({ children }: { children: ReactNode }) {
  return <div className="house-form__row">{children}</div>;
}

/** Less-used fields tucked behind a "More details" toggle, open when any of them is already filled in. */
export function MoreDetails({ label = 'More details', open: initial = false, children }: { label?: string; open?: boolean; children: ReactNode }) {
  return (
    <details className="house-more" open={initial}>
      <summary>{label}</summary>
      <div className="house-form">{children}</div>
    </details>
  );
}

/** Save / cancel (and delete, on the left) for a sheet. Pair with `<form id=…>`. Save is marked Plus where the page needs it. */
export function SheetFooter({ formId, saving, saveLabel = 'Save', onCancel, onDelete, extra }: { formId: string; saving: boolean; saveLabel?: string; onCancel: () => void; onDelete?: () => void; extra?: ReactNode }) {
  const feature = featureForPage(useLocation().pathname);
  return (
    <div className="house-sheetfoot">
      {onDelete && (
        <Button variant="ghost" icon={<Trash2 size={18} />} onClick={onDelete} className="house-sheetfoot__delete">
          Delete
        </Button>
      )}
      {extra}
      <Button variant="ghost" onClick={onCancel}>
        Cancel
      </Button>
      <PlusButton feature={feature} variant="primary" type="submit" form={formId} loading={saving}>
        {saveLabel}
      </PlusButton>
    </div>
  );
}
