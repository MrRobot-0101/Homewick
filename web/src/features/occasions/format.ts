import { useEffect, useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import type { BucketCategory, BucketListItem, BucketSeason, GiftRecipient, GiftStatus, ID, IsoDate, OccasionView, WishlistWant } from '@homewick/shared';
import { useMembers } from '../../lib/hooks';
import { usePeople } from './api';
import { parseTypedNumber } from '../../lib/typedNumber';

export const iso = (d: Date): IsoDate => format(d, 'yyyy-MM-dd');
export const isDate = (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseISO(value).getTime());

/** Today's date, kept fresh across midnight and when the app comes back to the foreground. */
export function useToday(): IsoDate {
  const [today, setToday] = useState(() => iso(new Date()));
  useEffect(() => {
    const check = () => setToday(iso(new Date()));
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);
  return today;
}

/** "£55" / "£12.50" — pence only when there are some. */
export function pounds(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Number.isInteger(rounded);
  const text = Math.abs(rounded).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  return `${rounded < 0 ? '−' : ''}£${text}`;
}

/** What someone typed in a money box → pounds, null for empty, undefined for nonsense. */
export function parseMoney(text: string): number | null | undefined {
  const n = parseTypedNumber(text);
  if (n === null) return null;
  // Not below nothing, and no more than pounds and pence.
  return n >= 0 && Math.round(n * 100) / 100 === n ? n : undefined;
}

export const longDate = (date: IsoDate): string => format(parseISO(date), 'EEEE d MMMM');
export const mediumDate = (date: IsoDate): string => format(parseISO(date), 'EEE d MMM');
export const fullDate = (date: IsoDate): string => format(parseISO(date), 'd MMMM yyyy');
export const dayMonth = (date: IsoDate): string => format(parseISO(date), 'd MMMM');

/** "Today", "Tomorrow", "In 8 days", "In 3 weeks", "In 4 months". */
export function countdown(days: number): string {
  if (days <= 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days < 21) return `In ${days} days`;
  if (days < 70) return `In ${Math.round(days / 7)} weeks`;
  return `In ${Math.round(days / 30.4)} months`;
}

/** The big number and its unit for a countdown tile: 8 "days", 3 "weeks". */
export function countdownParts(days: number): { value: string; unit: string } {
  if (days <= 0) return { value: '🎉', unit: 'today' };
  if (days === 1) return { value: '1', unit: 'day' };
  if (days < 100) return { value: String(days), unit: 'days' };
  return { value: String(Math.round(days / 30.4)), unit: 'months' };
}

/** "21 days before", "On the day". */
export function reminderLabel(days: number): string {
  if (days === 0) return 'On the day';
  if (days === 1) return 'The day before';
  if (days % 7 === 0) return days === 7 ? 'A week before' : `${days / 7} weeks before`;
  return `${days} days before`;
}

export const REMINDER_CHOICES = [42, 28, 21, 14, 7, 3, 1, 0];

/* ───────────────────────────────── Presents ────────────────────────────────── */

export const STATUS: Record<GiftStatus, { label: string; emoji: string; next: GiftStatus | null; nextLabel: string | null }> = {
  idea: { label: 'Idea', emoji: '💡', next: 'bought', nextLabel: 'Bought it' },
  bought: { label: 'Bought', emoji: '🛍️', next: 'wrapped', nextLabel: 'Wrapped' },
  wrapped: { label: 'Wrapped', emoji: '🎁', next: 'given', nextLabel: 'Given' },
  given: { label: 'Given', emoji: '✅', next: null, nextLabel: null },
};
export const STATUS_ORDER: GiftStatus[] = ['idea', 'bought', 'wrapped', 'given'];

export const recipientKey = (r: GiftRecipient): string => `${r.type}:${r.id}`;
export const parseRecipient = (key: string): GiftRecipient | null => {
  const [type, ...rest] = key.split(':');
  const id = rest.join(':');
  return (type === 'member' || type === 'person') && id ? { type, id } : null;
};

/** Names for members and added people alike. */
export function useRecipientNames(): (r: GiftRecipient) => string {
  const members = useMembers();
  const people = usePeople().data;
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const m of members) names.set(`member:${m.id}`, m.name);
    for (const p of people ?? []) names.set(`person:${p.id}`, p.name);
    return (r: GiftRecipient) => names.get(recipientKey(r)) ?? 'Someone';
  }, [members, people]);
}

/**
 * "Sam's birthday" reads better as "Your birthday" to Sam. "Our wedding anniversary" is Kate and Tom's: anyone else
 * (the children) sees "Kate and Tom's wedding anniversary". Only the words shown change, never the saved title.
 */
export function occasionTitle(o: Pick<OccasionView, 'kind' | 'title' | 'memberIds'>, meId: ID | null | undefined, names?: Map<ID, string>): string {
  if (o.kind === 'birthday' && meId && o.memberIds.length === 1 && o.memberIds[0] === meId) return 'Your birthday';
  if (names && /^our\s/i.test(o.title) && o.memberIds.length > 0 && !(meId && o.memberIds.includes(meId))) {
    const who = o.memberIds.map((id) => names.get(id)).filter((n): n is string => !!n);
    if (who.length === o.memberIds.length) {
      const list = who.length === 1 ? who[0] : `${who.slice(0, -1).join(', ')} and ${who[who.length - 1]}`;
      return `${list}'s ${o.title.slice(4)}`;
    }
  }
  return o.title;
}

/** occasionTitle for the signed-in person, with the family's names to hand. */
export function useOccasionTitle(meId: ID | null | undefined): (o: Pick<OccasionView, 'kind' | 'title' | 'memberIds'>) => string {
  const members = useMembers();
  const names = useMemo(() => new Map(members.map((m) => [m.id, m.name])), [members]);
  return (o) => occasionTitle(o, meId, names);
}

/* ───────────────────────────────── Wishlists ───────────────────────────────── */

export const WANT: Record<WishlistWant, { label: string; hearts: string }> = {
  1: { label: 'Would be nice', hearts: '♥' },
  2: { label: 'Would love it', hearts: '♥♥' },
  3: { label: 'Top of the list', hearts: '♥♥♥' },
};

/* ──────────────────────────────── Bucket list ──────────────────────────────── */

export const BUCKET_CATEGORIES: { value: BucketCategory; label: string; emoji: string }[] = [
  { value: 'adventure', label: 'Adventure', emoji: '🧗' },
  { value: 'days-out', label: 'Days out', emoji: '🎡' },
  { value: 'travel', label: 'Travel', emoji: '✈️' },
  { value: 'outdoors', label: 'Outdoors', emoji: '🏕️' },
  { value: 'food', label: 'Food', emoji: '🍕' },
  { value: 'make', label: 'Make and do', emoji: '🎨' },
  { value: 'learn', label: 'Learn', emoji: '🎓' },
  { value: 'at-home', label: 'At home', emoji: '🏡' },
  { value: 'other', label: 'Something else', emoji: '⭐' },
];
export const bucketCategory = (value: BucketCategory) => BUCKET_CATEGORIES.find((c) => c.value === value) ?? BUCKET_CATEGORIES[BUCKET_CATEGORIES.length - 1];

export const SEASONS: { value: BucketSeason; label: string; emoji: string }[] = [
  { value: 'spring', label: 'Spring', emoji: '🌷' },
  { value: 'summer', label: 'Summer', emoji: '☀️' },
  { value: 'autumn', label: 'Autumn', emoji: '🍂' },
  { value: 'winter', label: 'Winter', emoji: '❄️' },
];

/** "Sat 19 Dec" / "Summer 2027" / null. */
export function bucketTarget(b: Pick<BucketListItem, 'targetDate' | 'targetSeason' | 'targetYear'>): string | null {
  if (b.targetDate) return format(parseISO(b.targetDate), 'EEE d MMM yyyy');
  const season = SEASONS.find((s) => s.value === b.targetSeason);
  if (season) return b.targetYear ? `${season.label} ${b.targetYear}` : season.label;
  return b.targetYear ? String(b.targetYear) : null;
}

/** About you and nobody else (your birthday, Mother's Day when you are Mum): nothing about its presents is shown to you. */
export const onlyAboutMe = (o: Pick<OccasionView, 'forEveryone' | 'memberIds' | 'personIds'>, meId: string | null | undefined): boolean =>
  Boolean(meId) && !o.forEveryone && o.personIds.length === 0 && o.memberIds.length === 1 && o.memberIds[0] === meId;
