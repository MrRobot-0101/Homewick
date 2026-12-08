/**
 * Text normalisation shared by aisle matching, duplicate merging and the
 * suggestion history. Nothing here is user-visible: the only requirement is
 * that the singular and the plural of a word normalise to the same token.
 */

/**
 * A lookup table that is safe to index with user-typed words: no prototype, so
 * "constructor" or "toString" are simply absent.
 */
export const dict = <T>(entries: Record<string, T>): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, entries);

/** Plurals the suffix rules below would get wrong. */
const IRREGULAR = dict<string>({
  loaves: 'loaf',
  leaves: 'leaf',
  knives: 'knife',
  halves: 'half',
  shelves: 'shelf',
  scarves: 'scarf',
  teeth: 'tooth',
  feet: 'foot',
  mice: 'mouse',
  quiches: 'quiche',
  brioches: 'brioche',
  chillies: 'chilli',
  chilies: 'chilli',
  chilis: 'chilli',
  chili: 'chilli',
  chillis: 'chilli',
  yogurt: 'yoghurt',
  yogurts: 'yoghurt',
  yoghourt: 'yoghurt',
  yoghourts: 'yoghurt',
  doughnuts: 'donut',
  doughnut: 'donut',
});

/** Reduce a lower-case word to a plural-insensitive token ("tomatoes" → "tomato", "berries" → "berry"). */
export function stem(word: string): string {
  const irregular = IRREGULAR[word];
  if (irregular) return irregular;
  let w = word;
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) {
    if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
    else if (w.length > 5 && w.endsWith('oes')) w = w.slice(0, -2);
    else if (/(?:ch|sh|ss|x|zz)es$/.test(w)) w = w.slice(0, -2);
    else w = w.slice(0, -1);
  }
  // "cookie" and "cookies" must meet: the plural became "cooky" above.
  if (w.length > 4 && w.endsWith('ie')) w = `${w.slice(0, -2)}y`;
  return w;
}

/** Lower-case, accent-free words of a piece of text ("Crème fraîche x2" → ["creme", "fraiche", "x2"]). */
export function words(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** Stemmed tokens of a piece of text. */
export const tokens = (text: string): string[] => words(text).map(stem);

/**
 * Identity of an item's text for merging and history: case, accent, spacing,
 * punctuation and plural insensitive ("Eggs" ≡ "egg ").
 */
export function textKey(text: string): string {
  const key = tokens(text).join(' ');
  return key || text.trim().toLowerCase();
}

/** Trim and collapse runs of whitespace. */
export const tidy = (text: string): string => text.replace(/\s+/g, ' ').trim();
