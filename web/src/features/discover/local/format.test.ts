import { describe, expect, it } from 'vitest';
import type { LocalEvent, LocalEventShowing } from '@homewick/shared';
import { asListing, listingsOf, localPrice, placeCount, placeOf } from './format';

const showing = (id: string, venue: string, town: string, startDate: string, startTime: string): LocalEventShowing => ({
  id, title: `North Star (${id})`, format: id, venue, town, startDate, endDate: startDate, startTime, endTime: null, allDay: false, distanceKm: 3, distanceApprox: false,
  free: false, priceMin: 9, priceMax: null, currency: 'GBP', sources: [{ sourceId: 's', label: 'S', url: 'https://x.test' }], credits: [], url: 'https://x.test', bookingUrl: null, status: 'scheduled', saved: false, calendarEventId: null,
});
const lead = { id: 'lead', title: 'North Star (IMAX)', venue: 'Odeon', town: 'Larkmoor', startDate: '2026-12-19', startTime: '18:00', alsoAt: [showing('b', 'Odeon', 'Fernby', '2026-12-19', '11:00'), showing('c', 'Odeon', 'Larkmoor', '2026-12-20', '10:00')] } as unknown as LocalEvent;

describe('grouped cards', () => {
  it('lists every showing soonest first, each as its own listing', () => {
    const all = listingsOf({ ...lead, distanceKm: 3 });
    expect(all.map((e) => e.id)).toEqual(['b', 'lead', 'c']);
    expect(all[0]).toMatchObject({ venue: 'Odeon', town: 'Fernby', startTime: '11:00', title: 'North Star (b)', priceMin: 9 });
    expect(all.every((e) => !e.alsoAt)).toBe(true);
  });
  it('lists the nearest venue first, then by time, a venue with no known distance last', () => {
    const near = { ...showing('near', 'Vue', 'Fernby', '2026-12-21', '20:00'), distanceKm: 7 };
    const none = { ...showing('none', 'Arc', 'Larkmoor', '2026-12-18', '10:00'), distanceKm: null };
    const far = { ...lead, distanceKm: 49, alsoAt: [none, near, { ...near, id: 'near-early', startTime: '12:00' }] } as LocalEvent;
    expect(listingsOf(far).map((e) => e.id)).toEqual(['near-early', 'near', 'lead', 'none']);
  });
  it('gives the calendar the chosen showing, not the lead', () => {
    expect(asListing(lead, lead.alsoAt![1])).toMatchObject({ id: 'c', startDate: '2026-12-20', startTime: '10:00' });
  });
  it('tells same-named venues in different towns apart', () => {
    expect(placeCount(lead)).toBe(2);
    expect(placeOf('Odeon', 'Fernby')).toBe('Odeon · Fernby');
    expect(placeOf('Fernby Odeon', 'Fernby')).toBe('Fernby Odeon');
  });
  it('leaves a card with one listing as it is', () => {
    const one = { id: 'x' } as LocalEvent;
    expect(listingsOf(one)).toEqual([one]);
  });
});

describe('prices', () => {
  it('are shown in the currency the listing gives', () => {
    expect(localPrice({ free: false, priceMin: 30, priceMax: null, currency: 'EUR' })).toBe('From €30');
    expect(localPrice({ free: false, priceMin: 12.5, priceMax: 30, currency: 'GBP' })).toBe('£12.50–£30');
  });
});
