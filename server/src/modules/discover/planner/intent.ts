/**
 * Reading a request without AI. "Saturday, two of us, £60 all in, no more than 45 minutes each way. Something
 * different, and we need to be home by five." becomes a typed partial request plus a note of which parts the
 * person actually said (so the assumptions panel can tell "you said" from "we assumed").
 *
 * Deliberately plain: a handful of patterns that cover how people ask in the UK. Anything it cannot read is left
 * for the defaults and shown as an assumption the person can change. When Ember's model is allowed to help, its
 * structured reading is validated against the same schema and only fills what this reader left empty.
 */
import type { ID, IsoDate, PlanMode, PlanRequest, PlanTravelMode } from '@homewick/shared';
import { addDays, isCalendarDay, weekday } from '../../../core/util.js';
import { whenRange } from '../events/service.js';
import { KM_PER_MILE, minutesForKm } from './travel.js';

export interface IntentMember {
  id: ID;
  name: string;
  role: 'admin' | 'adult' | 'child';
}

export interface Intent {
  patch: Partial<PlanRequest>;
  /** Request keys the person said themselves. */
  said: Set<string>;
  /** "this weekend" etc.: a question worth asking. */
  ambiguousDay: IsoDate[] | null;
  /** A distance limit the person gave, kept so the assumption can say "15 km is about 25 minutes (estimate)". */
  distanceKm: number | null;
}

const NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  a: 1, an: 1, couple: 2, both: 2, half: 0.5,
};
const DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const num = (s: string | undefined): number | null => {
  if (!s) return null;
  const t = s.toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  return NUMBERS[t] ?? null;
};

/* The same limits as the form (routes.ts). A value in a sentence that the form would not take is not taken. */
/** Whole people, up to 20 adults and 20 children. */
const isHeadcount = (n: number): boolean => Number.isInteger(n) && n <= 20;
const MAX_BUDGET_MINOR = 10_000_00;
const isTravelTime = (minutes: number): boolean => minutes >= 5 && minutes <= 240;
const MAX_DAYS_AHEAD = 366;
const MAX_MODES = 6;

/** "five", "5", "5pm", "17:00", "half five", "noon" → minutes after midnight (afternoon assumed for 1–7 without am/pm). */
export function clockFrom(text: string): number | null {
  const t = text.toLowerCase().trim();
  if (t === 'noon' || t === 'midday') return 720;
  const half = /^half\s+(?:past\s+)?(\w+?)\s*(am|pm)?$/.exec(t);
  if (half) {
    const h = num(half[1]);
    const hour = h === null ? null : clockFrom(`${h}${half[2] ?? ''}`);
    return hour === null ? null : hour + 30;
  }
  const m = /^(\w+?)(?::(\d{2}))?\s*(am|pm|o'clock)?$/.exec(t);
  if (!m) return null;
  let h = num(m[1]);
  if (h === null || h > 24 || !Number.isInteger(h)) return null;
  const min = m[2] ? Number(m[2]) : 0;
  if (min > 59) return null;
  if (m[3] === 'pm' && h < 12) h += 12;
  else if (m[3] === 'am' && h === 12) h = 0;
  else if (!m[3] || m[3] === "o'clock") {
    if (!m[2] && h >= 1 && h <= 7) h += 12;
  }
  const at = h * 60 + min;
  return at < 24 * 60 ? at : null;
}

const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

function nextWeekday(today: IsoDate, target: number, forceNext: boolean): IsoDate {
  const d = weekday(today);
  let diff = (target - d + 7) % 7;
  if (diff === 0 && forceNext) diff = 7;
  return addDays(today, diff);
}

/**
 * "Free" asks for a free day out unless it is about something else: someone's time ("we are free", "free on Saturday",
 * "free time"), what is left out ("gluten free", "car-free") or one extra ("free parking"). "Free Saturday" or "free
 * weekend" is someone's time after "a", "have", "got", a person or a word such as "our" or "next", or with nothing but a comma
 * or the end after it.
 */
function wantsFree(text: string, names: string[]): boolean {
  const who = ['everyone', 'everybody', 'mum', 'dad', 'gran', 'grandma', 'grandad', ...names.map(escapeRegExp)].join('|');
  const when = String.raw`(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|today|tonight|tomorrow|weekend|week|day|morning|afternoon|evening)`;
  // "A free day out" and "Saturday free entry" are still about money.
  const paidWords = 'out|outings?|trips?|things?|stuff|events?|fun|activit|entry|admission|museums?|places?|of charge';
  const paid = `(?! (?:${paidWords}))`;
  // So is "something free on Saturday", and "what's on free this weekend".
  const thing = String.raw`(?<!\b(?:something|anything|somewhere|anywhere|nothing|for|things?|stuff|ones?|events?|museums?|galler(?:y|ies)|places?|activit(?:y|ies)|entry|admission|it|that|what|on|out)(?:'s| is| are)? )`;
  const person = `we|they|you|i|he|she|us|my|our|next|another|family|kids|children|${who}`;
  return [
    /\S-free\b|\bfree-(?!entry\b)\w+/,
    /\b(?:gluten|dairy|lactose|wheat|meat|pork|nut|peanut|egg|sugar|alcohol|caffeine|allergen|plastic|smoke|step|car|traffic|stress|hassle|screen|crowd|queue) free\b/,
    /\bfree (?:time|play|up|from|range|of(?! charge)|and easy|(?:car )?parking|wi-?fi|toilets?|refills?|cancellation|delivery|(?:school )?meals?)\b/,
    /\b(?:feel|run|running|roam|roaming|set|break) free\b|\b(?:kids?|children|under[- ]?\d+s?) (?:go|goes|eat) free\b/,
    /(?:\bnot|n't)(?: (?:have|need) to)?(?: be)?(?: necessarily)? free\b/,
    String.raw`\b(?:(?:we|they|you|i)'(?:re|m|ll be)|(?:he|she|${who})'s|(?:are|is|am|will) (?:we|you|they|he|she|i|${who})|(?:we|you|they|he|she|i|us|family|kids|children|${who}) (?:are|is|am|will be|can be))(?: (?:all|both|also|finally|totally|completely|actually|still|now))? free\b`,
    String.raw`\b${when}(?:'s| is)? free\b${paid}`,
    String.raw`${thing}\bfree (?:on|this|next|from|until|till|after|before|all|at)(?: the| of)? (?:${when}|school|work|lunch|noon|midday|half|\d)`,
    // "We have a free Saturday morning", but not "a free weekend walk".
    String.raw`(?<=\b(?:a|have|got|${person}) )free ${when}\b(?! (?:(?:morning|afternoon|evening) )?(?:${paidWords}|ideas?|days? out|walks?|family))`,
    // "Free Saturday morning, what shall we do?"
    String.raw`${thing}\bfree ${when}(?: (?:(?:on|this|next) )?${when})?(?=\s*(?:[,.;:?!()–—-]|$))`,
  ].reduce<string>((rest, use) => rest.replace(new RegExp(use, 'g'), ' '), text).search(/\bfree\b|\bno (?:extra )?spending\b/) >= 0;
}

/** Words that ask for a kind of plan. Free days out has a reader of its own (`wantsFree`). */
const MODE_WORDS: [RegExp | null, PlanMode][] = [
  [/\bsurprise me\b/, 'surprise-me'],
  [/\b(try something new|something (?:new|different)|somewhere (?:new|different))\b/, 'try-something-new'],
  [/\bhidden gems?\b/, 'hidden-gems'],
  [/\bworth the drive\b/, 'worth-the-drive'],
  [/\bnew to the area\b|\bjust moved\b/, 'new-to-the-area'],
  [/\bdate night\b/, 'date-night'],
  [/\bfamily (?:time|day)\b/, 'family-time'],
  [/\beveryone (?:wins|happy)\b|\bsomething for everyone\b/, 'everyone-wins'],
  [/\bmeet (?:halfway|in the middle)\b/, 'meet-halfway'],
  [/\b(anniversary|birthday treat|special occasion|celebrat)/, 'special-occasion'],
  [/\b(bring|take|with) the dog\b|\bdog[- ]friendly\b/, 'bring-the-dog'],
  [/\bmake the most of today\b/, 'make-the-most-of-today'],
  [/\b(?:something )?tonight\b/, 'something-tonight'],
  [/\b(?:we(?:'ve| have) got|only (?:have|got)) an hour\b|\bin an hour\b/, 'got-an-hour'],
  [/\bperfect timing\b/, 'perfect-timing'],
  [/\bmagic window\b|\bwhen are we (?:all )?free\b/, 'magic-window'],
  [/\bon a budget\b|\bcheap\b/, 'on-a-budget'],
  // "Step-free" and "gluten free" are about something else.
  [null, 'free-days-out'],
  [/\bdeals?\b|\boffers?\b/, 'deal-hunter'],
  [/\blast chance\b/, 'last-chance'],
  [/\brainy day\b|\bif it rains\b|\bindoors?\b/, 'rainy-day'],
  [/\bplan b\b/, 'plan-b'],
  [/\btake it easy\b|\b(?:lazy|chilled|relaxed|quiet) day\b/, 'take-it-easy'],
  [/\bstay(?:ing)? (?:at )?home\b|\bstay in\b|\bnight in\b/, 'stay-at-home'],
  [/\broad trip\b/, 'road-trip'],
  [/\bwhile we(?:'re| are) there\b/, 'while-were-there'],
  [/\bweekend away\b|\bnight away\b/, 'weekend-away'],
  [/\bmystery\b/, 'mystery-day-out'],
  [/\b(?:proper|big|full|whole|great|special) day out\b|\bday (?:out|trip)\b|\bsomewhere special\b/, 'big-day-out'],
  [/\bbeen (?:there )?before\b|\bold favourites?\b/, 'been-there-before'],
  [/\bremember when\b/, 'remember-when'],
  [/\bour year\b/, 'our-year-together'],
];

/**
 * A window from only one end of it, in minutes. A start in the afternoon or evening runs to the end of the evening,
 * not to a six o'clock that has nearly come; a finish early in the morning gets the hours just before it.
 */
export function windowFrom(start: number | null, end: number | null, asked: { evening?: boolean; dateNight?: boolean } = {}): { start: number; end: number } {
  if (start !== null && end !== null) return { start, end };
  if (start !== null) {
    if (start < 15 * 60) return { start, end: 18 * 60 };
    if (asked.dateNight) return { start, end: 23 * 60 };
    // Late afternoon is an early evening out; from five, or for tonight, it is the whole evening.
    // A start after the end is too late to plan from: the caller turns such a window down.
    return { start, end: start < 17 * 60 && !asked.evening ? 20 * 60 : 22 * 60 + 30 };
  }
  const close = end ?? 18 * 60;
  if (asked.evening && close > 18 * 60) return { start: 18 * 60, end: close };
  return { start: close > 9 * 60 + 30 ? 9 * 60 + 30 : Math.max(0, close - 120), end: close };
}

export function readIntent(raw: string, today: IsoDate, members: IntentMember[], me: ID | null, transport: PlanTravelMode): Intent {
  const text = raw.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, ' ');
  const patch: Partial<PlanRequest> = {};
  const said = new Set<string>();
  let ambiguousDay: IsoDate[] | null = null;
  let distanceKm: number | null = null;

  /* ── Day ── */
  const dayMatch = /\b(today|tonight|tomorrow|this weekend|next weekend|(next |this )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday))\b/.exec(text);
  const dateMatch = /\b(\d{1,2})(?:st|nd|rd|th)?(?: of)? (january|february|march|april|may|june|july|august|september|october|november|december)\b/.exec(text) ?? /\b(\d{4}-\d{2}-\d{2})\b/.exec(text);
  let asked: string | null = null;
  if (dateMatch?.[2]) {
    const inYear = (year: number) => `${year}-${String(MONTHS.indexOf(dateMatch[2]!) + 1).padStart(2, '0')}-${String(Number(dateMatch[1])).padStart(2, '0')}`;
    const year = Number(today.slice(0, 4));
    asked = inYear(inYear(year) < today ? year + 1 : year);
  } else if (dateMatch) asked = dateMatch[1]!;
  // A day that does not exist, has gone, or is more than a year off is not one to plan for.
  if (asked && isCalendarDay(asked, today, addDays(today, MAX_DAYS_AHEAD))) {
    patch.date = asked;
    said.add('date');
  } else if (dayMatch) {
    const word = dayMatch[1]!;
    if (word === 'today' || word === 'tonight') patch.date = today;
    else if (word === 'tomorrow') patch.date = addDays(today, 1);
    else if (word === 'next weekend') {
      // The same two days the "Next weekend" filter in Discover shows.
      const next = whenRange('next-weekend', today)!;
      patch.date = next.from;
      ambiguousDay = [next.from, next.to];
    } else if (word === 'this weekend') {
      const sat = nextWeekday(today, 6, false);
      patch.date = weekday(today) === 0 ? today : sat;
      ambiguousDay = weekday(today) === 0 ? null : [sat, addDays(sat, 1)];
    } else patch.date = nextWeekday(today, DAY_NAMES.indexOf(dayMatch[3]!), dayMatch[2]?.trim() === 'next');
    said.add('date');
  }

  /* ── Who ── */
  const named = members.filter((m) => new RegExp(`\\b${escapeRegExp(m.name.toLowerCase())}\\b`).test(text));
  const countMatch = /\b(?:the |just )?(\w+) of us\b/.exec(text) ?? /\b(?:party|group) of (\w+)\b/.exec(text) ?? /\b(\w+) (?:people|of them)\b/.exec(text);
  const adultsKids = /\b(\w+) adults?(?:(?:,| and| plus| &)? (?:our |the )?(\w+) (?:kids?|children|child))?\b/.exec(text);
  if (/\bjust (?:me|myself)\b|\bon my own\b|\bsolo\b/.test(text) && me) {
    patch.memberIds = [me];
    said.add('people');
  } else if (/\b(?:whole|all the) family\b|\ball of us\b|\beveryone\b/.test(text)) {
    patch.memberIds = members.map((m) => m.id);
    said.add('people');
  } else if (named.length) {
    patch.memberIds = [...new Set([...(me && /\b(me|i|we|us)\b/.test(text) ? [me] : []), ...named.map((m) => m.id)])];
    said.add('people');
  }
  const count = countMatch ? num(countMatch[1]) : null;
  const adults = adultsKids ? num(adultsKids[1]) : null;
  const kids = adultsKids ? (num(adultsKids[2]) ?? 0) : 0;
  const children = members.filter((m) => m.role === 'child').map((m) => m.id);
  // "…and the kids" next to a count means the household's children as well.
  const theKids = /(?:\b(?:with|and|plus)|&) (?:the|our) (?:kids|children)\b/.test(text);
  // "Two of us and 2 kids": children counted apart from the others.
  const more = num(/(?:\b(?:and|plus)|&) (?:our |the )?(\w+) (?:kids?|children|child)\b/.exec(text)?.[1]) ?? 0;
  if (adults !== null && isHeadcount(adults) && isHeadcount(kids)) {
    patch.guests = { adults: 0, children: 0, childAges: [] };
    setParty(patch, { adults, kids, ...(theKids && !kids ? { household: children } : {}) });
    said.add('people');
  } else if (count && count >= 1 && isHeadcount(count - (me ? 1 : 0)) && !patch.memberIds) {
    // "Four of us with the kids", when the household has fewer grown-ups than that: the children are among the four.
    const inCount = /\bwith (?:the|our) (?:kids|children)\b/.test(text) && count > members.length - children.length ? children.length : 0;
    setParty(patch, { adults: Math.max(1, count - inCount), kids: isHeadcount(more) ? more : 0, ...(theKids && !more ? { household: children } : {}) });
    said.add('people');
  } else if (/\b(?:with|and) the kids\b|\bthe children\b/.test(text)) {
    patch.memberIds = [...new Set([...(patch.memberIds ?? (me ? [me] : [])), ...children])];
    said.add('people');
  }

  /* ── Budget ── */
  // "£1,000" is a thousand pounds, not one.
  const money = /£\s?((?:\d{1,3}(?:,\d{3}){1,3}|\d+)(?:\.\d{1,2})?)|\b((?:\d{1,3}(?:,\d{3}){1,3}|\d+)(?:\.\d{1,2})?) ?(?:quid|pounds)\b/.exec(text);
  const pence = money ? Math.round(Number((money[1] ?? money[2])!.replace(/,/g, '')) * 100) : null;
  const budget = pence !== null && pence <= MAX_BUDGET_MINOR ? pence : null;
  // Only words about having nothing to spend set a £0 limit. "Free" on its own may be about time or food, and a free
  // day out still has its journey to pay for: that is the free-days-out mode (below).
  if (/\bno (?:extra )?(?:spending|money)\b|\bnothing to spend\b/.test(text) && budget === null) {
    patch.budgetMinor = 0;
    said.add('budget');
  } else if (budget !== null) {
    patch.budgetMinor = budget;
    said.add('budget');
  }

  /* ── Travel ── */
  if (/\bby (?:bus|train|public transport)\b|\bon the (?:bus|train)\b|\bno car\b/.test(text)) {
    patch.transport = 'public-transport';
    said.add('transport');
  } else if (/\b(?:walk|on foot|walking distance)\b/.test(text) && /\bwalk(?:ing)? distance\b|\bon foot\b/.test(text)) {
    patch.transport = 'walk';
    said.add('transport');
  } else if (/\bby bike\b|\bcycl/.test(text)) {
    patch.transport = 'cycle';
    said.add('transport');
  } else if (/\b(?:drive|by car|in the car)\b/.test(text)) {
    patch.transport = 'car';
    said.add('transport');
  }

  const minutes = /\b(?:no more than|under|within|at most|max(?:imum)?|less than|up to) (\d+\.\d+|\w+|half an|an) ?(hours?|hrs?|minutes?|mins?)\b/.exec(text) ?? /\b(\d+\.\d+|\w+) (minutes?|mins?|hours?) (?:each way|away|drive|journey|travel)/.exec(text);
  const n = !minutes ? null : minutes[1] === 'half an' ? 0.5 : minutes[1] === 'an' ? 1 : num(minutes[1]);
  const journey = n === null ? null : Math.round(/^h/.test(minutes![2]!) ? n * 60 : n);
  if (journey !== null && isTravelTime(journey)) {
    patch.maxTravelMinutes = journey;
    said.add('travel');
  } else {
    const dist = /\b(?:within|under|no more than|less than) (\d+(?:\.\d+)?) ?(km|kilometres?|miles?)\b/.exec(text);
    if (dist) {
      const km = Number(dist[1]) * (/^mile/.test(dist[2]!) ? KM_PER_MILE : 1);
      // Minutes for that distance, worked out as journeys are (by the way of travelling named, or the usual one); shown as an estimate.
      const estimate = Math.max(10, minutesForKm(km, patch.transport ?? transport));
      if (isTravelTime(estimate)) {
        distanceKm = km;
        patch.maxTravelMinutes = estimate;
        said.add('travel');
      }
    }
  }
  /* ── When in the day ── */
  const at = String.raw`((?:half (?:past )?\w+|noon|midday|[\w:]+)(?: ?(?:am|pm))?)`;
  const find = (before: string) => new RegExp(String.raw`\b(?:${before}) ${at}\b`).exec(text);
  const back = find('(?:home|back) (?:by|before|for)') ?? find('(?:need|have) to be (?:home|back) (?:by|for)') ?? find('until');
  const from = find('from|after|leave at|leaving at|start(?:ing)? at');
  let start: number | null = from ? clockFrom(from[1]!) : null;
  let end: number | null = back ? clockFrom(back[1]!) : null;
  const saidEnd = end;
  if (start !== null && from && !/pm/.test(from[1]!) && start >= 13 * 60 && start <= 19 * 60 && /\bmorning\b/.test(text)) start -= 12 * 60;
  if (/\bmorning\b/.test(text)) { start ??= 9 * 60 + 30; end ??= 13 * 60; }
  if (/\bafternoon\b/.test(text)) { start ??= 13 * 60; end ??= 17 * 60 + 30; }
  if (/\b(?:evening|tonight)\b/.test(text)) { start ??= 18 * 60; end ??= 22 * 60 + 30; }
  if (/\ball day\b|\bday out\b/.test(text)) { start ??= 9 * 60 + 30; end ??= 18 * 60; }
  // "Home by 8" with no am or pm is the evening when the morning would leave no time out.
  if (saidEnd !== null && saidEnd < 12 * 60 && !/[ap]m/.test(back![1]!) && !/\bmorning\b/.test(text) && (start === null ? saidEnd < 10 * 60 + 30 : saidEnd <= start)) end = saidEnd + 12 * 60;
  if (start !== null || end !== null) {
    const dateNight = /\bdate night\b/.test(text);
    const { start: opens, end: closes } = windowFrom(start, end, { dateNight, evening: dateNight });
    // The form needs the end to be after the start. A finish too early for an ordinary day says nothing about a start.
    if (opens < closes && (start !== null || closes > 9 * 60 + 30)) {
      patch.window = { start: hhmm(opens), end: hhmm(closes) };
      said.add('window');
    }
  }

  /* ── Requirements ── */
  const req: Partial<PlanRequest['requirements']> = {};
  if (/\b(?:bring|take|with) the dog\b|\bdog[- ]friendly\b|\bwith (?:our|the) dog\b/.test(text)) req.dog = true;
  if (/\bwheelchair\b|\bstep[- ]free\b|\bpushchair\b|\bbuggy\b|\bpram\b/.test(text)) req.stepFree = true;
  if (/\b(?:not too much|less|no long|little) walking\b|\bshort walks?\b|\btake it easy\b/.test(text)) req.lessWalking = true;
  if (/\bindoors?\b|\brainy day\b/.test(text)) req.indoorOnly = true;
  if (/\b(?:quiet|not too busy|avoid (?:the )?crowds)\b/.test(text)) req.avoidCrowds = true;
  if (/\blunch\b|\bdinner\b|\bsomething to eat\b|\bbite to eat\b/.test(text)) req.meal = true;
  if (/\bno (?:lunch|food|meal)\b|\balready eaten\b/.test(text)) req.meal = false;
  if (Object.keys(req).length) {
    patch.requirements = req as PlanRequest['requirements'];
    said.add('requirements');
  }

  /* ── Novelty and modes ── */
  if (/\bsomething different\b|\bsomewhere (?:new|different)\b|\bnever been\b|\bsomething new\b/.test(text)) {
    patch.novelty = 'new';
    said.add('novelty');
  } else if (/\bold favourites?\b|\bsomewhere we know\b|\bour usual\b/.test(text)) {
    patch.novelty = 'familiar';
    said.add('novelty');
  }
  const free = wantsFree(text, members.map((m) => m.name.toLowerCase()));
  const modes = MODE_WORDS.filter(([re]) => (re ? re.test(text) : free)).map(([, m]) => m);
  // "Something different" is already novelty; "deals" in "no deals" is not a request.
  // "A free day out" and "a mystery day out" are those modes, not a big day out as well.
  if (modes.length) patch.modes = [...new Set(modes)].filter((m) => !(m === 'deal-hunter' && /\bno deals?\b/.test(text)) && !(m === 'big-day-out' && (modes.includes('free-days-out') || modes.includes('mystery-day-out')))).slice(0, MAX_MODES);

  return { patch, said, ambiguousDay, distanceKm };
}

export interface Party {
  adults: number;
  kids: number;
  /** The household's own children, when "the kids" are coming too. Empty when none are in the family list. */
  household?: ID[];
}

type WithParty = Partial<PlanRequest> & { _party?: Party };

function setParty(patch: Partial<PlanRequest>, party: Party): void {
  (patch as WithParty)._party = party;
}

/** The headcount the reader found, when it found one ("two of us", "2 adults and 3 kids"). */
export function partyFromIntent(i: Intent): Party | null {
  return (i.patch as WithParty)._party ?? null;
}

export function stripPrivate(patch: Partial<PlanRequest>): Partial<PlanRequest> {
  const { _party, ...rest } = patch as WithParty;
  void _party;
  return rest;
}
