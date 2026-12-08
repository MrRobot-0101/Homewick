/**
 * The web build's fallbacks for older Android WebViews (web/scripts/legacy-css.ts): color-mix() and
 * container queries rewritten for browsers without them. Tested here because the web package has no
 * test runner of its own.
 */
import { describe, expect, it } from 'vitest';
import { containerMedia, lowerColorMix, lowerContainerUnits, paletteColours } from '../../../web/scripts/legacy-css.js';

const palette = new Set(['--accent', '--surface', '--text']);

describe('legacy CSS fallbacks', () => {
  it('finds the palette colours set to hex values', () => {
    expect([...paletteColours(':root { --accent: #123D30; --gap: 4px; --soft: var(--accent); --ink:#fff; }')]).toEqual(['--accent', '--ink']);
  });

  it('turns a palette colour mixed with transparent into rgba over its rgb twin', () => {
    expect(lowerColorMix('color-mix(in srgb, var(--accent) 12%, transparent)', palette)).toBe('rgba(var(--accent-rgb), 0.12)');
  });

  it('approximates two colours as the first at its strength, and mixes literals exactly', () => {
    expect(lowerColorMix('color-mix(in srgb, var(--text) 70%, var(--surface))', palette)).toBe('rgba(var(--text-rgb), 0.7)');
    expect(lowerColorMix('color-mix(in srgb, #000000 50%, #ffffff)', palette)).toBe('rgb(128, 128, 128)');
  });

  it('falls back to the heavier colour when one is set at run time', () => {
    expect(lowerColorMix('color-mix(in srgb, var(--member-color) 15%, var(--surface))', palette)).toBe('var(--surface)');
    expect(lowerColorMix('color-mix(in srgb, var(--member-color) 80%, var(--text))', palette)).toBe('var(--member-color)');
  });

  it('handles nested mixes and mixes inside other values', () => {
    const out = lowerColorMix('0 0 0 3px color-mix(in srgb, color-mix(in srgb, var(--accent) 50%, transparent) 40%, transparent)', palette);
    expect(out).not.toContain('color-mix');
    expect(out.startsWith('0 0 0 3px ')).toBe(true);
  });

  it('maps container widths to window widths either side of the sidebar breakpoint', () => {
    const home = { file: /x/, narrow: 0, wide: 232, breakpoint: 900 };
    expect(containerMedia(620, home)).toBe('(min-width: 620px)');
    expect(containerMedia(780, home)).toBe('(min-width: 780px) and (max-width: 899.98px), (min-width: 1012px)');
    expect(containerMedia(950, home)).toBe('(min-width: 1182px)');
    expect(lowerContainerUnits('clamp(1rem, 8cqi, 2rem)')).toBe('clamp(1rem, 8vw, 2rem)');
  });
});
