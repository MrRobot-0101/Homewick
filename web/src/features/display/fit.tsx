/**
 * "Never overflow" helpers. A wall display cannot scroll, so anything
 * list-shaped measures itself after layout and trims to what fits, saying
 * "+N more" instead. Trimming happens in layout effects, before paint, so the
 * untrimmed state is never visible.
 */
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import clsx from 'clsx';

/**
 * Bumps whenever the element’s box changes size or a web font finishes loading (both invalidate a previous fit).
 * The element can appear after the first render (a panel that waits for its data shows nothing until then), so
 * the watch is (re)attached after every render in which the element behind `ref` has changed.
 */
function useBoxEpoch(ref: RefObject<HTMLElement>): number {
  const [epoch, setEpoch] = useState(0);
  const watched = useRef<{ el: HTMLElement; stop: () => void } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (watched.current?.el === el) return;
    watched.current?.stop();
    watched.current = null;
    if (!el) return;
    // Unknown to start with: the fit was measured in a layout effect, and the box may have changed size between
    // then and now (this runs after paint). The observer's first report then always counts as a change.
    let w = -1;
    let h = -1;
    const bump = () => setEpoch((e) => e + 1);
    const ro = new ResizeObserver(() => {
      if (Math.abs(el.clientWidth - w) < 1 && Math.abs(el.clientHeight - h) < 1) return;
      w = el.clientWidth;
      h = el.clientHeight;
      bump();
    });
    ro.observe(el);
    let alive = true;
    void document.fonts?.ready.then(() => alive && bump());
    // A weight or style first used after that (a bold title, an italic line) loads later and re-wraps text
    // without changing this box's size: measure again then too.
    const fonts = document.fonts as (FontFaceSet & EventTarget) | undefined;
    fonts?.addEventListener?.('loadingdone', bump);
    watched.current = {
      el,
      stop: () => {
        alive = false;
        ro.disconnect();
        fonts?.removeEventListener?.('loadingdone', bump);
      },
    };
  });
  useEffect(
    () => () => {
      watched.current?.stop();
      watched.current = null;
    },
    [],
  );
  return epoch;
}

const overflows = (el: HTMLElement): boolean => el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1;

/**
 * A safety net under the fitting: content can outgrow its box without either being re-measured (a layout that
 * settles between the fit and the size watch, a font or picture arriving late). Once a second, while a denser
 * step is left, an overflowing box re-renders its panel, and the panel's own layout effect takes the next, denser step. One layout read per
 * panel; nothing happens while everything fits.
 */
function useOverflowWatch(ref: RefObject<HTMLElement>, canShrink: boolean): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!canShrink) return;
    // Every second for the first minute (fonts, photos and data settle), then every ten seconds.
    let n = 0;
    let id = 0;
    const look = () => {
      const el = ref.current;
      if (el && overflows(el)) setTick((t) => t + 1);
      n += 1;
      id = window.setTimeout(look, n < 60 ? 1000 : 10_000);
    };
    id = window.setTimeout(look, 1000);
    return () => window.clearTimeout(id);
  }, [ref, canShrink]);
}

/**
 * Progressive fitting: start at step 0 (the roomiest rendering) and, while the
 * element overflows, move to the next step (a denser one). Resets to step 0
 * whenever `resetKey` or the box size changes. Keep `maxStep` small (≲ 20).
 *
 * `snug` is for rows made taller for a finger (see display.css). At each step the tall rows are tried first, then the
 * usual ones (class `is-snug`), and only if those overflow too does anything give way. So a touch screen always shows
 * what the same screen without touch would.
 */
export function useFitSteps<E extends HTMLElement>(maxStep: number, resetKey: string | number, snug = false): { ref: RefObject<E>; step: number } {
  const ref = useRef<E>(null);
  const epoch = useBoxEpoch(ref);
  const key = `${resetKey}|${epoch}`;
  const [fit, setFit] = useState({ key, step: 0 });
  const step = fit.key === key ? Math.min(fit.step, maxStep) : 0;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.classList.remove('is-snug');
    if (!overflows(el)) return;
    if (snug) {
      el.classList.add('is-snug');
      if (!overflows(el)) return;
    }
    if (step < maxStep) setFit({ key, step: step + 1 });
  });

  useOverflowWatch(ref, snug || step < maxStep);

  return { ref, step };
}

interface FitListProps<T> {
  items: T[];
  getKey: (item: T, index: number) => string;
  children: (item: T, index: number) => ReactNode;
  /** Rendered after the visible items when some are hidden. */
  more?: (hidden: number) => ReactNode;
  /** Items that must not be the last visible one (section headings). */
  isHeading?: (item: T) => boolean;
  /** Changes when item content changes in a way that could alter heights. */
  resetKey?: string | number;
  className?: string;
  style?: CSSProperties;
}

/**
 * Renders as many items as fit in its (externally sized, overflow-hidden) box
 * and replaces the rest with a "+N more" line. Works for single-column,
 * grid and CSS multi-column containers.
 */
export function FitList<T>({ items, getKey, children, more, isHeading, resetKey = '', className, style }: FitListProps<T>) {
  const ref = useRef<HTMLDivElement>(null);
  const epoch = useBoxEpoch(ref);
  const key = `${resetKey}|${items.length}|${epoch}`;
  const [fit, setFit] = useState({ key, hidden: 0 });
  const hidden = fit.key === key ? Math.min(fit.hidden, items.length) : 0;
  useOverflowWatch(ref, hidden < items.length);

  let shown = items.length - hidden;
  // Never end on a heading with nothing beneath it.
  while (hidden > 0 && shown > 0 && isHeading?.(items[shown - 1]!)) shown -= 1;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || hidden >= items.length || !overflows(el)) return;
    if (hidden > 0) {
      setFit({ key, hidden: hidden + 1 });
      return;
    }
    // First pass: jump straight to roughly the right count by measuring which children are fully inside the box.
    const box = el.getBoundingClientRect();
    const bottom = box.top + el.clientHeight + 1;
    const right = box.left + el.clientWidth + 1;
    let fits = 0;
    for (const child of Array.from(el.children)) {
      const r = child.getBoundingClientRect();
      if (r.bottom <= bottom && r.right <= right) fits += 1;
      else break;
    }
    // One more goes to make room for the "+N more" line itself.
    setFit({ key, hidden: Math.min(items.length, Math.max(1, items.length - fits + 1)) });
  });

  const hiddenCount = items.length - shown;
  return (
    <div ref={ref} className={clsx('wd-fit', className)} style={style}>
      {items.slice(0, shown).map((item, i) => (
        <div className="wd-fit__item" key={getKey(item, i)}>
          {children(item, i)}
        </div>
      ))}
      {hiddenCount > 0 && more && <div className="wd-fit__item wd-fit__more">{more(hiddenCount)}</div>}
    </div>
  );
}
