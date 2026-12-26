import zlib from 'node:zlib';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Membership, MembershipsInfo, Offer, OfferCalendarItem, OfferDraft, OfferLinkImportResult, OfferPage, OfferPrefs, SearchResults } from '@homewick/shared';
import { createTestApp, TEST_PIN, type TestApp, downloadExport } from '../../../test/helpers.js';
import { displayCookie } from '../../../test/scenario-kit.js';
import { fixtureFetch, testContext } from '../sources/testing.js';
import type { IngestMeta } from '../sources/types.js';
import { OFFER_SOURCES } from '../sources/offers/index.js';
import type { SourcedOffer } from '../sources/offers/types.js';
import { classifyOffer, percentSaved } from './classify.js';
import { dateAfter, firstDate } from './dates.js';
import { codeIn, draftFromEmail, parseEmail } from './email.js';
import { createOffersIngest, expireOffers, STALE_DAYS } from './ingest.js';
import { draftFromPage, linkPolicy } from './link.js';
import { membershipFromText } from './presets.js';
import { scrubCode } from './routes.js';
import { NOT_CHECKED_NOTE, savingCheck } from './saving.js';
import { OffersStore, type OfferRow } from './store.js';
import { runTool, type ToolContext } from '../../assistant/tools.js';
import { weekendRange } from '../../assistant/tools-offers.js';
import { routeOutboundThroughFetch } from '../../../test/outbound-fetch.js';

// Requests the server makes to outside addresses go to whatever `fetch` is stubbed as in these tests.
routeOutboundThroughFetch();

/*
 * SYNTHETIC deal-site offers, written for these tests (made-up deals, venues and prices; nothing copied from a
 * real listing). Stored under a test source id: the Wowcher website reader was withdrawn (core/providers).
 */
const SAMPLE_DEALS: SourcedOffer[] = [
  {
    "sourceOfferId": "1001",
    "title": "A Christmas Carol Ticket, 11th – 24th Dec | Riverside Hall, Liverpool",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/liverpool/christmas-carol-1001",
    "kinds": [
      "day-out"
    ],
    "tags": [],
    "standardPrice": 49,
    "discountedPrice": 19,
    "currency": "GBP",
    "percentSaved": 61,
    "pricePer": null,
    "priceText": null,
    "expiresOn": "2026-12-24",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "Riverside Hall",
    "town": "Liverpool",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "1002",
    "title": "Escape Room Game for up to 4 | Five UK Locations",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/national/escape-room-1002",
    "kinds": [
      "day-out"
    ],
    "tags": [],
    "standardPrice": 60,
    "discountedPrice": 25,
    "currency": "GBP",
    "percentSaved": 58,
    "pricePer": null,
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": null,
    "town": null,
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "1003",
    "title": "Afternoon Tea for Two | Milton Keynes, Leeds or York",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/leeds/afternoon-tea-1003",
    "kinds": [
      "day-out"
    ],
    "tags": [],
    "standardPrice": 40,
    "discountedPrice": 22,
    "currency": "GBP",
    "percentSaved": 45,
    "pricePer": null,
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": null,
    "town": "Leeds",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "1005",
    "title": "Theatre Show Tickets for Two | Westway Theatre, London",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/london/theatre-1005",
    "kinds": [
      "day-out"
    ],
    "tags": [],
    "standardPrice": 70,
    "discountedPrice": 30,
    "currency": "GBP",
    "percentSaved": 57,
    "pricePer": null,
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "Westway Theatre",
    "town": "London",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "2003",
    "title": "Thermal Spa Day and Two-Course Lunch | Lakeside Spa, Leeds",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/leeds/thermal-spa-2003",
    "kinds": [
      "restaurant",
      "spa"
    ],
    "tags": [],
    "standardPrice": 90,
    "discountedPrice": 45,
    "currency": "GBP",
    "percentSaved": 50,
    "pricePer": "person",
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "Lakeside Spa",
    "town": "Leeds",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "3001",
    "title": "Three-Course Dinner for Two | The Old Mill, Manchester",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/manchester/dinner-3001",
    "kinds": [
      "restaurant"
    ],
    "tags": [],
    "standardPrice": 70,
    "discountedPrice": 39,
    "currency": "GBP",
    "percentSaved": 44,
    "pricePer": null,
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "The Old Mill",
    "town": "Manchester",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "2001",
    "title": "Relaxation Reset Spa Day with Treatment | Oak Hotel, Leeds",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/leeds/relaxation-reset-2001",
    "kinds": [
      "spa"
    ],
    "tags": [],
    "standardPrice": 149,
    "discountedPrice": 84,
    "currency": "GBP",
    "percentSaved": 44,
    "pricePer": "person",
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "Oak Hotel",
    "town": "Leeds",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "2004",
    "title": "60-Minute Combination Massage | Calm Spa, Manchester",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/manchester/massage-2004",
    "kinds": [
      "spa"
    ],
    "tags": [],
    "standardPrice": 100,
    "discountedPrice": 22,
    "currency": "GBP",
    "percentSaved": 78,
    "pricePer": null,
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "Calm Spa",
    "town": "Manchester",
    "verification": "verified",
    "ended": false
  },
  {
    "sourceOfferId": "2005",
    "title": "Pamper Package for One | Willow Spa, Leeds",
    "description": null,
    "provider": "Example Deals",
    "url": "https://deals.example/deal/leeds/pamper-2005",
    "kinds": [
      "spa"
    ],
    "tags": [],
    "standardPrice": 80,
    "discountedPrice": 39,
    "currency": "GBP",
    "percentSaved": 51,
    "pricePer": "person",
    "priceText": null,
    "expiresOn": "2027-01-31",
    "bookUntil": null,
    "membershipKey": null,
    "restrictions": null,
    "venue": "Willow Spa",
    "town": "Leeds",
    "verification": "verified",
    "ended": false
  }
];

/* SYNTHETIC member offers, for a membership the family can hold (the venues are fictional). */
const MEMBER_DAYS: SourcedOffer[] = [
  {
    sourceOfferId: 'member-day-wildlife-park',
    title: 'Member Day: Larkmoor Wildlife Park',
    provider: 'Defence Discount Service',
    url: 'https://club.example/member-days/wildlife-park',
    kinds: ['member-event', 'day-out'],
    percentSaved: 10,
    eventStart: '2026-09-20',
    eventEnd: '2026-09-20',
    membershipKey: 'defence-discount-service',
    restrictions: 'Members and up to 6 guests.',
    venue: 'Larkmoor Wildlife Park',
    verification: 'verified',
  },
  {
    sourceOfferId: 'member-weekend-adventure-park',
    title: 'Member Weekend: Riverside Adventure Park',
    provider: 'Defence Discount Service',
    url: 'https://club.example/member-days/adventure-park',
    kinds: ['member-event', 'day-out'],
    percentSaved: 10,
    priceText: 'Sold out',
    eventStart: '2026-11-07',
    eventEnd: '2026-11-08',
    membershipKey: 'defence-discount-service',
    venue: 'Riverside Adventure Park',
    verification: 'verified',
  },
];
const BRAND_OFFER: SourcedOffer = {
  sourceOfferId: 'brand-splash-park',
  title: 'Member discount: Larkmoor Splash Park',
  provider: 'Defence Discount Service',
  url: 'https://club.example/brands/splash-park',
  kinds: ['day-out', 'discounted-tickets'],
  membershipKey: 'defence-discount-service',
  venue: 'Larkmoor Splash Park',
  town: 'Leeds',
  verification: 'needs-checking',
};

const TODAY = '2026-12-07';
const meta = (sourceId: string, over: Partial<IngestMeta> = {}): IngestMeta => ({
  sourceId,
  label: sourceId,
  priority: 1,
  complete: true,
  notModified: false,
  at: new Date('2026-12-07T10:00:00Z'),
  window: testContext().window,
  ...over,
});

/*
 * A SYNTHETIC email, written for these tests in the style of a members' ticket-ballot email. The sender, event,
 * links and code are made up.
 */
const SYNTHETIC_BALLOT_EMAIL = [
  'From: Defence Discount Service <news@club.example>',
  'To: member@example.invalid',
  'Subject: =?UTF-8?Q?Free_tickets_ballot:_York_Winter_Lights_Switch-On_=E2=80=93_enter_now?=',
  'Date: Mon, 07 Dec 2026 09:15:00 +0000',
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  '--b1',
  'Content-Type: text/plain; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  'Free tickets ballot for Defence Discount Service members.',
  'Enter the ballot for 2 free tickets per member. Ballot closes 14 December 2026.',
  'Event date: 29 August 2027.',
  'Use code SWITCHON27 when you book. One entry per member. T&Cs apply: tickets are non-transferable.',
  'Enter here: https://club.example/offers/ballot-switch-on',
  'Unsubscribe: https://club.example/unsubscribe?x=1',
  '--b1--',
  '',
].join('\r\n');

/* ───────────────────────────── Adapters ───────────────────────────── */

describe('offer adapters (synthetic pages)', () => {
  it('declares every offer source honestly', () => {
    for (const a of OFFER_SOURCES) {
      expect(a.kind).toBe('offers');
      expect(a.terms.length).toBeGreaterThan(30);
      expect(typeof a.verified).toBe('boolean');
    }
    expect(OFFER_SOURCES.map((a) => a.id)).not.toContain('groupon');
  });

  it('no longer reads the Wowcher website (withdrawn), and nothing scrapes a deal site', () => {
    expect(OFFER_SOURCES.map((a) => a.id)).not.toContain('wowcher');
    expect(OFFER_SOURCES.every((a) => a.method !== 'structured-data')).toBe(true);
  });
});

/* ───────────────────────────── Parsing helpers ───────────────────────────── */

describe('dates, kinds and memberships from text', () => {
  it('reads UK dates, rolling a date without a year forward', () => {
    expect(firstDate('Offer ends 14/12/2026', TODAY)).toBe('2026-12-14');
    expect(firstDate('on Saturday 3rd January', TODAY)).toBe('2027-01-03');
    expect(dateAfter('Ballot closes 14 December 2026. Event date: 29 August 2027.', 'ballot closes', TODAY)).toBe('2026-12-14');
  });

  it('classifies offers by keyword rules', () => {
    expect(classifyOffer('Afternoon tea for two at a York hotel', { hasDiscount: true })).toContain('restaurant');
    expect(classifyOffer('Spa day with treatment', {})).toContain('spa');
    expect(classifyOffer('Free tickets ballot: switch-on', { free: true })).toEqual(expect.arrayContaining(['free-tickets', 'ballot']));
    expect(percentSaved(49, 19)).toBe(61);
    expect(percentSaved(19, 49)).toBeNull();
  });

  it('spots a membership by name', () => {
    expect(membershipFromText('Exclusive for Defence Discount Service members')).toBe('defence-discount-service');
    expect(membershipFromText('Merlin Annual Pass holders save')).toBe('merlin-annual-pass');
    expect(membershipFromText('A plain offer')).toBeNull();
  });
});

describe('email import (synthetic test email, labelled above)', () => {
  it('parses MIME headers and quoted-printable bodies', () => {
    const mail = parseEmail(SYNTHETIC_BALLOT_EMAIL);
    expect(mail.subject).toBe('Free tickets ballot: York Winter Lights Switch-On – enter now');
    expect(mail.text).toMatch(/Ballot closes 14 December 2026/);
  });

  it('drafts an offer, holding the code back from every text field', () => {
    const d = draftFromEmail(SYNTHETIC_BALLOT_EMAIL, { timezone: 'Europe/London', today: TODAY });
    expect(d.origin).toBe('email');
    expect(d.free).toBe(true);
    expect(d.kinds).toEqual(expect.arrayContaining(['free-tickets', 'ballot']));
    expect(d.ballotClosesOn).toBe('2026-12-14');
    expect(d.eventStart).toBe('2027-08-29');
    expect(d.membershipKey).toBe('defence-discount-service');
    expect(d.provider).toBe('Defence Discount Service');
    expect(d.town).toBe('York');
    expect(d.url).toBe('https://club.example/offers/ballot-switch-on'); // not the unsubscribe link
    expect(d.code).toBe('SWITCHON27');
    expect(`${d.title} ${d.description} ${d.restrictions}`).not.toContain('SWITCHON27');
    expect(d.notes.join(' ')).toMatch(/never goes into calendar feeds/);
  });

  it('accepts plain pasted text too', () => {
    const d = draftFromEmail('2 for 1 at the Grand Theatre York. Tickets £20 each, were £40. Offer ends 20 December 2026.', {
      timezone: 'Europe/London',
      today: TODAY,
    });
    expect(d.town).toBe('York');
    expect(d.discountedPrice).toBe(20);
    expect(d.standardPrice).toBe(40);
    expect(d.expiresOn).toBe('2026-12-20');
    expect(d.kinds).toContain('two-for-one');
  });

  it('reads a bare date range, a short title and who it is from out of pasted text', () => {
    const d = draftFromEmail('Larkmoor Wildlife Park: members get 25% off the Winter Lantern Trail, 18 Dec to 3 Jan. Use code LANTERN25 at booking. Adults £18, children £12.', {
      timezone: 'Europe/London',
      today: '2026-12-12',
    });
    expect(d.bookFrom).toBe('2026-12-18');
    expect(d.bookUntil).toBe('2027-01-03');
    expect(d.notes.join(' ')).not.toMatch(/No closing date/);
    expect(d.title).toBe('Larkmoor Wildlife Park: members get 25% off the Winter Lantern Trail');
    expect(d.provider).toBe('Larkmoor Wildlife Park');
  });

  it('finds codes only where a code is named', () => {
    expect(codeIn('Use code SAVE20 at checkout')).toBe('SAVE20');
    expect(codeIn('Valid until 20 December')).toBeNull();
  });
});

describe('shared links', () => {
  it('only reads sites whose terms allow it', () => {
    expect(linkPolicy(new URL('https://www.wowcher.co.uk/deal/x'))?.allowed).toBe(false);
    expect(linkPolicy(new URL('https://www.groupon.co.uk/deals/x'))?.allowed).toBe(false);
    expect(linkPolicy(new URL('https://www.travelzoo.com/uk/local-deals/x'))?.allowed).toBe(false);
    expect(linkPolicy(new URL('https://www.example.com/offer'))).toBeNull();
  });

  it('scrubs a code out of text fields and links before storing', () => {
    const out = scrubCode({ title: 'Use BLUE10', description: 'code blue10 works', restrictions: 'x', url: 'https://a.example/x?c=BLUE10', priceText: null }, 'BLUE10');
    expect(JSON.stringify(out)).not.toMatch(/blue10/i);
    expect(out.url).toBe('https://a.example/x');
  });
});

/* ───────────────────────────── Saving check ───────────────────────────── */

const row = (over: Partial<OfferRow> = {}): OfferRow => ({
  id: 'o1',
  uid: 'u1@hearth',
  sourceId: 'manual',
  sourceKey: 'o1',
  origin: 'manual',
  title: 'Larkmoor Splash Park entry',
  description: '',
  provider: 'Example',
  kinds: ['day-out'],
  url: '',
  imageUrl: null,
  venue: 'Larkmoor Splash Park',
  town: 'Larkmoor',
  latitude: null,
  longitude: null,
  standardPrice: 30,
  discountedPrice: 18,
  currency: 'GBP',
  percentSaved: 40,
  pricePer: 'person',
  groupSize: null,
  priceText: null,
  free: false,
  expiresOn: null,
  bookFrom: null,
  bookUntil: null,
  eventStart: null,
  eventEnd: null,
  ballotClosesOn: null,
  releaseAt: null,
  membershipKey: null,
  restrictions: '',
  verification: 'verified',
  lastVerifiedAt: null,
  verifiedBy: null,
  status: 'active',
  contentHash: '',
  sequence: 0,
  missingRuns: 0,
  createdBy: null,
  firstSeenAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});
const label = (iso: string) => iso.slice(0, 10);

describe('the genuine-saving check', () => {
  it('never confirms a saving from the provider’s own was-price', () => {
    const s = savingCheck(row(), [], label);
    expect(s.status).toBe('not-checked');
    expect(s.note).toBe(NOT_CHECKED_NOTE);
    expect(s.standardPrice).toBeNull();
  });

  it('works out a saving against a price the household checked, but never calls it verified', () => {
    const check = { id: 'p1', label: 'Splash Park standard day ticket', keywords: ['splash park'], price: 25, url: '', origin: 'household', checkedAt: '2026-12-05T12:00:00Z', checkedBy: null };
    const s = savingCheck(row(), [check], label);
    expect(s.status).toBe('not-verified');
    expect(s.note).toMatch(/Saves £7 a person \(28%\).*entered by the household on 2026-12-05\. Not verified: this price was not checked live\./);
  });

  it('says plainly when there is no saving', () => {
    const check = { id: 'p1', label: 'Standard ticket', keywords: ['splash park'], price: 15, url: '', origin: 'link', checkedAt: '2026-12-05T12:00:00Z', checkedBy: null };
    expect(savingCheck(row(), [check], label).status).toBe('no-saving');
  });
});

describe('offers ingest', () => {
  let t: TestApp;
  let store: OffersStore;
  beforeAll(async () => {
    t = await createTestApp();
    store = new OffersStore(t.app.db);
  });
  afterAll(() => t.close());

  const memberDay = (over: Partial<SourcedOffer> = {}): SourcedOffer => ({
    ...MEMBER_DAYS[0]!,
    eventStart: '2027-03-20',
    eventEnd: '2027-03-20',
    ...over,
  });

  it('adds, keeps unchanged, updates with SEQUENCE+1 and withdraws after two complete runs without it', () => {
    const ingest = createOffersIngest(store, () => TODAY);
    expect(ingest([memberDay()], meta('member-test'))).toMatchObject({ added: 1 });
    const first = store.bySourceKey('member-test', memberDay().sourceOfferId)!;
    expect(first.uid).toMatch(/^[a-f0-9]{24}@homewick$/);
    expect(first.sequence).toBe(0);
    expect(ingest([memberDay()], meta('member-test'))).toMatchObject({ unchanged: 1 });
    expect(ingest([memberDay({ eventEnd: '2027-03-21' })], meta('member-test'))).toMatchObject({ updated: 1 });
    const second = store.bySourceKey('member-test', memberDay().sourceOfferId)!;
    expect(second.uid).toBe(first.uid);
    expect(second.sequence).toBe(1);
    // A partial run never withdraws anything.
    ingest([], meta('member-test', { complete: false }));
    expect(store.offer(first.id)!.status).toBe('active');
    ingest([], meta('member-test'));
    expect(store.offer(first.id)!.status).toBe('active');
    expect(ingest([], meta('member-test'))).toMatchObject({ cancelled: 1 });
    const gone = store.offer(first.id)!;
    expect(gone.status).toBe('withdrawn');
    expect(gone.sequence).toBe(2);
  });

  it('keeps a very long id short and leaves out an offer with a very long link', () => {
    const ingest = createOffersIngest(store, () => TODAY);
    const long = memberDay({ sourceOfferId: 'i'.repeat(5000), currency: 'GBP'.repeat(100) });
    const tooLong = memberDay({ sourceOfferId: 'link', url: `https://offers.example/${'p'.repeat(5000)}` });
    expect(ingest([long, tooLong], meta('member-long'))).toMatchObject({ added: 1 });
    const [kept] = store.offers("source_id = 'member-long'");
    expect(kept!.sourceKey.length).toBeLessThanOrEqual(40);
    expect(kept!.currency).toBe('GBP');
    // Read again, it is the same offer.
    expect(ingest([long], meta('member-long'))).toMatchObject({ added: 0, unchanged: 1 });
  });

  it('stores past member days as expired, and expires or withdraws stale offers daily', () => {
    const ingest = createOffersIngest(store, () => TODAY);
    ingest(MEMBER_DAYS, meta('member-past'));
    expect(store.offers("source_id = 'member-past'").every((o) => o.status === 'expired')).toBe(true);

    ingest([memberDay({ sourceOfferId: 'soon', eventStart: '2026-12-10', eventEnd: '2026-12-10' }), memberDay({ sourceOfferId: 'later' })], meta('member-expiry'));
    const r = expireOffers(store, '2026-12-11', new Date('2026-12-11T10:00:00Z'));
    expect(r.expired).toBeGreaterThanOrEqual(1);
    expect(store.bySourceKey('member-expiry', 'soon')!.status).toBe('expired');
    expect(store.bySourceKey('member-expiry', 'later')!.status).toBe('active');
    // Not seen at its source for STALE_DAYS: withdrawn.
    const later = new Date(Date.parse('2026-12-07T10:00:00Z') + (STALE_DAYS + 1) * 86_400_000);
    expireOffers(store, '2026-12-24', later);
    expect(store.bySourceKey('member-expiry', 'later')!.status).toBe('withdrawn');
  });
});

/* ───────────────────────────── Routes, permissions and privacy ───────────────────────────── */

describe('offers and memberships over HTTP', () => {
  let t: TestApp;
  let store: OffersStore;
  let sam: { cookie: string; member: { id: string } };
  let finn: { cookie: string; member: { id: string } };
  let display: string;
  const as = async <T = any>(cookie: string | null, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown) => {
    const res = await t.app.inject({ method, url, headers: cookie ? { cookie } : {}, ...(payload !== undefined ? { payload: payload as object } : {}) });
    let body: any;
    try {
      body = res.json();
    } catch {
      body = res.body;
    }
    return { status: res.statusCode, body: body as T, text: res.body };
  };

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-07T10:00:00Z'));
    t = await createTestApp();
    // Home in Leeds, as the family's own settings would be.
    t.app.settings.patch({ latitude: 53.8008, longitude: -1.5491, locationName: 'Leeds' } as never);
    store = new OffersStore(t.app.db);
    sam = await t.addMember({ name: 'Sam', role: 'adult' });
    finn = await t.addMember({ name: 'Finn', role: 'child', birthday: '2019-05-01' });
    display = await displayCookie(t);
    const ingest = createOffersIngest(store, () => TODAY);
    ingest(
      [
        ...MEMBER_DAYS.map((d) => ({ ...d, sourceOfferId: `future-${d.sourceOfferId}`, eventStart: '2027-03-20', eventEnd: '2027-03-21' })),
        BRAND_OFFER,
      ],
      meta('member-offers'),
    );
    ingest(SAMPLE_DEALS, meta('sample-deals', { complete: false }));
  });
  afterAll(async () => {
    await t.close();
    vi.useRealTimers();
  });
  afterEach(() => vi.unstubAllGlobals());

  it('manages memberships: presets and free text; children and displays cannot change them', async () => {
    const info = await t.api<MembershipsInfo>('GET', '/api/discover/memberships');
    expect(info.body.presets.map((p) => p.key)).toContain('defence-discount-service');
    const created = await t.api<Membership>('POST', '/api/discover/memberships', {
      name: 'Defence Discount Service',
      presetKey: 'defence-discount-service',
      holderIds: [sam.member.id, 'not-a-member'],
      expiresOn: '2028-02-01',
      notes: 'Sam’s card',
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ type: 'discount-card', presetKey: 'defence-discount-service', holderIds: [sam.member.id], active: true });
    const any = await t.api<Membership>('POST', '/api/discover/memberships', { name: 'Town library card', type: 'other' });
    expect(any.status).toBe(200);
    expect((await as(finn.cookie, 'POST', '/api/discover/memberships', { name: 'Mine' })).status).toBe(403);
    expect((await as(display, 'GET', '/api/discover/memberships')).status).toBe(403);
    expect((await as(null, 'GET', '/api/discover/memberships')).status).toBe(401);
    const upd = await as<Membership>(sam.cookie, 'PATCH', `/api/discover/memberships/${any.body.id}`, { expiresOn: '2020-01-01' });
    expect(upd.body.active).toBe(false);
    expect((await t.api('DELETE', `/api/discover/memberships/${any.body.id}`)).status).toBe(200);
  });

  it('lists exclusive offers first for members, with eligibility and the not-checked saving', async () => {
    const page = await t.api<OfferPage>('GET', '/api/discover/offers?section=exclusive');
    expect(page.status).toBe(200);
    const titles = page.body.offers.map((o) => o.title);
    expect(titles).toContain('Member Day: Larkmoor Wildlife Park');
    expect(titles).toContain('Member discount: Larkmoor Splash Park');
    const pb = page.body.offers.find((o) => o.title.includes('Splash Park'))!;
    expect(pb).toMatchObject({ eligible: true, verification: 'needs-checking', membershipName: 'Defence Discount Service' });
    expect(pb.saving.status).toBe('not-checked');
    expect(pb.saving.note).toBe(NOT_CHECKED_NOTE);
    expect(page.body.offers.every((o) => o.membershipKey)).toBe(true);
  });

  it('filters by discount, distance and eligibility, and flags exceptional deals further away', async () => {
    const all = (await t.api<OfferPage>('GET', '/api/discover/offers?limit=500')).body.offers;
    const sixty = (await t.api<OfferPage>('GET', '/api/discover/offers?minPercent=60&limit=500')).body.offers;
    expect(sixty.length).toBeGreaterThan(0);
    expect(sixty.every((o) => (o.percentSaved ?? 0) >= 60)).toBe(true);
    const near = (await t.api<OfferPage>('GET', '/api/discover/offers?maxDistanceKm=20&limit=500')).body.offers;
    expect(near.every((o) => o.distanceKm === null || o.distanceKm <= 20)).toBe(true);
    expect(near.some((o) => o.town === 'Leeds')).toBe(true);
    // London is beyond the 100 km travelling distance: never listed by default.
    expect(all.some((o) => o.town === 'London')).toBe(false);
    // Manchester (about 58 km) with 78% off: further than the usual radius, but exceptional.
    const rochdale = all.find((o) => o.title.includes('60-Minute Combination Massage'))!;
    expect(rochdale.exceptional).toBe(true);
    expect(rochdale.distanceApprox).toBe(true);
    // Raise the bar for exceptional: it drops out.
    await t.api('PUT', '/api/discover/offers/prefs', { exceptionalPercent: 90 });
    const after = (await t.api<OfferPage>('GET', '/api/discover/offers?limit=500')).body.offers;
    expect(after.some((o) => o.title.includes('60-Minute Combination Massage'))).toBe(false);
    await t.api('PUT', '/api/discover/offers/prefs', { exceptionalPercent: 40 });
    const eligible = (await t.api<OfferPage>('GET', '/api/discover/offers?eligibleOnly=1&section=exclusive')).body.offers;
    expect(eligible.every((o) => o.eligible)).toBe(true);
  });

  it('imports from an email without saving, then saves a confirmed offer with its code kept for grown-ups only', async () => {
    const draft = await t.api<OfferDraft>('POST', '/api/discover/offers/import/email', { text: SYNTHETIC_BALLOT_EMAIL });
    expect(draft.status).toBe(200);
    expect(draft.body.code).toBe('SWITCHON27');
    expect((await as(finn.cookie, 'POST', '/api/discover/offers/import/email', { text: SYNTHETIC_BALLOT_EMAIL })).status).toBe(403);
    const before = (await t.api<OfferPage>('GET', '/api/discover/offers?section=free-tickets')).body.total;
    const { notes: _n, ...input } = draft.body;
    expect((await t.api('POST', '/api/discover/offers', { title: 'No such day', expiresOn: '2026-11-31' })).status).toBe(400);
    const saved = await t.api<Offer>('POST', '/api/discover/offers', { ...input, title: `${input.title} SWITCHON27` });
    expect(saved.status).toBe(200);
    expect(saved.body.verification).toBe('needs-checking');
    expect(saved.body.title).not.toContain('SWITCHON27');
    expect(saved.body.code).toBe('SWITCHON27');
    expect(saved.body.kinds).toEqual(expect.arrayContaining(['ballot', 'free-tickets']));
    expect((await t.api<OfferPage>('GET', '/api/discover/offers?section=free-tickets')).body.total).toBe(before + 1);
    const id = saved.body.id;

    // Children, the wall display and searches never see the code.
    const asChild = await as<Offer>(finn.cookie, 'GET', `/api/discover/offers/${id}`);
    // A child is not shown offers at all (0.9.1), so learns nothing about a code, not even that one exists.
    expect(asChild.status).toBe(404);
    expect(asChild.text).not.toContain('SWITCHON27');
    const asDisplay = await as<Offer>(display, 'GET', `/api/discover/offers/${id}`);
    expect(asDisplay.body.code).toBeNull();
    expect(asDisplay.text).not.toContain('SWITCHON27');
    expect((await as<Offer>(sam.cookie, 'GET', `/api/discover/offers/${id}`)).body.code).toBe('SWITCHON27');
    const search = await t.api('GET', '/api/search?q=Winter%20Lights');
    expect(JSON.stringify(search.body)).toMatch(/Winter Lights/);
    expect(JSON.stringify(search.body)).not.toContain('SWITCHON27');
    expect(JSON.stringify((await t.api('GET', '/api/search?q=SWITCHON27')).body)).not.toContain(id);
    const activity = await t.api('GET', '/api/activity');
    expect(JSON.stringify(activity.body)).not.toContain('SWITCHON27');
    expect(JSON.stringify((await as(sam.cookie, 'GET', '/api/activity')).body)).toMatch(/Added the offer/);

    // Checked by a person: verified, with who and when.
    const ok = await as<Offer>(sam.cookie, 'POST', `/api/discover/offers/${id}/confirm`);
    expect(ok.body).toMatchObject({ verification: 'verified', verifiedByName: 'Sam' });
    expect((await as(finn.cookie, 'POST', `/api/discover/offers/${id}/confirm`)).status).toBe(403);
  });

  it('does not fetch a link from an unchecked, refused or withdrawn site', async () => {
    const fetchSpy = vi.fn(async () => new Response('<html><title>Deal</title></html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    vi.stubGlobal('fetch', fetchSpy);
    const unknown = await t.api<OfferLinkImportResult>('POST', '/api/discover/offers/import/link', { url: 'https://www.example.com/offer' });
    expect(unknown.body.fetched).toBe(false);
    expect(unknown.body.draft.url).toBe('https://www.example.com/offer');
    const groupon = await t.api<OfferLinkImportResult>('POST', '/api/discover/offers/import/link', { url: 'https://www.groupon.co.uk/deals/x' });
    expect(groupon.body.fetched).toBe(false);
    // Wowcher pages are no longer read, even when a family shares one: the link is saved as typed.
    const wowcher = await t.api<OfferLinkImportResult>('POST', '/api/discover/offers/import/link', { url: 'https://www.wowcher.co.uk/deal/leeds/x' });
    expect(wowcher.body.fetched).toBe(false);
    expect(wowcher.body.draft.url).toBe('https://www.wowcher.co.uk/deal/leeds/x');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect((await t.api('POST', '/api/discover/offers/import/link', { url: 'http://127.0.0.1/x' })).status).toBe(400);
  });

  it('saves and hides per member; the display cannot mark', async () => {
    const page = (await as<OfferPage>(sam.cookie, 'GET', '/api/discover/offers?section=exclusive')).body;
    const id = page.offers[0]!.id;
    expect((await as<Offer>(sam.cookie, 'POST', `/api/discover/offers/${id}/mark`, { saved: true })).body.saved).toBe(true);
    expect((await as<OfferPage>(sam.cookie, 'GET', '/api/discover/offers?saved=1')).body.offers.map((o) => o.id)).toEqual([id]);
    expect((await t.api<OfferPage>('GET', '/api/discover/offers?saved=1')).body.total).toBe(0);
    expect((await as(display, 'POST', `/api/discover/offers/${id}/mark`, { saved: true })).status).toBe(403);
  });

  it('confirms a saving only against a price check, and source offers cannot be deleted', async () => {
    const spa = (await t.api<OfferPage>('GET', '/api/discover/offers?q=Relaxation%20Reset')).body.offers[0]!;
    expect(spa.saving.status).toBe('not-checked');
    expect(spa.standardPrice).toBe(149); // the deal site's own figure, shown as theirs
    expect((await as(finn.cookie, 'POST', '/api/discover/offers/prices', { label: 'x', keywords: ['relaxation'], price: 1 })).status).toBe(403);
    const check = await t.api('POST', '/api/discover/offers/prices', { label: 'Spa’s own price list', keywords: ['relaxation', 'reset'], price: 120 });
    expect(check.status).toBe(200);
    const again = (await t.api<Offer>('GET', `/api/discover/offers/${spa.id}`)).body;
    expect(again.saving.status).toBe('not-verified'); // typed in by the family, not read live
    expect(again.saving.note).toMatch(/Saves £36 a person \(30%\).*Not verified/);
    // A household cannot pass a typed-in price off as a live one.
    expect((await t.api('POST', '/api/discover/offers/prices', { label: 'x', keywords: ['relaxation'], price: 500, origin: 'live:any-page' })).status).toBe(400);
    expect((await t.api('DELETE', `/api/discover/offers/${spa.id}`)).status).toBe(400);
  });

  it('gives calendar items and ICS feeds without codes; a revoked token stops working', async () => {
    // A typed-in ticket release with a code, and a ballot.
    const rel = await t.api<Offer>('POST', '/api/discover/offers', {
      title: 'Member tickets on sale: Riverside Theatre panto',
      provider: 'Defence Discount Service',
      membershipKey: 'defence-discount-service',
      releaseAt: '2027-01-15T09:00:00Z',
      expiresOn: '2027-02-01',
      code: 'PANTO99',
      town: 'Leeds',
    });
    expect(rel.status).toBe(200);
    const items = (await t.api<OfferCalendarItem[]>('GET', '/api/discover/offers/calendar?from=2026-12-01&to=2027-12-31')).body;
    expect(items.map((i) => i.layer)).toEqual(expect.arrayContaining(['member-events', 'ballots', 'releases', 'expiries']));
    expect(JSON.stringify(items)).not.toMatch(/PANTO99|SWITCHON27/);

    const feeds = (await t.api<{ extra: { key: string; url: string }[] }>('GET', '/api/discover/feeds')).body;
    expect(feeds.extra.map((f) => f.key)).toEqual(expect.arrayContaining(['offers-member-events', 'offers-expiries', 'offers-ballots', 'offers-releases']));
    // Children do not get the household feed addresses.
    expect((await as(finn.cookie, 'GET', '/api/discover/feeds')).status).toBe(403);
    const pathOf = (key: string) => new URL(feeds.extra.find((f) => f.key === key)!.url).pathname;

    const releases = await as(null, 'GET', pathOf('offers-releases'));
    expect(releases.status).toBe(200);
    expect(releases.text).toMatch(/BEGIN:VCALENDAR/);
    expect(releases.text).toMatch(/DTSTART;TZID=Europe\/London:20270115T090000/);
    expect(releases.text).toMatch(/UID:[a-f0-9]{24}@homewick/);
    expect(releases.text).toMatch(/BEGIN:VTIMEZONE/);
    const ballots = await as(null, 'GET', pathOf('offers-ballots'));
    expect(ballots.text).toMatch(/DTSTART;VALUE=DATE:20261214/);
    expect(ballots.text).toMatch(/DTEND;VALUE=DATE:20261215/);
    const member = await as(null, 'GET', pathOf('offers-member-events'));
    expect(member.text).toMatch(/Larkmoor Wildlife Park/);
    expect(member.text).toMatch(/DTSTART;VALUE=DATE:20270320/);
    expect(member.text).toMatch(/DTEND;VALUE=DATE:20270322/);
    for (const f of feeds.extra) {
      const body = (await as(null, 'GET', new URL(f.url).pathname)).text;
      expect(body).not.toMatch(/PANTO99|SWITCHON27/);
    }

    // Across the clocks going forward (28 March 2027): 09:00 BST is 08:00 UTC, and still 09:00 in the feed.
    await t.api('POST', '/api/discover/offers', { title: 'Spring member tickets on sale', membershipKey: 'defence-discount-service', releaseAt: '2027-03-28T08:00:00Z' });
    await t.api('POST', '/api/discover/offers', {
      title: 'Member weekend at the castle',
      membershipKey: 'defence-discount-service',
      kinds: ['member-event'],
      eventStart: '2027-03-27',
      eventEnd: '2027-03-28',
    });
    const dst = (await as(null, 'GET', pathOf('offers-releases'))).text;
    expect(dst).toMatch(/DTSTART;TZID=Europe\/London:20270328T090000/);
    expect(dst).toMatch(/TZOFFSETTO:\+0100/);
    const weekend = (await as(null, 'GET', pathOf('offers-member-events'))).text;
    expect(weekend).toMatch(/DTSTART;VALUE=DATE:20270327\r?\nDTEND;VALUE=DATE:20270329|DTEND;VALUE=DATE:20270329/);
    const items2 = (await t.api<OfferCalendarItem[]>('GET', '/api/discover/offers/calendar?from=2027-03-01&to=2027-03-31&layers=releases')).body;
    expect(items2.map((i) => [i.startDate, i.at])).toEqual([['2027-03-28', '2027-03-28T08:00:00.000Z']]);

    // A withdrawn offer stays in the feed as cancelled, with a higher SEQUENCE.
    const park = store.offers("title LIKE '%Wildlife Park%' AND status = 'active'")[0]!;
    store.upsertOffer({ ...park, status: 'withdrawn', sequence: park.sequence + 1, updatedAt: '2026-12-07T10:00:00.000Z' });
    const after = (await as(null, 'GET', pathOf('offers-member-events'))).text;
    expect(after).toMatch(/STATUS:CANCELLED/);
    expect(after).toMatch(/SEQUENCE:1/);

    // Revoking the household token: the old addresses stop at once.
    expect((await as(sam.cookie, 'POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).status).toBe(403);
    expect((await t.api('POST', '/api/discover/feeds/household/rotate', { parentPin: TEST_PIN })).status).toBe(200);
    expect((await as(null, 'GET', pathOf('offers-releases'))).status).toBe(404);
  });

  it('keeps preferences adult-only and the layers off until switched on', async () => {
    const prefs = (await t.api<OfferPrefs>('GET', '/api/discover/offers/prefs')).body;
    expect(prefs.layers).toEqual({ memberEvents: false, expiries: false, ballots: false, releases: false });
    expect((await as(finn.cookie, 'PUT', '/api/discover/offers/prefs', { travelKm: 500 })).status).toBe(403);
    const next = await as<OfferPrefs>(sam.cookie, 'PUT', '/api/discover/offers/prefs', { travelKm: 150, layers: { ballots: true } });
    expect(next.body).toMatchObject({ travelKm: 150, layers: { ballots: true, memberEvents: false } });
  });

  it('gives Ember real figures, memberships and labelled savings, never codes', async () => {
    const ctx = (cookie: string, memberId: string, role: 'admin' | 'adult' | 'child'): ToolContext => ({
      app: t.app,
      inject: async (opts) => {
        const res = await t.app.inject(opts);
        return { statusCode: res.statusCode, body: res.body };
      },
      headers: { cookie },
      memberId,
      role,
      tz: 'Europe/London',
      timeFormat: '24h',
      today: TODAY,
      cache: new Map(),
    });
    const admin = ctx(t.cookie, t.admin.id, 'admin');
    const all = await runTool('find_offers', { section: 'all', maxDistanceKm: 1000 }, admin);
    expect(all.isError).toBe(false);
    expect(all.content).not.toMatch(/SWITCHON27|PANTO99/);
    expect(all.content).not.toMatch(/"code"/);
    const data = JSON.parse(all.content);
    expect(data.familyMemberships).toContain('Defence Discount Service');
    const spa = await runTool('find_offers', { search: 'Pamper Package', people: 3 }, admin);
    const pamper = JSON.parse(spa.content).offers[0];
    expect(pamper).toMatchObject({ people: 3, estimatedPartyCost: '£117', availability: 'Check with provider' });
    expect(pamper.savingNotChecked).toBe(NOT_CHECKED_NOTE);
    expect(pamper.providersOwnWasPrice).toBe('£80');
    expect(pamper.savingConfirmed).toBeUndefined();
    const excl = JSON.parse((await runTool('find_offers', { section: 'exclusive', eligibleOnly: true }, admin)).content);
    expect(excl.offers.every((o: { familyHasIt?: boolean }) => o.familyHasIt === true)).toBe(true);
    const child = await runTool('find_offers', { section: 'free-tickets' }, ctx(finn.cookie, finn.member.id, 'child'));
    expect(child.content).not.toMatch(/SWITCHON27/);
    expect(weekendRange('2026-12-07', false)).toEqual({ from: '2026-12-12', to: '2026-12-13' });
    expect(weekendRange('2026-12-13', false)).toEqual({ from: '2026-12-13', to: '2026-12-13' });
    expect(weekendRange('2026-12-07', true)).toEqual({ from: '2026-12-19', to: '2026-12-20' });
  });

  it('shows a child no offers at all: lists are empty, one offer is not there, nothing can be saved, search finds none', async () => {
    const all = (await t.api<OfferPage>('GET', '/api/discover/offers?limit=500')).body;
    expect(all.total).toBeGreaterThan(0);
    const id = all.offers[0]!.id;
    for (const url of ['/api/discover/offers', '/api/discover/offers?limit=500', '/api/discover/offers?section=exclusive', '/api/discover/offers?section=free-tickets&includeExpired=1']) {
      const page = await as<OfferPage>(finn.cookie, 'GET', url);
      expect(page.status, url).toBe(200);
      expect(page.body, url).toEqual({ offers: [], total: 0 });
    }
    expect((await as(finn.cookie, 'GET', `/api/discover/offers/${id}`)).status).toBe(404);
    expect((await as(finn.cookie, 'POST', `/api/discover/offers/${id}/mark`, { saved: true })).status).toBe(403);
    expect((await as(finn.cookie, 'GET', '/api/discover/offers/calendar?from=2026-12-01&to=2027-06-30')).body).toEqual([]);
    expect((await as(finn.cookie, 'GET', '/api/discover/offers/prices')).body).toEqual([]);
    // The same search finds offers for a grown-up and none for the child.
    const word = encodeURIComponent('Larkmoor');
    const grownUp = await as<SearchResults>(sam.cookie, 'GET', `/api/search?q=${word}`);
    expect(grownUp.body.hits.some((h) => h.type === 'offer')).toBe(true);
    const child = await as<SearchResults>(finn.cookie, 'GET', `/api/search?q=${word}`);
    expect(child.status).toBe(200);
    expect(child.body.hits.some((h) => h.type === 'offer')).toBe(false);
    // Grown-ups are unaffected.
    expect((await as<OfferPage>(sam.cookie, 'GET', '/api/discover/offers?limit=500')).body.total).toBe(all.total);
    expect((await as(sam.cookie, 'GET', `/api/discover/offers/${id}`)).status).toBe(200);
  });

  it('includes codes in the admin export only', async () => {
    const res = await downloadExport(t.app, t.cookie);
    expect(res.statusCode).toBe(200);
    // The admin's own export keeps the code (the household's data); nothing else does.
    expect(zlib.gunzipSync(res.rawPayload).includes(Buffer.from('SWITCHON27'))).toBe(true);
    expect((await as(sam.cookie, 'GET', '/api/admin/export')).status).toBe(403);
  });
});
