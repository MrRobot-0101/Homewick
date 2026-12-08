import { useId } from 'react';
import clsx from 'clsx';
import './ember.css';

export type EmberMood = 'idle' | 'thinking' | 'talking' | 'happy' | 'sleepy';

interface EmberProps {
  /** Rendered width and height in CSS pixels. Details simplify below 40px. */
  size?: number;
  mood?: EmberMood;
  /** Extra classes. `ember--still` freezes the animation (useful for long lists of avatars). */
  className?: string;
}

const LABELS: Record<EmberMood, string> = {
  idle: 'Ember',
  thinking: 'Ember is thinking',
  talking: 'Ember is talking',
  happy: 'Ember is happy',
  sleepy: 'Ember is dozing',
};

/* The flame, drawn on a 120×120 grid: a round-bottomed teardrop with a little lick on its left shoulder. */
const OUTER = 'M61 7C64 20 79 29 90 45C99 58 101 77 93 92C86 105 73 111 60 111C45 111 31 104 24 91C15 76 27 58 30 38C33 46 38 51 44 52C44 36 50 20 61 7Z';
const INNER = 'M60 37C62 46 73 51 80 61C87 71 88 85 82 95C77 103 68 107 60 107C51 107 42 103 37 95C30 84 33 71 40 62C42 67 46 70 50 70C49 58 53 46 60 37Z';
const SPARKLE = 'M0-5C.5-1.6 1.6-.5 5 0C1.6.5.5 1.6 0 5C-.5 1.6-1.6.5-5 0C-1.6-.5-.5-1.6 0-5Z';

/**
 * Ember — the family's little hearth flame. Pure inline SVG animated with CSS:
 * no assets, no libraries, no SMIL. Colours come from the accent tokens.
 */
export function Ember({ size = 48, mood = 'idle', className }: EmberProps) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const detail = size < 40 ? 'sm' : size < 96 ? 'md' : 'lg';
  const rich = detail !== 'sm';
  const full = detail === 'lg';
  const glow = `ember-glow-${uid}`;
  const outer = `ember-outer-${uid}`;
  const inner = `ember-inner-${uid}`;

  return (
    <svg
      className={clsx('ember', `ember--${mood}`, `ember--${detail}`, className)}
      width={size}
      height={size}
      style={{ width: size, height: size }}
      /* Small sizes crop in on the body so the face stays legible. */
      viewBox={rich ? '0 0 120 120' : '7 6 106 106'}
      role="img"
      aria-label={LABELS[mood]}
      data-mood={mood}
    >
      <defs>
        <radialGradient id={glow}>
          <stop offset="0" className="ember__stop-glow" stopOpacity="0.6" />
          <stop offset="0.55" className="ember__stop-glow" stopOpacity="0.2" />
          <stop offset="1" className="ember__stop-glow" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={outer} x1="0.35" y1="0" x2="0.6" y2="1">
          <stop offset="0" className="ember__stop-tip" />
          <stop offset="0.45" className="ember__stop-a" />
          <stop offset="1" className="ember__stop-ab" />
        </linearGradient>
        <radialGradient id={inner} cx="0.5" cy="0.74" r="0.66">
          <stop offset="0" className="ember__stop-core" />
          <stop offset="0.52" className="ember__stop-b" />
          <stop offset="1" className="ember__stop-ba" />
        </radialGradient>
      </defs>

      {rich && <circle className="ember__glow" cx="60" cy="70" r="56" fill={`url(#${glow})`} />}
      {full && <ellipse className="ember__shadow" cx="60" cy="114.5" rx="26" ry="3.2" />}

      <g className="ember__pose">
        <g className="ember__bob">
          <g className="ember__flame ember__flame--outer">
            <path d={OUTER} fill={`url(#${outer})`} />
            {rich && <path className="ember__shine" d="M26.5 80C24.5 71 27 63 31 56" />}
          </g>
          <g className="ember__flame ember__flame--inner">
            <path d={INNER} fill={`url(#${inner})`} />
          </g>

          <g className="ember__face">
            {rich && (
              <g className="ember__cheeks">
                <ellipse cx="40.5" cy="87" rx="5" ry="3" />
                <ellipse cx="79.5" cy="87" rx="5" ry="3" />
              </g>
            )}

            <g className="ember__eyes">
              {[48.5, 71.5].map((cx) => (
                <g key={cx} className="ember__eye">
                  <g className="ember__blink">
                    <ellipse className="ember__pupil" cx={cx} cy="78" rx="4.7" ry="6.3" />
                    {rich && <circle className="ember__glint" cx={cx + 1.5} cy="75.6" r="1.7" />}
                    {full && <circle className="ember__glint ember__glint--small" cx={cx - 1.6} cy="80.6" r="0.8" />}
                  </g>
                </g>
              ))}
            </g>
            {/* Happy: eyes squeeze into smiling arcs. */}
            <g className="ember__eyes-smile">
              <path d="M43 80Q48.5 72 54 80" />
              <path d="M66 80Q71.5 72 77 80" />
            </g>
            {/* Sleepy: heavy lids. */}
            <g className="ember__lids">
              <path d="M43 77.4Q48.5 75.6 54 77.4" />
              <path d="M66 77.4Q71.5 75.6 77 77.4" />
            </g>

            <g className="ember__mouths">
              <path className="ember__mouth ember__mouth--smile" d="M54.5 87.5Q60 93 65.5 87.5" />
              <g className="ember__mouth ember__mouth--grin">
                <path d="M52 87H68Q67 97 60 97Q53 97 52 87Z" />
                <path className="ember__tongue" d="M55.5 94.2Q60 91 64.5 94.2Q62.5 96.4 60 96.4Q57.5 96.4 55.5 94.2Z" />
              </g>
              <g className="ember__mouth ember__mouth--talk">
                <ellipse className="ember__chatter" cx="60" cy="90" rx="4.6" ry="4.4" />
              </g>
              <ellipse className="ember__mouth ember__mouth--o" cx="60" cy="90.4" rx="2.5" ry="2.2" />
            </g>
          </g>
        </g>
      </g>

      {rich && (
        <>
          {/* Thinking: a little halo of sparks circling the tip. */}
          <g className="ember__orbit" transform="translate(60 21) rotate(-9)">
            {[0, 1, 2].map((i) => (
              <g key={i} className={`ember__orbit-x ember__orbit--${i}`}>
                <g className="ember__orbit-y">
                  <path d={SPARKLE} transform={i === 1 ? 'scale(0.7)' : 'scale(0.9)'} />
                </g>
              </g>
            ))}
          </g>

          {/* Happy: sparkles popping around. */}
          <g className="ember__pops">
            <g transform="translate(15 33) scale(1.3)"><path className="ember__pop ember__pop--0" d={SPARKLE} /></g>
            <g transform="translate(103 25) scale(1.6)"><path className="ember__pop ember__pop--1" d={SPARKLE} /></g>
            <g transform="translate(109 66) scale(1.1)"><path className="ember__pop ember__pop--2" d={SPARKLE} /></g>
            <g transform="translate(10 72)"><path className="ember__pop ember__pop--3" d={SPARKLE} /></g>
          </g>

          {/* Idle / talking: embers drifting up. */}
          <g className="ember__rise">
            <circle className="ember__spark ember__spark--0" cx="25" cy="42" r="2" />
            <circle className="ember__spark ember__spark--1" cx="95" cy="36" r="1.6" />
            {full && <circle className="ember__spark ember__spark--2" cx="76" cy="14" r="1.3" />}
          </g>

          {/* Sleepy: a couple of floating z's. */}
          <g className="ember__zzz">
            <path className="ember__z ember__z--0" d="M97 30h8l-8 9h8" />
            <path className="ember__z ember__z--1" d="M108 14h6l-6 7h6" />
          </g>
        </>
      )}
    </svg>
  );
}
