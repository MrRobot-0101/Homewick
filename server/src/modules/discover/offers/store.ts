/**
 * Offers and memberships: tables and plain data access.
 *
 * Member-only codes live in their own table (`discover_offer_codes`), read only by the code paths that
 * serve grown-ups in the app, so a code can never ride along into a feed, search, the activity log or the
 * wall display by accident. Feed tokens are kept by the events area's feed mechanism.
 */
import type Database from 'better-sqlite3';
import type { ID, IsoDate, IsoDateTime, MembershipType, OfferKind, OfferOrigin, OfferPrefs, OfferVerification } from '@homewick/shared';
import type { Migration } from '../../../core/types.js';

export const offersMigrations: Migration[] = [
  {
    id: 'discover-010-offers',
    sql: `
      CREATE TABLE discover_memberships (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        type        TEXT NOT NULL DEFAULT 'other',
        provider    TEXT NOT NULL DEFAULT '',
        preset_key  TEXT,
        holder_ids  TEXT NOT NULL DEFAULT '[]',
        expires_on  TEXT,
        notes       TEXT NOT NULL DEFAULT '',
        created_by  TEXT REFERENCES members(id) ON DELETE SET NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );

      CREATE TABLE discover_offers (
        id               TEXT PRIMARY KEY,
        uid              TEXT NOT NULL UNIQUE,
        source_id        TEXT NOT NULL,
        source_key       TEXT NOT NULL,
        origin           TEXT NOT NULL,
        title            TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        provider         TEXT NOT NULL DEFAULT '',
        kinds            TEXT NOT NULL DEFAULT '[]',
        url              TEXT NOT NULL DEFAULT '',
        image_url        TEXT,
        venue            TEXT NOT NULL DEFAULT '',
        town             TEXT NOT NULL DEFAULT '',
        latitude         REAL,
        longitude        REAL,
        standard_price   REAL,
        discounted_price REAL,
        currency         TEXT NOT NULL DEFAULT 'GBP',
        percent_saved    REAL,
        price_per        TEXT,
        group_size       INTEGER,
        price_text       TEXT,
        free             INTEGER NOT NULL DEFAULT 0,
        expires_on       TEXT,
        book_from        TEXT,
        book_until       TEXT,
        event_start      TEXT,
        event_end        TEXT,
        ballot_closes_on TEXT,
        release_at       TEXT,
        membership_key   TEXT,
        restrictions     TEXT NOT NULL DEFAULT '',
        verification     TEXT NOT NULL DEFAULT 'needs-checking',
        last_verified_at TEXT,
        verified_by      TEXT REFERENCES members(id) ON DELETE SET NULL,
        status           TEXT NOT NULL DEFAULT 'active',
        content_hash     TEXT NOT NULL DEFAULT '',
        sequence         INTEGER NOT NULL DEFAULT 0,
        missing_runs     INTEGER NOT NULL DEFAULT 0,
        created_by       TEXT REFERENCES members(id) ON DELETE SET NULL,
        first_seen_at    TEXT NOT NULL,
        updated_at       TEXT NOT NULL,
        UNIQUE (source_id, source_key)
      );
      CREATE INDEX discover_offers_status ON discover_offers (status, expires_on);

      CREATE TABLE discover_offer_codes (
        offer_id    TEXT PRIMARY KEY REFERENCES discover_offers(id) ON DELETE CASCADE,
        member_code TEXT NOT NULL,
        added_by    TEXT REFERENCES members(id) ON DELETE SET NULL,
        added_at    TEXT NOT NULL
      );

      CREATE TABLE discover_offer_marks (
        offer_id  TEXT NOT NULL REFERENCES discover_offers(id) ON DELETE CASCADE,
        member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
        saved     INTEGER NOT NULL DEFAULT 0,
        hidden    INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (offer_id, member_id)
      );

      CREATE TABLE discover_offer_prices (
        id          TEXT PRIMARY KEY,
        label       TEXT NOT NULL,
        keywords    TEXT NOT NULL DEFAULT '[]',
        price       REAL NOT NULL,
        url         TEXT NOT NULL DEFAULT '',
        origin      TEXT NOT NULL DEFAULT 'household',
        checked_at  TEXT NOT NULL,
        checked_by  TEXT REFERENCES members(id) ON DELETE SET NULL
      );

      CREATE TABLE discover_offer_settings (
        id                  INTEGER PRIMARY KEY CHECK (id = 1),
        travel_km           REAL NOT NULL DEFAULT 100,
        exceptional_percent REAL NOT NULL DEFAULT 40,
        layers              TEXT NOT NULL DEFAULT '{}'
      );
    `,
  },
];

export interface MembershipRow {
  id: ID;
  name: string;
  type: MembershipType;
  provider: string;
  presetKey: string | null;
  holderIds: ID[];
  expiresOn: IsoDate | null;
  notes: string;
  createdAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface OfferRow {
  id: ID;
  uid: string;
  sourceId: string;
  sourceKey: string;
  origin: OfferOrigin;
  title: string;
  description: string;
  provider: string;
  kinds: OfferKind[];
  url: string;
  imageUrl: string | null;
  venue: string;
  town: string;
  latitude: number | null;
  longitude: number | null;
  standardPrice: number | null;
  discountedPrice: number | null;
  currency: string;
  percentSaved: number | null;
  pricePer: 'person' | 'group' | null;
  groupSize: number | null;
  priceText: string | null;
  free: boolean;
  expiresOn: IsoDate | null;
  bookFrom: IsoDate | null;
  bookUntil: IsoDate | null;
  eventStart: IsoDate | null;
  eventEnd: IsoDate | null;
  ballotClosesOn: IsoDate | null;
  releaseAt: IsoDateTime | null;
  membershipKey: string | null;
  restrictions: string;
  verification: OfferVerification;
  lastVerifiedAt: IsoDateTime | null;
  verifiedBy: ID | null;
  status: 'active' | 'expired' | 'withdrawn';
  contentHash: string;
  sequence: number;
  missingRuns: number;
  createdBy: ID | null;
  firstSeenAt: IsoDateTime;
  updatedAt: IsoDateTime;
}

export interface PriceCheckRow {
  id: ID;
  label: string;
  keywords: string[];
  price: number;
  url: string;
  origin: string;
  checkedAt: IsoDateTime;
  checkedBy: ID | null;
}

const COLUMNS: [keyof OfferRow, string][] = [
  ['id', 'id'], ['uid', 'uid'], ['sourceId', 'source_id'], ['sourceKey', 'source_key'], ['origin', 'origin'], ['title', 'title'],
  ['description', 'description'], ['provider', 'provider'], ['kinds', 'kinds'], ['url', 'url'], ['imageUrl', 'image_url'],
  ['venue', 'venue'], ['town', 'town'], ['latitude', 'latitude'], ['longitude', 'longitude'], ['standardPrice', 'standard_price'],
  ['discountedPrice', 'discounted_price'], ['currency', 'currency'], ['percentSaved', 'percent_saved'], ['pricePer', 'price_per'],
  ['groupSize', 'group_size'], ['priceText', 'price_text'], ['free', 'free'], ['expiresOn', 'expires_on'], ['bookFrom', 'book_from'],
  ['bookUntil', 'book_until'], ['eventStart', 'event_start'], ['eventEnd', 'event_end'], ['ballotClosesOn', 'ballot_closes_on'],
  ['releaseAt', 'release_at'], ['membershipKey', 'membership_key'], ['restrictions', 'restrictions'], ['verification', 'verification'],
  ['lastVerifiedAt', 'last_verified_at'], ['verifiedBy', 'verified_by'], ['status', 'status'], ['contentHash', 'content_hash'],
  ['sequence', 'sequence'], ['missingRuns', 'missing_runs'], ['createdBy', 'created_by'], ['firstSeenAt', 'first_seen_at'], ['updatedAt', 'updated_at'],
];

const json = <T>(text: unknown, fallback: T): T => {
  try {
    return typeof text === 'string' ? (JSON.parse(text) as T) : fallback;
  } catch {
    return fallback;
  }
};

function toOffer(r: Record<string, unknown>): OfferRow {
  const o = {} as Record<string, unknown>;
  for (const [k, c] of COLUMNS) o[k] = r[c];
  o.kinds = json<OfferKind[]>(r.kinds, []);
  o.free = r.free === 1;
  return o as unknown as OfferRow;
}

function fromOffer(o: OfferRow): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  for (const [k, c] of COLUMNS) r[c] = o[k];
  r.kinds = JSON.stringify(o.kinds);
  r.free = o.free ? 1 : 0;
  return r;
}

const toMembership = (r: Record<string, unknown>): MembershipRow => ({
  id: r.id as string,
  name: r.name as string,
  type: r.type as MembershipType,
  provider: r.provider as string,
  presetKey: (r.preset_key as string | null) ?? null,
  holderIds: json<ID[]>(r.holder_ids, []),
  expiresOn: (r.expires_on as string | null) ?? null,
  notes: r.notes as string,
  createdAt: r.created_at as string,
  updatedAt: r.updated_at as string,
});

const toPrice = (r: Record<string, unknown>): PriceCheckRow => ({
  id: r.id as string,
  label: r.label as string,
  keywords: json<string[]>(r.keywords, []),
  price: r.price as number,
  url: r.url as string,
  origin: r.origin as string,
  checkedAt: r.checked_at as string,
  checkedBy: (r.checked_by as string | null) ?? null,
});

export const DEFAULT_OFFER_PREFS: OfferPrefs = {
  travelKm: 100,
  exceptionalPercent: 40,
  layers: { memberEvents: false, expiries: false, ballots: false, releases: false },
};

export class OffersStore {
  constructor(private readonly db: Database.Database) {}

  /* ── Memberships ── */

  memberships(): MembershipRow[] {
    return (this.db.prepare('SELECT * FROM discover_memberships ORDER BY name COLLATE NOCASE').all() as Record<string, unknown>[]).map(toMembership);
  }

  membership(id: ID): MembershipRow | null {
    const r = this.db.prepare('SELECT * FROM discover_memberships WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? toMembership(r) : null;
  }

  saveMembership(m: MembershipRow, createdBy: ID | null): void {
    this.db
      .prepare(
        `INSERT INTO discover_memberships (id, name, type, provider, preset_key, holder_ids, expires_on, notes, created_by, created_at, updated_at)
         VALUES (@id, @name, @type, @provider, @presetKey, @holderIds, @expiresOn, @notes, @createdBy, @createdAt, @updatedAt)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, type = excluded.type, provider = excluded.provider,
           preset_key = excluded.preset_key, holder_ids = excluded.holder_ids, expires_on = excluded.expires_on,
           notes = excluded.notes, updated_at = excluded.updated_at`,
      )
      .run({ ...m, holderIds: JSON.stringify(m.holderIds), createdBy });
  }

  deleteMembership(id: ID): boolean {
    return this.db.prepare('DELETE FROM discover_memberships WHERE id = ?').run(id).changes > 0;
  }

  /** A removed family member no longer holds anything. */
  dropHolder(memberId: ID): void {
    for (const m of this.memberships()) {
      if (m.holderIds.includes(memberId)) this.saveMembership({ ...m, holderIds: m.holderIds.filter((x) => x !== memberId) }, null);
    }
  }

  /* ── Offers ── */

  offers(where = '1 = 1', params: unknown[] = []): OfferRow[] {
    return (this.db.prepare(`SELECT * FROM discover_offers WHERE ${where}`).all(...params) as Record<string, unknown>[]).map(toOffer);
  }

  offer(id: ID): OfferRow | null {
    const r = this.db.prepare('SELECT * FROM discover_offers WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return r ? toOffer(r) : null;
  }

  bySourceKey(sourceId: string, sourceKey: string): OfferRow | null {
    const r = this.db.prepare('SELECT * FROM discover_offers WHERE source_id = ? AND source_key = ?').get(sourceId, sourceKey) as Record<string, unknown> | undefined;
    return r ? toOffer(r) : null;
  }

  upsertOffer(o: OfferRow): void {
    const r = fromOffer(o);
    const cols = Object.keys(r);
    this.db
      .prepare(
        `INSERT INTO discover_offers (${cols.join(', ')}) VALUES (${cols.map((c) => `@${c}`).join(', ')})
         ON CONFLICT(id) DO UPDATE SET ${cols.filter((c) => c !== 'id').map((c) => `${c} = excluded.${c}`).join(', ')}`,
      )
      .run(r);
  }

  deleteOffer(id: ID): boolean {
    return this.db.prepare('DELETE FROM discover_offers WHERE id = ?').run(id).changes > 0;
  }

  /** Remove expired or withdrawn source offers nobody saved, some time after they ended. */
  pruneOffers(before: IsoDateTime): number {
    return this.db
      .prepare(
        `DELETE FROM discover_offers WHERE origin = 'source' AND status <> 'active' AND updated_at < ?
           AND id NOT IN (SELECT offer_id FROM discover_offer_marks WHERE saved = 1)`,
      )
      .run(before).changes;
  }

  /* ── Codes (grown-ups only: call from adult-only code paths) ── */

  codeFor(offerId: ID): string | null {
    const r = this.db.prepare('SELECT member_code FROM discover_offer_codes WHERE offer_id = ?').get(offerId) as { member_code: string } | undefined;
    return r?.member_code ?? null;
  }

  offerIdsWithCodes(): Set<ID> {
    return new Set((this.db.prepare('SELECT offer_id FROM discover_offer_codes').all() as { offer_id: string }[]).map((r) => r.offer_id));
  }

  setCode(offerId: ID, code: string | null, by: ID | null, at: IsoDateTime): void {
    if (!code) {
      this.db.prepare('DELETE FROM discover_offer_codes WHERE offer_id = ?').run(offerId);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO discover_offer_codes (offer_id, member_code, added_by, added_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(offer_id) DO UPDATE SET member_code = excluded.member_code, added_by = excluded.added_by, added_at = excluded.added_at`,
      )
      .run(offerId, code, by, at);
  }

  /* ── Saved and hidden ── */

  marks(memberId: ID | null): Map<ID, { saved: boolean; hidden: boolean }> {
    const out = new Map<ID, { saved: boolean; hidden: boolean }>();
    if (!memberId) return out;
    for (const r of this.db.prepare('SELECT offer_id, saved, hidden FROM discover_offer_marks WHERE member_id = ?').all(memberId) as { offer_id: string; saved: number; hidden: number }[]) {
      out.set(r.offer_id, { saved: r.saved === 1, hidden: r.hidden === 1 });
    }
    return out;
  }

  /** Offers anyone in the household saved. */
  savedByAnyone(): Set<ID> {
    return new Set((this.db.prepare('SELECT DISTINCT offer_id FROM discover_offer_marks WHERE saved = 1').all() as { offer_id: string }[]).map((r) => r.offer_id));
  }

  setMark(offerId: ID, memberId: ID, mark: { saved?: boolean; hidden?: boolean }): void {
    const cur = this.marks(memberId).get(offerId) ?? { saved: false, hidden: false };
    const next = { saved: mark.saved ?? cur.saved, hidden: mark.hidden ?? cur.hidden };
    this.db
      .prepare(
        `INSERT INTO discover_offer_marks (offer_id, member_id, saved, hidden) VALUES (?, ?, ?, ?)
         ON CONFLICT(offer_id, member_id) DO UPDATE SET saved = excluded.saved, hidden = excluded.hidden`,
      )
      .run(offerId, memberId, next.saved ? 1 : 0, next.hidden ? 1 : 0);
  }

  /* ── Price checks ── */

  priceChecks(): PriceCheckRow[] {
    return (this.db.prepare('SELECT * FROM discover_offer_prices ORDER BY checked_at DESC').all() as Record<string, unknown>[]).map(toPrice);
  }

  savePriceCheck(p: PriceCheckRow): void {
    this.db
      .prepare(
        `INSERT INTO discover_offer_prices (id, label, keywords, price, url, origin, checked_at, checked_by)
         VALUES (@id, @label, @keywords, @price, @url, @origin, @checkedAt, @checkedBy)
         ON CONFLICT(id) DO UPDATE SET label = excluded.label, keywords = excluded.keywords, price = excluded.price,
           url = excluded.url, origin = excluded.origin, checked_at = excluded.checked_at, checked_by = excluded.checked_by`,
      )
      .run({ ...p, keywords: JSON.stringify(p.keywords) });
  }

  deletePriceCheck(id: ID): boolean {
    return this.db.prepare('DELETE FROM discover_offer_prices WHERE id = ?').run(id).changes > 0;
  }

  /* ── Settings ── */

  prefs(): OfferPrefs {
    const r = this.db.prepare('SELECT travel_km, exceptional_percent, layers FROM discover_offer_settings WHERE id = 1').get() as
      | { travel_km: number; exceptional_percent: number; layers: string }
      | undefined;
    if (!r) return structuredClone(DEFAULT_OFFER_PREFS);
    return {
      travelKm: r.travel_km,
      exceptionalPercent: r.exceptional_percent,
      layers: { ...DEFAULT_OFFER_PREFS.layers, ...json<Partial<OfferPrefs['layers']>>(r.layers, {}) },
    };
  }

  savePrefs(p: OfferPrefs): void {
    this.db
      .prepare(
        `INSERT INTO discover_offer_settings (id, travel_km, exceptional_percent, layers) VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET travel_km = excluded.travel_km, exceptional_percent = excluded.exceptional_percent, layers = excluded.layers`,
      )
      .run(p.travelKm, p.exceptionalPercent, JSON.stringify(p.layers));
  }
}
