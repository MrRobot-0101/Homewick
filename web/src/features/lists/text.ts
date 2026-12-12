/** Reading what someone typed into a list's add bar. No DOM or React here, so the server tests can use it. */

/** "milk, 6 eggs , bread" → ["milk", "6 eggs", "bread"]: on a shopping list, commas (or new lines) separate things. */
export function splitShoppingText(raw: string): string[] {
  return raw
    .split(/[,;\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const wordsOf = (s: string) => s.toLowerCase().split(/[\s,]+/).filter((w) => /[a-z]/.test(w) && w.length >= 3);

/**
 * Something already on the list that looks like what is being typed ("milk" while "Semi-skimmed milk" is there),
 * so the add bar can say so. Exact matches are left out: those are topped up, not listed twice.
 */
export function nearDuplicate(typed: string, openTexts: Iterable<string>): string | null {
  const want = wordsOf(typed);
  if (!want.length) return null;
  const typedKey = want.join(' ');
  for (const text of openTexts) {
    const have = wordsOf(text);
    if (have.join(' ') === typedKey) continue;
    if (want.every((w) => have.includes(w)) || (have.length > 0 && have.every((w) => want.includes(w)))) return text;
  }
  return null;
}
