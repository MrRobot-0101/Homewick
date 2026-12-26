/**
 * The answers under “What you have told Ember” that are saved but that plans do not read yet. The page marks each one
 * (EmberKnowsSection.tsx). Starting to use one in the planner or anywhere else? Take it off this list in the same change.
 */
import type { TasteExplicit } from '@homewick/shared';

export const NOT_USED_YET = 'Not used in plans yet';

export const UNUSED_ANSWERS: {
  /** Whole questions. */
  fields: (keyof TasteExplicit)[];
  /** Single choices of a question whose other choices are used. */
  accessNeeds: TasteExplicit['accessNeeds'];
  energy: NonNullable<TasteExplicit['energy']>[];
} = {
  fields: ['foodLikes', 'usualSpendMinor', 'walkingKm', 'memberships', 'routines', 'pets', 'seasonal'],
  accessNeeds: ['seating', 'quiet-space', 'accessible-toilet'],
  energy: ['moderate', 'active'],
};
