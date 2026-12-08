/**
 * Build-time CSS fallbacks for older browsers and Android WebViews (the floor is Chrome / Android System
 * WebView 89; see docs/ANDROID.md). Vite runs this as a PostCSS plugin on every stylesheet.
 *
 * Two things the stylesheets use are newer than that floor, and neither degrades on its own: a
 * declaration that holds var() is accepted when the sheet is read and only fails when it is computed,
 * so an older browser throws away the earlier, plainer declaration and then gets nothing at all. So
 * each fallback goes in a block that only older browsers apply, straight after the rule it stands in for:
 *
 *  - color-mix() (Chrome 111): `@supports not (color: color-mix(in srgb, red, red))` repeats the
 *    declaration with the mix approximated as the first colour at that strength (rgba), which reads the
 *    same on the surface it sits on. Palette colours get an `--x-rgb` twin ("r, g, b") for this; a colour
 *    set at run time (a member's colour, say) has none, so its mix falls back to whichever colour weighs
 *    more.
 *  - Container queries (Chrome 105): `@supports not (container-type: inline-size)` repeats each
 *    `@container` block as an `@media` block at the window widths where the container is that wide
 *    (`containers` below), and `cqi`/`cqw` become `vw`.
 *
 * Newer browsers never apply any of it. :has() (Chrome 105) is not handled here: where it matters the app
 * sets a class instead (see demo.css and home.css).
 */
import { readFileSync } from 'node:fs';
import type { AtRule, ChildNode, Container, Declaration, Plugin, Rule } from 'postcss';

const NO_COLOR_MIX = 'not (color: color-mix(in srgb, red, red))';
const NO_CONTAINERS = 'not (container-type: inline-size)';

/** How wide one container is, as the window width: below the shell's sidebar breakpoint, and from it. */
export interface ContainerWidth {
  /** Stylesheets whose `@container` blocks query this container. */
  file: RegExp;
  /** Container width = window width − this, below `breakpoint`. */
  narrow: number;
  /** Container width = window width − this, from `breakpoint` (the sidebar takes its share). */
  wide: number;
  breakpoint: number;
}

export interface LegacyCssOptions {
  /** Stylesheets that define the palette colours (custom properties set to hex values). */
  paletteFiles: string[];
  containers: ContainerWidth[];
}

const HEX = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

function hexToRgb(hex: string): [number, number, number] | null {
  const m = HEX.exec(hex.trim());
  if (!m) return null;
  let h = m[1]!;
  if (h.length <= 4) h = [...h].map((c) => c + c).join('');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Custom properties a palette file sets to a plain hex colour. */
export function paletteColours(css: string): Set<string> {
  const names = new Set<string>();
  for (const m of css.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-f]{3,8})\s*[;}]/gi)) if (hexToRgb(m[2]!)) names.add(m[1]!);
  return names;
}

/** The index of the bracket that closes the one opened at `open`. */
function closing(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

/** Splits on commas that are not inside brackets. */
function splitTop(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (s[i] === ',' && depth === 0) {
      parts.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(s.slice(start).trim());
  return parts;
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/** A colour at `percent` strength, without color-mix; null when that can't be said in older CSS. */
function atStrength(colour: string, percent: number, palette: Set<string>): string | null {
  const c = colour.trim();
  if (percent >= 100) return c;
  if (percent <= 0 || c === 'transparent') return 'transparent';
  const rgb = hexToRgb(c);
  if (rgb) return `rgba(${rgb.join(', ')}, ${round(percent / 100)})`;
  const v = /^var\((--[a-z0-9-]+)\)$/i.exec(c);
  if (v && palette.has(v[1]!)) return `rgba(var(${v[1]}-rgb), ${round(percent / 100)})`;
  return null;
}

/** One `color-mix(in <space>, A [p%], B [q%])`, given its inside, as older CSS. */
function mixFallback(inside: string, palette: Set<string>): string {
  const [, ...stops] = splitTop(inside);
  const parsed = stops.slice(0, 2).map((stop) => {
    const m = /^(.*?)\s+(-?[\d.]+)%$/.exec(stop) ?? /^(-?[\d.]+)%\s+(.*)$/.exec(stop);
    if (!m) return { colour: lowerColorMix(stop, palette), percent: null as number | null };
    const percentFirst = /^-?[\d.]+%/.test(stop);
    return { colour: lowerColorMix(percentFirst ? m[2]! : m[1]!, palette), percent: Number(percentFirst ? m[1] : m[2]) };
  });
  const a = parsed[0] ?? { colour: 'transparent', percent: null };
  const b = parsed[1] ?? { colour: 'transparent', percent: null };
  let pa = a.percent ?? (b.percent !== null ? 100 - b.percent : 50);
  const pb = b.percent ?? 100 - pa;
  if (pa + pb > 0 && pa + pb !== 100) pa = (pa / (pa + pb)) * 100;

  // Both literal: mix exactly.
  const ra = hexToRgb(a.colour);
  const rb = hexToRgb(b.colour);
  if (ra && rb) return `rgb(${ra.map((x, i) => Math.round((x * pa + rb[i]! * (100 - pa)) / 100)).join(', ')})`;

  if (b.colour.trim() === 'transparent') return atStrength(a.colour, pa, palette) ?? (pa >= 50 ? a.colour : 'transparent');
  if (a.colour.trim() === 'transparent') return atStrength(b.colour, 100 - pa, palette) ?? (pa <= 50 ? b.colour : 'transparent');
  // Two colours: the first at its strength over the second reads the same where the second is the
  // surface underneath (as it is in almost every use); failing that, the heavier colour.
  return atStrength(a.colour, pa, palette) ?? (pa >= 50 ? a.colour : b.colour);
}

/** `value` with every color-mix() replaced by an older equivalent (innermost first). */
export function lowerColorMix(value: string, palette: Set<string>): string {
  let out = value;
  for (let at = out.toLowerCase().lastIndexOf('color-mix('); at !== -1; at = out.toLowerCase().lastIndexOf('color-mix(')) {
    const open = at + 'color-mix'.length;
    const close = closing(out, open);
    if (close === -1) break;
    out = out.slice(0, at) + mixFallback(out.slice(open + 1, close), palette) + out.slice(close + 1);
  }
  return out;
}

/** `cqi`/`cqw` (a share of the container's width) as `vw` (of the window's), near enough without container queries. */
export const lowerContainerUnits = (value: string) => value.replace(/(\d*\.?\d+)cq[iw]\b/g, '$1vw');

/** The window widths at which the container is at least `min` wide, as a media query list. */
export function containerMedia(min: number, c: ContainerWidth): string {
  const below = min + c.narrow;
  const from = Math.max(c.breakpoint, min + c.wide);
  if (below >= c.breakpoint) return `(min-width: ${from}px)`;
  if (from <= c.breakpoint) return `(min-width: ${below}px)`;
  return `(min-width: ${below}px) and (max-width: ${c.breakpoint - 0.02}px), (min-width: ${from}px)`;
}

const insideKeyframes = (node: ChildNode) => {
  for (let p = node.parent; p; p = p.parent as Container | undefined) if (p.type === 'atrule' && /keyframes$/i.test((p as AtRule).name)) return true;
  return false;
};

export default function legacyCss(options: LegacyCssOptions): Plugin {
  const palette = new Set<string>();
  for (const file of options.paletteFiles) for (const name of paletteColours(readFileSync(file, 'utf8'))) palette.add(name);

  return {
    postcssPlugin: 'homewick-legacy-css',
    Once(root, { AtRule, Rule, Declaration }) {
      const file = root.source?.input.file ?? '';

      // Palette colours: an "r, g, b" twin beside each, for rgba() in the color-mix fallbacks.
      root.walkDecls(/^--/, (decl) => {
        const rgb = palette.has(decl.prop) ? hexToRgb(decl.value) : null;
        if (rgb && !decl.parent?.some((n) => n.type === 'decl' && n.prop === `${decl.prop}-rgb`)) decl.cloneAfter({ prop: `${decl.prop}-rgb`, value: rgb.join(', ') });
      });

      // Container queries → media queries, for the containers we know the width of.
      const container = options.containers.find((c) => c.file.test(file));
      root.walkAtRules('container', (at) => {
        const min = /\(\s*min-width\s*:\s*(\d+)px\s*\)/.exec(at.params);
        if (!container || !min || /\b(and|or|not)\b|max-width/.test(at.params.replace(min[0], ''))) return;
        // A named query (`@container hs (…)`) is for a container elsewhere; only unnamed ones are mapped.
        if (!/^\s*\(/.test(at.params)) return;
        const media = new AtRule({ name: 'media', params: containerMedia(Number(min[1]), container), source: at.source });
        at.each((child) => {
          media.append(child.clone());
        });
        at.after(new AtRule({ name: 'supports', params: NO_CONTAINERS, nodes: [media], source: at.source }));
      });

      // color-mix() and container units: a copy of the rule with just those declarations, rewritten,
      // straight after it, for older browsers only.
      root.walkRules((rule: Rule) => {
        if (insideKeyframes(rule)) return;
        const mixes: Declaration[] = [];
        const units: Declaration[] = [];
        rule.each((n) => {
          if (n.type !== 'decl') return;
          if (/color-mix\(/i.test(n.value)) mixes.push(n);
          if (/\d(cqi|cqw)\b/.test(n.value)) units.push(n);
        });
        const after: AtRule[] = [];
        if (mixes.length) {
          const copy = new Rule({ selector: rule.selector, source: rule.source });
          for (const d of mixes) copy.append(new Declaration({ prop: d.prop, value: lowerContainerUnits(lowerColorMix(d.value, palette)), important: d.important, source: d.source }));
          after.push(new AtRule({ name: 'supports', params: NO_COLOR_MIX, nodes: [copy], source: rule.source }));
        }
        if (units.length) {
          const copy = new Rule({ selector: rule.selector, source: rule.source });
          for (const d of units) copy.append(new Declaration({ prop: d.prop, value: lowerContainerUnits(lowerColorMix(d.value, palette)), important: d.important, source: d.source }));
          after.push(new AtRule({ name: 'supports', params: NO_CONTAINERS, nodes: [copy], source: rule.source }));
        }
        let anchor: ChildNode = rule;
        for (const block of after) {
          anchor.after(block);
          anchor = block;
        }
      });
    },
  };
}
