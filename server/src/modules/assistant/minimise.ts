/**
 * Sending less. What Ember's prompt and tool results say about a person is cut down here, before any of it can
 * reach an AI provider, whichever provider that is:
 *
 *  - never a date of birth. A child's age in whole years (for age-appropriate suggestions), no age for a
 *    grown-up, and "birthday on 3 May" (no year) when the birthday is within the days the prompt already lists;
 *  - allergies and diets only for the grown-ups who agreed to share their own, never a child's (consent.ts and
 *    dietary-consent.ts), and then only in the meal tools' results, never in the prompt.
 *
 * The same rules apply to local models: it keeps one behaviour to test, and a household can mix providers.
 */
import type { IsoDate, Member } from '@homewick/shared';
import { addDays } from '../../core/util.js';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** How far ahead the prompt's table of days reaches (today and the fourteen after it). */
export const LOOK_AHEAD_DAYS = 14;

const parts = (date: string): [number, number, number] | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
};

/** Age in whole years on `today`, or null when it cannot be told (no birthday, a placeholder year, the future). */
export function ageOn(birthday: IsoDate | null | undefined, today: IsoDate): number | null {
  const b = birthday ? parts(birthday) : null;
  const t = parts(today);
  if (!b || !t) return null;
  let age = t[0] - b[0];
  if (t[1] < b[1] || (t[1] === b[1] && t[2] < b[2])) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}

/** "3 May" when the birthday falls between today and the end of the look-ahead window, else null. Never the year. */
export function birthdaySoon(birthday: IsoDate | null | undefined, today: IsoDate, days = LOOK_AHEAD_DAYS): string | null {
  const b = birthday ? parts(birthday) : null;
  if (!b) return null;
  for (let i = 0; i <= days; i++) {
    const d = parts(addDays(today, i));
    if (!d) return null;
    // A 29 February birthday is kept on the 28th in ordinary years, as the calendar does.
    const leapYear = (d[0] % 4 === 0 && d[0] % 100 !== 0) || d[0] % 400 === 0;
    const keptOn28th = b[1] === 2 && b[2] === 29 && d[1] === 2 && d[2] === 28 && !leapYear;
    if ((d[1] === b[1] && d[2] === b[2]) || keptOn28th) return `${d[2]} ${MONTHS[d[1] - 1]}`;
  }
  return null;
}

/** What Ember may be told about one person besides their name and role. */
export function personFacts(member: Pick<Member, 'role' | 'birthday'>, today: IsoDate): { age?: number; birthdayOn?: string } {
  const out: { age?: number; birthdayOn?: string } = {};
  if (member.role === 'child') {
    const age = ageOn(member.birthday, today);
    if (age !== null) out.age = age;
  }
  const soon = birthdaySoon(member.birthday, today);
  if (soon) out.birthdayOn = soon;
  return out;
}

/** Sent with meal data while nobody's allergies and diets are shared. */
export const DIETARY_NOT_SHARED =
  'Allergies and diets are not shared with you in this household, so you cannot tell whether a meal suits anyone. Never say a meal is safe or suitable. Whenever you suggest, plan or talk about food, remind the person to check the ingredients against the family’s allergies and diets on the Meals page.';

/** Sent with meal data when only some people have agreed to share their allergies and diets. Names only who agreed. */
export const dietaryPartlyShared = (names: string[]): string =>
  `Allergies and diets are shared with you only for ${names.join(', ')}, who agreed to it. For everyone else they are not shared, so you cannot tell whether a meal suits them. Never say a meal is safe or suitable. Whenever you suggest, plan or talk about food, remind the person to check the ingredients against the family’s allergies and diets on the Meals page.`;

/** Words in a free-text food note that say something about someone's health, belief or body. */
const HEALTH_WORDS =
  /allerg|intoleran|coeliac|celiac|anaphyla|epipen|diabet|vegan|vegetarian|pescatarian|halal|kosher|gluten|lactose|dairy[- ]free|nut[- ]free|fodmap|ibs\b|reflux|medical|doctor|diet\b|pregnan|eczema|hives|rash|sick|ill\b|migraine|asthma/i;

/** A line that says nothing about anyone's health, belief or body. */
export const plainLine = (text: string): boolean => !HEALTH_WORDS.test(text);

/** Foods that are usually written down because of an allergy. */
const ALLERGY_FOODS = /\b(?:(?:pea)?nuts?|shellfish|sesame)\b/i;

/** A dislike such as "mushrooms" may be shared; one that reads like a health note ("gluten, coeliac", "no nuts") may not. */
export const plainDislike = (text: string): boolean => plainLine(text) && !ALLERGY_FOODS.test(text);
