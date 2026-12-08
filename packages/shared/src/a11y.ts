/**
 * Accessible names that keep the visible label (WCAG 2.5.3 "Label in Name").
 *
 * When a control's accessible name is set with `aria-label`, it must contain the words people can see on it,
 * in the same order, or someone using speech control ("click School run") cannot reach it. The safest form is
 * a name that *starts* with the visible text and then adds the context a screen reader user needs:
 * visible "08:30 School run" → "08:30 School run, Monday 7 December, 08:30 – 08:55, at Ashgrove Primary School".
 */

type Part = string | number | null | undefined | false;

const clean = (p: Part): string => (p === null || p === undefined || p === false ? '' : String(p).replace(/\s+/g, ' ').trim());

/** Lower-case words only, so "08:30 – 08:55" and "08:30 08:55" compare equal. */
export function nameWords(text: string): string[] {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/**
 * An accessible name made of the visible text first, then extra context.
 * - `visible`: the pieces of text shown on the control, in the order they appear.
 * - `extra`: what a screen reader should also hear; pieces that only repeat visible text are left out.
 * Empty pieces are skipped; pieces are joined with ", ".
 */
export function labelInName(visible: Part | Part[], ...extra: Part[]): string {
  const shown = (Array.isArray(visible) ? visible : [visible]).map(clean).filter(Boolean);
  const seen = new Set(shown.map((s) => nameWords(s).join(' ')));
  const more: string[] = [];
  for (const p of extra) {
    const text = clean(p);
    if (!text) continue;
    const key = nameWords(text).join(' ');
    if (!key || seen.has(key)) continue;
    seen.add(key);
    more.push(text);
  }
  return [...shown, ...more].join(', ');
}

/** Whether `name` contains every word of `visible`, together and in order (the check axe-core makes). */
export function nameContainsLabel(name: string, visible: string): boolean {
  const label = nameWords(visible);
  if (!label.length) return true;
  const words = nameWords(name);
  for (let i = 0; i + label.length <= words.length; i++) if (label.every((w, j) => words[i + j] === w)) return true;
  return false;
}
