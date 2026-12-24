import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contrastRatio, defaultSeasonal, PALETTE_IDS, PALETTES, SEASON_INFO, SEASON_THEMES, seasonToShow } from '@homewick/shared';
import { dayAt } from '../time';
import { DRIFT, driftMinute, DRIFT_EVERY_MINUTES, DRIFT_PIECES, DRIFT_STEPS_A_SECOND, mayMove } from './movement';

const css = readFileSync(new URL('./season.css', import.meta.url), 'utf8');

describe('when snow, petals or leaves drift by', () => {
  const still = { wanted: true, reducedMotion: false, hidden: false, night: false, stale: false };

  it('only when asked for, and never with reduced motion, out of sight, at night or while the board is out of date', () => {
    expect(mayMove(still)).toBe(true);
    expect(mayMove({ ...still, wanted: false })).toBe(false);
    for (const reason of ['reducedMotion', 'hidden', 'night', 'stale'] as const) expect(mayMove({ ...still, [reason]: true })).toBe(false);
  });

  it('for one minute in five on a wall, and every minute in a preview', () => {
    const start = Date.parse('2026-12-10T10:00:00Z');
    const minutes = Array.from({ length: 60 }, (_, i) => driftMinute(start + i * 60_000, false));
    expect(minutes.filter(Boolean)).toHaveLength(60 / DRIFT_EVERY_MINUTES);
    expect(new Set(minutes.filter(Boolean)).size).toBe(60 / DRIFT_EVERY_MINUTES);
    expect(driftMinute(start + 60_000, true)).not.toBe(0);
  });

  it('stays small and cheap: a few pieces, once each, moved by transform alone', () => {
    expect(DRIFT_PIECES).toBeLessThanOrEqual(12);
    expect(css).not.toMatch(/infinite|filter|url\(|@import/);
    const frames = [...css.matchAll(/@keyframes [\w-]+ \{([\s\S]*?)\n?\}\n/g)].map((m) => m[1]!).join(' ');
    const properties = new Set([...frames.matchAll(/([\w-]+):/g)].map((m) => m[1]));
    expect([...properties].sort()).toEqual(['transform']);
  });

  it('moves every piece at the same few moments a second, and is over within the minute', () => {
    expect(DRIFT_STEPS_A_SECOND).toBeLessThanOrEqual(15);
    for (const p of DRIFT) {
      expect(Number.isInteger(p.delay) && Number.isInteger(p.stepsEachHalf)).toBe(true);
      expect((p.stepsEachHalf * 2) / p.seconds).toBe(DRIFT_STEPS_A_SECOND);
      expect(p.delay + p.seconds).toBeLessThan(50);
    }
  });
});

describe('the household’s own day decides', () => {
  const automatic = { ...defaultSeasonal(), mode: 'automatic' as const };
  const shown = (iso: string, zone = 'Europe/London') => seasonToShow(automatic, dayAt(Date.parse(iso), zone));

  it('changes at midnight there, also on the nights the clocks change', () => {
    expect(shown('2027-01-05T23:59:00Z')).toBe('christmas');
    expect(shown('2027-01-06T00:00:00Z')).toBe('winter');
    // The clocks go back on 25 October 2026, the day Halloween starts: midnight is still 23:00 UTC the evening before.
    expect(shown('2026-10-24T22:59:00Z')).toBe('autumn');
    expect(shown('2026-10-24T23:00:00Z')).toBe('halloween');
    // They go forward on 28 March 2027, Easter Sunday. Easter Monday ends in summer time.
    expect(shown('2027-03-29T22:59:00Z')).toBe('easter');
    expect(shown('2027-03-29T23:00:00Z')).toBe('spring');
  });

  it('wherever the household is', () => {
    expect(shown('2026-12-31T11:30:00Z', 'Pacific/Auckland')).toBe('new-year');
    expect(shown('2026-12-31T10:30:00Z', 'Pacific/Auckland')).toBe('new-year');
    expect(shown('2026-12-31T04:30:00Z', 'America/New_York')).toBe('christmas');
  });
});

/* ───────── Reading the board ───────── */

type Rgb = [number, number, number];
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb;
const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('')}`;
const over = (top: string, share: number, below: string) => hex(rgb(below).map((v, i) => v + (rgb(top)[i]! - v) * share) as Rgb);

function colours(theme: string, scheme: 'light' | 'dark'): Record<string, string> {
  const rule = scheme === 'dark' ? `:root[data-theme='dark'] .wd-season--${theme} {` : `\n.wd-season--${theme} {`;
  const at = css.indexOf(rule);
  expect(at, `${theme} ${scheme}`).toBeGreaterThan(-1);
  const body = css.slice(at + rule.length, css.indexOf('}', at));
  return Object.fromEntries([...body.matchAll(/--sn-([\w-]+): (#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
}

describe('text straight on the board stays readable', () => {
  it('with the strengths of the tint worked out below', () => {
    expect(css).toMatch(/\.wd-season::before \{ top: 0;[^}]*opacity: 0\.3; \}/);
    expect(css).toMatch(/\.wd-season::after \{ bottom: 0;[^}]*opacity: 0\.4; \}/);
  });

  it.each(SEASON_THEMES.flatMap((t) => (['light', 'dark'] as const).map((s) => [t, s] as const)))('%s, %s, with every palette', (theme, scheme) => {
    const c = colours(theme, scheme);
    const poor: string[] = [];
    for (const id of PALETTE_IDS) {
      const p = PALETTES[id][scheme];
      const grounds: Record<string, string> = {
        top: over(c.wash!, 0.3, p.bg),
        'top, by the glow': over(c.wash!, 0.3, over(p['accent-2'], scheme === 'dark' ? 0.1 : 0.22, p.bg)),
        bottom: over(c.wash!, 0.4, p.bg),
        ...(SEASON_INFO[theme].group === 'day' ? {} : { 'near hill': c.hill!, 'far hill': c['hill-2']! }),
      };
      for (const [where, ground] of Object.entries(grounds)) {
        // The accent colour is only for the weekday (large and bold) and small icons.
        for (const [ink, least] of [['text', 4.5], ['text-2', 4.5], ['accent', 3]] as const) {
          const ratio = contrastRatio(p[ink], ground);
          if (ratio < least) poor.push(`${id}: ${ink} on ${where} ${ratio.toFixed(2)}`);
        }
      }
    }
    expect(poor).toEqual([]);
  });
});
