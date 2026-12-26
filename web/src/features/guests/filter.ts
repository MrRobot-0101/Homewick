import type { Guest, ID } from '@homewick/shared';

export const MAX_GUEST_NAME = 60;

/** Saved guests matching what was typed (names starting with it first), leaving out the ones already picked. */
export function filterGuests(guests: Guest[], text: string, picked: ID[] = [], limit = 6): Guest[] {
  const q = text.trim().toLowerCase();
  const left = guests.filter((g) => !picked.includes(g.id));
  if (!q) return left.slice(0, limit);
  const starts = left.filter((g) => g.name.toLowerCase().startsWith(q));
  const inside = left.filter((g) => !g.name.toLowerCase().startsWith(q) && g.name.toLowerCase().includes(q));
  return [...starts, ...inside].slice(0, limit);
}

/** The name to offer as a new guest, or null when there is nothing typed or a guest already has that name. */
export function newGuestName(guests: Guest[], text: string): string | null {
  const name = text.trim().replace(/\s+/g, ' ');
  if (!name || name.length > MAX_GUEST_NAME) return null;
  return guests.some((g) => g.name.toLowerCase() === name.toLowerCase()) ? null : name;
}

/**
 * What Enter does in the box when no row of the list is highlighted. A guest of exactly that name is picked. A new name
 * is added as typed, unless a saved name, or a later word of one, starts with it: then the list stays open to choose
 * from. Where nothing can be added (children), the one saved guest the text could mean is picked. Null: nothing to do.
 */
export function guestOnEnter(guests: Guest[], text: string, picked: ID[], canAdd: boolean): { pick: ID } | { add: string } | null {
  const name = text.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!name) return null;
  const same = guests.filter((g) => g.name.toLowerCase() === name);
  if (same.length > 0) {
    const free = same.find((g) => !picked.includes(g.id));
    return free ? { pick: free.id } : null;
  }
  // "Jean" may well mean "Grandma Jean".
  if (canAdd && guests.some((g) => g.name.toLowerCase().split(/\s+/).some((_, i, words) => words.slice(i).join(' ').startsWith(name)))) return null;
  const fresh = canAdd ? newGuestName(guests, text) : null;
  if (fresh !== null) return { add: fresh };
  const matches = filterGuests(guests, text, picked);
  return matches.length === 1 ? { pick: matches[0]!.id } : null;
}
