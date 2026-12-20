import type { ModuleKey, SearchHit } from '@homewick/shared';
import { moduleOfPath, SWITCHABLE_AREAS } from '../../shell/areas';

const KEYS = new Set<string>(SWITCHABLE_AREAS.map((a) => a.module));

/** A search result stays unless it belongs to, or opens a page in, an area the household has switched off. */
export function hitVisible(hit: Pick<SearchHit, 'module' | 'url'>, enabled: (module: ModuleKey) => boolean): boolean {
  if (KEYS.has(hit.module) && !enabled(hit.module as ModuleKey)) return false;
  const target = moduleOfPath(hit.url);
  return !(target && !enabled(target));
}
