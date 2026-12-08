import type { SourceContext, SourceFetchOptions, SourceResponse } from './types.js';

/**
 * Helpers for adapter tests: a context with a scripted `fetch` that serves recorded fixtures.
 * `fixtureFetch({ 'https://host/path?x=1': text })` matches the full URL first, then the URL without its
 * query string, then any key that is a prefix of the URL. Unknown URLs answer HTTP 404.
 */
export function fixtureFetch(
  routes: Record<string, string | { status?: number; text?: string; etag?: string; lastModified?: string; contentType?: string }>,
  seen: { url: string; opts?: SourceFetchOptions }[] = [],
): SourceContext['fetch'] {
  return async (url, opts) => {
    seen.push({ url, opts });
    const bare = url.split('?')[0];
    const key = url in routes ? url : bare in routes ? bare : Object.keys(routes).find((k) => url.startsWith(k));
    if (!key) {
      const { HttpStatusError } = await import('../safeFetch.js');
      throw new HttpStatusError(404);
    }
    const r = routes[key];
    const v = typeof r === 'string' ? { text: r } : r;
    const res: SourceResponse = {
      status: v.status ?? 200,
      text: v.text ?? '',
      finalUrl: url,
      contentType: v.contentType ?? 'text/plain',
      etag: v.etag ?? null,
      lastModified: v.lastModified ?? null,
    };
    if (res.status >= 400) {
      const { HttpStatusError } = await import('../safeFetch.js');
      throw new HttpStatusError(res.status);
    }
    return res;
  };
}

export function testContext(over: Partial<SourceContext> = {}): SourceContext {
  const now = over.now ?? new Date('2026-12-07T10:00:00Z');
  return {
    fetch: fixtureFetch({}),
    home: { latitude: 52.2, longitude: -1.2, label: 'Larkmoor' },
    radiusKm: 40,
    areas: [],
    timezone: 'Europe/London',
    window: { from: '2026-12-07', to: '2027-12-07', fromUtc: new Date('2026-12-07T00:00:00Z'), toUtc: new Date('2027-12-08T00:00:00Z') },
    cursor: null,
    key: null,
    config: [],
    now,
    log: () => undefined,
    ...over,
  };
}
