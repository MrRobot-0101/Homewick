/**
 * Offers & memberships routes (the offers half of the discover module).
 *
 *   GET    /api/discover/memberships                    → MembershipsInfo (signed-in members; not wall displays)
 *   POST   /api/discover/memberships                    (adult, MembershipInput) → Membership
 *   PATCH  /api/discover/memberships/:id                (adult) → Membership
 *   DELETE /api/discover/memberships/:id                (adult) → { ok }
 *   GET    /api/discover/offers?…                       → OfferPage (codes only for grown-ups; nothing for a child)
 *   GET    /api/discover/offers/:id                     → Offer
 *   POST   /api/discover/offers                         (adult, OfferInput) → Offer (imported / typed in)
 *   PATCH  /api/discover/offers/:id                     (adult, Partial<OfferInput>) → Offer (imported / typed-in offers)
 *   POST   /api/discover/offers/:id/confirm             (adult) → Offer: "I've checked it" (needs-checking → verified)
 *   DELETE /api/discover/offers/:id                     (adult; imported / typed-in only) → { ok } (Recently deleted)
 *   POST   /api/discover/offers/:id/mark                ({ saved?, hidden? }; members) → Offer
 *   POST   /api/discover/offers/import/email            (adult, { text }) → OfferDraft (nothing saved)
 *   POST   /api/discover/offers/import/link             (adult, { url }) → OfferLinkImportResult (nothing saved)
 *   GET    /api/discover/offers/prices                  → OfferPriceCheck[] · POST (adult) · DELETE /:id (adult)
 *   POST   /api/discover/offers/prices/refresh          (admin) → { stored }: read the attractions' price pages now (prices.ts)
 *   GET|PUT /api/discover/offers/prefs                  → OfferPrefs (PUT adult)
 *   GET    /api/discover/offers/calendar?from&to[&layers=a,b] → OfferCalendarItem[] (never codes)
 *   GET    /ical/discover/<household token>/offers-{member-events,expiries,ballots,releases}.ics (feeds.ts)
 *
 * Codes: stored adults-only in `discover_offer_codes`; returned only to admin/adult sessions in the app; never in
 * ICS feeds, search, the activity log, the wall display or Ember's answers.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type {
  ID,
  Membership,
  MembershipsInfo,
  Offer,
  OfferCalendarItem,
  OfferDraft,
  OfferLinkImportResult,
  OfferPage,
  OfferPrefs,
  OfferPriceCheck,
} from '@homewick/shared';
import { addDays, badRequest, forbidden, isRealDay, localDate, newId, notFound, nowIso, parse } from '../../../core/util.js';
import { safeRequest, UnsafeUrlError, parsePublicUrl } from '../safeFetch.js';
import { hash, normaliseKey, truncate } from '../text.js';
import type { SourceRunner } from '../sources/runner.js';
import { classifyOffer, percentSaved } from './classify.js';
import { draftFromEmail } from './email.js';
import { contentHash, createOffersIngest, expireOffers, lastUsefulDay } from './ingest.js';
import { draftFromPage, linkPolicy, unreadLink } from './link.js';
import { placeIn } from './places.js';
import { presetByKey, publicPresets } from './presets.js';
import { buildOfferFeed, OFFER_FEEDS } from './feeds.js';
import { refreshLivePrices } from './prices.js';
import { localEventsOf } from '../events/setup.js';
import { calendarItems, isGrownUp, listOffers, membershipView, offerShown, offersContext, toView, type Viewer } from './service.js';
import { OffersStore, type OfferRow } from './store.js';

const MODULE = 'discover';
const OFFER_KINDS = [
  'free-tickets', 'discounted-tickets', 'member-event', 'ballot', 'ticket-release', 'theme-park', 'restaurant', 'spa', 'hotel',
  'two-for-one', 'last-minute', 'seasonal', 'cinema-theatre', 'day-out',
] as const;
const MEMBERSHIP_TYPES = ['discount-card', 'attraction-pass', 'loyalty', 'subscription', 'other'] as const;

const blank = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);
const isoDate = z.string().refine(isRealDay, 'Must be a date (YYYY-MM-DD)');
const optDate = z.preprocess((v) => (v === '' ? null : v), isoDate.nullable().optional());
const money = z.number().min(0).max(100_000).nullable().optional();

const membershipInput = z.object({
  name: z.string().trim().min(1, 'Give the membership a name').max(80),
  type: z.enum(MEMBERSHIP_TYPES).optional(),
  provider: z.string().trim().max(80).optional(),
  presetKey: z.string().max(60).nullable().optional(),
  holderIds: z.array(z.string().max(40)).max(20).optional(),
  expiresOn: optDate,
  notes: z.string().max(1000).optional(),
});

const offerInput = z.object({
  title: z.string().trim().min(1, 'Give the offer a title').max(200),
  description: z.string().max(3000).optional(),
  provider: z.string().max(80).optional(),
  url: z.string().max(2000).optional(),
  kinds: z.array(z.enum(OFFER_KINDS)).max(14).optional(),
  standardPrice: money,
  discountedPrice: money,
  /** The provider's own "25% off", for when no two prices give one. */
  percentSaved: z.number().min(0).max(100).nullable().optional(),
  pricePer: z.enum(['person', 'group']).nullable().optional(),
  groupSize: z.number().int().min(2).max(20).nullable().optional(),
  priceText: z.string().max(120).nullable().optional(),
  free: z.boolean().optional(),
  expiresOn: optDate,
  bookFrom: optDate,
  bookUntil: optDate,
  eventStart: optDate,
  eventEnd: optDate,
  ballotClosesOn: optDate,
  releaseAt: z.preprocess((v) => (v === '' ? null : v), z.string().datetime({ offset: true }).nullable().optional()),
  membershipKey: z.string().max(80).nullable().optional(),
  restrictions: z.string().max(2000).optional(),
  code: z.preprocess((v) => (typeof v === 'string' ? v.trim() || null : v), z.string().max(60).nullable().optional()),
  town: z.string().max(80).optional(),
  venue: z.string().max(120).optional(),
  origin: z.enum(['email', 'link', 'manual']).optional(),
  confirmed: z.boolean().optional(),
});

const offersQuery = z.object({
  section: z.preprocess(blank, z.enum(['all', 'exclusive', 'free-tickets']).optional()),
  kind: z.preprocess(blank, z.enum(OFFER_KINDS).optional()),
  q: z.preprocess(blank, z.string().max(100).optional()),
  minPercent: z.preprocess(blank, z.coerce.number().min(0).max(100).optional()),
  eligibleOnly: z.preprocess(blank, z.enum(['1', '0', 'true', 'false']).optional()),
  maxDistanceKm: z.preprocess(blank, z.coerce.number().min(0).max(2000).optional()),
  budget: z.preprocess(blank, z.coerce.number().min(0).max(100_000).optional()),
  people: z.preprocess(blank, z.coerce.number().int().min(1).max(20).optional()),
  from: z.preprocess(blank, isoDate.optional()),
  to: z.preprocess(blank, isoDate.optional()),
  verifiedOnly: z.preprocess(blank, z.enum(['1', '0', 'true', 'false']).optional()),
  saved: z.preprocess(blank, z.enum(['1', '0', 'true', 'false']).optional()),
  includeHidden: z.preprocess(blank, z.enum(['1', '0', 'true', 'false']).optional()),
  includeExpired: z.preprocess(blank, z.enum(['1', '0', 'true', 'false']).optional()),
  limit: z.preprocess(blank, z.coerce.number().int().min(1).max(500).optional()),
});
const flag = (v: string | undefined) => v === '1' || v === 'true';

const prefsInput = z.object({
  travelKm: z.number().min(0).max(1000).optional(),
  exceptionalPercent: z.number().min(0).max(100).optional(),
  layers: z.object({ memberEvents: z.boolean().optional(), expiries: z.boolean().optional(), ballots: z.boolean().optional(), releases: z.boolean().optional() }).optional(),
});

const priceInput = z.object({
  label: z.string().trim().min(1).max(120),
  keywords: z.array(z.string().trim().min(2).max(40)).min(1).max(6),
  price: z.number().min(0).max(10_000),
  url: z.string().max(2000).optional(),
  origin: z.enum(['household', 'link', 'email']).optional(),
});

const idParams = z.object({ id: z.string().min(1).max(40) });

function viewerOf(req: { auth: { role: Viewer['role']; memberId: ID | null } | null }): Viewer {
  return { role: req.auth?.role ?? 'display', memberId: req.auth?.memberId ?? null };
}

function httpUrlOrEmpty(url: string | undefined): string {
  if (!url) return '';
  const u = url.trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) throw badRequest('The link must start with http:// or https://');
  return u;
}

/**
 * A link whose path or query holds the code is cut back, as far as the site if need be. The site's own name is no
 * secret: a code that is a word in it ("LEGOLAND") leaves the link as it was.
 */
function linkWithout(url: string, holds: (s: string) => boolean): string {
  const afterSite = (s: string) => s.replace(/^https?:\/\/[^/?#@]*(?=[/?#]|$)/i, '');
  if (!holds(afterSite(url))) return url;
  const bare = url.split('?')[0]!.split('#')[0]!;
  if (!holds(afterSite(bare))) return bare;
  try {
    return `${new URL(bare).origin}/`;
  } catch {
    return '';
  }
}

/** Take a code out of every text field and the link before an offer is stored. */
export function scrubCode<T extends { title?: string; description?: string; restrictions?: string; url?: string; priceText?: string | null; provider?: string; venue?: string; town?: string }>(input: T, code: string): T {
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const clean = (s: string) => s.replace(new RegExp(escaped, 'gi'), '[code kept in Homewick]');
  // A link may spell the code with %-escapes.
  const holds = (s: string) => {
    let plain = s;
    try {
      plain = decodeURIComponent(s);
    } catch {
      /* not escaped text */
    }
    return new RegExp(escaped, 'i').test(`${s}\n${plain}`);
  };
  const out = { ...input };
  // A code with no figure in it is often just the name of the place or who runs it: those names are left alone.
  const names = /\d/.test(code) ? (['provider', 'venue', 'town'] as const) : [];
  for (const key of ['title', 'description', 'restrictions', 'priceText', ...names] as const) {
    const value = out[key];
    if (typeof value === 'string') (out as Record<string, unknown>)[key] = clean(value);
  }
  if (typeof out.url === 'string') out.url = linkWithout(out.url, holds);
  return out;
}

export interface OffersHandle {
  store: OffersStore;
  /** Offers as `viewer` sees them (for Ember and suggestions). */
  context(): ReturnType<typeof offersContext>;
}

export function registerOffers(app: FastifyInstance, runner: SourceRunner | null): OffersHandle {
  const store = new OffersStore(app.db);
  const tz = () => app.settings.get().timezone || 'Europe/London';
  const today = () => localDate(tz());
  const ctx = () => offersContext(app, store);
  const publish = () => app.bus.publish('discover');

  runner?.setIngest('offers', createOffersIngest(store, today) as Parameters<SourceRunner['setIngest']>[1], (sourceId) =>
    store.offers("source_id = ? AND status = 'active'", [sourceId]).length,
  );

  app.services.members?.onRemoved((memberId) => store.dropHolder(memberId));

  const noDisplay = (v: Viewer) => {
    if (v.role === 'display') throw forbidden('Not available on a wall display');
  };
  /**
   * Offers are commercial (some are affiliate links), so a child's account is never shown one: lists come back
   * empty, a single offer is "not there", and nothing can be saved. Whatever the app asks for.
   */
  const forChild = (v: Viewer) => v.role === 'child';

  /* ── Memberships ── */

  const membershipsInfo = (): MembershipsInfo => ({
    memberships: store.memberships().map((m) => membershipView(m, today())),
    presets: publicPresets(),
  });

  app.get('/api/discover/memberships', async (req): Promise<MembershipsInfo> => {
    noDisplay(viewerOf(req));
    return membershipsInfo();
  });

  const validHolders = (ids: ID[] | undefined): ID[] => {
    const known = new Set(app.listMembers().map((m) => m.id));
    return [...new Set((ids ?? []).filter((id) => known.has(id)))];
  };

  app.post('/api/discover/memberships', { config: { adult: true } }, async (req): Promise<Membership> => {
    const body = parse(membershipInput, req.body);
    const preset = presetByKey(body.presetKey ?? null);
    const at = nowIso();
    const row = {
      id: newId(),
      name: body.name,
      type: body.type ?? preset?.type ?? 'other',
      provider: body.provider ?? preset?.provider ?? '',
      presetKey: preset?.key ?? null,
      holderIds: validHolders(body.holderIds),
      expiresOn: body.expiresOn ?? null,
      notes: body.notes ?? '',
      createdAt: at,
      updatedAt: at,
    };
    store.saveMembership(row, req.auth?.memberId ?? null);
    app.services.activity?.record({ module: MODULE, action: 'created', recordType: 'discover.membership', recordId: row.id, summary: `Added the ${row.name} membership`, url: '/settings/memberships', actor: req, adultOnly: true });
    publish();
    return membershipView(row, today());
  });

  app.patch('/api/discover/memberships/:id', { config: { adult: true } }, async (req): Promise<Membership> => {
    const { id } = parse(idParams, req.params);
    const cur = store.membership(id);
    if (!cur) throw notFound('No such membership');
    const body = parse(membershipInput.partial(), req.body);
    const preset = body.presetKey !== undefined ? presetByKey(body.presetKey) : presetByKey(cur.presetKey);
    const next = {
      ...cur,
      name: body.name ?? cur.name,
      type: body.type ?? cur.type,
      provider: body.provider ?? cur.provider,
      presetKey: body.presetKey !== undefined ? (preset?.key ?? null) : cur.presetKey,
      holderIds: body.holderIds !== undefined ? validHolders(body.holderIds) : cur.holderIds,
      expiresOn: body.expiresOn !== undefined ? body.expiresOn : cur.expiresOn,
      notes: body.notes ?? cur.notes,
      updatedAt: nowIso(),
    };
    store.saveMembership(next, null);
    app.services.activity?.record({ module: MODULE, action: 'updated', recordType: 'discover.membership', recordId: id, summary: `Updated the ${next.name} membership`, url: '/settings/memberships', actor: req, adultOnly: true });
    publish();
    return membershipView(next, today());
  });

  app.delete('/api/discover/memberships/:id', { config: { adult: true } }, async (req) => {
    const { id } = parse(idParams, req.params);
    const cur = store.membership(id);
    if (!cur || !store.deleteMembership(id)) throw notFound('No such membership');
    app.services.trash?.put({ recordType: 'discover.membership', recordId: id, title: cur.name, snapshot: cur, actor: req, adultOnly: true });
    app.services.activity?.record({ module: MODULE, action: 'deleted', recordType: 'discover.membership', recordId: id, summary: `Removed the ${cur.name} membership`, url: '/settings/memberships', actor: req, adultOnly: true });
    publish();
    return { ok: true };
  });

  app.services.trash?.handler('discover.membership', {
    module: MODULE,
    restore(snapshot) {
      const m = snapshot as ReturnType<OffersStore['memberships']>[number];
      // Someone who has left the family since holds nothing.
      store.saveMembership({ ...m, holderIds: validHolders(m.holderIds) }, null);
      publish();
    },
  });

  /* ── Offers ── */

  app.get('/api/discover/offers', async (req): Promise<OfferPage> => {
    const q = parse(offersQuery, req.query);
    if (forChild(viewerOf(req))) return { offers: [], total: 0 };
    return listOffers(ctx(), viewerOf(req), {
      section: q.section,
      kind: q.kind,
      q: q.q,
      minPercent: q.minPercent,
      eligibleOnly: flag(q.eligibleOnly),
      maxDistanceKm: q.maxDistanceKm,
      budget: q.budget,
      people: q.people,
      from: q.from,
      to: q.to,
      verifiedOnly: flag(q.verifiedOnly),
      saved: flag(q.saved),
      includeHidden: flag(q.includeHidden),
      includeExpired: flag(q.includeExpired),
      limit: q.limit,
    });
  });

  app.get('/api/discover/offers/prefs', async (): Promise<OfferPrefs> => store.prefs());

  app.put('/api/discover/offers/prefs', { config: { adult: true } }, async (req): Promise<OfferPrefs> => {
    const body = parse(prefsInput, req.body);
    const cur = store.prefs();
    const next: OfferPrefs = {
      travelKm: body.travelKm ?? cur.travelKm,
      exceptionalPercent: body.exceptionalPercent ?? cur.exceptionalPercent,
      layers: { ...cur.layers, ...body.layers },
    };
    store.savePrefs(next);
    publish();
    return next;
  });

  app.get('/api/discover/offers/calendar', async (req): Promise<OfferCalendarItem[]> => {
    const q = req.query as { from?: string; to?: string; layers?: string };
    if (forChild(viewerOf(req))) return [];
    const from = q.from && isRealDay(q.from) ? q.from : today();
    const to = q.to && isRealDay(q.to) ? q.to : addDays(from, 60);
    if (to < from || to > addDays(from, 400)) throw badRequest('from and to must be dates, at most about a year apart');
    const asked = (q.layers ?? '').split(',').filter(Boolean);
    let layers = asked.length
      ? { memberEvents: asked.includes('member-events'), expiries: asked.includes('expiries'), ballots: asked.includes('ballots'), releases: asked.includes('releases') }
      : undefined;
    // A wall display gets only the layers the household switched on for the family calendar.
    if (viewerOf(req).role === 'display') {
      const on = store.prefs().layers;
      layers = {
        memberEvents: on.memberEvents && (layers?.memberEvents ?? true),
        expiries: on.expiries && (layers?.expiries ?? true),
        ballots: on.ballots && (layers?.ballots ?? true),
        releases: on.releases && (layers?.releases ?? true),
      };
    }
    return calendarItems(ctx(), from, to, layers);
  });

  app.get('/api/discover/offers/prices', async (req): Promise<OfferPriceCheck[]> => {
    noDisplay(viewerOf(req));
    if (forChild(viewerOf(req))) return [];
    const names = new Map(app.listMembers().map((m) => [m.id, m.name]));
    return store.priceChecks().map((p) => ({ ...p, checkedByName: p.checkedBy ? (names.get(p.checkedBy) ?? null) : null }));
  });

  app.post('/api/discover/offers/prices', { config: { adult: true } }, async (req): Promise<OfferPriceCheck> => {
    const body = parse(priceInput, req.body);
    const row = {
      id: newId(),
      label: body.label,
      keywords: body.keywords.map((k) => k.toLowerCase()),
      price: Math.round(body.price * 100) / 100,
      url: httpUrlOrEmpty(body.url),
      origin: body.origin ?? 'household',
      checkedAt: nowIso(),
      checkedBy: req.auth?.memberId ?? null,
    };
    store.savePriceCheck(row);
    publish();
    return { ...row, checkedByName: row.checkedBy ? (app.listMembers().find((m) => m.id === row.checkedBy)?.name ?? null) : null };
  });

  app.post('/api/discover/offers/prices/refresh', { config: { admin: true } }, async () => {
    const stored = await refreshLivePrices(app, store, { force: true });
    if (stored) publish();
    return { stored };
  });

  app.delete('/api/discover/offers/prices/:id', { config: { adult: true } }, async (req) => {
    const { id } = parse(idParams, req.params);
    if (!store.deletePriceCheck(id)) throw notFound('No such price check');
    publish();
    return { ok: true };
  });

  app.post('/api/discover/offers/import/email', { config: { adult: true }, bodyLimit: 3 * 1024 * 1024 }, async (req): Promise<OfferDraft> => {
    const { text } = parse(z.object({ text: z.string().min(10, 'Paste the email first').max(2_500_000) }), req.body);
    return draftFromEmail(text, { timezone: tz(), today: today() });
  });

  app.post('/api/discover/offers/import/link', { config: { adult: true } }, async (req): Promise<OfferLinkImportResult> => {
    const { url } = parse(z.object({ url: z.string().trim().min(8).max(2000) }), req.body);
    let parsed: URL;
    try {
      parsed = parsePublicUrl(url);
    } catch (err) {
      throw badRequest(err instanceof UnsafeUrlError ? err.message : 'That is not a web address Homewick can use');
    }
    const policy = linkPolicy(parsed);
    if (!policy) return unreadLink(parsed.toString(), 'Homewick only reads sites whose terms have been checked. The link is kept; please type in the details.');
    if (!policy.allowed) return unreadLink(parsed.toString(), `Not read: ${policy.note} The link is kept; please type in the details.`);
    try {
      const res = await safeRequest(parsed.toString(), { maxBytes: 6 * 1024 * 1024, timeoutMs: 15_000, accept: 'text/html' });
      app.services.health?.report('discover-link-import', { label: 'Discover: offer links', status: 'ok', ok: true, verified: true, message: null });
      return { draft: draftFromPage(res.text, new URL(res.finalUrl)), fetched: true, reason: policy.note };
    } catch (err) {
      app.services.health?.report('discover-link-import', { label: 'Discover: offer links', status: 'warning', ok: false, verified: true, message: 'A shared link could not be read' });
      return unreadLink(parsed.toString(), `The page could not be read (${err instanceof Error ? err.message.slice(0, 80) : 'error'}). The link is kept; please type in the details.`);
    }
  });

  const getRow = (id: ID): OfferRow => {
    const row = store.offer(id);
    // An offer from a provider that is not active here is hidden (kept, not deleted): as if it were not there.
    if (!row || !offerShown(ctx(), row)) throw notFound('No such offer');
    return row;
  };
  const viewOf = (row: OfferRow, v: Viewer): Offer => toView(row, ctx(), v, store.marks(v.memberId));

  app.get('/api/discover/offers/:id', async (req): Promise<Offer> => {
    const { id } = parse(idParams, req.params);
    if (forChild(viewerOf(req))) throw notFound('No such offer');
    return viewOf(getRow(id), viewerOf(req));
  });

  /** Build a stored row from what a person typed or confirmed. */
  function rowFromInput(input: z.infer<typeof offerInput>, prev: OfferRow | null, memberId: ID | null): OfferRow {
    const at = nowIso();
    // A member-only code never rides along in the text or link (they reach feeds, search and the wall display),
    // whether that was typed now or stored before the code was added.
    const code = input.code ?? (prev ? store.codeFor(prev.id) : null);
    const whole = { ...(prev ?? {}), ...input } as z.infer<typeof offerInput> & Partial<OfferRow>;
    const merged = code ? scrubCode(whole, code) : whole;
    const title = truncate(merged.title ?? '', 200);
    const text = `${title}. ${merged.description ?? ''}`;
    const free = merged.free ?? merged.discountedPrice === 0;
    const pct = percentSaved(merged.standardPrice ?? null, merged.discountedPrice ?? null);
    const kinds = input.kinds ?? (prev ? prev.kinds : classifyOffer(text, { free, price: merged.discountedPrice, hasDiscount: pct !== null }));
    const place = merged.town ? placeIn(merged.town) : placeIn(`${title} ${merged.venue ?? ''}`);
    const membershipKey = merged.membershipKey ?? null;
    const origin = prev?.origin ?? input.origin ?? 'manual';
    const id = prev?.id ?? newId();
    const row: OfferRow = {
      id,
      uid: prev?.uid ?? `${hash(`offer|${origin}|${id}`, 24)}@homewick`,
      sourceId: prev?.sourceId ?? origin,
      sourceKey: prev?.sourceKey ?? id,
      origin,
      title,
      description: truncate(merged.description ?? '', 3000),
      provider: truncate(merged.provider ?? (presetByKey(membershipKey)?.name ?? ''), 80),
      kinds,
      url: httpUrlOrEmpty(merged.url),
      imageUrl: prev?.imageUrl ?? null,
      venue: merged.venue ?? '',
      town: merged.town || place?.name || '',
      latitude: prev?.latitude ?? null,
      longitude: prev?.longitude ?? null,
      standardPrice: merged.standardPrice ?? null,
      discountedPrice: free && merged.discountedPrice == null ? 0 : (merged.discountedPrice ?? null),
      currency: prev?.currency ?? 'GBP',
      // Worked out from the two prices when they give one; else the figure the offer states.
      percentSaved: pct ?? (input.percentSaved === undefined ? (prev?.percentSaved ?? null) : input.percentSaved === null ? null : Math.round(input.percentSaved) || null),
      pricePer: merged.pricePer ?? null,
      groupSize: merged.groupSize ?? null,
      priceText: merged.priceText ?? null,
      free,
      expiresOn: merged.expiresOn ?? null,
      bookFrom: merged.bookFrom ?? null,
      bookUntil: merged.bookUntil ?? null,
      eventStart: merged.eventStart ?? null,
      eventEnd: merged.eventEnd ?? merged.eventStart ?? null,
      ballotClosesOn: merged.ballotClosesOn ?? null,
      releaseAt: merged.releaseAt ? new Date(merged.releaseAt).toISOString() : null,
      membershipKey,
      restrictions: truncate(merged.restrictions ?? '', 2000),
      verification: input.confirmed ? 'verified' : (prev?.verification ?? 'needs-checking'),
      lastVerifiedAt: input.confirmed ? at : (prev?.lastVerifiedAt ?? null),
      verifiedBy: input.confirmed ? memberId : (prev?.verifiedBy ?? null),
      status: prev?.status ?? 'active',
      contentHash: '',
      sequence: prev?.sequence ?? 0,
      missingRuns: 0,
      createdBy: prev?.createdBy ?? memberId,
      firstSeenAt: prev?.firstSeenAt ?? at,
      updatedAt: at,
    };
    // Membership kinds: an offer that needs a membership and has an event day is a member event.
    if (row.membershipKey && row.eventStart && !row.kinds.includes('member-event') && !row.kinds.includes('ballot')) row.kinds = [...row.kinds, 'member-event'];
    if (row.ballotClosesOn && !row.kinds.includes('ballot')) row.kinds = [...row.kinds, 'ballot'];
    if (row.releaseAt && !row.kinds.includes('ticket-release')) row.kinds = [...row.kinds, 'ticket-release'];
    if (row.status === 'expired' && (lastUsefulDay(row) ?? today()) >= today()) row.status = 'active';
    row.contentHash = contentHash(row);
    if (prev && prev.contentHash !== row.contentHash) row.sequence = prev.sequence + 1;
    return row;
  }

  app.post('/api/discover/offers', { config: { adult: true } }, async (req): Promise<Offer> => {
    const body = parse(offerInput, req.body);
    const memberId = req.auth?.memberId ?? null;
    const row = rowFromInput(body, null, memberId);
    store.upsertOffer(row);
    if (body.code) store.setCode(row.id, body.code, memberId, nowIso());
    app.services.activity?.record({
      module: MODULE,
      action: 'created',
      recordType: 'discover.offer',
      recordId: row.id,
      summary: `Added the offer "${truncate(row.title, 80)}"${row.verification === 'needs-checking' ? ' (needs checking)' : ''}`,
      url: `/discover/offers?offer=${row.id}`,
      actor: req,
      adultOnly: true,
    });
    publish();
    return viewOf(row, viewerOf(req));
  });

  app.patch('/api/discover/offers/:id', { config: { adult: true } }, async (req): Promise<Offer> => {
    const { id } = parse(idParams, req.params);
    const prev = getRow(id);
    const body = parse(offerInput.partial(), req.body);
    const memberId = req.auth?.memberId ?? null;
    if (prev.origin === 'source') {
      // A source's offer is refreshed from the source: only the code can be added to it.
      if (body.code !== undefined) store.setCode(id, body.code ?? null, memberId, nowIso());
      publish();
      return viewOf(getRow(id), viewerOf(req));
    }
    const row = rowFromInput({ ...body, title: body.title ?? prev.title }, prev, memberId);
    store.upsertOffer(row);
    if (body.code !== undefined) store.setCode(id, body.code ?? null, memberId, nowIso());
    app.services.activity?.record({ module: MODULE, action: 'updated', recordType: 'discover.offer', recordId: id, summary: `Updated the offer "${truncate(row.title, 80)}"`, url: `/discover/offers?offer=${id}`, actor: req, adultOnly: true });
    publish();
    return viewOf(row, viewerOf(req));
  });

  app.post('/api/discover/offers/:id/confirm', { config: { adult: true } }, async (req): Promise<Offer> => {
    const { id } = parse(idParams, req.params);
    const prev = getRow(id);
    const at = nowIso();
    const row: OfferRow = { ...prev, verification: 'verified', lastVerifiedAt: at, verifiedBy: req.auth?.memberId ?? null };
    store.upsertOffer(row);
    app.services.activity?.record({ module: MODULE, action: 'updated', recordType: 'discover.offer', recordId: id, summary: `Checked the offer "${truncate(row.title, 80)}"`, url: `/discover/offers?offer=${id}`, actor: req, adultOnly: true });
    publish();
    return viewOf(row, viewerOf(req));
  });

  app.delete('/api/discover/offers/:id', { config: { adult: true } }, async (req) => {
    const { id } = parse(idParams, req.params);
    const row = getRow(id);
    if (row.origin === 'source') throw badRequest('Offers found by Homewick cannot be deleted; hide it instead.');
    // The snapshot for Recently deleted holds the offer but never its code (codes are not kept after deletion).
    store.deleteOffer(id);
    app.services.trash?.put({ recordType: 'discover.offer', recordId: id, title: row.title, snapshot: row, actor: req, adultOnly: true });
    app.services.activity?.record({ module: MODULE, action: 'deleted', recordType: 'discover.offer', recordId: id, summary: `Deleted the offer "${truncate(row.title, 80)}"`, url: null, actor: req, adultOnly: true });
    publish();
    return { ok: true };
  });

  app.services.trash?.handler('discover.offer', {
    module: MODULE,
    restore(snapshot) {
      const row = snapshot as OfferRow;
      // Whoever added or checked it may have left the family since: the offer comes back without their name.
      const members = new Set(app.listMembers().map((m) => m.id));
      const still = (id: ID | null) => (id && members.has(id) ? id : null);
      store.upsertOffer({ ...row, createdBy: still(row.createdBy), verifiedBy: still(row.verifiedBy) });
      publish();
    },
  });

  app.post('/api/discover/offers/:id/mark', async (req): Promise<Offer> => {
    const v = viewerOf(req);
    noDisplay(v);
    if (!v.memberId) throw forbidden();
    if (forChild(v)) throw forbidden('Offers are for grown-ups');
    const { id } = parse(idParams, req.params);
    getRow(id);
    const body = parse(z.object({ saved: z.boolean().optional(), hidden: z.boolean().optional() }), req.body);
    store.setMark(id, v.memberId, body);
    publish();
    return viewOf(getRow(id), v);
  });

  /* ── Search (titles and places only: never codes) ── */

  app.services.search?.provider(MODULE, (q, viewer) => {
    if (viewer.role === 'display' || viewer.role === 'child') return [];
    const needle = normaliseKey(q);
    if (needle.length < 2) return [];
    const c = ctx();
    return store
      .offers("status = 'active'")
      .filter((o) => offerShown(c, o))
      .filter((o) => normaliseKey(`${o.title} ${o.provider} ${o.town}`).includes(needle))
      .slice(0, 10)
      .map((o) => ({
        module: MODULE,
        type: 'offer',
        id: o.id,
        title: o.title,
        subtitle: [o.provider, o.town, o.verification === 'needs-checking' ? 'Needs checking' : null].filter(Boolean).join(' · '),
        url: `/discover/offers?offer=${o.id}`,
        date: o.expiresOn,
      }));
  });

  /* ── ICS feeds (household token; never codes) ── */

  const localEvents = localEventsOf(app);
  for (const f of OFFER_FEEDS) {
    localEvents?.registerFeed({ key: f.key, label: f.label, build: ({ origin }) => buildOfferFeed(f.key, ctx(), origin) });
  }

  /* ── Daily tidy: expiry and clean-up (no outside calls, so it can run with the area's jobs) ── */

  app.scheduler.every(
    'discover-offers-expiry',
    6 * 60 * 60_000,
    () => {
      const r = expireOffers(store, today(), new Date());
      if (r.expired || r.removed) publish();
    },
    { runAtStart: true },
  );

  /* ── Attractions' public standard prices (prices.ts): read when a week old, 3 requests ── */

  app.scheduler.every(
    'discover-attraction-prices',
    12 * 60 * 60_000,
    async () => {
      if (await refreshLivePrices(app, store)) publish();
    },
    { runAtStart: true },
  );

  return { store, context: ctx };
}
