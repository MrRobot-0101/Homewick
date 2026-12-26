import type { LocalEventStatus } from '@homewick/shared';
import { addDays, isIsoDate, localDate, localTime, zonedToUtc } from '../../../core/util.js';
import { decodeEntities, htmlToText, MAX_URL_LENGTH, truncate } from '../text.js';
import type { SourcedEvent } from '../sources/types.js';
import { findTown, statusFromTitle, stripVenueSuffix } from './model.js';

/** One source's event in Homewick's terms: UTC instants plus household-local dates and times. */
export interface NormalEvent {
  sourceEventId: string;
  title: string;
  description: string;
  allDay: boolean;
  startUtc: string;
  endUtc: string | null;
  startDate: string;
  /** Inclusive last local day. */
  endDate: string;
  startTime: string | null;
  endTime: string | null;
  venue: string;
  address: string;
  town: string;
  postcode: string;
  latitude: number | null;
  longitude: number | null;
  url: string;
  bookingUrl: string | null;
  imageUrl: string | null;
  priceMin: number | null;
  priceMax: number | null;
  currency: string;
  free: boolean | null;
  priceText: string | null;
  status: LocalEventStatus;
  tags: string[];
  organiser: string | null;
  /** Only present when the source gives one (kept out otherwise, so stored listings hash as before). */
  ageMin?: number;
  /* Classes and sessions; present only for those. */
  session?: boolean;
  publisherCredit?: { name: string; url: string; licenceUrl: string };
  times?: string[];
}

const LOCAL_DT = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const OFFSET_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i;
const POSTCODE = /\b([A-Z]{1,2}\d[A-Z\d]?)\s*(\d[A-Z]{2})\b/i;

function validTz(tz: string | null | undefined, fallback: string): string {
  if (!tz) return fallback;
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

/** A year no real listing has is a placeholder ("9999-12-31"), and date sums cannot be done on it. */
const plausibleYear = (date: string): boolean => /^(19[7-9]|2[01])\d/.test(date);

/** A source time → UTC instant plus local date/time, or null when unusable. */
export function parseWhen(value: string, tz: string): { utc: Date; date: string; time: string } | null {
  const v = value.trim();
  if (OFFSET_DT.test(v)) {
    const d = new Date(v);
    if (Number.isNaN(d.getTime()) || !plausibleYear(v)) return null;
    return { utc: d, date: localDate(tz, d), time: localTime(tz, d) };
  }
  const m = LOCAL_DT.exec(v);
  if (m) {
    const [, date, hh, mm] = m;
    if (!plausibleYear(date) || addDays(date, 0) !== date || Number(hh) > 23 || Number(mm) > 59) return null;
    const utc = zonedToUtc(tz, date, `${hh}:${mm}`);
    return { utc, date, time: `${hh}:${mm}` };
  }
  return null;
}

const cleanText = (s: string | null | undefined, max: number): string => truncate(htmlToText(decodeEntities(s ?? '')).replace(/\s+/g, ' ').trim(), max);
const cleanUrl = (s: string | null | undefined): string | null => {
  const v = (s ?? '').trim();
  if (v.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(v)) return null;
  try {
    const url = new URL(v).toString();
    return url.length > MAX_URL_LENGTH ? null : url;
  } catch {
    return null;
  }
};
const num = (n: number | null | undefined): number | null => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null);

/**
 * Validate and normalise one sourced event. Returns null (and the reason) when it cannot be used:
 * no title, no official link, or a date that cannot be read. Nothing is guessed.
 */
export function normaliseEvent(e: SourcedEvent, householdTz: string): { event: NormalEvent | null; reason?: string } {
  const tz = validTz(e.timezone, householdTz);
  const rawTitle = cleanText(e.title, 200);
  if (!rawTitle) return { event: null, reason: 'no title' };
  const url = cleanUrl(e.url);
  if (!url) return { event: null, reason: 'no link' };
  const fromTitle = statusFromTitle(rawTitle);
  const title = stripVenueSuffix(fromTitle.title || rawTitle, e.venue ? cleanText(e.venue, 200) : null);

  let allDay = e.allDay;
  let startUtc: Date;
  let endUtc: Date | null = null;
  let startDate: string;
  let endDate: string;
  let startTime: string | null = null;
  let endTime: string | null = null;

  if (allDay || isIsoDate(e.start.trim())) {
    allDay = true;
    const s = e.start.trim().slice(0, 10);
    if (!isIsoDate(s) || !plausibleYear(s) || addDays(s, 0) !== s) return { event: null, reason: 'bad date' };
    let last = (e.end ?? '').trim().slice(0, 10);
    // A placeholder end (31 December 9999, meaning "no end") is left out, like any other end that cannot be used.
    if (!isIsoDate(last) || !plausibleYear(last) || addDays(last, 0) !== last || last < s) last = s;
    startDate = s;
    endDate = last;
    startUtc = zonedToUtc(tz, s, '00:00');
    endUtc = zonedToUtc(tz, addDays(last, 1), '00:00');
  } else {
    const start = parseWhen(e.start, tz);
    if (!start) return { event: null, reason: 'bad date' };
    startUtc = start.utc;
    startDate = start.date;
    startTime = start.time;
    endDate = start.date;
    const end = e.end ? parseWhen(e.end, tz) : null;
    if (end && end.utc.getTime() > start.utc.getTime()) {
      endUtc = end.utc;
      endDate = end.date;
      endTime = end.time;
      // An end at local midnight belongs to the day before. So does an evening that runs into the small hours.
      const overnight = end.date === addDays(start.date, 1) && end.time <= '06:00' && end.utc.getTime() - start.utc.getTime() < 86_400_000;
      if (overnight) endDate = start.date;
      else if (end.time === '00:00' && end.date > start.date) endDate = addDays(end.date, -1);
    }
  }

  const address = cleanText(e.address, 300);
  const venue = cleanText(e.venue, 160);
  const town = cleanText(e.town, 80) || findTown(address, venue)?.name || '';
  const postcode = (cleanText(e.postcode, 12) || POSTCODE.exec(address)?.[0] || '').toUpperCase().replace(/\s+/, ' ');
  const lat = typeof e.latitude === 'number' && Number.isFinite(e.latitude) && Math.abs(e.latitude) <= 90 ? e.latitude : null;
  const lon = typeof e.longitude === 'number' && Number.isFinite(e.longitude) && Math.abs(e.longitude) <= 180 ? e.longitude : null;
  let priceMin = num(e.priceMin);
  let priceMax = num(e.priceMax);
  if (priceMin !== null && priceMax !== null && priceMax < priceMin) [priceMin, priceMax] = [priceMax, priceMin];

  return {
    event: {
      sourceEventId: String(e.sourceEventId).slice(0, 300),
      title,
      description: cleanText(e.description, 2000),
      allDay,
      startUtc: startUtc.toISOString(),
      endUtc: endUtc ? endUtc.toISOString() : null,
      startDate,
      endDate,
      startTime,
      endTime,
      venue,
      address,
      town,
      postcode,
      latitude: lat !== null && lon !== null ? lat : null,
      longitude: lat !== null && lon !== null ? lon : null,
      url,
      bookingUrl: cleanUrl(e.bookingUrl),
      imageUrl: cleanUrl(e.imageUrl),
      priceMin,
      priceMax,
      currency: (e.currency ?? 'GBP').toUpperCase().slice(0, 3) || 'GBP',
      free: typeof e.free === 'boolean' ? e.free : null,
      priceText: e.priceText ? cleanText(e.priceText, 200) || null : null,
      // A status word in the title counts when the source only says "scheduled"; otherwise the source's status stands.
      status: (e.status && e.status !== 'scheduled' ? e.status : fromTitle.status) ?? 'scheduled',
      tags: (e.tags ?? []).map((t) => cleanText(t, 60)).filter(Boolean).slice(0, 20),
      organiser: e.organiser ? cleanText(e.organiser, 120) || null : null,
      ...(Number.isInteger(e.ageMin) && e.ageMin! >= 0 && e.ageMin! <= 21 ? { ageMin: e.ageMin! } : {}),
      ...(e.session ? { session: true } : {}),
      ...(e.publisherCredit ? { publisherCredit: e.publisherCredit } : {}),
      ...(e.times?.length ? { times: e.times.filter((t) => /^\d{2}:\d{2}$/.test(t)).slice(0, 40) } : {}),
    },
  };
}

/** Prices in a piece of text: "£12.50", "£10 - £15", "Free". */
export function pricesFromText(text: string): { min: number | null; max: number | null; free: boolean } {
  const amounts = [...text.matchAll(/£\s?(\d{1,4}(?:[.,]\d{2})?)/g)].map((m) => Number(m[1].replace(',', '.'))).filter((n) => Number.isFinite(n));
  const free = amounts.length === 0 && /\bfree\b/i.test(text) && !/free parking/i.test(text);
  return { min: amounts.length ? Math.min(...amounts) : free ? 0 : null, max: amounts.length ? Math.max(...amounts) : free ? 0 : null, free };
}
