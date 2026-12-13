import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import clsx from 'clsx';
import { BatteryCharging, ChevronLeft, CloudOff, Plug, Unplug } from 'lucide-react';
import type { VehicleBatteryStatus, VehicleKeyDate } from '@homewick/shared';
import { Button, EmptyState, Field, TextInput } from '../../ui';
import { CHARGING_LABEL, dateLabel, dueLabel, num, plate, statusTone, type Tone } from './format';

export function BackLink({ to = '/vehicles', children = 'Vehicles' }: { to?: string; children?: ReactNode }) {
  return (
    <Link to={to} className="veh-back">
      <ChevronLeft size={18} aria-hidden /> {children}
    </Link>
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

export function Pill({ tone, children }: { tone: Tone | 'accent'; children: ReactNode }) {
  return <span className={clsx('veh-pill', `veh-pill--${tone}`)}>{children}</span>;
}

/** A number plate, in the familiar yellow-ish block (drawn from tokens so it works in dark mode). */
export function Plate({ registration }: { registration: string }) {
  if (!registration) return null;
  return <span className="veh-plate">{plate(registration)}</span>;
}

/** "Overdue" / "Due in 12 days" for a key date. */
export function DuePill({ date }: { date: VehicleKeyDate }) {
  if (date.daysLeft === null) return <Pill tone="quiet">{date.dueMiles !== null ? 'By mileage' : 'No date yet'}</Pill>;
  if (date.status === 'overdue') return <Pill tone="danger">{date.daysLeft < 0 ? `Overdue · ${dueLabel(date.daysLeft)}` : 'Due now'}</Pill>;
  return <Pill tone={statusTone(date.status)}>{date.daysLeft === 0 ? 'Today' : date.daysLeft === 1 ? 'Tomorrow' : dueLabel(date.daysLeft).replace(/^in /, '')}</Pill>;
}

export const whenLine = (date: VehicleKeyDate): string => {
  const bits: string[] = [];
  if (date.dueDate) bits.push(dateLabel(date.dueDate));
  if (date.dueMiles !== null) bits.push(`${date.dueDate ? 'or ' : ''}${num(date.dueMiles)} miles`);
  return bits.join(' ') || 'No date yet';
};

/** A battery level as a bar, with the state beside it. */
export function BatteryMeter({ battery, size = 'md' }: { battery: VehicleBatteryStatus; size?: 'md' | 'lg' }) {
  const p = battery.percent;
  const tone = p === null ? 'none' : p < 20 ? 'low' : p < 40 ? 'mid' : 'good';
  const Icon = battery.charging === 'charging' ? BatteryCharging : battery.charging === 'plugged-in' ? Plug : battery.charging === 'not-charging' ? Unplug : null;
  return (
    <div className={clsx('veh-battery', `veh-battery--${size}`)}>
      <div className="veh-battery__figures">
        <strong className="tabular">{p === null ? '—' : `${Math.round(p)}%`}</strong>
        {battery.rangeMiles !== null && (
          <span>
            {battery.rangeEstimated ? 'about ' : ''}
            {num(battery.rangeMiles)} miles
          </span>
        )}
        {Icon && (
          <span className={clsx('veh-battery__state', battery.charging === 'charging' && 'is-charging')}>
            <Icon size={16} aria-hidden /> {CHARGING_LABEL[battery.charging]}
          </span>
        )}
      </div>
      <div className="veh-battery__track" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={p ?? undefined} aria-label="Battery level">
        <div className={clsx('veh-battery__fill', `veh-battery__fill--${tone}`)} style={{ width: `${p ?? 0}%` }} />
      </div>
    </div>
  );
}

/** A figure with a label under it. */
export function Stat({ value, label, hint }: { value: ReactNode; label: ReactNode; hint?: ReactNode }) {
  return (
    <div className="veh-stat">
      <strong className="tabular">{value}</strong>
      <span>{label}</span>
      {hint && <small>{hint}</small>}
    </div>
  );
}

/** A text box for a number, with an optional unit before (£) or after (kWh). */
export function NumField({
  label,
  value,
  onChange,
  before,
  after,
  hint,
  error,
  placeholder,
  decimal = true,
}: {
  label: ReactNode;
  value: string;
  onChange: (v: string) => void;
  before?: string;
  after?: string;
  hint?: ReactNode;
  error?: ReactNode;
  placeholder?: string;
  decimal?: boolean;
}) {
  return (
    <Field label={label} hint={hint} error={error}>
      <span className="veh-unit">
        {before && <span>{before}</span>}
        <TextInput inputMode={decimal ? 'decimal' : 'numeric'} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
        {after && <span>{after}</span>}
      </span>
    </Field>
  );
}

function useWidth<T extends HTMLElement>(): [React.RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export interface Bar {
  key: string;
  /** What the bar is, for the read-out: "November 2026", "01:30–02:00". */
  label: string;
  value: number | null;
  /** The value in words: "620 miles", "9.45p a unit". */
  readout: string;
  /** Emphasised bars carry the accent; the rest are quiet. */
  strong?: boolean;
  /** Paler: a stand-in figure. */
  faded?: boolean;
  /** Text under the bar on the axis (only some bars have one). */
  tick?: string;
}

/**
 * A small column chart, drawn by hand. One series, so no legend: the heading above it says what it
 * is. Pointing at (or tapping) a column shows its value in the line above the plot; the same
 * figures are always available as a list or table next to the chart.
 */
export function Bars({ bars, summary, topLabel, height = 132, ariaLabel }: { bars: Bar[]; summary: ReactNode; topLabel: (max: number) => string; height?: number; ariaLabel: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const values = bars.map((b) => b.value ?? 0);
  const max = Math.max(1e-9, ...values);
  const min = Math.min(0, ...values);
  const padTop = 6;
  const axis = 18;
  const plotH = height - padTop - axis;
  const y = (v: number) => padTop + ((max - v) / (max - min)) * plotH;
  const slot = bars.length ? width / bars.length : 0;
  const barW = Math.max(1.5, Math.min(24, slot - 2));
  const r = Math.min(4, barW / 2);
  const hit = active !== null ? bars[active] : null;

  const column = (b: Bar, i: number) => {
    if (b.value === null || b.value === 0) return null;
    const x = i * slot + (slot - barW) / 2;
    const y0 = y(0);
    const y1 = y(b.value);
    const up = b.value > 0;
    const h = Math.max(1, Math.abs(y1 - y0));
    const rr = Math.min(r, h);
    // Rounded at the data end, square on the baseline.
    const d = up
      ? `M${x},${y0} V${y0 - h + rr} Q${x},${y0 - h} ${x + rr},${y0 - h} H${x + barW - rr} Q${x + barW},${y0 - h} ${x + barW},${y0 - h + rr} V${y0} Z`
      : `M${x},${y0} V${y0 + h - rr} Q${x},${y0 + h} ${x + rr},${y0 + h} H${x + barW - rr} Q${x + barW},${y0 + h} ${x + barW},${y0 + h - rr} V${y0} Z`;
    return <path key={b.key} d={d} className={clsx('veh-bars__bar', b.strong && 'is-strong', b.faded && 'is-faded', active === i && 'is-active')} />;
  };

  return (
    <div className="veh-bars">
      <p className="veh-bars__readout" aria-live="off">
        {hit ? (
          <>
            <strong>{hit.readout}</strong> <span>{hit.label}</span>
          </>
        ) : (
          summary
        )}
      </p>
      <div ref={ref} className="veh-bars__plot">
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label={ariaLabel} onPointerLeave={(e) => e.pointerType === 'mouse' && setActive(null)}>
            <line x1={0} x2={width} y1={y(max)} y2={y(max)} className="veh-bars__grid" />
            <text x={0} y={y(max) + 12} className="veh-bars__scale">
              {topLabel(max)}
            </text>
            {bars.map(column)}
            <line x1={0} x2={width} y1={y(0)} y2={y(0)} className="veh-bars__base" />
            {bars.map((b, i) =>
              b.tick ? (
                <text key={`t${b.key}`} x={Math.min(width - 2, Math.max(2, i * slot + slot / 2))} y={height - 4} textAnchor={i === 0 ? 'start' : i === bars.length - 1 ? 'end' : 'middle'} className="veh-bars__tick">
                  {b.tick}
                </text>
              ) : null,
            )}
            {bars.map((b, i) => (
              <rect key={`h${b.key}`} x={i * slot} y={0} width={slot} height={height} fill="transparent" onPointerEnter={() => setActive(i)} onPointerDown={() => setActive(i)} />
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}

/** Settings most families never need, folded away under "More options". */
export function MoreOptions({ children, label = 'More options' }: { children: ReactNode; label?: string }) {
  return (
    <details className="veh-more">
      <summary>{label}</summary>
      <div className="veh-more__body">{children}</div>
    </details>
  );
}

/** Where a figure came from, in a small quiet label: "From DVLA", "Homewick’s estimate". */
export function Basis({ children }: { children: ReactNode }) {
  return <span className="veh-basis">{children}</span>;
}
