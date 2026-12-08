import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Minus, Plus } from 'lucide-react';
import type { SmartSparkPoint } from '@hearth/shared';

/* ───────────── Words and numbers ───────────── */

/** 412 → "412 W", 1850 → "1.85 kW", 12400 → "12.4 kW". */
export function formatPower(watts: number): { value: string; unit: string } {
  const abs = Math.abs(watts);
  if (abs >= 1000) return { value: (watts / 1000).toFixed(abs >= 10_000 ? 1 : 2).replace(/\.?0+$/, ''), unit: 'kW' };
  return { value: String(Math.round(watts)), unit: 'W' };
}
export const powerText = (watts: number): string => {
  const p = formatPower(watts);
  return `${p.value} ${p.unit}`;
};

export const pounds = (n: number): string => `£${n.toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const kwh = (n: number): string => `${n >= 100 ? Math.round(n) : n.toFixed(1)} kWh`;
export const degrees = (n: number): string => `${Number.isInteger(n) ? n : n.toFixed(1)}°`;

/** "A, B and C". */
export function listOf(names: string[]): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** "5 minutes", "2 hours", "3 days" since an instant. */
export function agoText(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min`;
  const hours = Math.round(mins / 60);
  if (hours < 48) return `${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  return `${Math.round(hours / 24)} days`;
}

/* ───────────── Small pieces ───────────── */

export function Pill({ tone = 'quiet', children }: { tone?: 'quiet' | 'good' | 'warning' | 'accent' | 'danger' | 'info'; children: ReactNode }) {
  return <span className={clsx('sh-pill', `sh-pill--${tone}`)}>{children}</span>;
}

/** A section of the dashboard: a heading, an optional action, and whatever goes in it. */
export function Section({ title, action, children, id }: { title: string; action?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="sh-section" id={id} aria-label={title}>
      <div className="sh-section__head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Big − / + buttons around a value (the heating target). */
export function Stepper({ value, onChange, min, max, step, disabled, label, unit = '°' }: { value: number | null; onChange: (v: number) => void; min: number; max: number; step: number; disabled?: boolean; label: string; unit?: string }) {
  const current = value ?? min;
  const set = (v: number) => onChange(Math.min(max, Math.max(min, Math.round(v / step) * step)));
  return (
    <div className="sh-stepper" role="group" aria-label={label}>
      <button type="button" className="sh-stepper__btn" aria-label={`${label}: turn down`} disabled={disabled || value === null || current <= min} onClick={() => set(current - step)}>
        <Minus size={22} aria-hidden />
      </button>
      <output className="sh-stepper__value tabular" aria-live="polite">
        {value === null ? '–' : `${Number.isInteger(value) ? value : value.toFixed(1)}${unit}`}
      </output>
      <button type="button" className="sh-stepper__btn" aria-label={`${label}: turn up`} disabled={disabled || value === null || current >= max} onClick={() => set(current + step)}>
        <Plus size={22} aria-hidden />
      </button>
    </div>
  );
}

/**
 * A slider that follows the finger at once and tells the caller a moment after it stops,
 * so dragging does not send a command for every pixel.
 */
export function Slider({ value, onCommit, min = 1, max = 100, step = 1, label, disabled, className }: { value: number; onCommit: (v: number) => void; min?: number; max?: number; step?: number; label: string; disabled?: boolean; className?: string }) {
  const [local, setLocal] = useState(value);
  const timer = useRef<number | null>(null);
  const dragging = useRef(false);
  useEffect(() => {
    if (!dragging.current) setLocal(value);
  }, [value]);
  useEffect(() => () => void (timer.current && window.clearTimeout(timer.current)), []);
  const pct = ((local - min) / (max - min)) * 100;
  return (
    <input
      type="range"
      className={clsx('sh-slider', className)}
      min={min}
      max={max}
      step={step}
      value={local}
      disabled={disabled}
      aria-label={label}
      style={{ '--sh-fill': `${pct}%` } as React.CSSProperties}
      onChange={(e) => {
        const v = Number(e.target.value);
        dragging.current = true;
        setLocal(v);
        if (timer.current) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
          onCommit(v);
          // Keep our value until the house has had a moment to report the new one.
          window.setTimeout(() => (dragging.current = false), 1500);
        }, 350);
      }}
    />
  );
}

/* ───────────── Sparkline ───────────── */

/**
 * A small line of the last few hours. One series, so no legend: the tile's title names it.
 * The line is quiet; the latest point carries the accent. Hover or drag for the reading at a time.
 */
export function Sparkline({ points, label, formatTime, tone = 'accent' }: { points: SmartSparkPoint[]; label: string; formatTime: (d: Date | string) => string; tone?: 'accent' | 'sun' }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  if (points.length < 2) {
    return <p className="sh-spark__empty muted">{label}: Homewick has just started watching — the line will fill in over the next few hours.</p>;
  }
  const W = 300;
  const H = 56;
  const PAD = 5;
  const values = points.map((p) => p.w);
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const span = max - min || 1;
  const t0 = Date.parse(points[0].t);
  const t1 = Date.parse(points[points.length - 1].t);
  const x = (i: number) => (t1 === t0 ? 0 : ((Date.parse(points[i].t) - t0) / (t1 - t0)) * W);
  const y = (v: number) => PAD + (1 - (v - min) / span) * (H - PAD * 2);
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.w).toFixed(1)}`).join(' ');
  const area = `${line} L${W},${H} L0,${H} Z`;
  const last = points.length - 1;
  const shown = hover ?? last;
  const peak = Math.max(...values);

  const pick = (clientX: number) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box || !box.width) return;
    const target = ((clientX - box.left) / box.width) * W;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(i) - target) < Math.abs(x(best) - target)) best = i;
    setHover(best);
  };

  return (
    <figure className={clsx('sh-spark', `sh-spark--${tone}`)}>
      <div
        className="sh-spark__plot"
        ref={ref}
        onPointerMove={(e) => pick(e.clientX)}
        onPointerDown={(e) => pick(e.clientX)}
        onPointerLeave={() => setHover(null)}
        role="img"
        aria-label={`${label}. From ${formatTime(points[0].t)} to ${formatTime(points[last].t)}; highest ${powerText(peak)}, latest ${powerText(points[last].w)}.`}
      >
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden focusable="false">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="sh-spark__grad-top" />
              <stop offset="1" className="sh-spark__grad-bottom" />
            </linearGradient>
          </defs>
          <path d={area} fill={`url(#${id})`} />
          <path d={line} className="sh-spark__line" vectorEffect="non-scaling-stroke" />
          {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="sh-spark__cross" vectorEffect="non-scaling-stroke" />}
        </svg>
        <span className="sh-spark__dot" style={{ left: `${(x(shown) / W) * 100}%`, top: `${(y(points[shown].w) / H) * 100}%` }} />
      </div>
      {/* The reading under the finger shows in the caption, so it never covers the chart or the text above it. */}
      <figcaption className="sh-spark__axis muted tabular">
        <span>{formatTime(points[0].t)}</span>
        {hover !== null ? (
          <span className="sh-spark__tip">
            <strong>{powerText(points[hover].w)}</strong> at {formatTime(points[hover].t)}
          </span>
        ) : (
          <span>{label}</span>
        )}
        <span>now</span>
      </figcaption>
    </figure>
  );
}
