/**
 * Demo mode: the only Discover sources a demo server has. They make up a handful of sample
 * events and offers in the fictional town of Larkmoor, near the household's home, dated from
 * today. Nothing is fetched (`ctx.fetch` is never called). Each source is labelled "Simulated"
 * and every item says it is a sample, so nobody mistakes one for a real listing.
 */
import type { DiscoverAreaInfo, IsoDate } from '@homewick/shared';
import { addDays, localDate, weekday, zonedToUtc } from '../../../core/util.js';
import type { SourcedOffer } from './offers/types.js';
import type { SourceAdapter, SourceContext, SourcedEvent } from './types.js';

export const SAMPLE_MARK = 'Sample (demo)';

/** The demo's only area: the fictional town every sample listing is in (by the household's home). */
export const DEMO_AREAS: DiscoverAreaInfo[] = [{ name: 'Larkmoor', latitude: 52.2, longitude: -1.2, group: 'Larkmoor', groupLabel: 'Larkmoor and around' }];
const SAMPLE_NOTE = `${SAMPLE_MARK}: a made-up listing for the demo household, not a real event.`;
const OFFER_NOTE = `${SAMPLE_MARK}: a made-up offer for the demo household, not a real deal.`;
const TERMS = 'Simulated on this server for the demo household. Nothing is fetched from anywhere.';

/** Offset from today to the next given weekday (0 = Sunday), at least `min` days away. */
function next(today: IsoDate, dow: number, min = 0): number {
  let o = min;
  while (weekday(addDays(today, o)) !== dow) o++;
  return o;
}

interface Sample {
  key: string;
  title: string;
  about: string;
  offset: (today: IsoDate) => number;
  time: string | null;
  hours: number;
  days?: number;
  venue: string;
  tags: string[];
  price: number | null;
  /** Metres north and east of home. */
  at: [number, number];
}

const EVENTS: Sample[] = [
  { key: 'lantern-parade', title: 'Winter lantern parade', about: 'Bring a lantern or make one at the stall by the bandstand. Hot chocolate after.', offset: (t) => next(t, 6, 2), time: '16:30', hours: 2, venue: 'Larkmoor Market Square', tags: ['family', 'festival', 'free'], price: 0, at: [400, 250] },
  { key: 'panto', title: 'Family pantomime: Jack and the Beanstalk', about: 'Songs, slapstick and a very tall beanstalk. Suits ages 4 and up.', offset: (t) => next(t, 0, 3), time: '14:00', hours: 2.5, venue: 'Larkmoor Playhouse', tags: ['theatre', 'pantomime', 'family'], price: 14, at: [650, -300] },
  { key: 'craft-market', title: 'Makers’ craft market', about: 'Forty local makers, a mulled apple juice stand and carols at noon.', offset: (t) => next(t, 6, 8), time: '10:00', hours: 6, venue: 'The Old Corn Hall, Larkmoor', tags: ['market', 'crafts'], price: 0, at: [520, 120] },
  { key: 'dino-night', title: 'Dinosaur night at the Discovery Centre', about: 'Torch-lit galleries, fossil handling and a dino quiz for families.', offset: (t) => next(t, 5, 4), time: '17:30', hours: 2.5, venue: 'Larkmoor Discovery Centre', tags: ['museum', 'science', 'family'], price: 6, at: [-300, 900] },
  { key: 'junior-run', title: 'Junior 2k fun run', about: 'A friendly two kilometres round the lake for children aged 4 to 14.', offset: (t) => next(t, 0, 1), time: '09:00', hours: 1, venue: 'Larkmoor Park', tags: ['running', 'sport', 'outdoors', 'free'], price: 0, at: [-150, -450] },
  { key: 'climb-taster', title: 'Family climbing taster', about: 'An hour on the beginners’ wall with an instructor. Shoes included.', offset: (t) => next(t, 3, 5), time: '16:00', hours: 1, venue: 'Summit Wall, Larkmoor', tags: ['climbing', 'sport', 'family'], price: 9, at: [1200, 400] },
  { key: 'story-time', title: 'Story time and crafts', about: 'Picture books, songs and a simple craft for under-fives.', offset: (t) => next(t, 2, 1), time: '10:30', hours: 1, venue: 'Larkmoor Library', tags: ['library', 'children', 'free'], price: 0, at: [300, -100] },
  { key: 'brass-carols', title: 'Brass band carols', about: 'The Larkmoor Silver Band plays the favourites. Collection for the food bank.', offset: (t) => next(t, 4, 6), time: '19:00', hours: 1.5, venue: 'St Aldhelm’s Church, Larkmoor', tags: ['music', 'concert', 'christmas'], price: 0, at: [700, 600] },
  { key: 'skate', title: 'Ice rink family session', about: 'Ninety minutes on the pop-up rink. Penguins to hold on to for little ones.', offset: (t) => next(t, 6, 15), time: '11:00', hours: 1.5, venue: 'Larkmoor Riverside Gardens', tags: ['skating', 'family', 'christmas'], price: 8.5, at: [-600, 300] },
  { key: 'farmers-market', title: 'Farmers’ market', about: 'Bread, cheese, veg boxes and the famous sausage rolls.', offset: (t) => next(t, 6, 22), time: '09:00', hours: 4, venue: 'Larkmoor Market Square', tags: ['market', 'food'], price: 0, at: [400, 250] },
];

const OFFERS: (Omit<SourcedOffer, 'sourceOfferId' | 'provider' | 'url' | 'verification' | 'expiresOn'> & { key: string; expires: number })[] = [
  { key: 'lido-2for1', title: '2 for 1 family swim at Larkmoor Leisure Pool', kinds: ['two-for-one', 'day-out'], tags: ['swimming'], standardPrice: 18, discountedPrice: 9, currency: 'GBP', pricePer: 'group', groupSize: 4, venue: 'Larkmoor Leisure Pool', town: 'Larkmoor', expires: 30 },
  { key: 'cafe-20', title: '20% off breakfast at The Copper Kettle', kinds: ['restaurant'], tags: ['restaurant', 'cafe'], percentSaved: 20, venue: 'The Copper Kettle, Larkmoor', town: 'Larkmoor', expires: 21 },
  { key: 'discovery-kids', title: 'Children go free at the Discovery Centre on Sundays', kinds: ['free-tickets', 'day-out'], tags: ['museum'], free: true, venue: 'Larkmoor Discovery Centre', town: 'Larkmoor', expires: 45 },
  { key: 'soft-play', title: 'Half-price soft play on weekday mornings', kinds: ['day-out'], tags: ['soft play', 'children'], standardPrice: 7, discountedPrice: 3.5, currency: 'GBP', pricePer: 'person', venue: 'Jungle Jumps, Larkmoor', town: 'Larkmoor', expires: 14 },
  { key: 'cinema-family', title: 'Family cinema ticket for £20', kinds: ['cinema-theatre', 'discounted-tickets'], tags: ['cinema'], standardPrice: 32, discountedPrice: 20, currency: 'GBP', pricePer: 'group', groupSize: 4, venue: 'Larkmoor Picturehouse', town: 'Larkmoor', expires: 28 },
];

/** Roughly `north`/`east` metres from a point. */
function near(home: { latitude: number; longitude: number }, [north, east]: [number, number]): { latitude: number; longitude: number } {
  const latitude = home.latitude + north / 111_320;
  const longitude = home.longitude + east / (111_320 * Math.cos((home.latitude * Math.PI) / 180));
  return { latitude: Math.round(latitude * 1e5) / 1e5, longitude: Math.round(longitude * 1e5) / 1e5 };
}

const slug = (key: string): string => `https://events.example/larkmoor/${key}`;

export const demoEventsSource: SourceAdapter<SourcedEvent> = {
  id: 'demo-events',
  label: 'Simulated',
  kind: 'events',
  method: 'manual',
  homepage: 'https://events.example/',
  terms: TERMS,
  minIntervalMinutes: 5,
  enabledByDefault: true,
  verified: false,
  async fetch(ctx: SourceContext) {
    const today = localDate(ctx.timezone, ctx.now);
    const home = ctx.home ?? { latitude: 52.2, longitude: -1.2, label: 'Larkmoor' };
    const items: SourcedEvent[] = EVENTS.map((e) => {
      const date = addDays(today, e.offset(today));
      const start = e.time ? zonedToUtc(ctx.timezone, date, e.time) : null;
      const where = near(home, e.at);
      return {
        sourceEventId: e.key,
        title: e.title,
        description: `${e.about}\n\n${SAMPLE_NOTE}`,
        allDay: !start,
        start: start ? start.toISOString() : date,
        end: start ? new Date(start.getTime() + e.hours * 3_600_000).toISOString() : null,
        timezone: ctx.timezone,
        venue: e.venue,
        town: 'Larkmoor',
        ...where,
        url: slug(e.key),
        priceMin: e.price,
        priceMax: e.price,
        currency: 'GBP',
        free: e.price === 0,
        priceText: e.price === 0 ? 'Free' : null,
        tags: [...e.tags, 'sample'],
        organiser: SAMPLE_MARK,
      };
    });
    return { items, complete: true, apiCalls: 0, note: `${items.length} sample events (simulated)` };
  },
};

export const demoOffersSource: SourceAdapter<SourcedOffer> = {
  id: 'demo-offers',
  label: 'Simulated',
  kind: 'offers',
  method: 'manual',
  homepage: 'https://offers.example/',
  terms: TERMS,
  minIntervalMinutes: 5,
  enabledByDefault: true,
  verified: false,
  async fetch(ctx: SourceContext) {
    const today = localDate(ctx.timezone, ctx.now);
    const home = ctx.home ?? { latitude: 52.2, longitude: -1.2, label: 'Larkmoor' };
    const items: SourcedOffer[] = OFFERS.map(({ key, expires, ...o }, i) => ({
      ...o,
      sourceOfferId: key,
      provider: 'Simulated',
      url: `https://offers.example/larkmoor/${key}`,
      description: OFFER_NOTE,
      expiresOn: addDays(today, expires),
      verification: 'needs-checking',
      ...near(home, [200 * (i + 1), -150 * i]),
    }));
    return { items, complete: true, apiCalls: 0, note: `${items.length} sample offers (simulated)` };
  },
};

export const demoSources = (): SourceAdapter[] => [demoEventsSource, demoOffersSource] as SourceAdapter[];
