import type { CSSProperties, ReactNode } from 'react';
import { format, parseISO } from 'date-fns';
import clsx from 'clsx';
import { AlertTriangle, Info, Lock, RefreshCw } from 'lucide-react';
import { Button, Card } from '../../../ui';
import './home.css';

/** Stacks the titled blocks that make up one settings page. */
export function SectionStack({ children }: { children: ReactNode }) {
  return <div className="hs-stack">{children}</div>;
}

/** A UI-kit Card for a group inside a settings section; `flush` drops the padding for lists and custom layouts. */
export function Panel({ children, flush, className }: { children: ReactNode; flush?: boolean; className?: string }) {
  return (
    <Card padded={!flush} className={clsx('hs-panel', className)}>
      {children}
    </Card>
  );
}

/** A soft, tinted note: tips, warnings and "ask a grown-up" explanations. */
export function Callout({ tone = 'info', icon, title, children, action }: { tone?: 'info' | 'warning' | 'danger' | 'neutral'; icon?: ReactNode; title?: ReactNode; children?: ReactNode; action?: ReactNode }) {
  const defaultIcon = tone === 'warning' || tone === 'danger' ? <AlertTriangle size={18} /> : <Info size={18} />;
  return (
    <div className={clsx('hs-callout', `hs-callout--${tone}`)} role={tone === 'danger' ? 'alert' : undefined}>
      <span className="hs-callout__icon" aria-hidden="true">
        {icon ?? defaultIcon}
      </span>
      <div className="hs-callout__text">
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {action && <div className="hs-callout__action">{action}</div>}
    </div>
  );
}

/** Shown to people whose role cannot change what is on the page. */
export function ReadOnlyNote({ children }: { children: ReactNode }) {
  return (
    <Callout tone="neutral" icon={<Lock size={16} />}>
      {children}
    </Callout>
  );
}

/** Error state for a failed query, with a way to try again. */
export function QueryError({ error, onRetry, what }: { error: unknown; onRetry: () => void; what: string }) {
  return (
    <Callout
      tone="danger"
      title={`Couldn't load ${what}`}
      action={
        <Button icon={<RefreshCw size={16} />} onClick={onRetry}>
          Try again
        </Button>
      }
    >
      {error instanceof Error ? error.message : 'Something went wrong.'}
    </Callout>
  );
}

/** Single-choice row of full-height (44px) buttons — used for the weekday and "how often" pickers. */
export function ChoiceGroup<T extends string | number>({ label, options, value, onChange, columns }: { label: string; options: { value: T; label: ReactNode; title?: string }[]; value: T | null; onChange: (v: T) => void; columns?: number }) {
  return (
    <div className="hs-choices" role="radiogroup" aria-label={label} style={columns ? ({ '--hs-cols': columns } as CSSProperties) : undefined}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} aria-label={o.title} title={o.title} className={clsx('hs-choice', o.value === value && 'is-selected')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** A labelled group that is not a <label> (for pickers made of several buttons). */
export function Group({ label, hint, error, children }: { label: ReactNode; hint?: ReactNode; error?: ReactNode; children: ReactNode }) {
  return (
    <div className="hs-group">
      <span className="hs-group__label">{label}</span>
      {children}
      {error ? <span className="hs-group__error">{error}</span> : hint ? <span className="hs-group__hint">{hint}</span> : null}
    </div>
  );
}

/** The coloured lid tile used for a bin everywhere on these pages. */
export function BinSwatch({ color, icon, size = 44, dimmed }: { color: string; icon: string; size?: number; dimmed?: boolean }) {
  return (
    <span className={clsx('hs-binswatch', dimmed && 'is-dimmed')} style={{ '--bin-color': color, width: size, height: size, fontSize: size * 0.5 } as CSSProperties} aria-hidden="true">
      <span>{icon}</span>
    </span>
  );
}

/** Small calendar-page tile: weekday, day number, month. */
export function DateBadge({ date, today }: { date: string; today?: string }) {
  const d = parseISO(date);
  return (
    <time className={clsx('hs-datebadge', date === today && 'is-today')} dateTime={date}>
      <span className="hs-datebadge__dow">{format(d, 'EEE')}</span>
      <span className="hs-datebadge__day">{format(d, 'd')}</span>
      <span className="hs-datebadge__month">{format(d, 'MMM')}</span>
    </time>
  );
}

/**
 * A wrapping line of small facts separated by dots. Every item carries a
 * leading dot and the line is pulled left by one dot's width, so a dot never
 * shows at the start of a line however the items wrap.
 */
export function Meta({ children }: { children: ReactNode }) {
  return (
    <div className="hs-meta">
      <div className="hs-meta__items">{children}</div>
    </div>
  );
}
