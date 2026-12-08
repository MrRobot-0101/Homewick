import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import clsx from 'clsx';
import { useDisplay } from '../kiosk';

/**
 * A slot for a card that belongs to another feature (Ember's briefing, "where
 * is everyone"). Those components size themselves and render nothing until
 * they have something to say, so the slot collapses while empty (`:empty`),
 * is capped, gives way before the board's own panels do, and — if the card is
 * taller than the room it can have — fades out at the bottom rather than
 * cutting a line of text in half. (Ember's briefing is usually longer than its
 * slot: the headline is what matters on the wall, the rest is a peek.)
 */
export function AuxSlot({
  name,
  zoom,
  basis,
  children,
}: {
  name: string;
  /** Scale relative to the board at its design size. */
  zoom: number;
  /** How the card sizes itself: in viewport units (`vmin`) or in fixed pixels (`px`). */
  basis: 'vmin' | 'px';
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const { u, mode } = useDisplay();
  /*
   * These cards are sized by their own features (viewport units, or fixed
   * pixels), not by the board's layout unit. `zoom` brings them into step with
   * the type around them, and follows the board when it is scaled down to fit
   * a shorter screen.
   */
  const vmin = Math.max(1, Math.min(window.innerWidth, window.innerHeight));
  // The board is designed at u = 10px (a 1080px-wide portrait screen, where 1vmin = 10.8px).
  const follow = basis === 'vmin' ? (u * 108) / vmin : u / 10;
  const z = mode === 'compact' ? 1 : Math.round(zoom * Math.min(3, Math.max(0.5, follow)) * 100) / 100;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const clipped = el.scrollHeight > el.clientHeight + 2;
      if (clipped) el.dataset.clipped = '';
      else delete el.dataset.clipped;
    };
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of Array.from(el.children)) sizes.observe(child);
      measure();
    };
    // The card appears (and disappears) on its own schedule.
    const kids = new MutationObserver(watch);
    kids.observe(el, { childList: true });
    watch();
    return () => {
      sizes.disconnect();
      kids.disconnect();
    };
  }, []);

  return (
    <div ref={ref} className={clsx('wd-row', 'wd-row--aux', `wd-row--${name}`)} style={{ '--z': z } as CSSProperties}>
      {children}
    </div>
  );
}
