/**
 * Seasonal artwork for the wall display (Settings → Wall display → Seasonal appearance).
 *
 * It sits behind the panels, inside the part of the board that shifts by a few pixels to protect the screen. So it is
 * only seen where the board itself shows (around the panels and behind the clock), and it can never cover text, a
 * photo, a warning or anything to tap. Drawn here in SVG with colours from season.css: nothing is downloaded.
 *
 * Movement is a handful of pieces that fall once, by CSS transform and opacity, and are then taken off the page.
 */
import { memo, useSyncExternalStore } from 'react';
import { SEASON_INFO, type SeasonDrift, type SeasonTheme } from '@homewick/shared';
import { useClock } from '../time';
import { Garland, Ground } from './art';
import { DRIFT_PIECES, driftMinute, mayMove } from './movement';
import './season.css';

const onVisibility = (notify: () => void) => {
  document.addEventListener('visibilitychange', notify);
  return () => document.removeEventListener('visibilitychange', notify);
};
const REDUCED = '(prefers-reduced-motion: reduce)';
const onReducedMotion = (notify: () => void) => {
  const mq = window.matchMedia(REDUCED);
  mq.addEventListener('change', notify);
  return () => mq.removeEventListener('change', notify);
};
const useReducedMotion = (): boolean => useSyncExternalStore(onReducedMotion, () => window.matchMedia(REDUCED).matches);
const useHidden = (): boolean => useSyncExternalStore(onVisibility, () => document.visibilityState === 'hidden');

export const SeasonLayer = memo(function SeasonLayer({ theme, movement, night, stale, preview }: { theme: SeasonTheme; movement: boolean; night: boolean; stale: boolean; preview: boolean }) {
  const drift = SEASON_INFO[theme].drift;
  return (
    <div className={`wd-season wd-season--${theme}`} data-season={theme} aria-hidden>
      <Ground theme={theme} />
      <Garland theme={theme} />
      {movement && drift && <Drift kind={drift} night={night} stale={stale} preview={preview} />}
    </div>
  );
});

function Drift({ kind, night, stale, preview }: { kind: SeasonDrift; night: boolean; stale: boolean; preview: boolean }) {
  const reducedMotion = useReducedMotion();
  const hidden = useHidden();
  const minute = useClock((m) => driftMinute(m, preview));
  if (!minute || !mayMove({ wanted: true, reducedMotion, hidden, night, stale })) return null;
  return (
    <div className={`wd-drift wd-drift--${kind}`} key={minute}>
      {PIECES.map((style, i) => (
        <i key={i} style={style} />
      ))}
    </div>
  );
}

/** Spread by hand-picked steps rather than at random, so every screen and every screenshot looks the same. All are gone within 50 seconds. */
const PIECES = Array.from({ length: DRIFT_PIECES }, (_, i) => ({
  left: `${(i * 37 + 6) % 98}%`,
  animationDelay: `${(i * 23) % 10}s, ${(i * 23) % 10}s`,
  animationDuration: `${26 + ((i * 7) % 5) * 3}s, ${26 + ((i * 7) % 5) * 3}s`,
  fontSize: `calc(var(--u) * ${0.7 + ((i * 3) % 4) * 0.2})`,
}));
