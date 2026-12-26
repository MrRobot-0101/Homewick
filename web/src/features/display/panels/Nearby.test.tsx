import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { NearbyEvent } from '@homewick/shared';

vi.mock('../../../lib/hooks', async (original) => ({
  ...(await original<typeof import('../../../lib/hooks')>()),
  useSettings: () => ({ timezone: 'Europe/London', timeFormat: '24h' }),
  useTimeFormatter: (timeZone?: string) => (d: string) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone }).format(new Date(d)),
}));
vi.mock('../fit', () => ({ FitList: ({ items, children }: { items: NearbyEvent[]; children: (e: NearbyEvent) => React.ReactNode }) => items.map((e) => <div key={e.id}>{children(e)}</div>) }));

import { NearbyPanel } from './Nearby';

const event = (id: string, date: string, start: string) => ({ id, title: id, date, start, venue: '', city: '', distanceKm: null, priceFrom: null }) as unknown as NearbyEvent;

describe('“On nearby” on the wall', () => {
  it('gives only the day when no start time is known', () => {
    const events = [event('festival', '2026-06-27', '2026-06-26T23:00:00.000Z'), event('market', '2026-06-28', '2026-06-28'), event('gig', '2026-06-29', '2026-06-29T18:30:00.000Z')];
    const html = renderToStaticMarkup(<NearbyPanel day="2026-06-20" events={events} units="metric" wide={false} />);
    expect([...html.matchAll(/<p class="wd-near__sub">(.*?)<\/p>/g)].map((m) => m[1])).toEqual(['Sat', 'Sun', 'Mon 19:30']);
  });
});
