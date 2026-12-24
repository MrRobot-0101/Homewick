/**
 * The drawings: a garland along the top edge of the board and, for most themes, the ground along the bottom.
 *
 * Colours are the `--sn-*` properties in season.css. Everything is flat shapes: no filters, masks or gradients that a
 * small computer would have to work at.
 */
import { SEASON_INFO, type SeasonTheme } from '@homewick/shared';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const turns = (n: number, by = 360 / n) => range(n).map((i) => i * by);

/* ───────── Pieces (each hangs from 0,0 and is about 30 units tall) ───────── */

const Bulb = () => (
  <>
    <rect x="-3" y="0" width="6" height="6" rx="1" fill="var(--sn-line)" />
    <path d="M0 5c6 0 8 6 7 11s-4 9-7 11c-3-2-6-6-7-11s1-11 7-11z" fill="currentColor" />
  </>
);
const Flake = () => (
  <g stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none">
    {turns(3, 60).map((a) => (
      <path key={a} transform={`translate(0 16) rotate(${a})`} d="M0-12V12M-4-9l4 4 4-4M-4 9l4-4 4 4" />
    ))}
  </g>
);
const Star = () => <path d="M0 3l3.6 8.4 9.1.8-6.9 6 2.1 8.9L0 22.4l-7.9 4.7 2.1-8.9-6.9-6 9.1-.8z" fill="currentColor" />;
const Egg = () => (
  <>
    <path d="M0 3c6 0 10 9 10 15a10 10 0 0 1-20 0C-10 12-6 3 0 3z" fill="currentColor" />
    <path d="M-9.3 14l4.6 3.5L0 14l4.7 3.5 4.6-3.5" fill="none" stroke="var(--sn-light)" strokeWidth="2" />
  </>
);
const Blossom = () => (
  <g transform="translate(0 15)">
    {turns(5).map((a) => (
      <ellipse key={a} cx="0" cy="-7" rx="4.6" ry="6.5" transform={`rotate(${a})`} fill="currentColor" />
    ))}
    <circle r="3" fill="var(--sn-centre)" />
  </g>
);
const Pennant = () => <path d="M-13 0h26L0 27z" fill="currentColor" />;
const Leaf = () => (
  <>
    <path d="M0 1c9 5 12 14 0 27C-12 15-9 6 0 1z" fill="currentColor" />
    <path d="M0 1v25" stroke="var(--sn-line)" strokeWidth="1.4" />
  </>
);
const Bat = () => <path d="M0 10l2.5-3 1.5 4c4-4 9-5 15-3-3 2-4 5-3 9-4-2-7-1-9 2-2-2-5-2-7 2-2-4-5-4-7-2-2-3-5-4-9-2 1-4 0-7-3-9 6-2 11-1 15 3l1.5-4z" fill="currentColor" />;
const Pumpkin = () => (
  <>
    <path d="M-1 6c0-3 1-5 4-5" stroke="var(--sn-leaf)" strokeWidth="3" fill="none" strokeLinecap="round" />
    <ellipse cx="-6" cy="16" rx="7.5" ry="9.5" fill="currentColor" />
    <ellipse cx="6" cy="16" rx="7.5" ry="9.5" fill="currentColor" />
    <ellipse cx="0" cy="16" rx="6" ry="10" fill="currentColor" stroke="var(--sn-line)" strokeWidth=".8" />
  </>
);
const Spark = () => (
  <g stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
    {turns(8).map((a, i) => (
      <path key={a} transform={`translate(0 16) rotate(${a})`} d={i % 2 ? 'M0-5v-4' : 'M0-5v-8'} />
    ))}
  </g>
);
const Heart = () => <path d="M0 27C-14 17-13 5-6 5c3 0 5 2 6 5 1-3 3-5 6-5 7 0 8 12-6 22z" fill="currentColor" />;
const Daffodil = () => (
  <g transform="translate(0 15)">
    {turns(6).map((a) => (
      <ellipse key={a} cx="0" cy="-7.5" rx="3.8" ry="6.5" transform={`rotate(${a})`} fill="currentColor" />
    ))}
    <circle r="4.6" fill="var(--sn-centre)" />
    <circle r="2.2" fill="var(--sn-line)" />
  </g>
);
const Shamrock = () => (
  <g transform="translate(0 14)">
    <path d="M0 2c0 5 1 8 4 11" stroke="currentColor" strokeWidth="2.4" fill="none" strokeLinecap="round" />
    {turns(3).map((a) => (
      <path key={a} transform={`rotate(${a})`} d="M0 0c-9-5-7-12-3.5-12 2 0 3 1.5 3.5 3 .5-1.5 1.5-3 3.5-3C7-12 9-5 0 0z" fill="currentColor" />
    ))}
  </g>
);
const Rose = () => (
  <g transform="translate(0 15)">
    {turns(5).map((a) => (
      <circle key={a} cx="0" cy="-6" r="5.6" transform={`rotate(${a})`} fill="currentColor" />
    ))}
    <circle r="5" fill="var(--sn-light)" />
    <circle r="2.4" fill="var(--sn-centre)" />
  </g>
);
const Thistle = () => (
  <>
    <path d="M0 14L-9 2l5 3 1.5-5L0 4l2.5-4L4 5l5-3z" fill="currentColor" />
    <path d="M-6.5 13h13c1 8-3 12-6.5 12s-7.5-4-6.5-12z" fill="var(--sn-leaf)" />
  </>
);

/** What hangs on each theme's garland, in turn. */
const PIECES: Record<SeasonTheme, (() => JSX.Element)[]> = {
  christmas: [Bulb],
  'new-year': [Star, Spark],
  winter: [Flake],
  spring: [Blossom, Leaf],
  easter: [Egg, Blossom],
  summer: [Pennant],
  autumn: [Leaf],
  halloween: [Bat, Pumpkin],
  bonfire: [Spark, Star],
  valentines: [Heart],
  'st-davids': [Daffodil],
  'st-patricks': [Shamrock],
  'st-georges': [Rose],
  'st-andrews': [Thistle],
};

const SWAGS = 4;
const SWAG = 160;
/** One repeat of the garland: long enough for every colour to have come round. */
const WIDTH = SWAGS * SWAG;
/** Depth of the string at a point along one swag (0 to 1). */
const sag = (t: number) => 4 * 11 * t * (1 - t);

/**
 * A string across the top edge with a few pieces on it. It is as tall as the margin around the board, so it never
 * reaches the clock or a panel. It is one short stretch, repeated, so it fits any width with few elements.
 */
export function Garland({ theme }: { theme: SeasonTheme }) {
  const pieces = PIECES[theme];
  // Bunting hangs edge to edge; everything else has air around it.
  const per = theme === 'summer' ? 5 : 3;
  return (
    <svg className="wd-season__garland" viewBox={`0 0 ${WIDTH} 44`} focusable="false">
      <defs>
        {pieces.map((Piece, i) => (
          <g id={`sn-piece-${i}`} key={i}>
            <Piece />
          </g>
        ))}
        <pattern id="sn-garland" width={WIDTH} height="44" patternUnits="userSpaceOnUse">
          <path d={`M0 0${range(SWAGS).map(() => `q${SWAG / 2} 22 ${SWAG} 0`).join('')}`} fill="none" stroke="var(--sn-line)" strokeWidth="2" />
          {range(SWAGS * per).map((i) => {
            const t = ((i % per) + 0.5) / per;
            return <use key={i} href={`#sn-piece-${i % pieces.length}`} className={`wd-season__c${i % 4}`} x={Math.floor(i / per) * SWAG + t * SWAG} y={sag(t)} />;
          })}
        </pattern>
      </defs>
      <rect x={-10 * WIDTH} width={21 * WIDTH} height="44" fill="url(#sn-garland)" />
    </svg>
  );
}

/* ───────── The ground ───────── */

const HILLS = ['M0 90C260 0 520 20 800 80S1400-20 1920 60V260H0z', 'M0 150C300 80 640 180 980 140S1560 80 1920 140V260H0z'];
const WAVES = [`M0 70q80-26 160 0${'t160 0'.repeat(11)}V260H0z`, `M0 140q60-24 120 0${'t120 0'.repeat(15)}V260H0z`];

/**
 * Low hills (the sea in summer) along the bottom edge. Plain shapes on purpose: a board is mostly panels, so anything
 * with a detail in it would only be seen cut off, in the gaps. The single days have none; a garland is enough.
 */
export function Ground({ theme }: { theme: SeasonTheme }) {
  if (SEASON_INFO[theme].group === 'day') return null;
  const [far, near] = theme === 'summer' ? WAVES : HILLS;
  return (
    <svg className="wd-season__ground" viewBox="0 0 1920 260" preserveAspectRatio="none" focusable="false">
      <path d={far} fill="var(--sn-hill-2)" />
      <path d={near} fill="var(--sn-hill)" />
    </svg>
  );
}
