import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useOffer, useOfferActions } from './data';
import { dayYear, dateRange } from './format';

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
