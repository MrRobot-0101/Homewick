import { describe, expect, it } from 'vitest';
import { fromRegionalItem, type RegionalItem } from './places.js';

// A catalogue event as the Cloud regional catalogue sends it for Data Thistle (regional-catalogue/1.0 contract).
const dataThistleEvent = {
  id: 'datathistle:ev-1/pl-1', type: 'event', provider: 'datathistle', name: 'Family panto', categories: ['theatre'],
  location: { lat: 53.86, lon: -3.0, accuracy: 'area', town: 'Blackpool', postcode: 'FY1 1AA' },
  evidenceUrl: 'https://www.datathistle.com/details/1', website: 'https://venue.example/panto', lastCheckedAt: '2026-12-15T10:00:00Z',
  status: 'open', start: '2026-12-20T14:00:00+00:00', end: null, allDay: false, placeId: 'datathistle-place:pl-1', fee: 'paid',
  prices: [{ amountMinor: 1250, currency: 'GBP', basis: 'adult', evidence: 'provider', checkedAt: '2026-12-15T10:00:00Z' }],
  rights: { attribution: 'Event listings by Data Thistle (datathistle.com)', aiSummaries: false, spokenBriefings: false, cacheMaxMinutes: 1440, redistribution: true },
} as unknown as RegionalItem;

describe('Data Thistle catalogue events', () => {
  it('are labelled with the provider name and keep its attribution and rights', () => {
    const p = fromRegionalItem(dataThistleEvent, null, new Date('2026-12-15T12:00:00Z'))!;
    expect(p.providerLabel).toBe('Data Thistle');
    expect(p.kind).toBe('event');
    expect(p.rights.attribution).toBe('Event listings by Data Thistle (datathistle.com)');
    expect(p.rights.aiSummaries).toBe(false);
    expect(p.rights.spokenBriefings).toBe(false);
    expect(p.evidenceUrl).toBe('https://www.datathistle.com/details/1');
  });
});

describe('catalogue items that cannot be read', () => {
  const at = new Date('2026-12-15T12:00:00Z');
  const read = (more: object) => fromRegionalItem({ ...dataThistleEvent, ...more } as RegionalItem, null, at);

  it('leaves out an event whose times cannot be read, and words that are not words', () => {
    for (const bad of [{ start: 'next week' }, { start: undefined }, { start: 20261220 }, { end: 'late' }, { end: 5 }, { status: 7 }, { provider: 3 }]) expect(read(bad), JSON.stringify(bad)).toBeNull();
    expect(read({ end: '2026-12-20T16:00:00+00:00' })!.event!.end).toBe('2026-12-20T16:00:00+00:00');
  });

  it('keeps the item without a town or a check time that is not text', () => {
    const p = read({ location: { ...dataThistleEvent.location, town: 42 }, lastCheckedAt: 12 })!;
    expect(p.town).toBeNull();
    expect(p.lastCheckedAt).toBeNull();
  });
});
