import type { SourcedEvent } from './types.js';

/**
 * Made-up events for tests, shaped like what an event source hands in. Every venue, town and link is
 * fictional (Larkmoor is the demo town); nothing here was copied from a real listing.
 */
const at = (n: number, e: Omit<SourcedEvent, 'sourceEventId' | 'url'> & { slug: string }): SourcedEvent => {
  const { slug, ...rest } = e;
  return { sourceEventId: `syn-${n}`, url: `https://events.example/whats-on/${slug}`, venue: 'Larkmoor Town Hall', town: 'Larkmoor', latitude: 52.2, longitude: -1.2, currency: 'GBP', status: 'scheduled', ...rest };
};

export const SYNTHETIC_EVENTS: SourcedEvent[] = [
  at(1, { slug: 'radio-days', title: 'Radio Days: a Tribute Night', allDay: false, start: '2027-05-06T19:30:00+01:00', priceMin: 36.08, priceMax: 42.5, tags: ['Music'] }),
  at(2, { slug: 'new-year-family-party', title: "New Year's Eve Family Party", allDay: false, start: '2026-12-31T15:00:00Z', priceMin: 8, tags: ['Family'] }),
  at(3, { slug: 'new-year-ball', title: "New Year's Eve Ball", allDay: false, start: '2026-12-31T20:00:00Z', priceMin: 45, tags: ['Music'] }),
  at(4, { slug: 'winter-panto', title: 'Jack and the Beanstalk: the Winter Panto', allDay: false, start: '2026-12-30T14:00:00Z', priceMin: 15, tags: ['Pantomime'] }),
  at(5, { slug: 'comedy-club', title: 'Comedy Club Night', allDay: false, start: '2027-01-15T20:00:00Z', priceMin: 18, tags: ['Comedy'] }),
  at(6, { slug: 'makers-market', title: 'Makers Market', allDay: true, start: '2027-03-06', end: '2027-03-06', free: true, priceMin: 0, tags: ['Markets'] }),
  at(7, { slug: 'spring-fair', title: 'Larkmoor Spring Fair', allDay: true, start: '2027-04-10', end: '2027-04-11', priceMin: 5, tags: ['Festivals'] }),
  at(8, { slug: 'brass-band', title: 'Brass Band in the Park', allDay: false, start: '2027-06-13T14:00:00+01:00', free: true, priceMin: 0, tags: ['Live'] }),
  at(9, { slug: 'film-night', title: 'Family Film Night', allDay: false, start: '2027-02-12T18:00:00Z', priceMin: 4, tags: ['Family'] }),
  at(10, { slug: 'classic-cars', title: 'Classic Cars on the Green', allDay: true, start: '2027-07-04', end: '2027-07-04', priceMin: 3, tags: [] }),
  at(11, { slug: 'jazz-supper', title: 'Jazz Supper Club', allDay: false, start: '2027-02-20T19:30:00Z', priceMin: 30, tags: ['Music'] }),
  at(13, { slug: 'darts', title: 'Championship Darts Night', allDay: false, start: '2027-03-12T19:00:00Z', priceMin: 20, tags: ['Sport'] }),
  at(12, { slug: 'nature-walk', title: 'Guided Nature Walk', allDay: false, start: '2027-04-24T10:00:00+01:00', free: true, priceMin: 0, tags: ['Outdoors'] }),
];
