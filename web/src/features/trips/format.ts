import { useEffect, useState } from 'react';
import { differenceInCalendarDays, differenceInCalendarMonths, format, parseISO } from 'date-fns';
import type {
  IsoDate,
  TravelDocumentType,
  TravelDocumentView,
  TripBookingType,
  TripBudgetCategory,
  TripDeadline,
  TripPackingCategory,
  TripStatus,
  TripSummary,
} from '@homewick/shared';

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

/* ─────────────────────────────────── Dates ─────────────────────────────────── */

/** "Sat 24 Jul" */
export const dayLabel = (date: IsoDate): string => format(parseISO(date), 'EEE d MMM');
/** "Saturday 24 July" */
export const dayLabelLong = (date: IsoDate): string => format(parseISO(date), 'EEEE d MMMM');
/** "24 Jul 2027" */
export const dateLabel = (date: IsoDate): string => format(parseISO(date), 'd MMM yyyy');

/** "24–31 Jul 2027", "28 Jul – 4 Aug 2027", "24 Jul 2027". */
export function dateRange(start: IsoDate | null, end: IsoDate | null): string {
  if (!start) return 'No dates yet';
  const a = parseISO(start);
  const b = parseISO(end ?? start);
  if (!end || start === end) return format(a, 'EEE d MMM yyyy');
  if (a.getFullYear() !== b.getFullYear()) return `${format(a, 'd MMM yyyy')} – ${format(b, 'd MMM yyyy')}`;
  if (a.getMonth() !== b.getMonth()) return `${format(a, 'd MMM')} – ${format(b, 'd MMM yyyy')}`;
  return `${format(a, 'd')}–${format(b, 'd MMM yyyy')}`;
}

export const nightsLabel = (nights: number | null): string | null => (nights === null ? null : nights === 0 ? 'Day trip' : nights === 1 ? '1 night' : `${nights} nights`);

/** The big number and the words under it. */
export function countdown(trip: Pick<TripSummary, 'phase' | 'daysUntil' | 'dayNumber' | 'nights'>): { big: string; small: string } | null {
  if (trip.phase === 'now') return { big: `Day ${trip.dayNumber ?? 1}`, small: trip.nights ? `of ${trip.nights + 1} — you’re on holiday` : 'It’s today' };
  if (trip.phase !== 'upcoming' || trip.daysUntil === null) return null;
  if (trip.daysUntil === 1) return { big: '1', small: 'sleep to go' };
  return { big: String(trip.daysUntil), small: 'sleeps to go' };
}

/** "today", "tomorrow", "in 12 days", "3 days ago". */
export function inDays(days: number): string {
  if (days === 0) return 'today';
  if (days === 1) return 'tomorrow';
  if (days === -1) return 'yesterday';
  if (days < 0) return `${-days} days ago`;
  return `in ${days} days`;
}

/** How long a document has left: "2 years 3 months left", "5 months left", "12 days left", "Expired 3 days ago". */
export function timeLeft(expiry: IsoDate, today: IsoDate): string {
  const days = differenceInCalendarDays(parseISO(expiry), parseISO(today));
  if (days < 0) return days === -1 ? 'Expired yesterday' : `Expired ${-days} days ago`;
  if (days === 0) return 'Expires today';
  if (days < 60) return `${days} ${days === 1 ? 'day' : 'days'} left`;
  const months = differenceInCalendarMonths(parseISO(expiry), parseISO(today));
  if (months < 24) return `${months} months left`;
  const years = Math.floor(months / 12);
  const rest = months % 12;
  return rest ? `${years} years ${rest} ${rest === 1 ? 'month' : 'months'} left` : `${years} years left`;
}

/* ─────────────────────────────────── Money ─────────────────────────────────── */

/** "£412" / "£9.99" — pence only when there are some. */
export function money(amount: number): string {
  const rounded = Math.round(amount * 100) / 100;
  const whole = Number.isInteger(rounded);
  const text = Math.abs(rounded).toLocaleString('en-GB', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  return `${rounded < 0 ? '−' : ''}£${text}`;
}

/** An amount in another currency: "€58.50", or "58.50 XYZ" when the code is not one the browser knows. */
export function foreignMoney(amount: number, currency: string | null): string {
  if (!currency) return amount.toFixed(2);
  try {
    return new Intl.NumberFormat('en-GB', { style: 'currency', currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}

/** Read a typed amount ("1,200.50", "£45"). Null when blank; NaN when it is not a number. */
export function parseAmount(text: string): number | null {
  const cleaned = text.replace(/[£,\s]/g, '');
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
}

export function deadlineLine(d: TripDeadline): string {
  const when = d.daysLeft === null ? 'no date set' : d.daysLeft < 0 ? `was due ${inDays(d.daysLeft)}` : d.kind === 'balance' ? `due ${inDays(d.daysLeft)}` : inDays(d.daysLeft);
  return d.kind === 'balance' ? `${money(d.amount ?? 0)} to pay for ${d.title} — ${when}` : `Last day to cancel ${d.title} — ${when}`;
}

/* ────────────────────────────── Labels and emoji ───────────────────────────── */

export const STATUS_LABEL: Record<TripStatus, string> = { idea: 'Idea', planned: 'Planned', booked: 'Booked', done: 'Been' };

export const TRIP_EMOJI = ['🧳', '🏖️', '🏝️', '🏔️', '⛷️', '🏕️', '🏙️', '🎢', '🚗', '🚆', '✈️', '🛳️', '🏰', '🌍', '🎄', '🎉'];

export interface BookingTypeMeta {
  type: TripBookingType;
  emoji: string;
  label: string;
  /** What the provider is called for this kind of booking. */
  provider: string;
  providerHint: string;
}
export const BOOKING_TYPES: BookingTypeMeta[] = [
  { type: 'flight', emoji: '✈️', label: 'Flight', provider: 'Airline', providerHint: 'easyJet' },
  { type: 'accommodation', emoji: '🏨', label: 'Somewhere to stay', provider: 'Name', providerHint: 'Villa Sol' },
  { type: 'car-hire', emoji: '🚗', label: 'Car hire', provider: 'Hire company', providerHint: 'Sixt' },
  { type: 'train', emoji: '🚆', label: 'Train', provider: 'Train company', providerHint: 'Eurostar' },
  { type: 'ferry', emoji: '⛴️', label: 'Ferry', provider: 'Ferry company', providerHint: 'Brittany Ferries' },
  { type: 'transfer', emoji: '🚐', label: 'Transfer or parking', provider: 'Company', providerHint: 'Airport parking' },
  { type: 'activity', emoji: '🎟️', label: 'Activity or tickets', provider: 'Who with', providerHint: 'Zoomarine' },
  { type: 'insurance', emoji: '🛡️', label: 'Travel insurance', provider: 'Insurer', providerHint: 'Aviva' },
  { type: 'other', emoji: '📌', label: 'Something else', provider: 'Who with', providerHint: '' },
];
export const bookingMeta = (type: TripBookingType): BookingTypeMeta => BOOKING_TYPES.find((b) => b.type === type) ?? BOOKING_TYPES[BOOKING_TYPES.length - 1];

export const PACKING_CATEGORIES: { value: TripPackingCategory; label: string; emoji: string }[] = [
  { value: 'documents', label: 'Documents', emoji: '🛂' },
  { value: 'clothes', label: 'Clothes', emoji: '👕' },
  { value: 'toiletries', label: 'Toiletries', emoji: '🧴' },
  { value: 'health', label: 'Health', emoji: '💊' },
  { value: 'tech', label: 'Tech', emoji: '🔌' },
  { value: 'kids', label: 'Kids', emoji: '🧸' },
  { value: 'gear', label: 'Gear', emoji: '🎒' },
  { value: 'food', label: 'Food and drink', emoji: '🍎' },
  { value: 'other', label: 'Other', emoji: '📦' },
];

export const BUDGET_CATEGORIES: { value: TripBudgetCategory; label: string; emoji: string }[] = [
  { value: 'travel', label: 'Travel', emoji: '✈️' },
  { value: 'accommodation', label: 'Accommodation', emoji: '🏨' },
  { value: 'food', label: 'Food and drink', emoji: '🍽️' },
  { value: 'activities', label: 'Activities', emoji: '🎟️' },
  { value: 'spending', label: 'Spending money', emoji: '👛' },
  { value: 'other', label: 'Other', emoji: '📦' },
];
export const budgetMeta = (category: TripBudgetCategory) => BUDGET_CATEGORIES.find((c) => c.value === category) ?? BUDGET_CATEGORIES[BUDGET_CATEGORIES.length - 1];

export const DOCUMENT_TYPES: { value: TravelDocumentType; label: string; emoji: string }[] = [
  { value: 'passport', label: 'Passport', emoji: '🛂' },
  { value: 'ghic', label: 'GHIC or EHIC', emoji: '🏥' },
  { value: 'driving-licence', label: 'Driving licence', emoji: '🚗' },
  { value: 'visa', label: 'Visa or travel authorisation', emoji: '📄' },
  { value: 'other', label: 'Something else', emoji: '🪪' },
];

export function documentName(doc: Pick<TravelDocumentView, 'type' | 'label' | 'country'>): string {
  const meta = DOCUMENT_TYPES.find((d) => d.value === doc.type);
  if (doc.type === 'visa' || doc.type === 'other') return doc.label || meta?.label || 'Document';
  if (doc.type === 'passport' && doc.country && doc.country !== 'United Kingdom') return `Passport (${doc.country})`;
  return doc.type === 'ghic' ? 'GHIC' : (meta?.label ?? 'Document');
}

/** The host of a link, for showing where it goes: "slideandsplash.com". */
export function linkHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

/* ─────────────────────────────────── Time zones ─────────────────────────────── */

/**
 * The short list of time zones offered for a trip ("Day 2" and today's plan follow the date
 * where the trip is). Blank = the same as home. Any other zone already saved is kept.
 */
export const TRIP_TIME_ZONES: { value: string; label: string }[] = [
  { value: 'Europe/London', label: 'UK, Ireland, Portugal, Canaries (GMT)' },
  { value: 'Europe/Paris', label: 'Most of Europe — France, Spain, Italy (CET)' },
  { value: 'Europe/Athens', label: 'Greece, Cyprus, Bulgaria (EET)' },
  { value: 'Europe/Istanbul', label: 'Turkey' },
  { value: 'Africa/Cairo', label: 'Egypt' },
  { value: 'Asia/Dubai', label: 'Dubai, Oman' },
  { value: 'Indian/Maldives', label: 'Maldives' },
  { value: 'Asia/Kolkata', label: 'India, Sri Lanka' },
  { value: 'Asia/Bangkok', label: 'Thailand, Vietnam, Bali' },
  { value: 'Asia/Singapore', label: 'Singapore, Malaysia' },
  { value: 'Asia/Tokyo', label: 'Japan' },
  { value: 'Australia/Sydney', label: 'Sydney, Melbourne' },
  { value: 'Pacific/Auckland', label: 'New Zealand' },
  { value: 'America/New_York', label: 'New York, Florida (US Eastern)' },
  { value: 'America/Chicago', label: 'Chicago, Texas (US Central)' },
  { value: 'America/Denver', label: 'Colorado (US Mountain)' },
  { value: 'America/Los_Angeles', label: 'California, Las Vegas (US Pacific)' },
  { value: 'America/Cancun', label: 'Cancún, Mexico' },
  { value: 'America/Barbados', label: 'Caribbean' },
];
