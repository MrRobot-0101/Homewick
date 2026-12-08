import type { RepeatKind } from './recurrence';

/** Icons offered in the chore editor — housework first, then pets, garden and odd jobs. */
export const CHORE_EMOJIS = [
  '🧹', '🧽', '🧺', '🍽️', '🍴', '🗑️', '♻️', '🛏️', '🚿', '🚽', '🧼', '🪣',
  '🧸', '👕', '👟', '📚', '🎒', '🐾', '🐕', '🐈', '🐟', '🪴', '🌱', '🍂',
  '🚗', '🛒', '🍳', '🥪', '📬', '🪟', '🧦', '✨',
];

export interface ChorePreset {
  title: string;
  icon: string;
  points: number;
  kind: RepeatKind;
  /** Weekdays for weekly presets, 0 = Monday. Omitted = the day it is added. */
  days?: number[];
}

/** Common chores for the "Quick start" picker. All start as "Anyone" so nobody is volunteered by surprise. */
export const CHORE_PRESETS: ChorePreset[] = [
  { title: 'Empty dishwasher', icon: '🍽️', points: 2, kind: 'daily' },
  { title: 'Set the table', icon: '🍴', points: 1, kind: 'daily' },
  { title: 'Wash up', icon: '🧽', points: 3, kind: 'daily' },
  { title: 'Feed the pet', icon: '🐾', points: 1, kind: 'daily' },
  { title: 'Make your bed', icon: '🛏️', points: 1, kind: 'daily' },
  { title: 'Walk the dog', icon: '🐕', points: 3, kind: 'daily' },
  { title: 'Put the bins out', icon: '🗑️', points: 3, kind: 'weekly' },
  { title: 'Hoover', icon: '🧹', points: 5, kind: 'weekly', days: [5] },
  { title: 'Tidy bedroom', icon: '🧸', points: 3, kind: 'weekly', days: [5] },
  { title: 'Laundry', icon: '🧺', points: 4, kind: 'weekly', days: [0, 3] },
  { title: 'Clean bathroom', icon: '🚿', points: 6, kind: 'weekly', days: [6] },
  { title: 'Water plants', icon: '🪴', points: 2, kind: 'weekly', days: [2, 6] },
  { title: 'Change the beds', icon: '🧼', points: 5, kind: 'fortnightly' },
  { title: 'Mow the lawn', icon: '🌱', points: 8, kind: 'fortnightly' },
  { title: 'Clean the windows', icon: '🪟', points: 8, kind: 'monthly' },
  { title: 'Wash the car', icon: '🚗', points: 8, kind: 'monthly' },
];
