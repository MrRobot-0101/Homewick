import clsx from 'clsx';
import { PRODUCT } from '@homewick/shared';
import { BYLINE, DOT, MARK, MARK_IN_LOGO, WORDMARK } from './logoArt';
import './logo.css';

export interface LogoProps {
  /** `mark`: the house on its own (square). `full`: the mark and the "homewick." wordmark. */
  variant?: 'mark' | 'full';
  /** Add "by RalphTech" under the wordmark (full variant only). */
  byline?: boolean;
  /** Height in pixels; the width follows. A string (e.g. "calc(var(--u) * 3)") is used as a CSS height. */
  size?: number | string;
  /**
   * `brand` (default): the palette's primary on light, reversed (the text colour) on dark.
   * `inherit`: one colour, the surrounding text colour (monochrome).
   */
  tone?: 'brand' | 'inherit';
  /** Accessible name. Pass `null` when the logo sits next to the product name already (decorative). */
  label?: string | null;
  className?: string;
}

/** The view box of the mark on its own, with room for the stroke caps. */
const MARK_BOX = { x: 6, y: -0.5, w: 92, h: 92 };
const LOGO_W = 492;

function MarkShapes() {
  return (
    <>
      <path d={MARK.house} fill="none" stroke="currentColor" strokeWidth={MARK.houseStroke} strokeLinecap="round" strokeLinejoin="round" />
      <path d={MARK.ground} fill="none" stroke="currentColor" strokeWidth={MARK.groundStroke} strokeLinecap="round" />
      <g fill="currentColor">
        {MARK.windows.map(([x, y]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width={MARK.windowSize} height={MARK.windowSize} rx={MARK.windowRadius} />
        ))}
      </g>
    </>
  );
}

function Glyphs({ set }: { set: typeof WORDMARK | typeof BYLINE }) {
  return (
    <g fill="currentColor">
      {set.glyphs.map((g) => (
        <path key={g.x} d={g.d} transform={`translate(${g.x} ${set.y}) scale(${set.scale} -${set.scale})`} />
      ))}
    </g>
  );
}

/**
 * The Homewick logo, drawn inline from the brand kit's outlined artwork, so it takes the active
 * palette (via `currentColor`) and needs no font. The full stop takes the palette's highlight colour.
 */
export function Logo({ variant = 'full', byline = false, size = 32, tone = 'brand', label, className }: LogoProps) {
  const full = variant === 'full';
  const withByline = full && byline;
  const name = label === undefined ? (withByline ? PRODUCT.fullName : PRODUCT.name) : label;
  const box = full ? { x: 0, y: 0, w: LOGO_W, h: withByline ? 120 : 96 } : MARK_BOX;
  // Numbers give explicit width and height (older wall-display WebViews lack aspect-ratio).
  const dims = typeof size === 'number' ? { width: Math.round((size * box.w) / box.h), height: size } : { style: { height: size, aspectRatio: `${box.w} / ${box.h}` } };
  return (
    <svg
      className={clsx('logo', `logo--${variant}`, tone === 'inherit' && 'logo--inherit', className)}
      viewBox={`${box.x} ${box.y} ${box.w} ${box.h}`}
      {...dims}
      xmlns="http://www.w3.org/2000/svg"
      focusable="false"
      {...(name ? { role: 'img', 'aria-label': name } : { 'aria-hidden': true })}
    >
      {full ? (
        <>
          <g transform={MARK_IN_LOGO}>
            <MarkShapes />
          </g>
          <Glyphs set={WORDMARK} />
          <circle className="logo__dot" cx={DOT.cx} cy={DOT.cy} r={DOT.r} />
          {withByline && <Glyphs set={BYLINE} />}
        </>
      ) : (
        <MarkShapes />
      )}
    </svg>
  );
}
