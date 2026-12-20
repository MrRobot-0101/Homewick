import { describe, expect, it } from 'vitest';
import { hexToHsv, hsvToHex, normaliseHex } from './colour';

describe('colour', () => {
  it('reads hex in the forms people type', () => {
    expect(normaliseHex('#D9603B')).toBe('#d9603b');
    expect(normaliseHex('d9603b')).toBe('#d9603b');
    expect(normaliseHex(' #abc ')).toBe('#aabbcc');
    expect(normaliseHex('#12345')).toBeNull();
    expect(normaliseHex('red')).toBeNull();
  });

  it('converts the primaries and greys', () => {
    expect(hsvToHex({ h: 0, s: 1, v: 1 })).toBe('#ff0000');
    expect(hsvToHex({ h: 120, s: 1, v: 1 })).toBe('#00ff00');
    expect(hsvToHex({ h: 240, s: 1, v: 1 })).toBe('#0000ff');
    expect(hsvToHex({ h: 360, s: 1, v: 1 })).toBe('#ff0000');
    expect(hsvToHex({ h: 90, s: 0, v: 0.5 })).toBe('#808080');
    expect(hexToHsv('#ffffff')).toEqual({ h: 0, s: 0, v: 1 });
  });

  it('round-trips every swatch-like colour', () => {
    for (const hex of ['#d9603b', '#c2912b', '#3e8e5a', '#2f7f86', '#4a6fc4', '#8a5cb8', '#c74b7a', '#1e2430', '#e39b2d']) {
      expect(hsvToHex(hexToHsv(hex))).toBe(hex);
    }
  });

  it('keeps the hue it was given for a grey, so the wheel does not jump', () => {
    expect(hexToHsv('#808080', 210).h).toBe(210);
  });
});
