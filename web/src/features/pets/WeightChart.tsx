import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { PetWeight } from '@homewick/shared';
import { kilos, longDate, shortDate } from './format';

const PAD = { top: 16, right: 58, bottom: 28, left: 34 };

/** Round tick values that cover [min, max] in about four steps. */
function niceTicks(min: number, max: number): number[] {
  const span = Math.max(max - min, 0.001);
  const rough = span / 4;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= rough) ?? 10 * pow;
  const first = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = first; v <= max + step * 0.999; v += step) ticks.push(Number(v.toFixed(6)));
  return ticks;
}

const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

/**
 * Weight over time: one line in the accent colour, a dot per weigh-in, the latest value labelled.
 * Point at (or tab to) the chart to read any weigh-in; the log underneath is the same data as a list.
 */
export function WeightChart({ weights, petName }: { weights: PetWeight[]; petName: string }) {
  const titleId = useId();
  const [active, setActive] = useState<number | null>(null);
  // Drawn at the real width of the card, so the text is the same size on a phone as on a desk.
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(340);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const measure = () => setW(Math.max(260, Math.round(el.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = Math.round(Math.min(260, Math.max(190, W * 0.42)));

  const model = useMemo(() => {
    const kgs = weights.map((w) => w.kg);
    const lo = Math.min(...kgs);
    const hi = Math.max(...kgs);
    // Leave air above and below so a small change does not look like a cliff.
    const pad = Math.max((hi - lo) * 0.25, hi * 0.04, 0.1);
    const ticks = niceTicks(Math.max(0, lo - pad), hi + pad);
    const yMin = ticks[0];
    const yMax = ticks[ticks.length - 1];
    const d0 = dayNumber(weights[0].date);
    const d1 = dayNumber(weights[weights.length - 1].date);
    const x = (date: string) => PAD.left + (d1 === d0 ? 0.5 : (dayNumber(date) - d0) / (d1 - d0)) * (W - PAD.left - PAD.right);
    const y = (kg: number) => PAD.top + (1 - (kg - yMin) / (yMax - yMin)) * (H - PAD.top - PAD.bottom);
    const points = weights.map((w) => ({ w, x: x(w.date), y: y(w.kg) }));
    return { ticks, y, points, baseline: H - PAD.bottom };
  }, [weights, W, H]);

  const { points, ticks, y, baseline } = model;
  const last = points[points.length - 1];
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L${last.x.toFixed(1)} ${baseline} L${points[0].x.toFixed(1)} ${baseline} Z`;
  const shown = active !== null ? points[active] : null;

  /** The crosshair finds the nearest weigh-in: nobody has to land on a dot. */
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].x - px) < Math.abs(points[best].x - px)) best = i;
    setActive(best);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const from = active ?? points.length - 1;
      setActive(Math.min(points.length - 1, Math.max(0, from + (e.key === 'ArrowRight' ? 1 : -1))));
    } else if (e.key === 'Escape') setActive(null);
  };

  // Date labels: first, last, and the middle when there is room.
  const dateTicks = points.length <= 2 ? points : [points[0], points[Math.floor((points.length - 1) / 2)], last].filter((p, i, all) => all.findIndex((q) => Math.abs(q.x - p.x) < 70) === i);
  const tipLeft = shown ? (shown.x / W) * 100 : 0;

  return (
    <div className="pets-chart" ref={wrap}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-labelledby={titleId}
        tabIndex={0}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setActive(null)}
        onFocus={() => setActive((a) => a ?? points.length - 1)}
        onBlur={() => setActive(null)}
        onKeyDown={onKey}
      >
        <title id={titleId}>
          {petName}'s weight, {shortDate(weights[0].date)} to {shortDate(last.w.date)}: {kilos(weights[0].kg)} to {kilos(last.w.kg)}. Use the arrow keys to step through each weigh-in.
        </title>
        {ticks.map((t) => (
          <g key={t}>
            <line className="pets-chart__grid" x1={PAD.left} x2={W - PAD.right} y1={y(t)} y2={y(t)} />
            <text className="pets-chart__tick" x={PAD.left - 8} y={y(t)} textAnchor="end" dominantBaseline="middle">
              {Number(t.toFixed(2))}
            </text>
          </g>
        ))}
        {dateTicks.map((p) => (
          <text key={p.w.id} className="pets-chart__tick" x={p.x} y={H - 8} textAnchor={p === points[0] && points.length > 1 ? 'start' : p === last && points.length > 1 ? 'end' : 'middle'}>
            {shortDate(p.w.date)}
          </text>
        ))}
        {points.length > 1 && <path className="pets-chart__area" d={area} />}
        {points.length > 1 && <path className="pets-chart__line" d={line} />}
        {shown && <line className="pets-chart__cross" x1={shown.x} x2={shown.x} y1={PAD.top} y2={baseline} />}
        {points.map((p, i) => (
          <circle key={p.w.id} className="pets-chart__dot" cx={p.x} cy={p.y} r={i === active ? 6 : 4} />
        ))}
        <text className="pets-chart__label" x={last.x + 10} y={last.y} dominantBaseline="middle">
          {Number(last.w.kg.toFixed(2))} kg
        </text>
      </svg>
      {shown && (
        <div className="pets-chart__tip" style={{ left: `${tipLeft}%` }} data-side={tipLeft > 60 ? 'left' : 'right'} role="status">
          <strong>{kilos(shown.w.kg)}</strong>
          <span>{longDate(shown.w.date)}</span>
          {shown.w.note && <span>{shown.w.note}</span>}
        </div>
      )}
    </div>
  );
}
