/**
 * Household-wide search. Each area registers a provider (`search.provider('lists', fn)`) that matches its
 * own records and applies its own rules; core then skips switched-off areas, applies every hit's
 * Visibility for the viewer (with the adults-only safety net), refuses wall displays, and ranks:
 * exact title, then title starts with, then title contains, then anything else; newest first within each.
 */
import type { FastifyInstance } from 'fastify';
import type { SearchHit, SearchResults } from '@homewick/shared';
import type { PlatformServices } from '../types.js';
import { badRequest, forbidden } from '../util.js';
import { canSee, viewerOf, type Viewer } from './visibility.js';

type Provider = Parameters<NonNullable<PlatformServices['search']>['provider']>[1];

const PER_AREA = 25;
const TOTAL = 80;
const PROVIDER_TIMEOUT_MS = 3_000;

/** Lower is better. */
export function tierOf(title: string, q: string): number {
  const t = title.trim().toLowerCase();
  const n = q.trim().toLowerCase();
  if (t === n) return 0;
  if (t.startsWith(n)) return 1;
  if (t.includes(n)) return 2;
  return 3;
}

export function rank(hits: SearchHit[], q: string): SearchHit[] {
  return hits
    .map((h) => ({ h, tier: tierOf(h.title, q) }))
    .sort((a, b) => a.tier - b.tier || (b.h.date ?? '').localeCompare(a.h.date ?? '') || a.h.title.localeCompare(b.h.title))
    .map((x) => x.h);
}

export function createSearch(app: FastifyInstance) {
  const providers = new Map<string, Provider>();

  const service: NonNullable<PlatformServices['search']> = {
    provider(module, fn) {
      providers.set(module, fn);
    },
  };

  async function run(q: string, viewer: Viewer): Promise<SearchHit[]> {
    if (viewer.role === 'display') return [];
    const term = q.trim();
    if (!term) return [];
    const jobs = [...providers].map(async ([module, fn]): Promise<SearchHit[]> => {
      if (!app.moduleEnabled(module)) return [];
      try {
        let timer: NodeJS.Timeout | undefined;
        const timeout = new Promise<SearchHit[]>((resolve) => {
          timer = setTimeout(() => resolve([]), PROVIDER_TIMEOUT_MS);
          timer.unref?.();
        });
        const found = await Promise.race([Promise.resolve(fn(term, viewer)), timeout]);
        if (timer) clearTimeout(timer);
        if (!Array.isArray(found)) return [];
        const out: SearchHit[] = [];
        for (const h of found) {
          if (!h || typeof h.title !== 'string' || typeof h.id !== 'string' || typeof h.url !== 'string') continue;
          // The provider's area is the hit's area, so the adults-only safety net can't be dodged.
          const hit: SearchHit = { ...h, module };
          if (!canSee(hit, viewer, module)) continue;
          if (!hit.url.startsWith('/')) continue;
          out.push({
            module,
            type: String(hit.type ?? ''),
            id: hit.id,
            title: hit.title,
            subtitle: hit.subtitle ?? null,
            url: hit.url,
            date: hit.date ?? null,
          });
        }
        return rank(out, term).slice(0, PER_AREA);
      } catch (err) {
        app.log.error({ err, module }, 'search: provider failed');
        return [];
      }
    });
    const all = (await Promise.all(jobs)).flat();
    return rank(all, term).slice(0, TOTAL);
  }

  return { service, run, providers };
}

export function registerSearchRoutes(app: FastifyInstance, search: ReturnType<typeof createSearch>): void {
  app.get('/api/search', async (req): Promise<SearchResults> => {
    const viewer = viewerOf(req);
    if (viewer.role === 'display') throw forbidden('Search isn’t available on the wall display');
    const q = String((req.query as { q?: string }).q ?? '').trim();
    if (q.length > 100) throw badRequest('q: that search is too long');
    return { q, hits: q ? await search.run(q, viewer) : [] };
  });
}
