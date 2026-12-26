/**
 * Offers as people see them: memberships matched, distance and "exceptional" worked out, the saving check
 * applied, codes only for grown-ups. Pure functions over the store, so routes, feeds, search and Ember all
 * share one set of rules.
 */
import type { FastifyInstance } from 'fastify';
import type { ID, IsoDate, Membership, Offer, OfferCalendarItem, OfferKind, OfferPrefs, OfferQuery, SessionRole } from '@homewick/shared';
import { localDate } from '../../../core/util.js';
import { coarsePoint } from '../events/model.js';
import { offerCost } from '../party-cost.js';
import { normaliseKey } from '../text.js';
import { lastUsefulDay } from './ingest.js';
import { haversineKm, placeIn } from './places.js';
import { presetByKey } from './presets.js';
import { savingCheck } from './saving.js';
import type { MembershipRow, OfferRow, OffersStore } from './store.js';

export interface Viewer {
  role: SessionRole;
  memberId: ID | null;
}

export const isGrownUp = (v: Viewer) => v.role === 'admin' || v.role === 'adult';

const SOURCE_LABELS: Record<string, string> = {
  wowcher: 'Wowcher',
  awin: 'Awin',
  email: 'Imported email',
  link: 'Shared link',
  manual: 'Added by hand',
};

/** Exclusive Offers: anything that needs a membership. Free Tickets: free tickets and ballots. */
const EXCLUSIVE_KINDS: OfferKind[] = ['member-event'];
const FREE_TICKET_KINDS: OfferKind[] = ['free-tickets', 'ballot'];

export function membershipView(m: MembershipRow, today: IsoDate): Membership {
  return { ...m, active: !m.expiresOn || m.expiresOn >= today };
}

export interface OffersContext {
  store: OffersStore;
  tz: string;
  today: IsoDate;
  home: { latitude: number; longitude: number } | null;
  radiusKm: number;
  prefs: OfferPrefs;
  /** Active memberships by preset key and by lower-cased name. */
  held: Map<string, MembershipRow>;
  checks: ReturnType<OffersStore['priceChecks']>;
  codes: Set<ID>;
  names: Map<ID, string>;
  dayLabel: (iso: string) => string;
  /**
   * May this stored offer be shown here? A feed-collected offer ('source') only while its provider is active
   * (core/providers); the family's own offers (email, link, typed in) always. Hidden offers stay in the database.
   */
  shown?: (row: OfferRow) => boolean;
}

/** Whether a stored offer may be shown (see `OffersContext.shown`). */
export const offerShown = (ctx: Pick<OffersContext, 'shown'>, row: OfferRow): boolean => (ctx.shown ? ctx.shown(row) : true);

export function offersContext(app: FastifyInstance, store: OffersStore): OffersContext {
  const s = app.settings.get();
  const tz = s.timezone || 'Europe/London';
  const today = localDate(tz);
  const held = new Map<string, MembershipRow>();
  for (const m of store.memberships()) {
    if (m.expiresOn && m.expiresOn < today) continue;
    if (m.presetKey) held.set(m.presetKey, m);
    held.set(normaliseKey(m.name), m);
  }
  let names = new Map<ID, string>();
  try {
    names = new Map(app.listMembers().map((m) => [m.id, m.name]));
  } catch {
    /* no members yet */
  }
  return {
    store,
    shown: (row) => row.origin !== 'source' || app.providers.sourceVisible(row.sourceId),
    tz,
    today,
    home: typeof s.latitude === 'number' && typeof s.longitude === 'number' ? { latitude: s.latitude, longitude: s.longitude } : null,
    radiusKm: s.searchRadiusKm || 40,
    prefs: store.prefs(),
    held,
    checks: store.priceChecks(),
    codes: store.offerIdsWithCodes(),
    names,
    dayLabel: (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso)),
  };
}

/** Does the household hold this membership? By preset key, or by the name of one typed in by hand. */
export function holds(ctx: Pick<OffersContext, 'held'>, key: string): boolean {
  return ctx.held.has(key) || ctx.held.has(normaliseKey(presetByKey(key)?.name ?? key));
}

/** Distance from home: the offer's coordinates, else its town (approximate). */
export function distanceKm(o: OfferRow, home: OffersContext['home']): { km: number | null; approx: boolean } {
  if (!home) return { km: null, approx: false };
  if (typeof o.latitude === 'number' && typeof o.longitude === 'number') return { km: Math.round(haversineKm(home.latitude, home.longitude, o.latitude, o.longitude) * 10) / 10, approx: false };
  const place = placeIn(`${o.town} ${o.venue}`) ?? (o.town ? null : placeIn(o.title));
  return place ? { km: Math.round(haversineKm(home.latitude, home.longitude, place.latitude, place.longitude) * 10) / 10, approx: true } : { km: null, approx: false };
}

export function toView(o: OfferRow, ctx: OffersContext, viewer: Viewer, marks: Map<ID, { saved: boolean; hidden: boolean }>): Offer {
  const preset = presetByKey(o.membershipKey);
  const membershipName = preset?.name ?? (o.membershipKey ? o.membershipKey : null);
  // Which memberships the household holds is not told to a wall display (the memberships list is refused to it too).
  const eligible = !o.membershipKey || (viewer.role !== 'display' && holds(ctx, o.membershipKey));
  const { km: dist, approx } = distanceKm(o, viewer.role === 'display' ? coarsePoint(ctx.home) : ctx.home);
  const outsideRadius = dist !== null && dist > ctx.radiusKm;
  const exceptional = outsideRadius && dist! <= ctx.prefs.travelKm && (o.percentSaved ?? 0) >= ctx.prefs.exceptionalPercent;
  const mark = marks.get(o.id);
  const grown = isGrownUp(viewer);
  const hasCode = ctx.codes.has(o.id);
  const tfo = (() => {
    if (o.free) return 0;
    if (o.discountedPrice == null) return null;
    if (o.pricePer === 'person') return Math.round(o.discountedPrice * 200) / 100;
    if (o.pricePer === 'group' && o.groupSize === 2) return o.discountedPrice;
    return null;
  })();
  return {
    id: o.id,
    uid: o.uid,
    title: o.title,
    description: o.description,
    provider: o.provider,
    kinds: o.kinds,
    origin: o.origin,
    sourceId: o.sourceId,
    sourceLabel: SOURCE_LABELS[o.sourceId] ?? o.sourceId,
    url: o.url,
    imageUrl: o.imageUrl,
    venue: o.venue,
    town: o.town,
    latitude: o.latitude,
    longitude: o.longitude,
    distanceKm: dist,
    distanceApprox: approx,
    standardPrice: o.standardPrice,
    discountedPrice: o.discountedPrice,
    currency: o.currency,
    percentSaved: o.percentSaved,
    pricePer: o.pricePer,
    groupSize: o.groupSize,
    totalForTwo: tfo,
    priceText: o.priceText,
    free: o.free,
    expiresOn: o.expiresOn,
    bookFrom: o.bookFrom,
    bookUntil: o.bookUntil,
    eventStart: o.eventStart,
    eventEnd: o.eventEnd,
    ballotClosesOn: o.ballotClosesOn,
    releaseAt: o.releaseAt,
    membershipKey: o.membershipKey,
    membershipName,
    eligible,
    restrictions: o.restrictions,
    verification: o.verification,
    lastVerifiedAt: o.lastVerifiedAt,
    verifiedByName: o.verifiedBy ? (ctx.names.get(o.verifiedBy) ?? null) : null,
    saving: savingCheck(o, ctx.checks, ctx.dayLabel),
    // A wall display or a child learns nothing about codes; grown-ups see whether one is stored and what it is.
    hasCode: grown ? hasCode : false,
    code: grown && hasCode ? ctx.store.codeFor(o.id) : null,
    exceptional,
    status: o.status,
    saved: viewer.role === 'display' ? false : (mark?.saved ?? false),
    hidden: viewer.role === 'display' ? false : (mark?.hidden ?? false),
    firstSeenAt: o.firstSeenAt,
    updatedAt: o.updatedAt,
  };
}

/** The day range an offer is usable over, for date filters. */
function usable(o: Offer): { from: IsoDate | null; to: IsoDate | null } {
  return { from: o.eventStart ?? o.bookFrom ?? null, to: lastUsefulDay(o) };
}

export function inSection(o: Pick<Offer, 'kinds' | 'membershipKey' | 'free'>, section: OfferQuery['section']): boolean {
  if (!section || section === 'all') return true;
  if (section === 'exclusive') return !!o.membershipKey || o.kinds.some((k) => EXCLUSIVE_KINDS.includes(k));
  return o.kinds.some((k) => FREE_TICKET_KINDS.includes(k)) || (o.free && o.kinds.includes('discounted-tickets'));
}

/** Within reach: near home, an exceptional deal within the travelling distance, or online/national (no place). */
export function withinReach(o: Offer, ctx: Pick<OffersContext, 'radiusKm'>, maxDistanceKm?: number): boolean {
  if (o.distanceKm === null) return true;
  if (maxDistanceKm !== undefined) return o.distanceKm <= maxDistanceKm;
  return o.distanceKm <= ctx.radiusKm || o.exceptional;
}

export function listOffers(ctx: OffersContext, viewer: Viewer, q: OfferQuery): { offers: Offer[]; total: number } {
  const marks = ctx.store.marks(viewer.memberId);
  const rows = q.includeExpired ? ctx.store.offers() : ctx.store.offers("status = 'active'");
  const needle = q.q ? normaliseKey(q.q) : '';
  const people = q.people ?? 2;
  const out: Offer[] = [];
  for (const row of rows) {
    if (!offerShown(ctx, row)) continue;
    const o = toView(row, ctx, viewer, marks);
    if (!q.includeHidden && o.hidden) continue;
    if (q.saved && !o.saved) continue;
    if (!inSection(o, q.section)) continue;
    if (q.kind && !o.kinds.includes(q.kind)) continue;
    if (q.verifiedOnly && o.verification !== 'verified') continue;
    if (q.eligibleOnly && viewer.role !== 'display' && !o.eligible) continue;
    if (q.minPercent !== undefined && !((o.percentSaved ?? (o.free ? 100 : 0)) >= q.minPercent)) continue;
    if (!withinReach(o, ctx, q.maxDistanceKm)) continue;
    if (q.budget !== undefined) {
      const total = offerCost(o, people);
      if (total === null || (!o.free && o.currency !== 'GBP') || total > q.budget) continue;
    }
    if (q.from || q.to) {
      const u = usable(o);
      if (q.from && u.to && u.to < q.from) continue;
      if (q.to && u.from && u.from > q.to) continue;
    }
    if (needle && !normaliseKey(`${o.title} ${o.description} ${o.provider} ${o.venue} ${o.town}`).includes(needle)) continue;
    out.push(o);
  }
  // Exclusive and eligible first, then confirmed savings, then soonest closing, then the biggest saving.
  out.sort(
    (a, b) =>
      Number(b.eligible && !!b.membershipKey) - Number(a.eligible && !!a.membershipKey) ||
      Number(b.saving.status === 'confirmed') - Number(a.saving.status === 'confirmed') ||
      (lastUsefulDay(a) ?? '9999').localeCompare(lastUsefulDay(b) ?? '9999') ||
      (b.percentSaved ?? 0) - (a.percentSaved ?? 0) ||
      a.title.localeCompare(b.title),
  );
  const total = out.length;
  return { offers: out.slice(0, Math.min(q.limit ?? 200, 500)), total };
}

/** A calendar entry with the offer it came from (feeds need the row's uid, sequence and status). */
export interface CalendarEntry {
  item: OfferCalendarItem;
  row: OfferRow;
}

/**
 * Dated entries for the optional calendar layers and the offer ICS feeds. Never codes. Ordinary ongoing
 * discounts stay out: an expiry only appears for saved offers, member-only offers the household can use,
 * free tickets and ballots. `withdrawn` also returns offers a source withdrew (feeds send them as cancelled).
 */
export function calendarEntries(ctx: OffersContext, from: IsoDate, to: IsoDate, layers?: Partial<OfferPrefs['layers']>, opts: { withdrawn?: boolean } = {}): CalendarEntry[] {
  const want = { memberEvents: true, expiries: true, ballots: true, releases: true, ...layers };
  const saved = ctx.store.savedByAnyone();
  const out: CalendarEntry[] = [];
  const within = (a: IsoDate, b: IsoDate) => b >= from && a <= to;
  const rows = opts.withdrawn ? ctx.store.offers("status IN ('active', 'withdrawn')") : ctx.store.offers("status = 'active'");
  for (const o of rows) {
    if (!offerShown(ctx, o)) continue;
    const eligible = !o.membershipKey || holds(ctx, o.membershipKey);
    const push = (item: OfferCalendarItem) => out.push({ item, row: o });
    if (want.memberEvents && o.eventStart && o.kinds.includes('member-event')) {
      const end = o.eventEnd ?? o.eventStart;
      if (within(o.eventStart, end)) push({ id: `${o.id}:event`, offerId: o.id, layer: 'member-events', title: o.title, startDate: o.eventStart, endDate: end, at: null, url: o.url });
    }
    if (want.ballots && o.ballotClosesOn && within(o.ballotClosesOn, o.ballotClosesOn)) {
      push({ id: `${o.id}:ballot`, offerId: o.id, layer: 'ballots', title: `Ballot closes: ${o.title}`, startDate: o.ballotClosesOn, endDate: o.ballotClosesOn, at: null, url: o.url });
    }
    if (want.releases && o.releaseAt) {
      const day = localDate(ctx.tz, new Date(o.releaseAt));
      if (within(day, day)) push({ id: `${o.id}:release`, offerId: o.id, layer: 'releases', title: `Tickets on sale: ${o.title}`, startDate: day, endDate: day, at: o.releaseAt, url: o.url });
    }
    const special = saved.has(o.id) || (!!o.membershipKey && eligible) || o.kinds.includes('free-tickets') || o.kinds.includes('ballot');
    if (want.expiries && o.expiresOn && special && within(o.expiresOn, o.expiresOn)) {
      push({ id: `${o.id}:expiry`, offerId: o.id, layer: 'expiries', title: `Offer ends: ${o.title}`, startDate: o.expiresOn, endDate: o.expiresOn, at: null, url: o.url });
    }
  }
  return out.sort((a, b) => a.item.startDate.localeCompare(b.item.startDate) || a.item.title.localeCompare(b.item.title));
}

export function calendarItems(ctx: OffersContext, from: IsoDate, to: IsoDate, layers?: Partial<OfferPrefs['layers']>): OfferCalendarItem[] {
  return calendarEntries(ctx, from, to, layers).map((e) => e.item);
}
