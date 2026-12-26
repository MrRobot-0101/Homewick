/**
 * Places the planner can use without asking anyone at planning time: a cache in the household database.
 *
 * Two writers:
 *  - the household's own OpenStreetMap source (`osm-places`, via the Discover sources framework), cell `local`;
 *  - on Homewick Cloud, the regional catalogue (contract `regional-catalogue/1.0`), cell = a geohash-4 area.
 *
 * The regional client sends only coarse cells, a date window and kinds: never members, exact coordinates,
 * calendar data, preferences, plans, votes or feedback. It is off unless the server is configured for it, never
 * stops the server starting, and any failure leaves planning on local sources, built-in ideas and whatever
 * cached data is still inside its provider's permitted cache time. Rights travel with each item.
 */
import type { FastifyInstance } from 'fastify';
import type { RegionalStatus } from '@homewick/shared';
import { addDays, localDate } from '../../../core/util.js';
import { readCapped } from '../safeFetch.js';
import type { IngestMeta, IngestResult } from '../sources/types.js';
import type { PlannerPlace } from './model.js';
import { fromRegionalItem, type RegionalItem } from './places.js';
import type { PlannerStore } from './store.js';
import { haversineKm } from './travel.js';

export const CONTRACT = 'regional-catalogue/1.0';
const BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz';
const TIMEOUT_MS = 8000;
const MAX_BYTES = 6 * 1024 * 1024;
const MAX_ERROR_BYTES = 64 * 1024;
/** The longest a refused request is waited out, whatever the answer asks for. */
const MAX_RETRY_SECONDS = 6 * 3600;
const MAX_KEEP_MINUTES = 366 * 1440;
const MAX_PAGES = 8;
const MAX_CELLS = 12;
const REFRESH_MS = 6 * 3_600_000;
/** How often the client looks for areas that are due (a fetch happens only when one is). */
export const TICK_MS = 15 * 60_000;

/** The body as text, read only as far as `max` bytes. */
const bodyText = async (res: Response, max: number): Promise<string> => new TextDecoder().decode(await readCapped(res, max));

export interface CellState {
  fetched_at: string | null;
  last_error: string | null;
  next_try_at: string | null;
}

/**
 * Is an area due a fetch? Never fetched: yes. Waiting out a back-off or a "not ready, try in 15 minutes": only once
 * that time has passed. Fetched fine: again after the normal refresh interval.
 */
export function cellDue(state: CellState | undefined, nowMs: number, refreshMs = REFRESH_MS): boolean {
  if (!state) return true;
  if (state.next_try_at) return Date.parse(state.next_try_at) <= nowMs;
  if (state.last_error || !state.fetched_at) return true;
  return nowMs - Date.parse(state.fetched_at) >= refreshMs;
}

export function geohash(lat: number, lon: number, precision = 4): string {
  const la = [-90, 90];
  const lo = [-180, 180];
  let out = '';
  let bit = 0;
  let ch = 0;
  let even = true;
  while (out.length < precision) {
    const r = even ? lo : la;
    const v = even ? lon : lat;
    const mid = (r[0]! + r[1]!) / 2;
    if (v > mid) { ch |= 1 << (4 - bit); r[0] = mid; } else r[1] = mid;
    even = !even;
    if (bit < 4) bit++;
    else { out += BASE32[ch]; bit = 0; ch = 0; }
  }
  return out;
}

/** The geohash-4 cells covering a circle, at most 12 (sampled on a grid). */
export function cellsAround(lat: number, lon: number, km: number): string[] {
  const cells = new Set<string>([geohash(lat, lon)]);
  const dLat = km / 111;
  const dLon = km / (111 * Math.cos((lat * Math.PI) / 180));
  for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) {
    if (i * i + j * j > 5) continue;
    cells.add(geohash(lat + (dLat * i) / 2, lon + (dLon * j) / 2));
  }
  return [...cells].slice(0, MAX_CELLS);
}

export interface RegionalConfig {
  url: string;
  token: string;
  mode: 'off' | 'shadow' | 'on';
}

const PRIVATE_HOST = /^(localhost|[a-z0-9-]+|127(?:\.\d+){3}|10(?:\.\d+){3}|192\.168(?:\.\d+){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d+){2}|\[::1\])$/i;

/** Read the three variables. Anything unusable turns the client off with a warning (never the value). */
export function regionalConfig(env: Record<string, string | undefined>, warn: (msg: string) => void, demo: boolean): RegionalConfig | null {
  if (demo) return null;
  const url = env.HOMEWICK_REGIONAL_URL?.trim();
  const token = env.HOMEWICK_REGIONAL_TOKEN?.trim();
  const mode = (env.HOMEWICK_REGIONAL?.trim().toLowerCase() || 'off') as RegionalConfig['mode'];
  if (!url && !token) return null;
  if (!url || !token) { warn(`Regional catalogue off: ${url ? 'HOMEWICK_REGIONAL_TOKEN' : 'HOMEWICK_REGIONAL_URL'} is not set`); return null; }
  if (!/^[\x21-\x7e]{32,512}$/.test(token)) { warn('Regional catalogue off: HOMEWICK_REGIONAL_TOKEN is not usable'); return null; }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    warn('Regional catalogue off: HOMEWICK_REGIONAL_URL is not a URL');
    return null;
  }
  if (u.username || u.password || u.search || u.hash || !(u.protocol === 'https:' || (u.protocol === 'http:' && PRIVATE_HOST.test(u.hostname)))) {
    warn('Regional catalogue off: HOMEWICK_REGIONAL_URL must be https (or http to a private host) with no credentials or query');
    return null;
  }
  if (!['off', 'shadow', 'on'].includes(mode)) { warn('Regional catalogue off: HOMEWICK_REGIONAL must be off, shadow or on'); return null; }
  return { url: url.replace(/\/+$/, ''), token, mode };
}

interface BundlePage {
  contract: string;
  cell: string;
  freshness: { provider: string; staleAfter: string; status: 'fresh' | 'stale' | 'expired' }[];
  items: RegionalItem[];
  next: string | null;
}

/** Backoff per contract error code, minutes. */
const BACKOFF: Record<string, number> = { unauthorised: 60, not_entitled: 6 * 60, unknown_cell: 24 * 60, contract_unsupported: 10 * 24 * 60, rate_limited: 5, unavailable: 15, bad_request: 10 * 24 * 60 };

export function placeCache(app: FastifyInstance, store: PlannerStore, fetchImpl: typeof fetch = (...a) => globalThis.fetch(...a)) {
  const db = app.db;
  const config = regionalConfig(process.env, (m) => app.log.warn(m), app.config.demo);
  const now = () => new Date();
  const q = {
    rows: db.prepare('SELECT * FROM planner_places WHERE expires_at > ?'),
    del: db.prepare('DELETE FROM planner_places WHERE cell = ? AND provider = ?'),
    delCell: db.prepare('DELETE FROM planner_places WHERE cell = ?'),
    put: db.prepare('INSERT OR REPLACE INTO planner_places (id, provider, cell, body, fetched_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)'),
    expire: db.prepare('DELETE FROM planner_places WHERE expires_at <= ?'),
    state: db.prepare('SELECT * FROM planner_regional WHERE cell = ?'),
    states: db.prepare('SELECT * FROM planner_regional'),
    putState: db.prepare(`INSERT INTO planner_regional (cell, etag, fetched_at, expires_at, stale_after, last_error, next_try_at) VALUES (@cell, @etag, @fetched_at, @expires_at, @stale_after, @last_error, @next_try_at)
      ON CONFLICT(cell) DO UPDATE SET etag = excluded.etag, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at, stale_after = excluded.stale_after, last_error = excluded.last_error, next_try_at = excluded.next_try_at`),
    count: db.prepare("SELECT COUNT(*) AS n FROM planner_places WHERE cell != 'local'"),
  };

  /* ── The household's own OSM source ── */

  function ingestLocal(items: RegionalItem[], meta: IngestMeta): IngestResult {
    const at = meta.at;
    let added = 0;
    db.transaction(() => {
      if (meta.notModified) return;
      if (meta.complete) q.del.run('local', 'osm-overpass');
      for (const i of items) {
        const minutes = i.rights?.cacheMaxMinutes ?? 0;
        if (!minutes) continue;
        q.put.run(i.id, 'osm-overpass', 'local', JSON.stringify(i), at.toISOString(), new Date(at.getTime() + minutes * 60_000).toISOString());
        added++;
      }
    })();
    app.bus.publish('discover');
    return { found: items.length, added, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 };
  }

  /** Cached places near a point. Local OSM rows only while that provider may be shown; regional rows only when switched on. */
  function near(point: { latitude: number; longitude: number }, km: number): PlannerPlace[] {
    const t = now();
    const out: PlannerPlace[] = [];
    const states = new Map((q.states.all() as { cell: string; stale_after: string | null }[]).map((s) => [s.cell, s.stale_after]));
    const osmOk = app.providers.sourceVisible('osm-places');
    for (const row of q.rows.all(t.toISOString()) as { provider: string; cell: string; body: string }[]) {
      if (row.cell === 'local' ? !osmOk : config?.mode !== 'on') continue;
      let item: RegionalItem;
      try {
        item = JSON.parse(row.body) as RegionalItem;
      } catch {
        continue;
      }
      let p: PlannerPlace | null;
      try {
        p = fromRegionalItem(item, row.cell === 'local' ? null : (states.get(row.cell) ?? null), t);
      } catch {
        continue; // one item that cannot be read leaves the rest
      }
      if (!p || p.latitude === null || haversineKm(point, { latitude: p.latitude, longitude: p.longitude! }) > km) continue;
      out.push(p);
    }
    return out;
  }

  /**
   * Catalogue events still inside their provider's cache time, from these areas only (Discover's Events list).
   * Nothing when the catalogue is not switched on here: shadow mode fetches but never shows.
   */
  function eventItems(cells: Set<string>): RegionalItem[] {
    if (config?.mode !== 'on' || !cells.size) return [];
    const byId = new Map<string, RegionalItem>();
    for (const row of q.rows.all(now().toISOString()) as { cell: string; body: string }[]) {
      if (row.cell === 'local' || !cells.has(row.cell)) continue;
      let item: RegionalItem;
      try {
        item = JSON.parse(row.body) as RegionalItem;
      } catch {
        continue;
      }
      if (item?.type === 'event' && typeof item.id === 'string' && !byId.has(item.id)) byId.set(item.id, item);
    }
    return [...byId.values()];
  }

  /* ── The regional catalogue ── */

  async function fetchCell(cell: string, force: boolean): Promise<void> {
    if (!config) return;
    const state = q.state.get(cell) as (CellState & { etag: string | null; expires_at: string | null }) | undefined;
    // "Refresh now" asks at once; the timer only asks when the area is due.
    if (!force && !cellDue(state, Date.now())) return;
    const from = localDate(app.settings.get().timezone);
    const to = addDays(from, 62);
    const items: RegionalItem[] = [];
    const freshness: BundlePage['freshness'] = [];
    let cursor: string | null = null;
    let etag: string | null = null;
    let notModified = false;
    // "Not changed" does not let anything be kept longer. So the list is only asked for that way while everything
    // held stays valid until the next check; otherwise it is fetched in full, which starts each cache time again.
    const unchangedOk = !!state?.etag && !!state.expires_at && Date.parse(state.expires_at) > Date.now() + REFRESH_MS + 2 * TICK_MS;
    try {
      for (let page = 0; page < MAX_PAGES; page++) {
        const params = new URLSearchParams({ from, to, kinds: 'places,events,seasonal', limit: '250' });
        if (cursor) params.set('cursor', cursor);
        const res = await fetchImpl(`${config.url}/v1/regions/${cell}/bundle?${params}`, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { authorization: `Bearer ${config.token}`, accept: 'application/json', 'homewick-contract': CONTRACT, ...(page === 0 && unchangedOk ? { 'if-none-match': state!.etag! } : {}) },
        });
        if (res.status === 304) { notModified = true; break; }
        if (res.status !== 200) {
          let code = 'unavailable';
          let retry: number | null = null;
          try {
            const e = JSON.parse(await bodyText(res, MAX_ERROR_BYTES)) as { error?: { code?: string; retryAfterSeconds?: number } };
            code = typeof e.error?.code === 'string' && Object.hasOwn(BACKOFF, e.error.code) ? e.error.code : 'unavailable';
            const asked = e.error?.retryAfterSeconds;
            if (typeof asked === 'number' && Number.isFinite(asked) && asked > 0) retry = Math.min(asked, MAX_RETRY_SECONDS);
          } catch { /* not JSON */ }
          // A relay in between (the Homewick Cloud uplink) may answer with only a Retry-After header: honour it.
          const header = Number(res.headers.get('retry-after'));
          if (retry === null && Number.isFinite(header) && header > 0) retry = Math.min(header, MAX_RETRY_SECONDS);
          throw Object.assign(new Error(code), { code, retry });
        }
        const b = JSON.parse(await bodyText(res, MAX_BYTES)) as BundlePage;
        if (b.contract !== CONTRACT || b.cell !== cell || !Array.isArray(b.items)) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        if (page === 0) etag = res.headers.get('etag');
        items.push(...b.items.slice(0, 500));
        freshness.push(...(Array.isArray(b.freshness) ? b.freshness : []));
        cursor = typeof b.next === 'string' ? b.next : null;
        if (!cursor) break;
      }
      const at = now();
      if (notModified) {
        q.putState.run({ cell, etag: state?.etag ?? null, fetched_at: at.toISOString(), expires_at: state?.expires_at ?? null, stale_after: (q.state.get(cell) as { stale_after: string | null } | undefined)?.stale_after ?? null, last_error: null, next_try_at: null });
      } else {
        const expired = new Set(freshness.filter((f) => f.status === 'expired').map((f) => f.provider));
        const staleAfter = freshness.map((f) => f.staleAfter).sort()[0] ?? null;
        db.transaction(() => {
          q.delCell.run(cell);
          // When the first of these must go.
          let firstExpiry: string | null = null;
          for (const i of items) {
            const minutes = Number(i?.rights?.cacheMaxMinutes ?? 0);
            // Only what the provider lets us keep, and nothing past its hard expiry.
            if (!(minutes > 0) || typeof i.provider !== 'string' || expired.has(i.provider) || typeof i.id !== 'string' || !/^[a-z0-9-]{2,40}:[A-Za-z0-9/_.:-]{1,160}$/.test(i.id)) continue;
            const expires = new Date(at.getTime() + Math.min(minutes, MAX_KEEP_MINUTES) * 60_000).toISOString();
            if (!firstExpiry || expires < firstExpiry) firstExpiry = expires;
            q.put.run(`r:${cell}:${i.id}`, i.provider, cell, JSON.stringify(i), at.toISOString(), expires);
          }
          q.putState.run({ cell, etag, fetched_at: at.toISOString(), expires_at: firstExpiry, stale_after: staleAfter, last_error: null, next_try_at: null });
        })();
      }
      app.services.health?.report('regional-catalogue', { label: 'Regional catalogue', status: 'ok', ok: true, message: config.mode === 'shadow' ? 'Fetching (shadow mode: not used for plans yet)' : 'Working', verified: false });
    } catch (err) {
      const code = (err as { code?: string }).code ?? (err instanceof Error && err.name === 'TimeoutError' ? 'unavailable' : 'unavailable');
      const retry = (err as { retry?: number | null }).retry;
      const wait = retry ? Math.max(1, Math.ceil(retry / 60)) : BACKOFF[code] ?? 15;
      // Keep the last good fetch time: settings shows when the catalogue last updated even while an area is retrying.
      q.putState.run({ cell, etag: state?.etag ?? null, fetched_at: state?.fetched_at ?? null, expires_at: state?.expires_at ?? null, stale_after: (state as { stale_after?: string | null } | undefined)?.stale_after ?? null, last_error: code, next_try_at: new Date(Date.now() + wait * 60_000).toISOString() });
      app.services.health?.report('regional-catalogue', { label: 'Regional catalogue', status: code === 'unauthorised' || code === 'not_entitled' ? 'error' : 'warning', ok: false, message: `Not available (${code}); using local sources`, verified: false });
    }
  }

  async function refresh(origin: { latitude: number; longitude: number } | null, km: number, force = false): Promise<void> {
    q.expire.run(now().toISOString());
    if (!config || config.mode === 'off' || !origin) return;
    for (const cell of cellsAround(origin.latitude, origin.longitude, km)) await fetchCell(cell, force);
  }

  /** From the stored per-area state, so it survives a restart. */
  function status(): RegionalStatus {
    const states = q.states.all() as (CellState & { cell: string })[];
    const ok = states.map((x) => x.fetched_at).filter((x): x is string => !!x).sort().pop() ?? null;
    // Outside the catalogue's coverage is not a problem worth showing.
    const failing = states.filter((x) => x.last_error && x.last_error !== 'unknown_cell');
    const covered = states.filter((x) => x.last_error !== 'unknown_cell');
    return {
      mode: config?.mode ?? 'off',
      configured: !!config,
      lastSuccessAt: ok,
      lastError: !failing.length ? null : failing.length === covered.length ? failing[0]!.last_error : `${failing[0]!.last_error} (${failing.length} of ${covered.length} areas)`,
      cells: states.length,
      items: (q.count.get() as { n: number }).n,
    };
  }

  return { ingestLocal, near, eventItems, refresh, status, config, REFRESH_MS, TICK_MS };
}

export type PlaceCache = ReturnType<typeof placeCache>;
