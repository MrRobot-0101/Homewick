import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react';
import { contrastRatio } from '@homewick/shared';
import { hexToHsv, hsvToHex, normaliseHex, type Hsv } from '../lib/colour';

/** Typical light and dark page surfaces: a colour too close to either nearly vanishes as a dot or bar. */
const LIGHT_SURFACE = '#ffffff';
const DARK_SURFACE = '#14171c';
const FAINT = 1.45;

function visibilityHint(hex: string): string | null {
  if (contrastRatio(hex, LIGHT_SURFACE) < FAINT) return 'Very light: it may be hard to see on a light screen.';
  if (contrastRatio(hex, DARK_SURFACE) < FAINT) return 'Very dark: it may be hard to see in dark mode.';
  return null;
}

/**
 * A colour wheel: drag round the wheel for the colour, out from the middle for how strong it is, and use the
 * brightness slider. Arrow keys work on the wheel (left and right change the colour, up and down its strength), and
 * a hex code can be typed. Nothing is chosen until "Use this colour".
 */
export function ColorWheel({ value, onPick, onCancel }: { value: string; onPick: (hex: string) => void; onCancel: () => void }) {
  const [hsv, setHsv] = useState<Hsv>(() => {
    const start = hexToHsv(normaliseHex(value) ?? '#4a6fc4');
    // Starting from a grey or black would hide the wheel's colours: begin at full brightness instead.
    return start.v < 0.25 ? { ...start, v: 0.85 } : start;
  });
  const hex = hsvToHex(hsv);
  const [typed, setTyped] = useState(hex);
  const typing = useRef(false);
  useEffect(() => {
    if (!typing.current) setTyped(hex);
  }, [hex]);

  const disc = useRef<HTMLDivElement>(null);
  const fromPointer = (e: PointerEvent<HTMLDivElement>) => {
    const box = disc.current!.getBoundingClientRect();
    const r = box.width / 2;
    const dx = e.clientX - (box.left + r);
    const dy = e.clientY - (box.top + r);
    // Clockwise from the top, as the conic gradient is drawn.
    const h = ((Math.atan2(dx, -dy) * 180) / Math.PI + 360) % 360;
    const s = Math.min(1, Math.hypot(dx, dy) / r);
    typing.current = false;
    setHsv((cur) => ({ ...cur, h, s }));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 15 : 5;
    const change: Partial<Record<string, (c: Hsv) => Hsv>> = {
      ArrowRight: (c) => ({ ...c, h: (c.h + step + 360) % 360 }),
      ArrowLeft: (c) => ({ ...c, h: (c.h - step + 360) % 360 }),
      ArrowUp: (c) => ({ ...c, s: Math.min(1, c.s + step / 100) }),
      ArrowDown: (c) => ({ ...c, s: Math.max(0, c.s - step / 100) }),
    };
    const fn = change[e.key];
    if (!fn) return;
    e.preventDefault();
    typing.current = false;
    setHsv(fn);
  };

  const rad = (hsv.h * Math.PI) / 180;
  const thumb = { left: `${50 + Math.sin(rad) * hsv.s * 50}%`, top: `${50 - Math.cos(rad) * hsv.s * 50}%`, background: hex } as CSSProperties;
  const full = hsvToHex({ ...hsv, v: 1 });
  const hint = visibilityHint(hex);

  return (
    <div className="h-wheel" role="group" aria-label="Custom colour">
      <div className="h-wheel__main">
        <div
          ref={disc}
          className="h-wheel__disc"
          style={{ '--wheel-dim': String(1 - hsv.v) } as CSSProperties}
          role="slider"
          tabIndex={0}
          aria-label="Colour wheel"
          aria-valuemin={0}
          aria-valuemax={359}
          aria-valuenow={Math.round(hsv.h)}
          aria-valuetext={`Hue ${Math.round(hsv.h)} degrees, strength ${Math.round(hsv.s * 100)}%`}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            fromPointer(e);
          }}
          onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e)}
          onKeyDown={onKey}
        >
          <span className="h-wheel__thumb" style={thumb} aria-hidden="true" />
        </div>
        <div className="h-wheel__side">
          <span className="h-wheel__preview" style={{ background: hex }} aria-hidden="true" />
          <label className="h-wheel__hex">
            <span>Hex</span>
            <input
              value={typed}
              maxLength={7}
              spellCheck={false}
              autoCapitalize="off"
              inputMode="text"
              aria-invalid={normaliseHex(typed) ? undefined : true}
              onChange={(e) => {
                setTyped(e.target.value);
                const n = normaliseHex(e.target.value);
                if (n) {
                  typing.current = true;
                  setHsv((cur) => hexToHsv(n, cur.h));
                }
              }}
              onBlur={() => {
                typing.current = false;
                setTyped(hex);
              }}
            />
          </label>
        </div>
      </div>
      <label className="h-wheel__bright">
        <span>Brightness</span>
        <input
          type="range"
          min={0}
          max={100}
          value={Math.round(hsv.v * 100)}
          style={{ '--wheel-full': full } as CSSProperties}
          onChange={(e) => {
            typing.current = false;
            setHsv((cur) => ({ ...cur, v: Number(e.target.value) / 100 }));
          }}
        />
      </label>
      {hint && <p className="h-wheel__hint">{hint}</p>}
      <div className="h-wheel__actions">
        <button type="button" className="h-btn h-btn--ghost h-btn--sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="h-btn h-btn--primary h-btn--sm" onClick={() => onPick(hex)}>
          Use this colour
        </button>
      </div>
    </div>
  );
}
