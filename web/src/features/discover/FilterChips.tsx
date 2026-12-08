import { useEffect, useRef } from 'react';
import clsx from 'clsx';

/**
 * A single-choice row of filter chips. Uses the UI kit's chip styling but adds
 * `aria-pressed` and a 44px hit area (see `.dsc-chips` in discover.css). On
 * phones the row scrolls sideways, so the chosen chip is kept in view.
 */
export function FilterChips<T extends string>({ label, options, value, onChange }: { label: string; options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  const row = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = row.current;
    const chip = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!el || !chip || el.scrollWidth <= el.clientWidth) return;
    // Only ever scroll the row itself (never the page).
    const pad = 16;
    const left = chip.getBoundingClientRect().left - el.getBoundingClientRect().left + el.scrollLeft;
    if (left - pad < el.scrollLeft) el.scrollLeft = Math.max(0, left - pad);
    else if (left + chip.offsetWidth + pad > el.scrollLeft + el.clientWidth) el.scrollLeft = left + chip.offsetWidth + pad - el.clientWidth;
  }, [value]);

  return (
    <div className="dsc-chips" role="group" aria-label={label} ref={row}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} className={clsx('h-chip h-chip--clickable', o.value === value && 'is-selected')} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
