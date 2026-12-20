/**
 * Colour maths for the colour wheel: hue, saturation and brightness (HSV), and "#rrggbb".
 * Hue is in degrees (0–360, clockwise from red at the top of the wheel); saturation and brightness are 0–1.
 */

export interface Hsv {
  h: number;
  s: number;
  v: number;
}

const HEX = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i;

/** "#rrggbb" for anything that reads as a hex colour ("abc", "#ABC", "#aabbcc"), or null. */
export function normaliseHex(raw: string): string | null {
  const m = HEX.exec(raw.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join('') : m[1]!;
  return `#${h.toLowerCase()}`;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const wrapHue = (h: number) => ((h % 360) + 360) % 360;

export function hsvToHex({ h, s, v }: Hsv): string {
  const hue = wrapHue(h);
  const sat = clamp01(s);
  const val = clamp01(v);
  const f = (n: number) => {
    const k = (n + hue / 60) % 6;
    return val - val * sat * Math.max(0, Math.min(k, 4 - k, 1));
  };
  const byte = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${byte(f(5))}${byte(f(3))}${byte(f(1))}`;
}

/** HSV of a hex colour. A grey has no hue of its own: `fallbackHue` keeps the wheel where it was. */
export function hexToHsv(hex: string, fallbackHue = 0): Hsv {
  const n = normaliseHex(hex) ?? '#000000';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(n.slice(i, i + 2), 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = fallbackHue;
  if (d > 0) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
  }
  return { h: wrapHue(h), s: max === 0 ? 0 : d / max, v: max };
}
