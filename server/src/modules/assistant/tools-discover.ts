/**
 * Ember's tools for local events (Discover → What's On).
 *
 * Suggestions only: these tools read what Homewick has collected from the event sources an admin has
 * switched on. They never add anything to the calendar, save, hide or book; the family does that
 * themselves from the Discover page (each event links there). Every call goes through Homewick's own
 * routes as the person asking, so a child sees what a child may see.
 */
import type { AssistantAction, EmberPickPlace, FreeDay, LocalEvent, LocalEventPage } from '@homewick/shared';
import type { ThingCandidate, ThingsResult } from '../discover/planner/things.js';
import { addDays } from '../../core/util.js';
import { daysBetween, fmtTime, isoLocal, oneLine, shortDate } from './format.js';
import { formatMoney } from '../discover/text.js';
import { DAY, ToolError, call, need, registerTools, requireDate, type ToolContext, type ToolDef } from './tools.js';

/** Kept in step with LocalEventCategory in packages/shared/src/discover.ts. */
const LOCAL_CATEGORIES = [
  'food-drink',
  'markets-crafts',
  'music',
  'comedy-theatre',
  'car-shows',
  'fireworks-illuminations',
  'christmas-seasonal',
  'festivals-carnivals',
  'outdoor',
  'family',
  'sports-exhibitions',
  'community',
  'cinema',
  'workshops',
  'free',
  'date-night',
] as const;

const WHEN = ['this-weekend', 'next-weekend', 'this-month', 'all'] as const;
const LIMIT = 15;
/** Free-day lookups are only worth it for a short range. */
const FREE_DAYS_MAX = 62;

function price(e: LocalEvent): string | undefined {
  if (e.free) return 'Free';
  if (e.priceMin === null) return undefined;
  const from = formatMoney(e.priceMin, e.currency);
  return e.priceMax !== null && e.priceMax !== e.priceMin ? `${from}–${formatMoney(e.priceMax, e.currency)}` : `from ${from}`;
}


/* ─────────────────────────────── Things to do: "Ember picks, app shows" ─────────────────────────────── */

const NEED_KEYS = ['highchair', 'changingTable', 'kidsArea', 'stepFree', 'dog'] as const;
const PURPOSE_KEYS = ['any', 'activity', 'meal', 'event'] as const;
const THING_CATEGORIES = [
  'museum', 'gallery', 'animals', 'park', 'beach', 'woodland', 'walk', 'playground', 'swimming', 'sport', 'cinema', 'theatre', 'music', 'market',
  'cafe', 'food', 'heritage', 'scenic', 'family', 'workshop', 'community', 'farm', 'rainy-day', 'seasonal', 'festival',
] as const;

/** Candidates this turn, by the short ref the model uses. Kept only for the turn (ToolContext.cache). */
interface Refs {
  next: number;
  byRef: Map<string, ThingCandidate>;
  shown: Set<string>;
}
function refs(ctx: ToolContext): Refs {
  let r = ctx.cache.get('things:refs') as Refs | undefined;
  if (!r) {
    r = { next: 1, byRef: new Map(), shown: new Set() };
    ctx.cache.set('things:refs', r);
  }
  return r;
}

const fmt = (ctx: ToolContext, hhmm: string) => fmtTime(hhmm, ctx.timeFormat);

/**
 * What the model sees of one candidate. A restricted one (a provider that allows picks, not AI summaries: Data
 * Thistle) is only what is needed to choose: never a description, venue address or link.
 */
export function candidateForModel(c: ThingCandidate, ref: string, ctx: ToolContext) {
  // An event on a day the listing gives no time for says so: Ember must not borrow another day's time.
  const when = c.date
    ? `${shortDate(c.date)}${c.times.length ? ` at ${c.times.slice(0, 6).map((t) => fmt(ctx, t)).join(', ')}` : c.kind === 'event' ? (c.allDay ? ' (all day)' : ' (no time listed for that day: the card shows the listing)') : ''}`
    : undefined;
  const distance = c.distanceBand ? `${c.distanceBand}${c.distanceApprox ? ' (from the town centre)' : ''}` : undefined;
  const party = c.price.partyMinor !== null && !c.price.free ? `about £${(c.price.partyMinor / 100).toFixed(c.price.partyMinor % 100 ? 2 : 0)} for everyone${c.price.partyIsEstimate ? ' (estimate)' : ''}` : undefined;
  // Reasons built from what the family likes (`tasteReasons`) stay on the household server.
  const { reasons } = c;
  if (c.restricted) {
    return {
      ref,
      restricted: true,
      title: oneLine(c.name, 100),
      what: c.what,
      when,
      price: c.price.text,
      ...(party ? { party } : {}),
      ...(c.town ? { town: oneLine(c.town, 40) } : {}),
      ...(distance ? { distance } : {}),
      ...(c.ageMin ? { ageFrom: c.ageMin } : {}),
      ...(reasons.length ? { why: reasons.slice(0, 3) } : {}),
      source: oneLine(c.source, 40),
    };
  }
  return {
    ref,
    name: oneLine(c.name, 100),
    what: c.what,
    ...(when ? { when } : {}),
    ...(c.hours ? { hours: c.hours === 'Closed' ? 'Closed that day' : c.hours } : c.kind !== 'event' ? { hours: 'not listed (only suggest it for the daytime, and say to check opening times)' } : {}),
    ...(c.openNow !== null ? { openNow: c.openNow } : {}),
    price: c.price.text,
    ...(party ? { party } : {}),
    ...(c.venue ? { venue: oneLine(c.venue, 60) } : {}),
    ...(c.town ? { town: oneLine(c.town, 40) } : {}),
    ...(distance ? { distance } : {}),
    ...(c.travelMinutes !== null ? { travelMinutes: c.travelMinutes } : {}),
    ...(c.indoor !== null ? { indoor: c.indoor } : {}),
    ...(c.ageMin ? { ageFrom: c.ageMin } : {}),
    ...(c.hygiene ? { foodHygiene: `${c.hygiene.rating}${/^\d$/.test(c.hygiene.rating) ? ' out of 5' : ''} (inspected ${c.hygiene.date})` } : {}),
    ...(c.facilities.length ? { facilities: c.facilities } : {}),
    ...(c.notable ? { notable: oneLine(c.notable, 120) } : {}),
    ...(c.saved ? { saved: true } : {}),
    ...(reasons.length ? { why: reasons.slice(0, 4) } : {}),
    source: oneLine(c.source, 40),
  };
}

/**
 * The pick card for one candidate: an event by id (the app reads the listing) with the showing Ember chose, a place
 * with its open-data facts.
 */
export function pickAction(c: ThingCandidate, why: string | null): AssistantAction {
  if (c.kind === 'event') {
    const eventId = c.id.replace(/^event:/, '');
    const showing = c.date ? { date: c.date, times: c.times.slice(0, 12) } : null;
    return { kind: 'pick', label: c.restricted ? `${c.what} from ${oneLine(c.source, 40)}` : oneLine(c.name, 120), url: `/discover/event/${encodeURIComponent(eventId)}`, pick: { type: 'event', eventId, showing, why } };
  }
  const place: EmberPickPlace = {
    name: oneLine(c.name, 120),
    kind: c.what,
    town: c.town,
    distance: c.distanceKm !== null ? `${c.distanceKm < 10 ? c.distanceKm.toFixed(1) : Math.round(c.distanceKm)} km${c.distanceApprox ? ' (approx.)' : ''}` : null,
    price: c.price.text,
    hours: c.date && c.hours ? `${shortDate(c.date)}: ${c.hours}` : null,
    hygiene: c.hygiene ? { rating: c.hygiene.rating, date: c.hygiene.date, url: 'https://ratings.food.gov.uk/' } : null,
    notable: c.notable,
    facilities: c.facilities.slice(0, 6),
    url: c.url,
    credits: c.credits.slice(0, 4),
  };
  return { kind: 'pick', label: oneLine(c.name, 120), url: c.url ?? '/discover', pick: { type: 'place', place, why } };
}

/**
 * Words that say what kind of thing an event is. On a restricted (picks-only) listing Ember may say what kind it is
 * only when the listing's own category says so (or the title itself uses the word): never a guess from the title
 * ("Let's Play Real Games" is not "a free show"). Category names are Discover's and the planner's.
 */
const KIND_WORDS: [RegExp, string[]][] = [
  [/\b(shows?|performances?|panto(?:mime)?s?|plays?|musicals?|theatre|theater)\b/i, ['comedy-theatre', 'theatre']],
  [/\b(films?|movies?|screenings?|cinema)\b/i, ['cinema']],
  [/\b(concerts?|gigs?|live music|bands?|choir)\b/i, ['music']],
  [/\b(comedy|stand-?up)\b/i, ['comedy-theatre']],
  [/\b(workshops?|class(?:es)?|courses?|crafty|crafts?|making)\b/i, ['workshops', 'workshop', 'markets-crafts', 'market']],
  [/\b(markets?|fairs?|car boot)\b/i, ['markets-crafts', 'market']],
  [/\b(fireworks?|illuminations?|light shows?)\b/i, ['fireworks-illuminations']],
  [/\b(festivals?|carnivals?)\b/i, ['festivals-carnivals', 'festival']],
  [/\b(matche?s?|races?|tournaments?|exhibitions?)\b/i, ['sports-exhibitions', 'sport']],
];

/** A kind word in Ember's line about a restricted listing that the listing does not support, or null. */
export function guessedKind(text: string, c: Pick<ThingCandidate, 'name' | 'categories' | 'restricted'>): string | null {
  if (!c.restricted) return null;
  for (const [re, cats] of KIND_WORDS) {
    const m = re.exec(text);
    if (!m) continue;
    if (cats.some((k) => c.categories.includes(k))) continue;
    // The title uses that very word ("Card Making": "card making"); "Let's Play…" does not make it "a show".
    const word = m[1]!.toLowerCase();
    const stem = word.replace(/(es|s)$/, '').replace(/[^a-z -]/g, '');
    if (stem.length >= 3 && new RegExp(`\\b${stem}`, 'i').test(c.name)) continue;
    return word;
  }
  return null;
}

/**
 * After the reply: a restricted listing Ember named without showing it gets its card anyway, so the family always
 * sees the provider's own details, credit and link (and Ember's words are never the only account of it).
 */
export function autoPicks(text: string, ctx: ToolContext): AssistantAction[] {
  const r = ctx.cache.get('things:refs') as Refs | undefined;
  if (!r || !text) return [];
  const lower = text.toLowerCase();
  const out: AssistantAction[] = [];
  for (const [ref, c] of r.byRef) {
    if (r.shown.has(ref) || !c.restricted || c.name.length < 4) continue;
    if (lower.includes(c.name.toLowerCase())) {
      r.shown.add(ref);
      out.push(pickAction(c, null));
    }
  }
  return out.slice(0, 5);
}

export const DISCOVER_TOOLS: ToolDef[] = [
  {
    name: 'find_things_to_do',
    label: 'Looking for things to do…',
    area: 'discover',
    description:
      "The best things for the family to do or places to eat, ranked from what Homewick holds: every local event (with its listed prices and times) and places near home (opening hours on the day, food hygiene ratings, family facilities, well-known attractions). It already accounts for the weather on the day (rain favours indoors), who is going and their ages, travel time, budget and what the family has liked or said no to, and it returns each day's forecast, whether the family calendar is free that day and how many grown-ups and children are going: no other lookup is needed (not find_local_events, the calendar or the family list). Use one call covering every day asked about. Use it for \"what's on\", \"something to do\", \"somewhere for lunch\", \"cinema times\", \"rainy day ideas\", \"a day out\". Then write your reply and, in the same message, call show_picks with your 2–4 best (always for any marked restricted): that ends your reply. Quote prices exactly as given; when it says \"Price not listed\" say so, never guess. A place whose hours are not listed is for the daytime only. Never describe anything not in the results.",
    schema: {
      type: 'object',
      properties: {
        from: DAY,
        to: { ...DAY, description: 'Last day (inclusive, at most 14 days after from). Same as from for one day.' },
        start: { type: 'string', maxLength: 5, description: 'Earliest local time, HH:mm (e.g. 17:00 for "tonight").' },
        end: { type: 'string', maxLength: 5, description: 'Latest local time, HH:mm.' },
        purpose: { type: 'string', enum: PURPOSE_KEYS, description: 'meal: somewhere to eat; activity: places and events but no food places; event: events only; any (default).' },
        categories: { type: 'array', items: { type: 'string', enum: THING_CATEGORIES }, maxItems: 6, description: 'Only these kinds.' },
        indoor: { type: 'boolean', description: 'true: indoors only; false: outdoors only.' },
        budgetPounds: { type: 'number', minimum: 0, maximum: 10000, description: 'Most for everyone going, in pounds.' },
        free: { type: 'boolean', description: 'Only free things.' },
        needs: { type: 'array', items: { type: 'string', enum: NEED_KEYS }, maxItems: 5, description: 'Must have: high chairs, baby changing, a play area, step-free access, dogs allowed.' },
        dayOut: { type: 'boolean', description: 'A day out: favour well-known attractions.' },
        words: { type: 'string', maxLength: 100, description: 'A word to look for in the name (e.g. a film title).' },
        people: { type: 'string', enum: ['household', 'me'], description: 'Who is going: the whole household (default) or just the person asking.' },
        adults: { type: 'integer', minimum: 0, maximum: 20, description: 'Only when they said how many grown-ups.' },
        children: { type: 'integer', minimum: 0, maximum: 20, description: 'Only when they said how many children.' },
        maxMinutesEachWay: { type: 'integer', minimum: 5, maximum: 240 },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
    async run(input: Record<string, unknown>, ctx) {
      const from = requireDate(input.from as string, 'from');
      const to = requireDate(input.to as string, 'to');
      if (to < from) throw new ToolError('"to" is before "from".');
      for (const k of ['start', 'end'] as const) if (input[k] !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input[k] as string)) throw new ToolError(`${k} must be a time like 17:00`);
      const body = {
        from,
        to,
        ...(input.start ? { start: input.start } : {}),
        ...(input.end ? { end: input.end } : {}),
        purpose: input.purpose ?? 'any',
        ...(Array.isArray(input.categories) && input.categories.length ? { categories: input.categories } : {}),
        ...(typeof input.indoor === 'boolean' ? { indoor: input.indoor } : {}),
        ...(typeof input.budgetPounds === 'number' ? { budgetMinor: Math.round((input.budgetPounds as number) * 100) } : {}),
        ...(input.free ? { freeOnly: true } : {}),
        ...(Array.isArray(input.needs) && input.needs.length ? { needs: input.needs } : {}),
        ...(input.dayOut ? { dayOut: true } : {}),
        ...(typeof input.words === 'string' && input.words.trim() ? { text: input.words } : {}),
        ...(input.people ? { people: input.people } : {}),
        ...(typeof input.adults === 'number' ? { adults: input.adults } : {}),
        ...(typeof input.children === 'number' ? { children: input.children } : {}),
        ...(typeof input.maxMinutesEachWay === 'number' ? { maxTravelMinutes: input.maxMinutesEachWay } : {}),
        limit: 10,
      };
      const res = need(await call<ThingsResult & { from: string; to: string; hasHome: boolean; weather: { date: string; summary: string; rainChance: number | null }[]; party?: { adults: number; children: number } }>(ctx, 'POST', '/api/discover/things', { body }), 'things to do');
      // Whether the family calendar is free each day (as find_local_events says it), so no separate calendar lookup.
      let freeDays: Map<string, boolean> | null = null;
      const free = await call<FreeDay[]>(ctx, 'GET', '/api/discover/free-days', { query: { from: res.from, to: res.to } });
      if (free.ok && Array.isArray(free.data)) freeDays = new Map(free.data.map((d) => [d.date, d.free]));
      const days: string[] = [];
      for (let d = res.from; d <= res.to && days.length < 15; d = addDays(d, 1)) days.push(d);
      const weather = new Map(res.weather.map((w) => [w.date, w]));
      const r = refs(ctx);
      const items = res.candidates.map((c) => {
        const ref = `t${r.next++}`;
        r.byRef.set(ref, c);
        return candidateForModel(c, ref, ctx);
      });
      return {
        data: {
          from: res.from,
          to: res.to,
          days: days.map((d) => {
            const w = weather.get(d);
            return {
              day: shortDate(d),
              ...(w ? { forecast: oneLine(w.summary, 60), ...(w.rainChance !== null ? { rainChance: `${w.rainChance}%` } : {}) } : {}),
              ...(freeDays?.has(d) ? { familyCalendar: freeDays.get(d) ? 'free' : 'something on' } : {}),
            };
          }),
          ...(res.party ? { going: `${res.party.adults} ${res.party.adults === 1 ? 'grown-up' : 'grown-ups'}${res.party.children ? `, ${res.party.children} ${res.party.children === 1 ? 'child' : 'children'}` : ', no children'}` } : {}),
          results: items,
          ...(items.some((i) => 'restricted' in i)
            ? { restrictedNote: 'Listings marked restricted: you may name them and say why they suit, but show each one you suggest with show_picks (the app shows the listing itself: times, prices, credit and link). Describe them only by the fields given (what, when, price, town): never guess what one is like from its title (do not call it a show, a class or a film unless "what" says so).' }
            : {}),
          ...(!res.hasHome ? { note: 'The household has no home location set, so only events are listed; places need Settings → Household → home.' } : {}),
          ...(items.length === 0 ? { note: 'Nothing fits. Try other days, a wider radius or fewer conditions; or offer get_suggestions for ideas at home.' } : {}),
          ...(res.withheld > 0 ? { notShown: `${res.withheld} more events are in Discover from sources whose licence does not allow AI use.` } : {}),
        },
      };
    },
  },
  {
    name: 'show_picks',
    label: 'Picking the best…',
    area: 'discover',
    terminal: true,
    description:
      'Show your chosen results from find_things_to_do as cards under your reply (by their ref, best first, at most 5). Call it in the same message as your written reply: it ends the reply. The card shows the exact name, the showing you chose, prices, hygiene rating, facilities, credits and links from the source, so your reply only needs a short line each on why it suits them. Required for every restricted result you suggest.',
    schema: {
      type: 'object',
      properties: {
        picks: {
          type: 'array',
          minItems: 1,
          maxItems: 5,
          items: {
            type: 'object',
            properties: {
              ref: { type: 'string', maxLength: 8, description: 'The ref from find_things_to_do (e.g. t3).' },
              why: { type: 'string', maxLength: 140, description: 'In your own words, why it suits them (never the listing\'s own description, and for a restricted one only from its what, when, price and town).' },
            },
            required: ['ref'],
            additionalProperties: false,
          },
        },
      },
      required: ['picks'],
      additionalProperties: false,
    },
    async run(input: { picks: { ref: string; why?: string }[] }, ctx) {
      const r = refs(ctx);
      const actions: AssistantAction[] = [];
      const missing: string[] = [];
      for (const p of input.picks) {
        const c = r.byRef.get(p.ref);
        if (!c) { missing.push(p.ref); continue; }
        if (r.shown.has(p.ref)) continue;
        r.shown.add(p.ref);
        // A guess at what a restricted listing is (from its title) is not shown as Ember's reason.
        const why = p.why ? oneLine(p.why, 140) : null;
        actions.push(pickAction(c, why && !guessedKind(why, c) ? why : null));
      }
      if (!actions.length && missing.length) throw new ToolError('Those refs are not from find_things_to_do in this reply: look again first.');
      return {
        data: { shown: actions.length, ...(missing.length ? { unknownRefs: missing } : {}), note: 'Cards are shown under your reply with the exact details and links. Keep your words to why each suits them.' },
        actions,
      };
    },
  },
  {
    name: 'find_local_events',
    label: 'Looking at local events…',
    area: 'discover',
    description:
      "Real upcoming local events Homewick has collected from official listings, listed with their details (only listings whose source allows AI summaries), for questions about the events themselves over a longer range (\"what's on this month\", \"any markets in town?\"). For things to do on particular days, find_things_to_do already includes every event: do not call both. Filter by when, category, town, budget, free, or words. Each event says whether the family calendar is free that day. Suggestions only: you cannot add, save or book — point the family to the event's page. Never describe an event that is not in the results.",
    schema: {
      type: 'object',
      properties: {
        when: { type: 'string', enum: WHEN, description: 'A quick range. Use from/to for anything else.' },
        from: DAY,
        to: DAY,
        category: { type: 'string', enum: LOCAL_CATEGORIES, description: 'Only this kind of event.' },
        area: { type: 'string', description: 'A town or area, e.g. "the town centre" or a town name.', maxLength: 60 },
        search: { type: 'string', description: 'Words to look for in the title, venue or description.', maxLength: 100 },
        free: { type: 'boolean', description: 'Only free events.' },
        budget: { type: 'number', minimum: 0, maximum: 10000, description: 'Most the whole party should pay in pounds (ticket price × people). Events with unknown prices are left out.' },
        people: { type: 'number', minimum: 1, maximum: 20, description: 'How many people the budget is for (default 2).' },
        maxDistanceKm: { type: 'number', minimum: 1, maximum: 300, description: 'Only events this close to home.' },
        onlyFreeDays: { type: 'boolean', description: 'Only events on days the family calendar is free.' },
      },
      additionalProperties: false,
    },
    async run(
      input: {
        when?: (typeof WHEN)[number];
        from?: string;
        to?: string;
        category?: string;
        area?: string;
        search?: string;
        free?: boolean;
        budget?: number;
        people?: number;
        maxDistanceKm?: number;
        onlyFreeDays?: boolean;
      },
      ctx,
    ) {
      const from = input.from ? requireDate(input.from, 'from') : undefined;
      const to = input.to ? requireDate(input.to, 'to') : undefined;
      if (from && to && to < from) throw new ToolError('"to" is before "from".');
      const page = need(
        await call<LocalEventPage>(ctx, 'GET', '/api/discover/local', {
          query: {
            when: input.when,
            from,
            to,
            category: input.category,
            area: input.area,
            q: input.search,
            free: input.free ? 'true' : undefined,
            budget: input.budget,
            people: input.budget !== undefined ? Math.round(input.people ?? 2) : undefined,
            maxDistanceKm: input.maxDistanceKm,
            limit: 200,
          },
        }),
        'local events',
      );
      // Only listings whose provider allows AI use (core/providers): restricted content never reaches the model.
      const all = Array.isArray(page?.events) ? page.events : [];
      let events = all.filter((e) => e.sources.length > 0 && e.sources.every((s) => ctx.app.providers.sourceAllowsAi(s.sourceId)));
      const withheld = all.length - events.length;

      // Family availability, only where it is cheap to know (a short range). An event already running, or lasting
      // several days, counts on each of its days in the asked range.
      let freeDays: Map<string, boolean> | null = null;
      const firstDay = (e: LocalEvent) => (e.startDate > page.from ? e.startDate : page.from);
      const lastDay = (e: LocalEvent) => (e.endDate < page.to ? e.endDate : page.to);
      const latestStart = events.reduce((m, e) => (e.startDate > m ? e.startDate : m), page.from);
      const startSpan = Math.min(daysBetween(page.from, page.to), daysBetween(page.from, latestStart));
      if (events.length && startSpan <= FREE_DAYS_MAX) {
        const latestEnd = events.reduce((m, e) => (lastDay(e) > m ? lastDay(e) : m), page.from);
        const span = Math.max(0, startSpan, Math.min(FREE_DAYS_MAX, daysBetween(page.from, latestEnd)));
        const res = await call<FreeDay[]>(ctx, 'GET', '/api/discover/free-days', { query: { from: page.from, to: addDays(page.from, span) } });
        if (res.ok && Array.isArray(res.data)) freeDays = new Map(res.data.map((d) => [d.date, d.free]));
      }
      const freeDay = (e: LocalEvent): string | null => {
        for (let d = firstDay(e); d <= lastDay(e) && freeDays?.has(d); d = addDays(d, 1)) if (freeDays.get(d)) return d;
        return null;
      };
      if (input.onlyFreeDays) {
        if (!freeDays) throw new ToolError('Family availability is only checked for ranges up to two months; narrow the dates.');
        events = events.filter((e) => freeDay(e) !== null);
      }

      // Which day the family calendar was looked at, when it is not the day the event started.
      const calendarDay = (e: LocalEvent) => {
        const day = (input.onlyFreeDays ? freeDay(e) : null) ?? firstDay(e);
        if (!freeDays?.has(day)) return {};
        return { familyCalendarFree: freeDays.get(day), ...(day !== e.startDate ? { familyCalendarDay: day } : {}) };
      };
      const people = input.people !== undefined || input.budget !== undefined ? Math.round(input.people ?? 2) : null;
      const shown = events.slice(0, LIMIT);
      return {
        data: {
          from: page.from,
          to: page.to,
          count: events.length,
          events: shown.map((e) => ({
            title: oneLine(e.title, 100),
            ...(e.status !== 'scheduled' ? { status: e.status, ...(e.statusNote ? { statusNote: oneLine(e.statusNote, 120) } : {}) } : {}),
            day: shortDate(e.startDate),
            date: e.startDate,
            ...(e.endDate !== e.startDate ? { until: e.endDate } : {}),
            ...(e.allDay || !e.startTime ? {} : { start: isoLocal(ctx.tz, e.start) }),
            where: oneLine([e.venue, e.town].filter(Boolean).join(', '), 90) || undefined,
            ...(e.distanceKm !== null ? { distanceKm: Math.round(e.distanceKm), ...(e.distanceApprox ? { distanceIsApprox: true } : {}) } : {}),
            price: price(e) ?? 'Unknown',
            ...(people && !e.free && e.priceMin !== null ? { estimatedPartyFrom: formatMoney(e.priceMin * people, e.currency), people } : {}),
            availability: e.status === 'cancelled' || e.status === 'postponed' ? e.status : 'Check with venue',
            categories: e.categories,
            ...calendarDay(e),
            ...(e.saved ? { saved: true } : {}),
            ...(e.calendarEventId ? { alreadyOnCalendar: true } : {}),
            source: e.sources.map((s) => s.label).join(', '),
            url: e.bookingUrl ?? e.url,
          })),
          ...(events.length > LIMIT ? { note: `Showing ${LIMIT} of ${events.length}; narrow the dates, area or category for more.` } : {}),
          ...(withheld > 0 ? { notShown: `${withheld} more listed in Discover from sources whose licence does not allow AI summaries: find_things_to_do can offer them as picks the app shows, or the family can see them on the Discover page.` } : {}),
          ...(events.length === 0 ? { note: 'Nothing listed for that. Homewick only knows events from the sources switched on in Discover → Event sources.' } : {}),
        },
        actions: shown.slice(0, 3).map((e) => ({ kind: 'link' as const, label: oneLine(e.title, 120), url: `/discover/event/${encodeURIComponent(e.id)}` })),
      };
    },
  },
];

registerTools(DISCOVER_TOOLS);
