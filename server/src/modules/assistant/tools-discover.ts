/**
 * Ember's tools for local events (Discover → What's On).
 *
 * Suggestions only: these tools read what Homewick has collected from the event sources an admin has
 * switched on. They never add anything to the calendar, save, hide or book; the family does that
 * themselves from the Discover page (each event links there). Every call goes through Homewick's own
 * routes as the person asking, so a child sees what a child may see.
 */
import type { FreeDay, LocalEvent, LocalEventPage } from '@homewick/shared';
import { addDays } from '../../core/util.js';
import { daysBetween, isoLocal, oneLine, shortDate } from './format.js';
import { formatMoney } from '../discover/text.js';
import { DAY, ToolError, call, need, registerTools, requireDate, type ToolDef } from './tools.js';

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

export const DISCOVER_TOOLS: ToolDef[] = [
  {
    name: 'find_local_events',
    label: 'Looking at local events…',
    area: 'discover',
    description:
      "Real upcoming local events Homewick has collected from official listings (markets, music, theatre, fireworks, family days, food festivals and so on) within the household's area. Filter by when, category, town, budget, free, or words. Each event says whether the family calendar is free that day. Suggestions only: you cannot add, save or book — point the family to the event's page. Never describe an event that is not in the results.",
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

      // Family availability, only where it is cheap to know (a short range).
      let freeDays: Map<string, boolean> | null = null;
      const lastDay = events.reduce((m, e) => (e.startDate > m ? e.startDate : m), page.from);
      const span = Math.min(daysBetween(page.from, page.to), daysBetween(page.from, lastDay));
      if (events.length && span <= FREE_DAYS_MAX) {
        const res = await call<FreeDay[]>(ctx, 'GET', '/api/discover/free-days', { query: { from: page.from, to: addDays(page.from, Math.max(0, span)) } });
        if (res.ok && Array.isArray(res.data)) freeDays = new Map(res.data.map((d) => [d.date, d.free]));
      }
      if (input.onlyFreeDays) {
        if (!freeDays) throw new ToolError('Family availability is only checked for ranges up to two months; narrow the dates.');
        events = events.filter((e) => freeDays!.get(e.startDate) === true);
      }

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
            ...(freeDays?.has(e.startDate) ? { familyCalendarFree: freeDays.get(e.startDate) } : {}),
            ...(e.saved ? { saved: true } : {}),
            ...(e.calendarEventId ? { alreadyOnCalendar: true } : {}),
            source: e.sources.map((s) => s.label).join(', '),
            url: e.bookingUrl ?? e.url,
          })),
          ...(events.length > LIMIT ? { note: `Showing ${LIMIT} of ${events.length}; narrow the dates, area or category for more.` } : {}),
          ...(withheld > 0 ? { notShown: `${withheld} more listed in Discover from sources whose licence does not allow AI use: the family can see them on the Discover page.` } : {}),
          ...(events.length === 0 ? { note: 'Nothing listed for that. Homewick only knows events from the sources switched on in Discover → Event sources.' } : {}),
        },
        actions: shown.slice(0, 3).map((e) => ({ kind: 'link' as const, label: oneLine(e.title, 120), url: `/discover/event/${encodeURIComponent(e.id)}` })),
      };
    },
  },
];

registerTools(DISCOVER_TOOLS);
