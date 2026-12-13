import type { ChoreOccurrence, ID } from '@homewick/shared';

/**
 * Two people tapped the same up-for-grabs chore at once and the other one won: say so ("Jess got there
 * first"), rather than quietly showing "Done by Jess". `mine` is who this tap credited.
 */
export function lostRace(result: ChoreOccurrence | null | undefined, done: boolean, mine: ID | null, names: Map<ID, { name: string }>): string | null {
  if (!done || !result?.done || !result.doneBy || !mine || result.doneBy === mine) return null;
  return `${names.get(result.doneBy)?.name ?? 'Someone else'} got there first`;
}
