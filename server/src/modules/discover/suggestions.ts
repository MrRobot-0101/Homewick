import type {
  Deal,
  HouseholdSettings,
  IsoDate,
  Member,
  NearbyEvent,
  NearbyEventCategory,
  Suggestion,
  SuggestionAudience,
  SuggestionFocus,
  SuggestionKind,
  WeatherDay,
  WeatherForecast,
} from '@homewick/shared';
import { addDays, localDate, localParts, weekday } from '../../core/util.js';
import { CATALOGUE, UK_GETAWAYS, type Getaway, type IdeaTemplate } from './catalogue.js';
import type { DayInfo } from './days.js';
import { encodePart, formatMoney, hash, normaliseKey, plusEncode, truncate } from './text.js';
import { haversineKm } from './ticketmaster.js';

/**
 * The rules engine behind "what shall we do?".
 *
 * It is a pure function of its input (no I/O, no clock), so the same
 * household state always yields the same suggestions with the same ids.
 */

export interface EngineInput {
  now: Date;
  timezone: string;
  /** Consecutive days starting today. Ideas use the first two weeks; nights away look across all of them. */
  days: DayInfo[];
  /** Null (or `available: false`) when there is no forecast. */
  weather: WeatherForecast | null;
  settings: Pick<HouseholdSettings, 'locationName' | 'latitude' | 'longitude' | 'interests' | 'country' | 'timeFormat' | 'units'>;
  members: Pick<Member, 'role' | 'birthday'>[];
  events: NearbyEvent[];
  deals: Deal[];
  /** Suggestion ids the household has dismissed. */
  dismissed: ReadonlySet<string>;
  /** Restrict to one audience (suggestions for "anyone" always qualify). */
  audience?: SuggestionAudience | null;
  focus?: SuggestionFocus;
  boosts?: Record<string, number>;
}

/** How far ahead dated ideas are placed. */
export const IDEA_HORIZON_DAYS = 14;
/** How far ahead to look for a free weekend for a night away. */
export const WEEKEND_HORIZON_DAYS = 42;
/** How far ahead nearby events are considered worth suggesting. */
export const EVENT_HORIZON_DAYS = 28;

const MIN_SUGGESTIONS = 8;
const MAX_SUGGESTIONS = 14;
const KIND_CAPS: Record<SuggestionKind, number> = {
  'day-out': 5,
  'at-home': 2,
  evening: 3,
  'night-away': 2,
  event: 3,
  deal: 3,
};

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/* ─────────────────────────────── Small helpers ─────────────────────────── */

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const capitalise = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const dayNumber = (date: IsoDate) => Number(date.slice(8, 10));
const monthNumber = (date: IsoDate) => Number(date.slice(5, 7));

function daysBetween(a: IsoDate, b: IsoDate): number {
  const ms = (d: IsoDate) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
  return Math.round((ms(b) - ms(a)) / 86_400_000);
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "today", "tomorrow", "Saturday" (this week) or "Saturday 19th" (further out; month added when it differs). */
export function dayLabel(date: IsoDate, today: IsoDate): string {
  const diff = daysBetween(today, date);
  if (diff === 0) return 'today';
  if (diff === 1) return 'tomorrow';
  const name = WEEKDAYS[weekday(date)];
  if (diff >= 2 && diff <= 6) return name;
  const month = monthNumber(date) !== monthNumber(today) ? ` ${MONTHS[monthNumber(date) - 1]}` : '';
  return `${name} ${ordinal(dayNumber(date))}${month}`;
}

const onLabel = (date: IsoDate, today: IsoDate): string => {
  const label = dayLabel(date, today);
  return label === 'today' || label === 'tomorrow' ? label : `on ${label}`;
};

function eveningLabel(date: IsoDate, today: IsoDate): string {
  const diff = daysBetween(today, date);
  if (diff === 0) return 'this evening';
  if (diff === 1) return 'tomorrow evening';
  if (diff >= 2 && diff <= 6) return `${WEEKDAYS[weekday(date)]} evening`;
  return `the evening of ${dayLabel(date, today)}`;
}

/** "12–13 December", "31 January – 1 February". */
function rangeLabel(from: IsoDate, to: IsoDate): string {
  const fromMonth = MONTHS[monthNumber(from) - 1];
  const toMonth = MONTHS[monthNumber(to) - 1];
  if (fromMonth === toMonth) return `${dayNumber(from)}–${dayNumber(to)} ${toMonth}`;
  return `${dayNumber(from)} ${fromMonth} – ${dayNumber(to)} ${toMonth}`;
}

function listPhrase(parts: string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/** "Head, and clause" / "Head, clause and clause". */
function sentence(head: string, clauses: string[]): string {
  if (!clauses.length) return head;
  if (clauses.length === 1) return `${head}, and ${clauses[0]}`;
  return `${head}, ${listPhrase(clauses)}`;
}

function inWindow(date: IsoDate, window: { from: string; to: string }): boolean {
  const md = date.slice(5);
  return window.from <= window.to ? md >= window.from && md <= window.to : md >= window.from || md <= window.to;
}

function ageOn(birthday: IsoDate, today: IsoDate): number {
  let age = Number(today.slice(0, 4)) - Number(birthday.slice(0, 4));
  if (today.slice(5) < birthday.slice(5)) age -= 1;
  return age;
}

function mapsLink(query: string, locationName: string): string {
  const where = locationName.trim() ? `${query} near ${locationName.trim()}` : `${query} near me`;
  return `https://www.google.com/maps/search/?api=1&query=${plusEncode(where)}`;
}

/* ──────────────────────────────── Interests ────────────────────────────── */

const STOP_WORDS = new Set(['and', 'the', 'for', 'with', 'out', 'our', 'days', 'day', 'going', 'trips', 'trip', 'things', 'stuff', 'new']);

/**
 * A deliberately small stemmer so "walks", "walking" and "walk" (or "castles"
 * and "castle") meet in the middle, while "music" and "musicals" stay apart.
 */
export function stem(word: string): string {
  let w = word.toLowerCase().replace(/['’]s$/, '');
  if (w.length > 4 && w.endsWith('ies')) w = `${w.slice(0, -3)}y`;
  else if (w.length > 4 && /(?:ch|sh|x|zz|ss)es$/.test(w)) w = w.slice(0, -2);
  else if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
  if (w.length >= 6 && w.endsWith('ing')) w = w.slice(0, -3);
  if (w.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(w) && !/(?:ll|ss|ff)$/.test(w)) w = w.slice(0, -1); // swimm → swim, quizz → quiz
  if (w.length > 3 && w.endsWith('e')) w = w.slice(0, -1);
  if (w.length > 3 && w.endsWith('y')) w = `${w.slice(0, -1)}i`;
  return w;
}

export function wordsOf(text: string): string[] {
  return normaliseKey(text)
    .split(' ')
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w))
    .map(stem);
}

interface Interest {
  label: string;
  words: string[];
}

interface InterestHit {
  bonus: number;
  /** The household's own wording of the first matching interest. */
  label: string | null;
}

function matchInterests(interests: Interest[], keywords: string[], freeText = ''): InterestHit {
  if (!interests.length) return { bonus: 0, label: null };
  const keywordWords = new Set(keywords.flatMap(wordsOf));
  const textWords = freeText ? new Set(wordsOf(freeText)) : null;
  const hits: string[] = [];
  for (const interest of interests) {
    const hit = interest.words.some((w) => keywordWords.has(w) || Boolean(textWords && w.length >= 4 && textWords.has(w)));
    if (hit) hits.push(interest.label);
  }
  if (!hits.length) return { bonus: 0, label: null };
  return { bonus: Math.min(24, 14 + 5 * (hits.length - 1)), label: hits[0] };
}

/* ───────────────────────────────── Weather ─────────────────────────────── */

interface Wx {
  raw: WeatherDay;
  /** Daytime high in °C whatever the display units. */
  tempC: number;
  /** Daytime high as the household reads it. */
  shown: number;
  windKmh: number;
  wet: boolean;
  heavy: boolean;
  snow: boolean;
  /** Dry and pleasant enough to plan a day around. */
  good: boolean;
  clear: boolean;
}

function analyseWeather(day: WeatherDay, units: 'metric' | 'imperial'): Wx {
  const tempC = units === 'imperial' ? ((day.tempMax - 32) * 5) / 9 : day.tempMax;
  const windKmh = units === 'imperial' ? day.windSpeedMax * 1.609344 : day.windSpeedMax;
  const c = day.condition;
  const chance = day.precipitationChance;
  const heavy = c === 'heavy-rain' || c === 'thunder';
  const snow = c === 'snow';
  const wet =
    heavy || snow || c === 'rain' || c === 'sleet' || (chance !== null && chance >= 60) || (c === 'drizzle' && (chance === null || chance >= 40)) || day.outdoorScore < 30;
  return {
    raw: day,
    tempC,
    shown: Math.round(day.tempMax),
    windKmh,
    wet,
    heavy,
    snow,
    good: !wet && day.outdoorScore >= 60,
    clear: (c === 'clear' || c === 'partly-cloudy') && chance !== null && chance < 30,
  };
}

function dryLead(wx: Wx): string {
  if (!wx.good) return `Mostly dry and ${wx.shown}°`;
  const word = wx.raw.condition === 'clear' ? 'Sunny' : wx.raw.condition === 'partly-cloudy' ? 'Bright' : 'Dry';
  return `${word} and ${wx.shown}°`;
}

function wetLead(wx: Wx): string {
  switch (wx.raw.condition) {
    case 'heavy-rain':
      return 'Heavy rain forecast';
    case 'rain':
      return 'Rain forecast';
    case 'drizzle':
      return 'Drizzle forecast';
    case 'snow':
      return 'Snow forecast';
    case 'sleet':
      return 'Sleet forecast';
    case 'thunder':
      return 'Thunderstorms forecast';
    default:
      return wx.raw.precipitationChance !== null && wx.raw.precipitationChance >= 60 ? 'Showers likely' : wx.windKmh >= 45 ? 'Wild and windy' : 'Grim weather forecast';
  }
}

/* ───────────────────────────────── Context ─────────────────────────────── */

interface Ctx {
  input: EngineInput;
  today: IsoDate;
  /** Local hour of day as a decimal (14.5 = 14:30). */
  hour: number;
  ideaDays: DayInfo[];
  dayByDate: Map<IsoDate, DayInfo>;
  wx: Map<IsoDate, Wx>;
  interests: Interest[];
  hasKids: boolean;
  /** Two or more grown-ups: only then are "just the two of you" ideas offered. */
  couple: boolean;
  kidAges: number[];
  locationName: string;
  /** Upcoming events (not started yet), soonest first. */
  events: NearbyEvent[];
  /** Deals that have not expired or gone stale. */
  deals: Deal[];
}

interface Candidate {
  suggestion: Suggestion;
  /** Shared themes: a second suggestion on the same theme is marked down. */
  topics: string[];
  /** Deals this suggestion carries; a deal is only ever shown once. */
  claims: string[];
}

function buildContext(input: EngineInput): Ctx {
  const today = input.days[0]?.date ?? localDate(input.timezone, input.now);
  const parts = localParts(input.timezone, input.now);
  const wx = new Map<IsoDate, Wx>();
  if (input.weather?.available) {
    for (const day of input.weather.daily ?? []) wx.set(day.date, analyseWeather(day, input.weather.units));
  }
  const interests: Interest[] = (input.settings.interests ?? [])
    .map((raw) => String(raw).trim())
    .filter(Boolean)
    .map((label) => ({ label, words: wordsOf(label) }))
    .filter((i) => i.words.length > 0);
  const children = input.members.filter((m) => m.role === 'child');
  const nowMs = input.now.getTime();
  const eventLimit = addDays(today, EVENT_HORIZON_DAYS);
  const staleBefore = nowMs - 120 * 86_400_000;
  return {
    input,
    today,
    hour: parts.hour + parts.minute / 60,
    ideaDays: input.days.slice(0, IDEA_HORIZON_DAYS),
    dayByDate: new Map(input.days.map((d) => [d.date, d])),
    wx,
    interests,
    hasKids: children.length > 0,
    couple: input.members.filter((m) => m.role !== 'child').length >= 2,
    kidAges: children.filter((m) => m.birthday).map((m) => ageOn(m.birthday!, today)),
    locationName: (input.settings.locationName ?? '').trim(),
    events: input.events
      .filter((e) => new Date(e.start).getTime() > nowMs && e.date >= today && e.date <= eventLimit)
      .sort((a, b) => a.start.localeCompare(b.start)),
    deals: input.deals.filter((d) => {
      if (d.expiresAt && new Date(d.expiresAt).getTime() < nowMs) return false;
      if (d.publishedAt && new Date(d.publishedAt).getTime() < staleBefore) return false;
      return true;
    }),
  };
}

const audienceMatches = (audience: SuggestionAudience, filter: SuggestionAudience | null | undefined): boolean =>
  !filter || audience === filter || audience === 'anyone';

function suitsHousehold(t: IdeaTemplate, ctx: Ctx): boolean {
  if (t.audience === 'kids' && !ctx.hasKids) return false;
  if (t.audience === 'couple' && !ctx.couple) return false;
  if (t.kidsAge) {
    if (!ctx.hasKids) return t.audience === 'anyone';
    if (ctx.kidAges.length && !ctx.kidAges.some((age) => age >= t.kidsAge![0] && age <= t.kidsAge![1])) return false;
  }
  return true;
}

function inSeason(t: IdeaTemplate, date: IsoDate): boolean {
  if (t.months && !t.months.includes(monthNumber(date))) return false;
  if (t.window && !inWindow(date, t.window)) return false;
  return true;
}

function templateLinks(t: IdeaTemplate, ctx: Ctx): { label: string; url: string }[] {
  const links: { label: string; url: string }[] = [];
  if (t.mapQuery) links.push({ label: 'Find one nearby on Google Maps', url: mapsLink(t.mapQuery, ctx.locationName) });
  if (t.links) links.push(...t.links);
  return links;
}

/** Most deal titles already quote their price; only add it when they do not. */
const quotesPrice = (title: string): boolean => /[£€$]\s?\d/.test(title);

function dealLabel(deal: Deal): string {
  const price = deal.price !== null && !quotesPrice(deal.title) ? ` — ${formatMoney(deal.price, deal.currency)}` : '';
  return `${truncate(deal.title, 70)}${price}`;
}

function formatClock(iso: string, ctx: Ctx): string {
  const p = localParts(ctx.input.timezone, new Date(iso));
  if (ctx.input.settings.timeFormat === '12h') {
    const h = p.hour % 12 === 0 ? 12 : p.hour % 12;
    const mins = p.minute ? `:${String(p.minute).padStart(2, '0')}` : '';
    return `${h}${mins}${p.hour < 12 ? 'am' : 'pm'}`;
  }
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}

const localHourOf = (iso: string, ctx: Ctx): number => localParts(ctx.input.timezone, new Date(iso)).hour;
/** Events with no stated time come through as local midnight. */
const hasClockTime = (iso: string, ctx: Ctx): boolean => {
  const p = localParts(ctx.input.timezone, new Date(iso));
  return p.hour !== 0 || p.minute !== 0;
};

/* ───────────────────────────── Catalogue ideas ─────────────────────────── */

interface Placement {
  nearbyEventId: string | null;
  dealId: string | null;
  date: IsoDate;
  score: number;
  reason: string;
  links: { label: string; url: string }[];
  topics: string[];
}

function bankHolidayWeekend(day: DayInfo, ctx: Ctx): boolean {
  if (!day.isWeekend) return false;
  const dow = weekday(day.date);
  const friday = ctx.dayByDate.get(addDays(day.date, dow === 6 ? -1 : -2));
  const monday = ctx.dayByDate.get(addDays(day.date, dow === 6 ? 2 : 1));
  return Boolean(friday?.bankHoliday || monday?.bankHoliday);
}

/** Is the following day one nobody has to get up for? */
function dayOffTomorrow(day: DayInfo, ctx: Ctx): boolean {
  const next = ctx.dayByDate.get(addDays(day.date, 1));
  if (!next) return weekday(day.date) === 5 || weekday(day.date) === 6;
  return next.isWeekend || Boolean(next.bankHoliday);
}

/** Score one idea on one day, or null when the day does not suit it. */
function placeIdea(t: IdeaTemplate, day: DayInfo, ctx: Ctx, interest: InterestHit): Placement | null {
  const { today } = ctx;
  const ahead = daysBetween(today, day.date);
  const evening = t.time === 'evening';
  if (!inSeason(t, day.date)) return null;
  if (t.weekdays && !t.weekdays.includes(weekday(day.date))) return null;

  // Too late in the day to start it today?
  if (ahead === 0) {
    if (t.time === 'day' && ctx.hour >= 10) return null;
    if (t.time === 'half' && ctx.hour >= 14) return null;
    if (evening && ctx.hour >= 19) return null;
  }

  // Is the slot actually free?
  if (evening ? !day.eveningFree : !day.free) return null;
  // Christmas Day is for home: almost everywhere is shut, so no day out is suggested for it.
  if (day.date.slice(5) === '12-25') return null;

  const offDay = day.isWeekend || Boolean(day.bankHoliday);
  const schoolHolidayWeekday = !offDay && Boolean(day.schoolHoliday);
  if (!evening && !offDay) {
    // Ordinary weekdays are for school and work; school-holiday weekdays are for the children.
    if (!(schoolHolidayWeekday && ctx.hasKids && (t.audience === 'family' || t.audience === 'kids'))) return null;
  }

  const wx = ctx.wx.get(day.date) ?? null;
  const month = monthNumber(day.date);
  let score = t.base;
  let head: string | null = null;
  let forecastNote = '';
  const clauses: string[] = [];

  /* Weather */
  if (t.setting === 'outdoor') {
    if (wx) {
      if (t.minTemp !== undefined && wx.tempC < t.minTemp) return null;
      if (t.maxTemp !== undefined && wx.tempC > t.maxTemp) return null;
      if (t.needs === 'snow') {
        if (!wx.snow) return null;
        score += 10;
        head = `Snow forecast ${onLabel(day.date, today)}`;
      } else if (t.needs === 'rain') {
        if (!wx.wet || wx.heavy || wx.snow || wx.windKmh >= 45) return null;
        score += 8;
        head = `Wet but mild enough (${wx.shown}°) ${onLabel(day.date, today)}`;
      } else if (t.needs === 'wind') {
        if (wx.wet || wx.windKmh < 20 || wx.windKmh > 50) return null;
        score += 12;
        head = `Dry with a good breeze ${onLabel(day.date, today)}`;
      } else if (t.needs === 'clear') {
        if (wx.wet || !wx.clear) return null;
        score += 12;
        head = `Clear skies forecast ${evening ? eveningLabel(day.date, today) : onLabel(day.date, today)}`;
      } else {
        if (wx.wet) return null;
        score += wx.good ? 6 + (wx.raw.outdoorScore - 60) * 0.4 : (wx.raw.outdoorScore - 60) * 0.3;
        head = `${dryLead(wx)} ${onLabel(day.date, today)}`;
      }
    } else {
      // No forecast for this day: fall back on the calendar month.
      if (t.needs) return null;
      if (t.minTemp !== undefined && t.minTemp >= 17 && (month < 5 || month > 9)) return null;
      if (t.minTemp !== undefined && t.minTemp >= 12 && (month < 4 || month > 10)) return null;
      score += month >= 4 && month <= 9 ? -3 : -8;
      if (ctx.wx.size > 0) forecastNote = ' — worth a look at the forecast nearer the time';
    }
  } else if (!evening) {
    // Daytime indoor and at-home ideas come into their own when it is wet.
    if (wx) {
      if (wx.wet) {
        score += t.setting === 'indoor' ? 16 : 10;
        head = `${wetLead(wx)} ${onLabel(day.date, today).replace(/^on /, 'for ')}`;
      } else if (wx.good) {
        score -= t.setting === 'indoor' ? 10 : 14;
      } else {
        score += t.setting === 'indoor' ? 4 : 0;
        if (wx.tempC < 8) head = `Cold (${wx.shown}°) ${onLabel(day.date, today)}`;
      }
    } else if (t.setting === 'indoor' && (month >= 10 || month <= 3)) {
      score += 2;
    }
  } else if (wx && t.setting === 'home') {
    score += wx.wet ? 6 : wx.good && wx.tempC >= 18 ? -4 : 0;
  }

  /* What kind of day it is */
  if (evening) {
    const dow = weekday(day.date);
    if (dow === 5 || dow === 6) score += 8;
    else if (dayOffTomorrow(day, ctx)) score += 6;
    else {
      score -= dow === 0 ? 3 : 4;
      const schoolTomorrow = !ctx.dayByDate.get(addDays(day.date, 1))?.schoolHoliday;
      if ((t.audience === 'family' || t.audience === 'kids') && schoolTomorrow) score -= 4;
    }
    if (!head) {
      head = day.calendarKnown ? `${capitalise(eveningLabel(day.date, today))} is free` : `One for ${eveningLabel(day.date, today)}`;
    } else if (day.calendarKnown) {
      clauses.push('the evening is free');
    }
  } else {
    if (day.bankHoliday) {
      score += 12;
      clauses.push(`it's a bank holiday (${day.bankHoliday})`);
    } else if (bankHolidayWeekend(day, ctx)) {
      score += 12;
      clauses.push("it's a bank holiday weekend");
    } else if (day.isWeekend) {
      score += 8;
    }
    if (schoolHolidayWeekday) {
      score += 10;
      clauses.push(`the kids are off school (${day.schoolHoliday})`);
    } else if (day.schoolHoliday && offDay) {
      score += 2;
    }
    if (day.calendarKnown) {
      if (head) clauses.push('nobody has plans');
      else head = `Nobody has plans ${onLabel(day.date, today)}`;
    } else if (!head) {
      head = `One for ${dayLabel(day.date, today)}`;
    }
  }

  /* Household fit */
  if (t.audience === 'family' && !ctx.hasKids) score -= 6;
  score += interest.bonus;
  if (t.months || t.window) score += 5; // seasonal things are worth catching while they last
  if (t.window) clauses.push("it's the time of year for it");
  score -= Math.min(8, ahead * 0.6);

  /* Make it concrete with what is actually on, and any matching deal */
  const links = templateLinks(t, ctx);
  const topics: string[] = interest.label ? [`interest:${interest.label}`] : [];
  let tail = '';
  let nearbyEventId: string | null = null;
  let dealId: string | null = null;
  if (t.eventCategory) {
    topics.push(`category:${t.eventCategory}`);
    const showing = ctx.events.find(
      (e) => e.date === day.date && e.category === t.eventCategory && (!evening || !hasClockTime(e.start, ctx) || localHourOf(e.start, ctx) >= 17),
    );
    if (showing) {
      nearbyEventId = showing.id;
      score += 8;
      links.unshift({ label: `${truncate(showing.title, 50)}${showing.venue ? ` at ${showing.venue}` : ''}`, url: showing.url });
      tail = ` — ${showing.title} is on${showing.venue ? ` at ${showing.venue}` : ''}`;
    }
  }
  // A keyword match alone cannot establish that a deal applies to a particular show.
  if (!nearbyEventId && t.dealPattern) {
    // Night-away deals belong to the night-away suggestions, not to a day out or an evening.
    const deal = ctx.deals.find((d) => d.kind !== 'night-away' && t.dealPattern!.test(d.title));
    if (deal) {
      dealId = deal.id;
      score += 6;
      links.unshift({ label: dealLabel(deal), url: deal.url });
      topics.push(`deal:${deal.id}`);
      if (!tail) tail = ` — and there's a deal on: ${dealLabel(deal)}`;
    }
  }

  let reason = sentence(head ?? `One for ${dayLabel(day.date, today)}`, clauses) + (tail || forecastNote);
  if (interest.label) reason += `. A good match for your interest in ${interest.label}`;
  return { date: day.date, score, reason, links, topics, nearbyEventId, dealId };
}

/** For an idea with no suitable day in the next fortnight: keep it as an undated standby. */
function standbyIdea(t: IdeaTemplate, ctx: Ctx, interest: InterestHit): Candidate | null {
  if (!inSeason(t, ctx.today) || t.needs || t.weekdays) return null;
  const month = monthNumber(ctx.today);
  if (t.setting === 'outdoor' && t.minTemp !== undefined && t.minTemp >= 12 && (month < 4 || month > 10)) return null;
  const calendarKnown = ctx.ideaDays.some((d) => d.calendarKnown);
  const what = t.time === 'evening' ? 'evening' : t.time === 'day' ? 'day' : 'afternoon';
  let reason = calendarKnown
    ? `The next fortnight looks busy — one to keep up your sleeve for the next free ${what}`
    : `One to keep up your sleeve for a free ${what}`;
  if (interest.label) reason += `. A good match for your interest in ${interest.label}`;
  return {
    suggestion: {
      id: `idea-${t.key}`,
      kind: t.kind,
      audience: t.audience,
      title: t.title,
      description: t.description,
      reason,
      date: null,
      icon: t.icon,
      imageUrl: null,
      links: templateLinks(t, ctx),
      nearbyEventId: null,
      dealId: null,
      score: t.base - 16 + interest.bonus - (t.audience === 'family' && !ctx.hasKids ? 6 : 0),
      generatedBy: 'rules',
    },
    topics: [...(t.eventCategory ? [`category:${t.eventCategory}`] : []), ...(interest.label ? [`interest:${interest.label}`] : [])],
    claims: [],
  };
}

function ideaCandidates(ctx: Ctx): Candidate[] {
  const out: Candidate[] = [];
  for (const t of CATALOGUE) {
    if (ctx.input.focus === 'home' && t.kind !== 'at-home') continue;
    if (ctx.input.focus === 'shops' && !t.shop) continue;
    if (t.kind === 'night-away') continue; // handled by nightAwayCandidates
    if (!audienceMatches(t.audience, ctx.input.audience)) continue;
    if (ctx.input.dismissed.has(`idea-${t.key}`)) continue;
    if (!suitsHousehold(t, ctx)) continue;
    const interest = matchInterests(ctx.interests, t.keywords);
    const placements = ctx.ideaDays
      .map((day) => placeIdea(t, day, ctx, interest))
      .filter((p): p is Placement => p !== null)
      .sort((a, b) => b.score - a.score || a.date.localeCompare(b.date))
      .slice(0, 3);
    if (!placements.length) {
      const standby = standbyIdea(t, ctx, interest);
      if (standby) out.push(standby);
      continue;
    }
    for (const p of placements) {
      out.push({
        suggestion: {
          id: `idea-${t.key}`,
          kind: t.kind,
          audience: t.audience,
          title: t.title,
          description: t.description,
          reason: p.reason,
          date: p.date,
          icon: t.icon,
          imageUrl: null,
          links: p.links,
          nearbyEventId: p.nearbyEventId,
          dealId: p.dealId,
          score: p.score,
          generatedBy: 'rules',
        },
        topics: p.topics,
        claims: p.dealId ? [p.dealId] : [],
      });
    }
  }
  return out;
}

/* ─────────────────────────────── Nights away ───────────────────────────── */

interface Weekend {
  checkin: IsoDate;
  checkout: IsoDate;
  nights: number;
  /** Extra appeal: long weekends, kind forecasts, sensible notice. */
  bonus: number;
  longWeekend: string | null;
  looksDry: boolean;
  calendarKnown: boolean;
}

function freeWeekends(ctx: Ctx): Weekend[] {
  const out: Weekend[] = [];
  for (const sat of ctx.input.days.slice(0, WEEKEND_HORIZON_DAYS)) {
    if (weekday(sat.date) !== 6) continue;
    const ahead = daysBetween(ctx.today, sat.date);
    if (ahead < 2) continue; // too short notice to book and pack
    const sun = ctx.dayByDate.get(addDays(sat.date, 1));
    if (!sun) continue;
    if (!(sat.free && sat.eveningFree && sun.free)) continue;

    let checkin = sat.date;
    let checkout = sun.date;
    let longWeekend: string | null = null;
    const mon = ctx.dayByDate.get(addDays(sat.date, 2));
    const fri = ctx.dayByDate.get(addDays(sat.date, -1));
    if (mon?.bankHoliday && mon.free && sun.eveningFree) {
      checkout = mon.date;
      longWeekend = 'Monday is a bank holiday, so you could make it two nights';
    } else if (fri?.bankHoliday && fri.date.slice(5) !== '12-25' && fri.free && fri.eveningFree && daysBetween(ctx.today, fri.date) >= 2) {
      checkin = fri.date;
      longWeekend = 'Friday is a bank holiday, so you could make it two nights';
    }

    let bonus = longWeekend ? 8 : 0;
    if (ahead < 4) bonus -= 5;
    bonus -= ahead * 0.1 + Math.max(0, ahead - 21) * 0.3; // sooner is better; beyond three weeks it stops feeling like a plan
    const forecasts = [ctx.wx.get(sat.date), ctx.wx.get(sun.date)].filter((w): w is Wx => Boolean(w));
    let looksDry = false;
    if (forecasts.length) {
      const average = forecasts.reduce((sum, w) => sum + w.raw.outdoorScore, 0) / forecasts.length;
      bonus += (average - 55) * 0.15;
      looksDry = forecasts.every((w) => !w.wet);
    }
    out.push({
      checkin,
      checkout,
      nights: daysBetween(checkin, checkout),
      bonus,
      longWeekend,
      looksDry,
      calendarKnown: sat.calendarKnown,
    });
  }
  return out.sort((a, b) => b.bonus - a.bonus || a.checkin.localeCompare(b.checkin));
}

function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

function isoWeek(date: IsoDate): number {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return Math.ceil(((d.getTime() - yearStart) / 86_400_000 + 1) / 7);
}

/** Somewhere a sensible drive away that fits the flavour of the trip; rotates week by week for variety. */
function pickRegion(flavour: Getaway['flavour'], ctx: Ctx, weekSeed: number): string {
  const { latitude, longitude, country } = ctx.input.settings;
  const fallback = ctx.locationName || countryName(country || 'GB');
  if ((country || 'GB').toUpperCase() !== 'GB' || latitude === null || longitude === null) return fallback;
  const ranked = UK_GETAWAYS.filter((g) => g.flavour === flavour)
    .map((g) => ({ g, km: haversineKm(latitude, longitude, g.latitude, g.longitude) }))
    .filter((x) => x.km >= 35) // not the town you already live in
    .sort((a, b) => a.km - b.km);
  if (!ranked.length) return fallback;
  const inReach = ranked.filter((x) => x.km <= 260).slice(0, 3);
  const pool = inReach.length ? inReach : ranked.slice(0, 1);
  return pool[weekSeed % pool.length].g.name;
}

const COAST_HINT = /\b(?:sea|seaside|coast|coastal|beach|harbour|bay|cove|pier)\b/i;
const CITY_HINT = /\b(?:city|theatre break|west end|london|edinburgh|york|bath|manchester|liverpool|cardiff|glasgow|bristol|oxford|cambridge)\b/i;

function dealFlavour(deal: Deal): Getaway['flavour'] | null {
  const text = `${deal.title} ${deal.location}`;
  // Case-sensitive on purpose: "Bath" the city, not "a roll-top bath".
  const known = UK_GETAWAYS.find((g) => new RegExp(`\\b${g.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(text));
  if (known) return known.flavour;
  if (COAST_HINT.test(text)) return 'coast';
  if (CITY_HINT.test(text)) return 'city';
  return null;
}

function discountPercent(deal: Deal): number {
  if (deal.price === null || deal.wasPrice === null || deal.wasPrice <= deal.price) return 0;
  return Math.round(((deal.wasPrice - deal.price) / deal.wasPrice) * 100);
}

function stayLinks(region: string, weekend: Weekend | null): { label: string; url: string }[] {
  const place = plusEncode(region);
  const dates = weekend ? `&checkin=${weekend.checkin}&checkout=${weekend.checkout}` : '';
  return [
    {
      label: `Places to stay in ${region} on Booking.com`,
      url: `https://www.booking.com/searchresults.html?ss=${place}${dates}&group_adults=2&no_rooms=1`,
    },
    {
      label: `${region} on Airbnb`,
      url: `https://www.airbnb.co.uk/s/${encodePart(region)}/homes?${weekend ? `checkin=${weekend.checkin}&checkout=${weekend.checkout}&` : ''}adults=2`,
    },
  ];
}

function nightAwayCandidates(ctx: Ctx, weekends: Weekend[]): Candidate[] {
  if (!ctx.couple || !audienceMatches('couple', ctx.input.audience)) return [];
  const templates = CATALOGUE.filter((t) => t.kind === 'night-away' && !ctx.input.dismissed.has(`idea-${t.key}`));
  if (!templates.length) return [];

  const stayDeals = ctx.deals
    .filter((d) => d.kind === 'night-away')
    .map((d) => ({ deal: d, score: scoreDeal(d, ctx).score }))
    .sort((a, b) => b.score - a.score || a.deal.id.localeCompare(b.deal.id))
    .map((x) => x.deal);

  // Rank the flavours for the best weekend (or for today's season when no weekend is free).
  const best = weekends[0] ?? null;
  const seasonDate = best?.checkin ?? ctx.today;
  const ranked = templates
    .filter((t) => inSeason(t, seasonDate))
    .map((t) => ({ t, interest: matchInterests(ctx.interests, t.keywords) }))
    .sort((a, b) => b.t.base + b.interest.bonus - (a.t.base + a.interest.bonus) || a.t.key.localeCompare(b.t.key));
  if (!ranked.length) return [];

  // Deals go to the flavour they suit (a Bath hotel → city break), else to the front-runner.
  const flavourOfDeals = stayDeals.length ? dealFlavour(stayDeals[0]) : null;
  const carrier = (flavourOfDeals && ranked.find((r) => r.t.flavour === flavourOfDeals)) || ranked[0];

  const out: Candidate[] = [];
  let spareWeekend = 1;
  ranked.slice(0, 3).forEach((entry) => {
    const { t, interest } = entry;
    const carriesDeals = entry === carrier && stayDeals.length > 0;
    // The front-runner (or the deal carrier) gets the best weekend; the others the next ones along.
    let weekend = best;
    if (entry !== carrier && weekends.length > 1) {
      weekend = weekends[Math.min(spareWeekend, weekends.length - 1)];
      spareWeekend += 1;
    }
    const deals = carriesDeals ? stayDeals.slice(0, 2) : [];
    const topDeal = deals[0] ?? null;
    const dealPlace = topDeal?.location.replace(/^the\s+/i, '').trim();
    const region = dealPlace || pickRegion(t.flavour ?? 'country', ctx, weekend ? isoWeek(weekend.checkin) : isoWeek(ctx.today));

    let score = t.base + interest.bonus + (t.months ? 3 : 0);
    let reason: string;
    if (weekend) {
      score += weekend.bonus;
      const span = rangeLabel(weekend.checkin, weekend.checkout);
      const clauses: string[] = [];
      if (weekend.longWeekend) clauses.push(weekend.longWeekend);
      if (weekend.looksDry) clauses.push('the forecast looks dry');
      const head = weekend.calendarKnown ? `Nothing in the calendar for the weekend of ${span}` : `How about the weekend of ${span}`;
      reason = clauses.length ? `${head} — ${listPhrase(clauses)}` : head;
    } else {
      score -= 14;
      reason = 'No completely free weekend in the next six weeks — worth pencilling one in further ahead';
    }
    if (topDeal) {
      const pct = discountPercent(topDeal);
      // A free weekend plus a deal to fill it should always outrank the bare deal.
      score = Math.max(score + 8 + Math.min(8, pct / 5), scoreDeal(topDeal, ctx).score + 4);
      reason += `. ${topDeal.source} has a deal to match: ${dealLabel(topDeal)}`;
    }
    if (interest.label) reason += `. A good match for your interest in ${interest.label}`;

    out.push({
      suggestion: {
        id: `idea-${t.key}`,
        kind: 'night-away',
        audience: 'couple',
        title: t.title,
        description: t.description,
        reason,
        date: weekend?.checkin ?? null,
        icon: t.icon,
        imageUrl: topDeal?.imageUrl ?? null,
        links: [...deals.map((d) => ({ label: dealLabel(d), url: d.url })), ...stayLinks(region, weekend)],
        nearbyEventId: null,
        dealId: topDeal?.id ?? null,
        score,
        generatedBy: 'rules',
      },
      topics: ['night-away'],
      claims: deals.map((d) => d.id),
    });
  });
  return out;
}

/* ─────────────────────────────── Nearby events ─────────────────────────── */

/* The ids of the suggestions made from what is on, and who each listed event is for. */
export const eventSuggestionId = (ev: Pick<NearbyEvent, 'title' | 'venue'>): string => `event-${hash(`${normaliseKey(ev.title)}|${normaliseKey(ev.venue)}`, 14)}`;
export const dealSuggestionId = (deal: Pick<Deal, 'id'>): string => `offer-${deal.id.replace(/^deal-/, '')}`;
export const eventAudience = (ev: Pick<NearbyEvent, 'category'>): SuggestionAudience => (CATEGORY_INFO[ev.category] ?? CATEGORY_INFO.other).audience;

const CATEGORY_INFO: Record<NearbyEventCategory, { label: string; icon: string; base: number; keywords: string[]; audience: SuggestionAudience }> = {
  musical: { label: 'Musical', icon: '🎭', base: 70, keywords: ['musicals', 'theatre', 'shows', 'west end', 'singing'], audience: 'anyone' },
  theatre: { label: 'Theatre', icon: '🎭', base: 64, keywords: ['theatre', 'plays', 'drama', 'shows', 'culture'], audience: 'anyone' },
  family: { label: 'Family show', icon: '🎪', base: 64, keywords: ['family', 'kids', 'children', 'panto', 'shows'], audience: 'family' },
  festival: { label: 'Festival', icon: '🎉', base: 58, keywords: ['festivals', 'food', 'music'], audience: 'anyone' },
  comedy: { label: 'Comedy', icon: '🎤', base: 57, keywords: ['comedy', 'stand-up', 'comedians'], audience: 'couple' },
  music: { label: 'Live music', icon: '🎵', base: 52, keywords: ['music', 'gigs', 'concerts', 'bands', 'live music'], audience: 'anyone' },
  film: { label: 'Film', icon: '🎬', base: 46, keywords: ['films', 'cinema', 'movies'], audience: 'anyone' },
  sport: { label: 'Sport', icon: '🏟️', base: 44, keywords: ['sport', 'sports', 'football', 'rugby', 'cricket'], audience: 'anyone' },
  other: { label: 'Event', icon: '🎟️', base: 40, keywords: [], audience: 'anyone' },
};

function eventCandidates(ctx: Ctx): Candidate[] {
  const bestByShow = new Map<string, Candidate>();
  for (const ev of ctx.events) {
    const info = CATEGORY_INFO[ev.category] ?? CATEGORY_INFO.other;
    const audience: SuggestionAudience = info.audience;
    if (!audienceMatches(audience, ctx.input.audience)) continue;
    const id = eventSuggestionId(ev);
    if (ctx.input.dismissed.has(id)) continue;

    const day = ctx.dayByDate.get(ev.date);
    const timed = hasClockTime(ev.start, ctx);
    const isEvening = timed && localHourOf(ev.start, ctx) >= 17;
    if (day?.calendarKnown && timed && !(isEvening ? day.eveningFree : day.free)) continue; // something is already on

    const interest = matchInterests(ctx.interests, [...info.keywords, ev.category], ev.title);
    const ahead = daysBetween(ctx.today, ev.date);
    let score = info.base + interest.bonus;
    if (ev.category === 'family' && !ctx.hasKids) score -= 14;
    if ((ev.category === 'musical' || ev.category === 'family') && ctx.hasKids) score += 3;
    if (day?.isWeekend || day?.bankHoliday || weekday(ev.date) === 5) score += 4;
    if (day?.schoolHoliday && ctx.hasKids && ev.category === 'family') score += 5;
    if (ev.distanceKm !== null) score += ev.distanceKm <= 10 ? 4 : ev.distanceKm <= 25 ? 2 : ev.distanceKm > 60 ? -4 : 0;
    if (ev.priceFrom !== null && ev.priceFrom <= 25) score += 2;
    if (ev.imageUrl) score += 1;
    score -= ahead <= 1 ? 3 : Math.min(6, Math.max(0, ahead - 10) * 0.4); // tomorrow is short notice; far off is less pressing
    if (ev.category === 'festival') {
      const wx = ctx.wx.get(ev.date);
      if (wx) score += wx.wet ? -8 : wx.good ? 4 : 0;
    }

    const clauses: string[] = [];
    if (day?.calendarKnown) clauses.push(timed ? `you're free that ${isEvening ? 'evening' : 'day'}` : 'nothing else is on that day');
    if (ev.distanceKm !== null) {
      const imperial = ctx.input.settings.units === 'imperial';
      const distance = imperial ? ev.distanceKm / 1.609344 : ev.distanceKm;
      const shown = distance < 10 ? Math.round(distance * 10) / 10 : Math.round(distance);
      clauses.push(`it's ${shown} ${imperial ? (shown === 1 ? 'mile' : 'miles') : 'km'} away`);
    }
    if (ev.priceFrom !== null) clauses.push(`tickets start at ${formatMoney(ev.priceFrom, ev.currency)}`);
    const lead = `${capitalise(dayLabel(ev.date, ctx.today))}${timed ? ` at ${formatClock(ev.start, ctx)}` : ''}`;
    let reason = clauses.length ? `${lead} — ${listPhrase(clauses)}` : `${lead}${ev.venue ? ` at ${ev.venue}` : ''}`;
    if (interest.label) reason += `. A good match for your interest in ${interest.label}`;

    const where = [ev.venue, ev.city].filter(Boolean).join(', ');
    const links = [{ label: 'Tickets and details', url: ev.url }];
    if (where) links.push({ label: 'Venue on Google Maps', url: `https://www.google.com/maps/search/?api=1&query=${plusEncode(where)}` });

    const candidate: Candidate = {
      suggestion: {
        id,
        kind: 'event',
        audience,
        title: ev.title,
        description: where ? `${info.label} at ${where}` : info.label,
        reason,
        date: ev.date,
        icon: info.icon,
        imageUrl: ev.imageUrl,
        links,
        nearbyEventId: ev.id,
        dealId: null,
        score,
        generatedBy: 'rules',
      },
      topics: [`category:${ev.category}`],
      claims: [],
    };
    const existing = bestByShow.get(id);
    if (!existing || candidate.suggestion.score > existing.suggestion.score) bestByShow.set(id, candidate);
  }
  return [...bestByShow.values()];
}

/* ─────────────────────────────────── Deals ─────────────────────────────── */

const DEAL_INFO: Record<Deal['kind'], { base: number; icon: string; audience: SuggestionAudience }> = {
  'night-away': { base: 60, icon: '🛏️', audience: 'couple' },
  'day-out': { base: 58, icon: '🎡', audience: 'family' },
  theatre: { base: 57, icon: '🎭', audience: 'anyone' },
  dining: { base: 54, icon: '🍽️', audience: 'couple' },
  other: { base: 42, icon: '🏷️', audience: 'anyone' },
};

function scoreDeal(deal: Deal, ctx: Ctx): { score: number; interest: InterestHit } {
  const info = DEAL_INFO[deal.kind] ?? DEAL_INFO.other;
  const interest = matchInterests(ctx.interests, [deal.kind.replace('-', ' ')], `${deal.title} ${deal.location}`);
  let score = info.base + Math.min(12, discountPercent(deal) / 4) + Math.min(14, interest.bonus);
  if (deal.publishedAt) {
    const ageDays = (ctx.input.now.getTime() - new Date(deal.publishedAt).getTime()) / 86_400_000;
    if (ageDays <= 7) score += 4;
    else if (ageDays > 45) score -= 8;
  }
  if (deal.price === null) score -= 3;
  if (deal.kind === 'day-out' && !ctx.hasKids) score -= 4;
  return { score, interest };
}

function dealCandidates(ctx: Ctx, weekends: Weekend[], attached: ReadonlySet<string>): Candidate[] {
  const out: Candidate[] = [];
  const nextDayOff = ctx.ideaDays.find((d) => d.calendarKnown && d.free && (d.isWeekend || d.bankHoliday) && (d.date !== ctx.today || ctx.hour < 10));
  const nextEvening = ctx.ideaDays.find(
    (d) => d.calendarKnown && d.eveningFree && [5, 6].includes(weekday(d.date)) && (d.date !== ctx.today || ctx.hour < 17),
  );
  const weekend = weekends.find((w) => w.calendarKnown) ?? null;

  for (const deal of ctx.deals) {
    const info = DEAL_INFO[deal.kind] ?? DEAL_INFO.other;
    const audience: SuggestionAudience = deal.kind === 'day-out' && !ctx.hasKids ? 'anyone' : info.audience;
    if (!audienceMatches(audience, ctx.input.audience)) continue;
    const id = dealSuggestionId(deal);
    if (ctx.input.dismissed.has(id)) continue;
    if (attached.has(deal.id)) continue; // already carried by a night-away suggestion
    const { score, interest } = scoreDeal(deal, ctx);

    const pct = discountPercent(deal);
    let lead: string;
    if (deal.price !== null && deal.wasPrice !== null && pct > 0) {
      lead = `${formatMoney(deal.price, deal.currency)} instead of ${formatMoney(deal.wasPrice, deal.currency)} (${pct}% off) from ${deal.source}`;
    } else if (deal.price !== null) {
      lead = `${formatMoney(deal.price, deal.currency)} from ${deal.source}`;
    } else {
      lead = `Spotted on ${deal.source}`;
    }
    const clauses: string[] = [];
    if (deal.kind === 'night-away' && weekend) clauses.push(`the weekend of ${rangeLabel(weekend.checkin, weekend.checkout)} is free`);
    else if ((deal.kind === 'day-out' || deal.kind === 'dining') && nextDayOff) clauses.push(`you're free ${onLabel(nextDayOff.date, ctx.today)}`);
    else if ((deal.kind === 'dining' || deal.kind === 'theatre') && nextEvening) clauses.push(`${eveningLabel(nextEvening.date, ctx.today)} is free`);
    let reason = sentence(lead, clauses);
    if (deal.expiresAt) {
      const expiry = localDate(ctx.input.timezone, new Date(deal.expiresAt));
      const left = daysBetween(ctx.today, expiry);
      if (left >= 0 && left <= 10) reason += `. Ends ${dayLabel(expiry, ctx.today)}`;
    }
    if (interest.label) reason += `. A good match for your interest in ${interest.label}`;

    out.push({
      suggestion: {
        id,
        kind: 'deal',
        audience,
        title: deal.title,
        description: deal.description || `A ${deal.kind === 'other' ? '' : `${deal.kind.replace('-', ' ')} `}deal from ${deal.source}`.replace(/\s+/g, ' '),
        reason,
        date: null,
        icon: info.icon,
        imageUrl: deal.imageUrl,
        links: [{ label: 'See the deal', url: deal.url }],
        nearbyEventId: null,
        dealId: deal.id,
        score,
        generatedBy: 'rules',
      },
      topics: [`deal:${deal.id}`, ...(deal.kind === 'night-away' ? ['night-away-deal'] : [])],
      claims: [deal.id],
    });
  }
  return out;
}

/* ──────────────────────────────── Selection ────────────────────────────── */

/**
 * Greedy pick of the best mix: each choice marks down later ideas of the same
 * kind, on the same day or on the same theme, so the list is varied rather
 * than five walks on Saturday.
 */
function select(candidates: Candidate[], focused: boolean, boosts: Record<string, number> = {}): Suggestion[] {
  const chosen: { candidate: Candidate; score: number }[] = [];
  const usedIds = new Set<string>();
  const claimed = new Set<string>();
  const kindCount = new Map<SuggestionKind, number>();

  const adjusted = (c: Candidate): number => {
    let score = c.suggestion.score;
    for (const picked of chosen) {
      const p = picked.candidate.suggestion;
      const sameKind = p.kind === c.suggestion.kind;
      const sameDate = c.suggestion.date !== null && p.date === c.suggestion.date;
      if (sameKind) score -= 2;
      if (sameDate) score -= sameKind ? 7 : 2;
      const shared = c.topics.filter((topic) => picked.candidate.topics.includes(topic));
      // The same show, deal or kind of evening twice is a real repeat; sharing an interest only a mild one.
      if (shared.some((topic) => !topic.startsWith('interest:'))) score -= 14;
      else if (shared.length) score -= 5;
    }
    return score;
  };

  // Deterministic order for equal scores, so ids and ordering never flap between requests.
  const tieKey = (c: Candidate): string => `${c.suggestion.id}|${c.suggestion.date ?? ''}`;

  const pickRound = (respectCaps: boolean, limit: number) => {
    while (chosen.length < limit) {
      // Keep room in a personalised shortlist for something outside the learned topics.
      const familiar = (s: Suggestion) => s.id.startsWith('idea-') && !!boosts[s.id.slice(5)];
      const explore = chosen.length === 5 && chosen.every(({ candidate }) => familiar(candidate.suggestion));
      let best: { candidate: Candidate; score: number } | null = null;
      let alternative: { candidate: Candidate; score: number } | null = null;
      for (const c of candidates) {
        const s = c.suggestion;
        if (usedIds.has(s.id)) continue;
        if (c.claims.some((id) => claimed.has(id))) continue;
        if (respectCaps && (kindCount.get(s.kind) ?? 0) >= KIND_CAPS[s.kind]) continue;
        const score = adjusted(c);
        if (explore && !familiar(s) && (!alternative || score > alternative.score)) alternative = { candidate: c, score };
        if (!best || score > best.score || (score === best.score && tieKey(c) < tieKey(best.candidate))) best = { candidate: c, score };
      }
      if (alternative) best = alternative;
      if (!best) break;
      chosen.push(best);
      usedIds.add(best.candidate.suggestion.id);
      best.candidate.claims.forEach((id) => claimed.add(id));
      kindCount.set(best.candidate.suggestion.kind, (kindCount.get(best.candidate.suggestion.kind) ?? 0) + 1);
    }
  };

  pickRound(!focused, MAX_SUGGESTIONS);
  if (chosen.length < MIN_SUGGESTIONS) pickRound(false, MIN_SUGGESTIONS);

  return chosen
    .map(({ candidate, score }) => ({ ...candidate.suggestion, score: Math.round(clamp(score, 1, 99)) }))
    .sort((a, b) => b.score - a.score || (a.date ?? '9999').localeCompare(b.date ?? '9999') || a.id.localeCompare(b.id));
}

function planning(s: Suggestion, ctx: Ctx): Suggestion['planning'] {
  if (s.id === 'idea-jigsaw') return { cost: 'Free with your own puzzle', availability: '20 minutes at home' };
  if (CATALOGUE.some((t) => t.shop && s.id === `idea-${t.key}`)) {
    return { availability: 'Search nearby and check opening hours, prices and stock before you go.' };
  }
  const deal = ctx.deals.find((d) => d.id === s.dealId);
  if (deal) {
    const percent = discountPercent(deal);
    const expiry = deal.expiresAt ? `Offer ends ${localDate(ctx.input.timezone, new Date(deal.expiresAt))}. ` : '';
    return {
      source: [deal.source, deal.location].filter(Boolean).join(' · '),
      cost: deal.price === null ? 'Price unknown' : formatMoney(deal.price, deal.currency),
      saving: percent > 0 ? `${percent}% off advertised, unverified` : undefined,
      availability: `${expiry}Check valid dates and availability with the seller.`,
    };
  }
  const event = ctx.events.find((e) => e.id === s.nearbyEventId);
  if (event) {
    return {
      source: [event.source, event.venue, event.city].filter(Boolean).join(' · '),
      cost: event.priceFrom === null ? 'Price unknown' : `From ${formatMoney(event.priceFrom, event.currency)}`,
      availability: 'Check ticket availability with the venue.',
    };
  }
}

export function buildSuggestions(input: EngineInput): Suggestion[] {
  const ctx = buildContext(input);
  const focused = !!input.focus && input.focus !== 'all';
  const candidates = ideaCandidates(ctx);
  if (!focused) {
    const weekends = freeWeekends(ctx);
    const nights = nightAwayCandidates(ctx, weekends);
    const attached = new Set(nights.flatMap((c) => c.claims));
    candidates.push(...nights, ...eventCandidates(ctx), ...dealCandidates(ctx, weekends, attached));
  }
  // Rotate alternatives daily, while leaving calendar, weather and explicit interests in charge.
  for (const { suggestion: s } of candidates) {
    if (!s.id.startsWith('idea-')) continue;
    const boost = input.boosts?.[s.id.slice(5)] ?? 0;
    const variety = parseInt(hash(ctx.today + s.id, 2), 16) % 6;
    s.score += boost + (focused || !ctx.interests.length ? variety : 0);
  }
  return select(candidates, focused, input.boosts).map((s) => ({ ...s, planning: planning(s, ctx) }));
}
