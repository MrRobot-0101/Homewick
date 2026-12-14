/**
 * Ember's tool for offers (Discover → Exclusive Offers and Free Tickets).
 *
 * Suggestions only: it reads the offers Homewick has collected or the family imported, with the family's
 * memberships and calendar, and never saves, books or adds anything. Real figures only: prices, savings and
 * dates come from the stored offers, and a saving is described as confirmed only when the household checked
 * the standard price. Member-only codes are never returned (they stay in the app, for grown-ups).
 * Every call goes through Homewick's own routes as the person asking.
 */
import type { FreeDay, MembershipsInfo, Offer, OfferPage } from '@homewick/shared';
import { addDays } from '../../core/util.js';
import { daysBetween, isoLocal, oneLine, shortDate } from './format.js';
import { offerCost } from '../discover/party-cost.js';
import { formatMoney } from '../discover/text.js';
import { DAY, ToolError, call, need, registerTools, requireDate, type ToolDef } from './tools.js';

/** Kept in step with OfferKind in packages/shared/src/discover.ts. */
const OFFER_KINDS = [
  'free-tickets', 'discounted-tickets', 'member-event', 'ballot', 'ticket-release', 'theme-park', 'restaurant', 'spa', 'hotel',
  'two-for-one', 'last-minute', 'seasonal', 'cinema-theatre', 'day-out',
] as const;
const WHEN = ['this-weekend', 'next-weekend', 'this-month', 'any'] as const;
const LIMIT = 12;
const FREE_DAYS_MAX = 62;

/** Saturday..Sunday of this weekend (today if it is the weekend), or the one after. */
export function weekendRange(today: string, next: boolean): { from: string; to: string } {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0 Sunday … 6 Saturday
  const sat = dow === 0 ? addDays(today, -1) : addDays(today, 6 - dow);
  const from = next ? addDays(sat, 7) : dow === 0 ? today : sat;
  return { from, to: addDays(next ? addDays(sat, 7) : sat, 1) };
}

function partyEstimate(o: Offer, people: number | null) {
  if (!people || o.free) return {};
  const total = offerCost(o, people);
  if (total === null) return { estimatedPartyCost: 'Unknown' };
  const from = /^from$/i.test(o.priceText ?? '') ? 'from ' : '';
  return { estimatedPartyCost: from + formatMoney(total, o.currency), people };
}

function priceOf(o: Offer): string | undefined {
  if (o.free) return 'Free';
  if (o.discountedPrice === null) return undefined;
  const base = formatMoney(o.discountedPrice, o.currency);
  const from = o.priceText && /^from$/i.test(o.priceText) ? 'from ' : '';
  if (o.pricePer === 'person') return `${from}${base} per person`;
  if (o.pricePer === 'group' && o.groupSize) return `${from}${base} for ${o.groupSize}`;
  return `${from}${base}`;
}

/** The figures Ember may quote, labelled with whose they are. */
function savingOf(o: Offer): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (o.saving.status === 'confirmed') out.savingConfirmed = o.saving.note;
  else if (o.saving.status === 'not-verified') out.savingNotVerified = o.saving.note; // against a price the family typed in or imported
  else if (o.saving.status === 'no-saving') out.noSaving = o.saving.note;
  else if (o.standardPrice !== null || o.percentSaved !== null) {
    out.savingNotChecked = o.saving.note; // "Needs confirmation – standard price not checked"
    if (o.standardPrice !== null) out.providersOwnWasPrice = formatMoney(o.standardPrice, o.currency);
    if (o.percentSaved !== null) out.providersStatedPercentOff = o.percentSaved;
  }
  return out;
}

export const OFFER_TOOLS: ToolDef[] = [
  {
    name: 'find_offers',
    label: 'Looking at offers…',
    area: 'discover',
    description:
      "Real offers Homewick holds: member-only offers and events (for the family's memberships), free tickets, ballots, ticket releases, and local deals (Wowcher, imported emails and links). Each says whether the family holds the membership it needs, whether it is verified or still needs checking, its price and dates, and whether the family calendar is free on its event day. Savings: only quote 'savingConfirmed' as a verified saving (checked against the attraction's own price, read live); 'savingNotVerified' is against a price the family entered or imported, so say it has not been verified; when 'savingNotChecked' is present, say the saving is the provider's own claim and the standard price has not been checked. Suggestions only: you cannot save, book or add to the calendar; codes are never available to you. Combine with find_local_events for events on the same days. Never describe an offer that is not in the results.",
    schema: {
      type: 'object',
      properties: {
        section: { type: 'string', enum: ['exclusive', 'free-tickets', 'all'], description: "'exclusive' = member-only offers and events; 'free-tickets' = free tickets, ballots and releases." },
        kind: { type: 'string', enum: OFFER_KINDS, description: 'Only this kind of offer.' },
        when: { type: 'string', enum: WHEN, description: 'Offers usable in this range. Use from/to for anything else.' },
        from: DAY,
        to: DAY,
        budget: { type: 'number', minimum: 0, maximum: 10000, description: 'Most the party should pay in pounds. Offers without a price are left out.' },
        people: { type: 'number', minimum: 1, maximum: 20, description: 'How many people the budget is for (default 2).' },
        minPercent: { type: 'number', minimum: 0, maximum: 100, description: 'Only offers with at least this percentage off (as stated).' },
        eligibleOnly: { type: 'boolean', description: 'Only offers the family can use with the memberships they hold.' },
        maxDistanceKm: { type: 'number', minimum: 1, maximum: 1000, description: 'Only offers this close to home.' },
        search: { type: 'string', maxLength: 100, description: 'Words to look for (a venue, a town, "afternoon tea").' },
      },
      additionalProperties: false,
    },
    async run(
      input: {
        section?: 'exclusive' | 'free-tickets' | 'all';
        kind?: string;
        when?: (typeof WHEN)[number];
        from?: string;
        to?: string;
        budget?: number;
        people?: number;
        minPercent?: number;
        eligibleOnly?: boolean;
        maxDistanceKm?: number;
        search?: string;
      },
      ctx,
    ) {
      let from = input.from ? requireDate(input.from, 'from') : undefined;
      let to = input.to ? requireDate(input.to, 'to') : undefined;
      if (input.when === 'this-weekend' || input.when === 'next-weekend') ({ from, to } = weekendRange(ctx.today, input.when === 'next-weekend'));
      else if (input.when === 'this-month') {
        // Today to the last day of this month.
        from = ctx.today;
        to = addDays(`${addDays(`${ctx.today.slice(0, 8)}01`, 32).slice(0, 8)}01`, -1);
      }
      if (from && to && to < from) throw new ToolError('"to" is before "from".');
      const page = need(
        await call<OfferPage>(ctx, 'GET', '/api/discover/offers', {
          query: {
            section: input.section && input.section !== 'all' ? input.section : undefined,
            kind: input.kind,
            from,
            to,
            budget: input.budget,
            people: input.budget !== undefined ? Math.round(input.people ?? 2) : undefined,
            minPercent: input.minPercent,
            eligibleOnly: input.eligibleOnly ? 'true' : undefined,
            maxDistanceKm: input.maxDistanceKm,
            q: input.search,
            limit: 100,
          },
        }),
        'offers',
      );
      // Offers a feed collected under a licence that does not allow AI use (Awin) never reach the model (core/providers).
      // The family's own offers (email, link, typed in) always may.
      const all = Array.isArray(page?.offers) ? page.offers : [];
      const offers = all.filter((o) => o.origin !== 'source' || ctx.app.providers.sourceAllowsAi(o.sourceId));
      const withheld = all.length - offers.length;
      const total = Math.max(0, page.total - withheld);

      // The family's memberships (names only), so Ember can say which card to use.
      const held = await call<MembershipsInfo>(ctx, 'GET', '/api/discover/memberships');
      const memberships = held.ok ? held.data.memberships.filter((m) => m.active).map((m) => m.name) : undefined;

      // Family availability on event days, when the days are close enough to check cheaply.
      const days = offers.map((o) => o.eventStart).filter((d): d is string => !!d && d >= ctx.today);
      let freeDays: Map<string, boolean> | null = null;
      if (days.length) {
        const first = days.reduce((a, b) => (a < b ? a : b));
        const last = days.reduce((a, b) => (a > b ? a : b));
        if (daysBetween(first, last) <= FREE_DAYS_MAX) {
          const res = await call<FreeDay[]>(ctx, 'GET', '/api/discover/free-days', { query: { from: first, to: last } });
          if (res.ok && Array.isArray(res.data)) freeDays = new Map(res.data.map((d) => [d.date, d.free]));
        }
      }

      const people = input.people !== undefined || input.budget !== undefined ? Math.round(input.people ?? 2) : null;
      const shown = offers.slice(0, LIMIT);
      return {
        data: {
          ...(from ? { from, to } : {}),
          count: total,
          ...(memberships ? { familyMemberships: memberships } : {}),
          offers: shown.map((o) => ({
            title: oneLine(o.title, 110),
            from: o.provider || undefined,
            kinds: o.kinds,
            ...(o.membershipKey ? { needsMembership: o.membershipName, familyHasIt: o.eligible } : {}),
            verification: o.verification === 'verified' ? 'verified' : 'needs checking (not confirmed with the provider)',
            price: priceOf(o) ?? 'Unknown',
            ...partyEstimate(o, people),
            availability: 'Check with provider',
            ...(o.bookFrom ? { usableFrom: o.bookFrom } : {}),
            ...(o.bookUntil ? { usableUntil: o.bookUntil } : {}),
            ...savingOf(o),
            where: oneLine([o.venue, o.town].filter(Boolean).join(', '), 90) || undefined,
            ...(o.distanceKm !== null ? { distanceKm: Math.round(o.distanceKm), ...(o.distanceApprox ? { distanceIsApprox: true } : {}) } : {}),
            ...(o.exceptional ? { worthTheTrip: true } : {}),
            ...(o.eventStart ? { eventDay: shortDate(o.eventStart), eventDate: o.eventStart, ...(o.eventEnd && o.eventEnd !== o.eventStart ? { until: o.eventEnd } : {}) } : {}),
            ...(o.eventStart && freeDays?.has(o.eventStart) ? { familyCalendarFree: freeDays.get(o.eventStart) } : {}),
            ...(o.ballotClosesOn ? { ballotCloses: o.ballotClosesOn } : {}),
            ...(o.releaseAt ? { ticketsOnSale: isoLocal(ctx.tz, o.releaseAt) } : {}),
            ...(o.expiresOn ? { offerEnds: o.expiresOn } : {}),
            ...(o.restrictions ? { terms: oneLine(o.restrictions, 220) } : {}),
            ...(o.saved ? { saved: true } : {}),
            url: o.url || undefined,
          })),
          ...(total > LIMIT ? { note: `Showing ${LIMIT} of ${total}; narrow it down for more.` } : {}),
          ...(withheld > 0 ? { notShown: `${withheld} more in Discover from feeds whose licence does not allow AI use: the family can see them on the Offers page.` } : {}),
          ...(total === 0 ? { note: 'No offers match. Homewick only knows offers from the sources switched on and those the family imported.' } : {}),
        },
        actions: shown.slice(0, 3).map((o) => ({ kind: 'link' as const, label: oneLine(o.title, 120), url: `/discover/offers?offer=${encodeURIComponent(o.id)}` })),
      };
    },
  },
];

registerTools(OFFER_TOOLS);
