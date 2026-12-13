import { useEffect, useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import type { HouseReading } from '@homewick/shared';
import { num } from './format';

const HEIGHT = 132;
const TOP = 18; // room for the value on the tallest bar
const BOTTOM = 22; // room for the date labels
const MAX_BAR = 24;
const MIN_SLOT = 34;
const MAX_BARS = 12;

/** The width of an element, kept up to date. Uses a callback ref so it works whenever the element appears. */
function useWidth() {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(el);
    return () => observer.disconnect();
  }, [el]);
  return [setEl, width] as const;
}

/** A column with a rounded top and a square foot on the baseline. */
function column(x: number, y: number, w: number, base: number): string {
  const r = Math.min(4, w / 2, Math.max(0, base - y));
  return `M${x},${base} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${base} Z`;
}

/**
 * Average use a day between each pair of readings, oldest on the left. One series, one colour;
 * the figures for the bar you point at (or tap, or tab to) are written out underneath, and the
 * readings list below the chart is the table view of the same numbers.
 */
export function UsageChart({ readings, unit }: { readings: HouseReading[]; unit: string }) {
  const [ref, width] = useWidth();
  const steps = useMemo(() => {
    const usable = readings.filter((r) => r.perDay !== null && r.days !== null && r.usage !== null);
    const oldestFirst = [...usable].reverse();
    // Each bar needs to know where its period started: the reading just before it.
    const all = [...readings].reverse();
    return oldestFirst.map((r) => {
      const index = all.findIndex((x) => x.id === r.id);
      return { ...r, from: all[index - 1]?.date ?? r.date, perDay: r.perDay as number, usage: r.usage as number, days: r.days as number };
    });
  }, [readings]);

  const fit = width > 0 ? Math.max(2, Math.min(MAX_BARS, Math.floor(width / MIN_SLOT))) : MAX_BARS;
  const shown = steps.slice(-fit);
  const [active, setActive] = useState<string | null>(null);
  if (shown.length < 2) return null;

  const max = Math.max(...shown.map((s) => s.perDay));
  const slot = Math.min(64, width / shown.length);
  const barW = Math.min(MAX_BAR, slot - 10);
  const base = HEIGHT - BOTTOM;
  const scale = (v: number) => (max > 0 ? base - (v / max) * (base - TOP) : base);
  const current = shown.find((s) => s.id === active) ?? shown[shown.length - 1];
  const labelEvery = shown.length > 6 ? 2 : 1;

  return (
    <figure className="house-chart">
      <div ref={ref} className="house-chart__plot">
        {width > 0 && (
          <svg width={width} height={HEIGHT} role="group" aria-label={`Average ${unit} used a day between readings`}>
            <line x1={0} x2={width} y1={scale(max)} y2={scale(max)} className="house-chart__grid" />
            <line x1={0} x2={width} y1={base} y2={base} className="house-chart__axis" />
            <text x={width} y={scale(max) - 5} textAnchor="end" className="house-chart__tick">
              {num(max, 1)} {unit} a day
            </text>
            {shown.map((s, i) => {
              const x = i * slot + (slot - barW) / 2;
              const y = scale(s.perDay);
              const isCurrent = s.id === current.id;
              const fromEnd = shown.length - 1 - i;
              return (
                <g
                  key={s.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${format(parseISO(s.from), 'd MMM')} to ${format(parseISO(s.date), 'd MMM yyyy')}: ${num(s.perDay, 1)} ${unit} a day`}
                  className={isCurrent ? 'house-chart__bar is-active' : 'house-chart__bar'}
                  onPointerEnter={() => setActive(s.id)}
                  onFocus={() => setActive(s.id)}
                  onClick={() => setActive(s.id)}
                >
                  {/* The whole slot is the target, not just the thin bar. */}
                  <rect x={i * slot} y={0} width={slot} height={HEIGHT} fill="transparent" />
                  <path d={column(x, y, barW, base)} />
                  {fromEnd % labelEvery === 0 && (
                    <text x={i * slot + slot / 2} y={HEIGHT - 6} textAnchor="middle" className="house-chart__tick">
                      {format(parseISO(s.date), 'd MMM')}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        )}
      </div>
      <figcaption className="house-chart__readout" aria-live="polite">
        <strong>
          {num(current.perDay, 1)} {unit} a day
        </strong>
        <span className="muted">
          {' '}
          · {format(parseISO(current.from), 'd MMM')} to {format(parseISO(current.date), 'd MMM yyyy')} ({num(current.usage, 1)} {unit} in {current.days} {current.days === 1 ? 'day' : 'days'})
        </span>
      </figcaption>
    </figure>
  );
}
