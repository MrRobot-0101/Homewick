import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOffer, useOfferActions } from './data';
import type { DiscoverFeedsInfo, Offer } from '@homewick/shared';
import { dayYear, dateRange, distanceText, useFromLabel } from './format';
import { savedMessage, unshownFields } from './ImportSheet';
import { OfferFeeds } from './MembershipsSection';

afterEach(() => vi.unstubAllGlobals());

function hook<T>(use: () => T): { value: T; client: QueryClient } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let value!: T;
  function Probe() {
    value = use();
    return null;
  }
  renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <Probe />
    </QueryClientProvider>,
  );
  return { value, client };
}

function server(reply: unknown): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    asked.push(`${init.method} ${path}`);
    return new Response(JSON.stringify(reply), { status: 200 });
  });
  return asked;
}

describe('an offer named in the address bar', () => {
  it('stays one part of the offers path', async () => {
    const asked = server({ id: 'x1' });
    const { client } = hook(() => useOffer('../../attachments/abc/file'));
    await expect(client.getQueryCache().getAll()[0]!.fetch()).rejects.toThrow('Not found');
    const actions = hook(useOfferActions).value;
    await actions.confirm.mutateAsync('../../trash/abc?');
    await actions.remove.mutateAsync('..');
    expect(asked).toEqual(['GET /api/discover/offers/_', 'POST /api/discover/offers/_/confirm', 'DELETE /api/discover/offers/_']);
  });
  it('shows only the offer that was asked for', async () => {
    server([{ id: 'p1' }]);
    const { client } = hook(() => useOffer('prices'));
    await expect(client.getQueryCache().getAll()[0]!.fetch()).rejects.toThrow('Not found');
  });
});

describe('offer dates', () => {
  it('shows a day that does not exist as it was stored', () => {
    expect(dayYear('2026-11-31')).toBe('2026-11-31');
    expect(dateRange('2026-12-07', '2026-99-99')).toBe('Mon 7 Dec – 2026-99-99');
  });
});

describe('saving a draft read from an email', () => {
  const draft = { standardPrice: null, discountedPrice: null, percentSaved: 25, free: false, bookFrom: '2026-12-18', bookUntil: '2027-01-03' };

  it('keeps the percentage and first day the email states', () => {
    expect(unshownFields(draft, draft)).toEqual({ percentSaved: 25, bookFrom: '2026-12-18' });
  });

  it('leaves out a percentage that came from the two prices, and a first day after "Use by"', () => {
    const priced = { ...draft, standardPrice: 40, discountedPrice: 30 };
    expect(unshownFields(priced, priced).percentSaved).toBeNull();
    expect(unshownFields(draft, { ...draft, free: true }).percentSaved).toBeNull();
    expect(unshownFields(draft, { ...draft, bookUntil: '2026-12-01' }).bookFrom).toBeNull();
  });
});

describe('offer distances and first day', () => {
  const at = (distanceKm: number, distanceApprox = false) => ({ distanceKm, distanceApprox }) as Offer;

  it('follows the household’s units', () => {
    expect(distanceText(at(9.7))).toBe('9.7 km away');
    expect(distanceText(at(9.7), 'imperial')).toBe('6 miles away');
    expect(distanceText(at(58, true), 'imperial')).toBe('about 36 miles away');
    expect(distanceText(at(0.5, true), 'imperial')).toBe('Under a mile away');
  });

  it('says when an offer cannot be used yet', () => {
    const today = new Date(2026, 11, 26);
    expect(useFromLabel('2027-01-06', today)).toBe('Use from 6 Jan 2027');
    expect(useFromLabel('2026-12-26', today)).toBeNull();
    expect(useFromLabel(null, today)).toBeNull();
  });
});

describe('saving an offer', () => {
  it('says so when the link was shortened', () => {
    expect(savedMessage('https://a.example/claim/BLUE10', 'https://a.example/', true)).toBe('Offer saved. The link was shortened because it held the code.');
    expect(savedMessage('https://a.example/x', 'https://a.example/x', true)).toBe('Offer saved');
    expect(savedMessage('', '', false)).toBe('Offer saved as “Needs checking”');
  });
});

describe('offer calendar addresses', () => {
  const show = (info: Partial<DiscoverFeedsInfo>) =>
    renderToStaticMarkup(<OfferFeeds info={{ household: [], categories: [], personal: null, personalCreatedAt: null, extra: [], ...info }} making={false} onMake={() => undefined} onCopy={() => undefined} />);

  it('offers to make the household links when there are none yet', () => {
    expect(show({ householdOff: true })).toContain('Make new household links');
    const made = show({ extra: [{ key: 'offers-expiries', label: 'Offers ending', url: 'https://home.example/x.ics' }] });
    expect(made).toContain('Offers ending');
    expect(made).not.toContain('Make new household links');
    expect(show({})).toBe('');
  });
});
