import type { CSSProperties, ReactNode } from 'react';
import clsx from 'clsx';
import { CircleAlert, CircleCheck, CircleHelp, CloudOff, TriangleAlert } from 'lucide-react';
import type { ID, TripDayEntry, TripDocumentCheck, TripDocumentCheckLevel, TripSummary } from '@homewick/shared';
import { useMemberMap } from '../../lib/hooks';
import { Avatar, Button, EmptyState } from '../../ui';
import { countdown, dateRange, nightsLabel } from './format';

export type Tone = 'quiet' | 'good' | 'warning' | 'danger' | 'accent' | 'info';

export function Pill({ tone = 'quiet', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={clsx('trips-pill', `trips-pill--${tone}`)}>{children}</span>;
}

/** A label with controls under it, for things (pickers, chip rows) that should not sit inside a <label>. */
export function Group({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="trips-group" role="group" aria-label={typeof label === 'string' ? label : undefined}>
      <span className="trips-group__label">{label}</span>
      {children}
      {hint && <span className="trips-group__hint">{hint}</span>}
    </div>
  );
}

export function LoadError({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return (
    <EmptyState
      icon={<CloudOff size={40} />}
      title={`Couldn’t load ${what}`}
      body={error instanceof Error ? error.message : 'Something went wrong.'}
      action={<Button onClick={onRetry}>Try again</Button>}
    />
  );
}

/** The trip's colour as CSS variables for its cover and accents. */
export const tripStyle = (color: string): CSSProperties => ({ '--trips-color': color }) as CSSProperties;

/** Who is going: avatars with first names. A trip whose travellers have all left says "No travellers yet" (never "everyone"). */
export function People({ ids, size = 28, names = false, unassigned = false }: { ids: ID[]; size?: number; names?: boolean; unassigned?: boolean }) {
  const members = useMemberMap();
  const people = ids.map((id) => members.get(id)).filter((m) => m !== undefined);
  if (unassigned && !people.length) return <span className="trips-people trips-people--none muted">No travellers yet</span>;
  if (!people.length) return null;
  return (
    <span className={clsx('trips-people', names && 'trips-people--names')}>
      {people.map((m) => (
        <span key={m.id} className="trips-people__one">
          <Avatar member={m} size={size} />
          {names && <span>{m.name}</span>}
        </span>
      ))}
    </span>
  );
}

/** The colourful banner at the top of a trip, with the countdown. */
/** `heading`: h1 on the trip's own page (it is the page title), h2 where it is one card among others. */
export function TripCover({ trip, compact, children, heading = 'h2' }: { trip: TripSummary; compact?: boolean; children?: ReactNode; heading?: 'h1' | 'h2' }) {
  const Name = heading;
  const count = countdown(trip);
  const where = [trip.destination, trip.country].filter(Boolean).join(', ');
  return (
    <div className={clsx('trips-cover', compact && 'trips-cover--compact', `trips-cover--${trip.phase}`)} style={tripStyle(trip.color)}>
      <span className="trips-cover__emoji" aria-hidden>
        {trip.emoji}
      </span>
      <div className="trips-cover__text">
        <Name className="trips-cover__name">{trip.name}</Name>
        {where && <p className="trips-cover__where">{where}</p>}
        <p className="trips-cover__dates">{[dateRange(trip.startDate, trip.endDate), trip.startDate ? nightsLabel(trip.nights) : null].filter(Boolean).join(' · ')}</p>
      </div>
      {count && (
        <div className="trips-cover__count" aria-label={`${count.big} ${count.small}`}>
          <strong>{count.big}</strong>
          <span>{count.small}</span>
        </div>
      )}
      {children && <div className="trips-cover__extra">{children}</div>}
    </div>
  );
}

const LEVEL_TONE: Record<TripDocumentCheckLevel, Tone> = { ok: 'good', check: 'warning', problem: 'danger', missing: 'quiet' };

export function LevelIcon({ level, size = 20 }: { level: TripDocumentCheckLevel; size?: number }) {
  const Icon = level === 'ok' ? CircleCheck : level === 'problem' ? TriangleAlert : level === 'check' ? CircleAlert : CircleHelp;
  return (
    <span className={clsx('trips-level', `trips-level--${LEVEL_TONE[level]}`)} aria-hidden>
      <Icon size={size} />
    </span>
  );
}

export function DocumentCheckRow({ check }: { check: TripDocumentCheck }) {
  return (
    <li className={clsx('trips-check', `trips-check--${check.level}`)}>
      <LevelIcon level={check.level} />
      <div className="trips-check__text">
        <strong>{check.title}</strong>
        <span>{check.detail}</span>
      </div>
    </li>
  );
}

/** One line of a day's plan. */
export function DayEntry({ entry, onClick }: { entry: TripDayEntry; onClick?: () => void }) {
  const body = (
    <>
      <span className="trips-entry__time tabular">{entry.time ?? ''}</span>
      <span className="trips-entry__icon" aria-hidden>
        {entry.icon}
      </span>
      <span className="trips-entry__text">
        <strong>{entry.title}</strong>
        {entry.detail && <span>{entry.detail}</span>}
        {entry.place && <span>{entry.place}</span>}
        {entry.notes && <span className="trips-entry__notes">{entry.notes}</span>}
      </span>
    </>
  );
  return onClick ? (
    <button type="button" className="trips-entry trips-entry--tap" onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="trips-entry">{body}</div>
  );
}

/** A slim progress bar. `value` and `max` in any unit. */
export function Meter({ value, max, tone = 'accent', label }: { value: number; max: number; tone?: Tone; label: string }) {
  const pct = max > 0 ? Math.max(0, Math.min(100, (value / max) * 100)) : 0;
  return (
    <div className={clsx('trips-meter', `trips-meter--${tone}`)} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <span style={{ width: `${pct}%` }} />
    </div>
  );
}
