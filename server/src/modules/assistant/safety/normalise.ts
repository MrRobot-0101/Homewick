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

const spaced = (t: string) => t.replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/\s+/g, ' ').trim();

/** "s e x" / "s.e.x" / "s-e-x" → "sex" (three or more single letters in a row). */
function joinSingles(text: string): string {
  return text.replace(/\b(?:\p{L} ){2,}\p{L}\b/gu, (m) => m.replace(/ /g, ''));
}

/** "seeeex" → "sex": runs of three or more of the same letter. */
const squeeze = (t: string) => t.replace(/(\p{L})\1{2,}/gu, '$1');

/** The forms a rule is checked against. */
export function variants(text: string): string[] {
  const base = fold(text.slice(0, 20_000));
  const plain = spaced(base);
  const leet = spaced(unleet(base));
  const out = new Set([plain, leet, squeeze(leet), joinSingles(leet), squeeze(joinSingles(leet))]);
  return [...out].map((v) => ` ${v} `);
}

/** One admin rule → a safe pattern (no admin regex: the text is escaped and matched as whole words). */
export function rulePattern(text: string): RegExp | null {
  const words = spaced(unleet(fold(text))).split(' ').filter(Boolean);
  if (!words.length) return null;
  const body = words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join(' ');
  return new RegExp(`(?<![\\p{L}\\p{N}])${body}(?![\\p{L}\\p{N}])`, 'u');
}
