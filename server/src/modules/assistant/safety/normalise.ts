/**
 * Text normalisation for matching, so "S3X", "s.e.x", "ѕех" (Cyrillic) and "seeeex" all read as "sex".
 * Produces a few variants; a rule matches if it matches any of them. Matching always uses word
 * boundaries, so "Essex" or "Scunthorpe" never match a short word inside them.
 */

const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  а: 'a', в: 'b', е: 'e', ё: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ї: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ԛ: 'q', ԝ: 'w',
  // Greek
  α: 'a', β: 'b', ε: 'e', η: 'n', ι: 'i', κ: 'k', μ: 'u', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x', ω: 'w',
};

const LEET: Record<string, string> = { '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', $: 's', '!': 'i', '|': 'l', '+': 't' };

/** Lower case, compatibility forms folded, accents and invisible characters removed, look-alike letters mapped. */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[​-‏⁠-⁤﻿­]/g, '')
    .toLowerCase()
    .replace(/[^\u0000-\u007f]/g, (ch) => CONFUSABLES[ch] ?? ch)
    .replace(/[’‘`´]/g, "'");
}

/** Leetspeak inside words only ("s3x" → "sex", but "4 pm" stays). */
function unleet(text: string): string {
  return text.replace(/\S+/g, (word) => (/[a-z]/.test(word) && /[0-9@$!|+]/.test(word) ? word.replace(/[0-9@$!|+]/g, (c) => LEET[c] ?? c) : word));
}

/**
 * As `unleet`, but punctuation at either end of a word stays punctuation, so "p0rn!" reads as "porn".
 * "@" and "$" count as letters there too ("a$$").
 */
function unleetWithin(text: string): string {
  return text.replace(/\S+/g, (word) => {
    const chars = [...word];
    const letter = (c: string) => /[\p{L}\p{N}@$]/u.test(c);
    let from = 0;
    let to = chars.length;
    while (from < to && !letter(chars[from])) from++;
    while (to > from && !letter(chars[to - 1])) to--;
    return chars.slice(0, from).join('') + unleet(chars.slice(from, to).join('')) + chars.slice(to).join('');
  });
}

const spaced = (t: string) => t.replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/\s+/g, ' ').trim();

/** "s e x" / "s.e.x" / "s-e-x" → "sex" (three or more single letters in a row). */
function joinSingles(text: string): string {
  return text.replace(/\b(?:\p{L} ){2,}\p{L}\b/gu, (m) => m.replace(/ /g, ''));
}

/** "seeeex" → "sex": runs of three or more of the same letter. */
const squeeze = (t: string) => t.replace(/(\p{L})\1{2,}/gu, '$1');

/** A long text is read this much at a time, each part overlapping the last. */
const PART_CHARS = 20_000;
const OVERLAP_CHARS = 500;

/**
 * Where to cut a long text at or just before `at`, so that no word is halved ("Essex" never starts a part as "sex").
 * Text with no spaces for a long way is cut at `at`.
 */
export function cutBefore(text: string, at: number): number {
  if (at <= 0) return 0;
  for (let i = at; i > Math.max(0, at - 200); i--) if (/\s/.test(text[i - 1])) return i;
  return at;
}

/** The forms a rule is checked against, for the whole text however long it is. */
export function variants(text: string): string[] {
  const out = new Set<string>();
  for (let at = 0; ; ) {
    const end = at + PART_CHARS < text.length ? cutBefore(text, at + PART_CHARS) : text.length;
    const base = fold(text.slice(at, end));
    out.add(spaced(base));
    for (const decoded of [unleet(base), unleetWithin(base)]) {
      const leet = spaced(decoded);
      for (const form of [leet, squeeze(leet), joinSingles(leet), squeeze(joinSingles(leet))]) out.add(form);
    }
    if (end >= text.length) break;
    at = cutBefore(text, end - OVERLAP_CHARS);
  }
  return [...out].map((v) => ` ${v} `);
}

/** One admin rule → a safe pattern (no admin regex: the text is escaped and matched as whole words). */
export function rulePattern(text: string): RegExp | null {
  const words = spaced(unleetWithin(fold(text))).split(' ').filter(Boolean);
  if (!words.length) return null;
  const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(' ');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'u');
}
