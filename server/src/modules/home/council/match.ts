/**
 * Turning a council's name for a bin ("EMPTY BINS 240L REFUSE", "Garden Waste
 * (Brown Bin)") into a Homewick bin: a tidy name, a lid colour, an icon — and,
 * when the family already has bins, which one looks like the same thing.
 * All of it is a suggestion the family confirms or changes on the mapping step.
 */
import type { Bin, CouncilBinSuggestion, ID } from '@homewick/shared';
import { typeKey } from './types.js';

export type BinKind = 'general' | 'recycling' | 'garden' | 'food' | 'glass' | 'paper' | 'plastic';

const KIND_LOOK: Record<BinKind, { name: string; color: string; icon: string }> = {
  general: { name: 'General waste', color: '#4B5563', icon: '🗑️' },
  recycling: { name: 'Recycling', color: '#1565C0', icon: '♻️' },
  garden: { name: 'Garden waste', color: '#2E7D32', icon: '🌿' },
  food: { name: 'Food waste', color: '#8D6E63', icon: '🍎' },
  glass: { name: 'Glass', color: '#00897B', icon: '🫙' },
  paper: { name: 'Paper & card', color: '#1E88E5', icon: '📦' },
  plastic: { name: 'Plastics & cans', color: '#F9A825', icon: '🧴' },
};
const FALLBACK_LOOK = { color: '#4B5563', icon: '🗑️' };

/** Lid colours councils name their bins by. */
const COLOUR_WORDS: [RegExp, string][] = [
  [/\bblack\b/, '#263238'],
  [/\bgr[ea]y\b/, '#607D8B'],
  [/\bblue\b/, '#1565C0'],
  [/\bgreen\b/, '#2E7D32'],
  [/\bbrown\b/, '#795548'],
  [/\b(?:burgundy|maroon)\b/, '#880E4F'],
  [/\bred\b/, '#C62828'],
  [/\bpurple\b/, '#6A1B9A'],
  [/\b(?:lilac|pink)\b/, '#AD1457'],
  [/\borange\b/, '#EF6C00'],
  [/\byellow\b/, '#F9A825'],
  [/\b(?:white|clear)\b/, '#90A4AE'],
];

const MATERIALS: [BinKind, RegExp][] = [
  ['glass', /\b(?:glass|bottles?|jars?)\b/],
  ['paper', /\b(?:paper|card|cardboard)\b/],
  ['plastic', /\b(?:plastics?|cans|tins|cartons|containers)\b/],
];

/** What sort of bin a name describes, or null when it gives nothing away ("Blue bin"). */
export function binKind(name: string): BinKind | null {
  const s = name.toLowerCase().replace(/[_/&+,()-]+/g, ' ');
  if (/\b(?:food|caddy|caddies|kitchen)\b/.test(s)) return 'food';
  if (/\b(?:garden|compost|composting|organic)\b|green waste/.test(s)) return 'garden';
  if (/non[\s-]*recycl/.test(s)) return 'general';
  const materials = MATERIALS.filter(([, re]) => re.test(s)).map(([kind]) => kind);
  const recycling = /recycl|\bmixed dry\b|\bdry mixed\b|co-?mingled/.test(s);
  if (materials.length === 1 && !/\bmixed\b/.test(s)) return materials[0];
  if (recycling || materials.length > 1) return 'recycling';
  if (/\b(?:general|refuse|rubbish|residual|household|domestic|landfill|waste)\b/.test(s)) return 'general';
  return null;
}

/** "EMPTY BINS 240L REFUSE" → "Empty bins 240L refuse": shouting calmed down, nothing else changed. */
export function tidyName(type: string): string {
  let name = type.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  const letters = name.replace(/[^A-Za-z]/g, '');
  if (letters.length > 3 && letters === letters.toUpperCase()) {
    name = name.toLowerCase().replace(/\b(\d+)l\b/g, '$1L');
  }
  if (name && name[0] === name[0].toLowerCase()) name = name[0].toUpperCase() + name.slice(1);
  return name.slice(0, 60).trim();
}

/** A name, colour and icon for a new Homewick bin made from a council bin. */
export function lookFor(type: string): { name: string; color: string; icon: string } {
  const kind = binKind(type);
  const base = kind ? KIND_LOOK[kind] : FALLBACK_LOOK;
  const lower = type.toLowerCase();
  const named = COLOUR_WORDS.find(([re]) => re.test(lower));
  // "Green waste" is about what goes in it; "green bin" / "green lid" is about the bin.
  const colour = named && !(kind === 'garden' && /\bgreen waste\b/.test(lower) && !/\bgreen (?:bin|lid|box|bag)\b/.test(lower)) ? named[1] : base.color;
  return { name: friendlyName(type, kind), color: colour, icon: base.icon };
}

/**
 * A name a family would use. A short, plain council name is kept ("Garden
 * Waste"; a trailing "(Brown Bin)" is dropped — the swatch shows the colour).
 * A works-order sort of name ("Empty Bin 240L Green (Garden Waste)") becomes
 * the everyday word for that sort of bin, when the sort can be told.
 */
function friendlyName(type: string, kind: BinKind | null): string {
  const tidy = tidyName(type);
  if (!kind) return tidy || 'Bin';
  const core = tidy.replace(/\s*\((?:[a-z]+ )?(?:wheelie )?(?:bin|lid|box|bag|sack|caddy)\)\s*$/i, '').trim();
  if (!core || core.length > 24 || /\d/.test(core)) return KIND_LOOK[kind].name;
  return core;
}

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(?:bins?|collections?|waste|service|the|lid|wheelie|box|bag|sack)\b/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/**
 * One suggestion per council bin. An existing bin is proposed when its name
 * says the same thing (same words, or the same sort of bin); each existing bin
 * is proposed at most once, to the first council bin that fits.
 */
export function suggestBins(types: readonly string[], bins: readonly Pick<Bin, 'id' | 'name'>[]): CouncilBinSuggestion[] {
  const taken = new Set<ID>();
  const unique = [...new Map(types.map((t) => [typeKey(t), t])).values()];
  const pick = (type: string): ID | null => {
    const free = bins.filter((b) => !taken.has(b.id));
    const words = plain(type);
    const kind = binKind(type);
    const match =
      free.find((b) => b.name.trim().toLowerCase() === type.trim().toLowerCase()) ??
      (words ? free.find((b) => plain(b.name) === words) : undefined) ??
      (kind ? free.find((b) => binKind(b.name) === kind) : undefined);
    if (!match) return null;
    taken.add(match.id);
    return match.id;
  };
  // Exact-name matches first, so "Recycling" is not handed to "Recycling (glass)" before its namesake is seen.
  const exact = new Map<string, ID>();
  for (const type of unique) {
    const same = bins.find((b) => !taken.has(b.id) && b.name.trim().toLowerCase() === type.trim().toLowerCase());
    if (same) {
      taken.add(same.id);
      exact.set(typeKey(type), same.id);
    }
  }
  const out = unique.map((type) => ({ type, ...lookFor(type), matchBinId: exact.get(typeKey(type)) ?? pick(type) }));
  // Two council bins must not be offered the same new name: those keep the council's own words.
  const count = new Map<string, number>();
  for (const s of out) count.set(s.name.toLowerCase(), (count.get(s.name.toLowerCase()) ?? 0) + 1);
  return out.map((s) => ((count.get(s.name.toLowerCase()) ?? 0) > 1 ? { ...s, name: tidyName(s.type) || s.name } : s));
}
