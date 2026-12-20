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
