import { afterEach, describe, expect, it, vi } from 'vitest';
import { setOutboundTransport } from '../../core/outbound.js';
import { fetchFeeds } from './fuelprices.js';

vi.mock('node:dns/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:dns/promises')>();
  const lookup = async (host: string) => [{ address: host.startsWith('internal.') ? '10.0.0.8' : '93.184.216.34', family: 4 }];
  return { ...original, lookup, default: { ...original, lookup } };
});

const body = { stations: [1, 2, 3].map((i) => ({ site_id: String(i), brand: 'X', location: { latitude: 51 + i / 100, longitude: 0 }, prices: { E10: 140 + i, B7: 150 + i } })) };
const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200, headers: { 'content-type': 'application/json' } });
afterEach(() => setOutboundTransport(null));

describe('forecourt feeds', () => {
  it('never connect to a name that resolves to a private address', async () => {
    const sent = vi.fn(async () => json(body));
    setOutboundTransport(sent);
    const res = await fetchFeeds(['https://internal.retailer.example/fuel.json']);
    expect(sent).not.toHaveBeenCalled();
    expect(res).toMatchObject({ answered: 0, asked: 1, sites: [] });
  });

  it('re-check every redirect, and follow one to another public feed', async () => {
    const asked: string[] = [];
    setOutboundTransport(async (url) => {
      asked.push(url.href);
      if (url.hostname === 'a.retailer.example') return new Response(null, { status: 302, headers: { location: 'https://internal.retailer.example/x' } });
      if (url.hostname === 'b.retailer.example') return new Response(null, { status: 302, headers: { location: 'https://cdn.retailer.example/fuel.json' } });
      return json(body);
    });
    const res = await fetchFeeds(['https://a.retailer.example/fuel.json', 'https://b.retailer.example/fuel.json']);
    expect(res).toMatchObject({ answered: 1, asked: 2 });
    expect(res.sites).toHaveLength(3);
    expect(asked).not.toContain('https://internal.retailer.example/x');
  });
});
