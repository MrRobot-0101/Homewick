import { useId, useRef, type CSSProperties, type KeyboardEvent } from 'react';
import clsx from 'clsx';
import { Check } from 'lucide-react';
import { PALETTE_IDS, PALETTE_TOKENS, PALETTES, type PaletteId, type PaletteTokens, type Scheme } from '@homewick/shared';
import './appearance.css';

/** A palette's real tokens as CSS custom properties, so a preview is drawn with exactly what the app would use. */
export function paletteStyle(tokens: PaletteTokens): CSSProperties {
  return Object.fromEntries(PALETTE_TOKENS.map((t) => [`--${t}`, tokens[t]])) as CSSProperties;
}

/** A small picture of the app in one palette and scheme: a bar, a card with a heading, text, a button and a chip. */
export function PaletteSwatch({ id, scheme }: { id: PaletteId; scheme: Scheme }) {
  return (
    <span className={clsx('pal-mini', `pal-mini--${scheme}`)} style={paletteStyle(PALETTES[id][scheme])} aria-hidden="true">
      <span className="pal-mini__bar">
        <span className="pal-mini__dot" />
        <span className="pal-mini__rule" />
      </span>
      <span className="pal-mini__card">
        <span className="pal-mini__title">Aa</span>
        <span className="pal-mini__line" />
        <span className="pal-mini__line pal-mini__line--muted" />
        <span className="pal-mini__row">
          <span className="pal-mini__btn" />
          <span className="pal-mini__chip" />
        </span>
      </span>
    </span>
  );
}

/**
 * Choose one of the six palettes. A radio group: Tab reaches the chosen card, the arrow keys move and
 * choose, and each card shows the palette in light and dark. `inUse` marks the palette showing now
 * when it differs from the selection (for example while this device follows the account).
 */
export function PalettePicker({ value, onChange, label, inUse, compact }: { value: PaletteId | null; onChange: (id: PaletteId) => void; label: string; inUse?: PaletteId; compact?: boolean }) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const uid = useId();
  const focusIndex = value ? PALETTE_IDS.indexOf(value) : 0;

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, i: number) {
    const last = PALETTE_IDS.length - 1;
    const next = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i === last ? 0 : i + 1) : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i === 0 ? last : i - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : null;
    if (next === null) return;
    e.preventDefault();
    refs.current[next]?.focus();
    onChange(PALETTE_IDS[next]!);
  }

  return (
    <div className={clsx('pal-grid', compact && 'pal-grid--compact')} role="radiogroup" aria-label={label}>
      {PALETTE_IDS.map((id, i) => {
        const p = PALETTES[id];
        const checked = value === id;
        return (
          <button
            key={id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-describedby={`${uid}-${id}`}
            tabIndex={i === focusIndex ? 0 : -1}
            className={clsx('pal-card', checked && 'is-checked')}
            onClick={() => onChange(id)}
            onKeyDown={(e) => onKeyDown(e, i)}
          >
            <span className="pal-card__previews">
              <PaletteSwatch id={id} scheme="light" />
              <PaletteSwatch id={id} scheme="dark" />
            </span>
            <span className="pal-card__text">
              <span className="pal-card__name">
                {p.label}
                {checked && <Check size={16} strokeWidth={3} aria-hidden="true" className="pal-card__tick" />}
              </span>
              <span className="pal-card__desc" id={`${uid}-${id}`}>
                {p.description}
                {inUse === id && !checked ? ' · in use now' : ''}
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
