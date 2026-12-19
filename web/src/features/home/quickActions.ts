import type { ModuleKey } from '@homewick/shared';

export type QuickActionId = 'event' | 'list' | 'ember' | 'photos';

/**
 * Which quick actions Today offers, in order. "Add event" is always there (the calendar cannot be switched
 * off); the others go when their area is switched off, and Ember when it is not available to this person.
 */
export function quickActionsFor(enabled: (module: ModuleKey) => boolean, ember: boolean): QuickActionId[] {
  const out: QuickActionId[] = ['event'];
  if (enabled('lists')) out.push('list');
  if (ember) out.push('ember');
  if (enabled('photos')) out.push('photos');
  return out;
}
