/**
 * Places the planner can use without asking anyone at planning time: a cache in the household database.
 *
 * Two writers:
 *  - the household's own OpenStreetMap source (`osm-places`, via the Discover sources framework), cell `local`;
 *  - on Homewick Cloud, the regional catalogue (contract `regional-catalogue/1.1`, or 1.0 where that is all it
 *    speaks), cell = a geohash-4 area.
 *
 * The regional client sends only coarse cells, a date window and kinds: never members, exact coordinates,
 * calendar data, preferences, plans, votes or feedback. It is off unless the server is configured for it, never
 * stops the server starting, and any failure leaves planning on local sources, built-in ideas and whatever
 * cached data is still inside its provider's permitted cache time. Rights travel with each item.
 */
import type { FastifyInstance } from 'fastify';
import type { NearbyPlacesStatus, PlaceDataSource, PlaceDataSources, RegionalStatus } from '@homewick/shared';
import { addDays, localDate } from '../../../core/util.js';
import { readCapped } from '../safeFetch.js';
import type { IngestMeta, IngestResult } from '../sources/types.js';
import type { PlannerPlace } from './model.js';
import { atOnce, combining, merge, MERGE_STEP, type Spot } from './places-merge.js';
import { fromRegionalItem, type RegionalItem } from './places.js';
import type { PlannerStore } from './store.js';
import { haversineKm } from './travel.js';

export const CONTRACT = 'regional-catalogue/1.1';
/** Asked for at once when the catalogue does not speak 1.1; 1.1 is tried again at the next refresh. */
export const CONTRACT_1_0 = 'regional-catalogue/1.0';
/** Items asked for in one page, by contract. */
const PAGE_LIMIT = { [CONTRACT]: 500, [CONTRACT_1_0]: 250 } as const;
type Contract = keyof typeof PAGE_LIMIT;
/** How long a merged list of places is kept in memory, while nothing held has changed. */
const MEMO_MS = 5 * 60_000;
const MEMO_ENTRIES = 2;
/** Records that are one entry lie within 900 m of its first: this far around any one of them holds them all. */
const NEIGHBOUR_KM = 2;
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
    // Catalogue rows that are events, or do not say what they are: held places are not read for the Events list.
    events: db.prepare("SELECT cell, body FROM planner_places WHERE expires_at > ? AND cell != 'local' AND (type IS NULL OR type = 'event')"),
    // A row with no position of its own is read too, and judged from its body.
    around: db.prepare("SELECT cell, body FROM planner_places WHERE expires_at > @now AND (lat IS NULL OR (lat BETWEEN @south AND @north AND lon BETWEEN @west AND @east)) AND (type IS NULL OR (type = 'place') = @places)"),
    // What changes when anything held does: rows added, replaced, removed or run out, and an area checked.
    stamp: db.prepare(`SELECT COUNT(*) AS n, MAX(rowid) AS last, MAX(fetched_at) AS fetched, TOTAL(rowid) AS sum,
      (SELECT group_concat(cell || ':' || COALESCE(stale_after, ''), '|') FROM planner_regional) AS areas FROM planner_places WHERE expires_at > ?`),
    // A catalogue row's id carries its area in front ("r:gctf:").
    record: db.prepare("SELECT body FROM planner_places WHERE (id = @id OR (cell != 'local' AND substr(id, 8) = @id)) AND expires_at > @now"),
    records: db.prepare("SELECT cell, body FROM planner_places WHERE (id IN (SELECT value FROM json_each(@ids)) OR (cell != 'local' AND substr(id, 8) IN (SELECT value FROM json_each(@ids)))) AND expires_at > @now"),
    del: db.prepare('DELETE FROM planner_places WHERE cell = ? AND provider = ?'),
    delCell: db.prepare('DELETE FROM planner_places WHERE cell = ?'),
    put: db.prepare(`INSERT OR REPLACE INTO planner_places (id, provider, cell, body, fetched_at, expires_at, lat, lon, type)
      VALUES (@id, @provider, @cell, @body, @fetched_at, @expires_at, @lat, @lon, @type)`),
    expire: db.prepare('DELETE FROM planner_places WHERE expires_at <= ?'),
    state: db.prepare('SELECT * FROM planner_regional WHERE cell = ?'),
    states: db.prepare('SELECT * FROM planner_regional'),
    putState: db.prepare(`INSERT INTO planner_regional (cell, etag, fetched_at, expires_at, stale_after, last_error, next_try_at) VALUES (@cell, @etag, @fetched_at, @expires_at, @stale_after, @last_error, @next_try_at)
      ON CONFLICT(cell) DO UPDATE SET etag = excluded.etag, fetched_at = excluded.fetched_at, expires_at = excluded.expires_at, stale_after = excluded.stale_after, last_error = excluded.last_error, next_try_at = excluded.next_try_at`),
    count: db.prepare("SELECT COUNT(*) AS n FROM planner_places WHERE cell != 'local'"),
  };

  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  function putItem(id: string, provider: string, cell: string, item: RegionalItem, at: Date, expiresAt: string) {
    q.put.run({ id, provider, cell, body: JSON.stringify(item), fetched_at: at.toISOString(), expires_at: expiresAt, lat: num(item.location?.lat), lon: num(item.location?.lon), type: typeof item.type === 'string' ? item.type : null });
  }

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
        putItem(i.id, 'osm-overpass', 'local', i, at, new Date(at.getTime() + minutes * 60_000).toISOString());
        added++;
      }
    })();
    app.bus.publish('discover');
    return { found: items.length, added, updated: 0, unchanged: 0, cancelled: 0, duplicatesRemoved: 0 };
  }

  /** Held items within `km`: the places, or everything else. Read at once; turned into places in steps. */
  function* holding(point: { latitude: number; longitude: number }, km: number, places: boolean): Generator<void, PlannerPlace[]> {
    const t = now();
    const out: PlannerPlace[] = [];
    const states = new Map((q.states.all() as { cell: string; stale_after: string | null }[]).map((s) => [s.cell, s.stale_after]));
    const osmOk = app.providers.sourceVisible('osm-places');
    // A box a little larger than the circle; the distance itself is checked below.
    const dLat = km / 110;
    const dLon = km / (110 * Math.max(0.1, Math.cos((point.latitude * Math.PI) / 180)));
    const box = { now: t.toISOString(), places: places ? 1 : 0, south: point.latitude - dLat, north: point.latitude + dLat, west: point.longitude - dLon, east: point.longitude + dLon };
    let done = 0;
    for (const row of q.around.all(box) as { cell: string; body: string }[]) {
      if (++done % MERGE_STEP === 0) yield;
      if (row.cell === 'local' ? !osmOk : config?.mode !== 'on') continue;
      let p: PlannerPlace | null;
      try {
        p = fromRegionalItem(JSON.parse(row.body) as RegionalItem, row.cell === 'local' ? null : (states.get(row.cell) ?? null), t);
      } catch {
        continue; // one item that cannot be read leaves the rest
      }
      // Classes and sessions are listings (What's On), not somewhere a plan can promise a space.
      if (!p || (p.kind === 'place') !== places || p.provider === 'openactive' || p.latitude === null || haversineKm(point, { latitude: p.latitude, longitude: p.longitude! }) > km) continue;
      out.push(p);
    }
    return out;
  }

  const held = (point: { latitude: number; longitude: number }, km: number, places: boolean): PlannerPlace[] => atOnce(holding(point, km, places));

  const memo = new Map<string, { at: number; spots: Spot[] }>();
  const memoKey = (point: { latitude: number; longitude: number }, km: number, t: number): string =>
    JSON.stringify([point.latitude, point.longitude, km, config?.mode, app.providers.sourceVisible('osm-places'), q.stamp.get(new Date(t).toISOString())]);
  function kept(key: string): Spot[] | undefined {
    const t = now().getTime();
    const hit = memo.get(key);
    return hit && t - hit.at < MEMO_MS && t >= hit.at ? hit.spots : undefined;
  }
  function keep(key: string, spots: Spot[]): Spot[] {
    const t = now().getTime();
    memo.delete(key);
    memo.set(key, { at: t, spots });
    while (memo.size > MEMO_ENTRIES) memo.delete(memo.keys().next().value!);
    // Tens of thousands of places are not held on to once they are out of date.
    setTimeout(() => void (memo.get(key)?.at === t && memo.delete(key)), MEMO_MS).unref();
    return spots;
  }
  function* gathering(point: { latitude: number; longitude: number }, km: number): Generator<void, Spot[]> {
    const places = yield* holding(point, km, true);
    yield;
    return yield* combining(places);
  }

  /**
   * The places within `km`, one entry each (places-merge.ts). Putting tens of thousands of records together takes a
   * moment, so the answer is kept for a few minutes while nothing held changes. Callers must not change it.
   */
  function spotsNear(point: { latitude: number; longitude: number }, km: number): Spot[] {
    const key = memoKey(point, km, now().getTime());
    return kept(key) ?? keep(key, atOnce(gathering(point, km)));
  }

  const building = new Map<string, Promise<Spot[]>>();
  /** The same answer, giving way to other requests while it is worked out. Asked for twice, it is worked out once. */
  function spotsNearSoon(point: { latitude: number; longitude: number }, km: number): Promise<Spot[]> {
    const key = memoKey(point, km, now().getTime());
    const ready = kept(key);
    if (ready) return Promise.resolve(ready);
    let work = building.get(key);
    if (!work) {
      work = (async () => {
        const steps = gathering(point, km);
        for (;;) {
          const s = steps.next();
          // Whoever could not wait may have kept an answer meanwhile.
          if (s.done) return kept(key) ?? keep(key, s.value);
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      })().finally(() => building.delete(key));
      building.set(key, work);
    }
    return work;
  }

  /** The entry one record is part of, from its neighbours only: nothing further off is read or put together. */
  function spotOf(id: string): Spot | undefined {
    for (const row of q.record.all({ id, now: now().toISOString() }) as { body: string }[]) {
      let at: { lat?: unknown; lon?: unknown } | undefined;
      try {
        at = (JSON.parse(row.body) as RegionalItem).location;
      } catch {
        continue;
      }
      const lat = num(at?.lat);
      const lon = num(at?.lon);
      if (lat === null || lon === null) continue;
      const spot = merge(held({ latitude: lat, longitude: lon }, NEIGHBOUR_KM, true)).find((s) => s.ids.includes(id));
      if (spot) return spot;
    }
    return undefined;
  }

  /**
   * These records put into entries, wherever they are, with one look through what is held. One that is no longer
   * held, or may not be shown, is left out.
   */
  function spotsOf(ids: string[]): Spot[] {
    if (!ids.length) return [];
    const t = now();
    const states = new Map((q.states.all() as { cell: string; stale_after: string | null }[]).map((s) => [s.cell, s.stale_after]));
    const osmOk = app.providers.sourceVisible('osm-places');
    const found: PlannerPlace[] = [];
    const seen = new Set<string>();
    for (const row of q.records.all({ ids: JSON.stringify(ids), now: t.toISOString() }) as { cell: string; body: string }[]) {
      if (row.cell === 'local' ? !osmOk : config?.mode !== 'on') continue;
      let p: PlannerPlace | null;
      try {
        p = fromRegionalItem(JSON.parse(row.body) as RegionalItem, row.cell === 'local' ? null : (states.get(row.cell) ?? null), t);
      } catch {
        continue;
      }
      // Two areas may hold the same record.
      if (!p || p.kind !== 'place' || p.provider === 'openactive' || seen.has(p.id)) continue;
      seen.add(p.id);
      found.push(p);
    }
    return merge(found);
  }

  /** Cached places near a point, one entry each, and whatever else is held there. Local OSM rows only while that provider may be shown; regional rows only when switched on. */
  function near(point: { latitude: number; longitude: number }, km: number): PlannerPlace[] {
    return [...spotsNear(point, km).map((s) => ({ ...s.place })), ...held(point, km, false)];
  }

  /**
   * Catalogue events still inside their provider's cache time, from these areas only (Discover's Events list).
   * Nothing when the catalogue is not switched on here: shadow mode fetches but never shows.
   */
  function eventItems(cells: Set<string>): RegionalItem[] {
    if (config?.mode !== 'on' || !cells.size) return [];
    const byId = new Map<string, RegionalItem>();
    for (const row of q.events.all(now().toISOString()) as { cell: string; body: string }[]) {
      if (!cells.has(row.cell)) continue;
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
    // "Not changed" does not let anything be kept longer. So the list is only asked for that way while everything
    // held stays valid until the next check; otherwise it is fetched in full, which starts each cache time again.
    const unchangedOk = !!state?.etag && !!state.expires_at && Date.parse(state.expires_at) > Date.now() + REFRESH_MS + 2 * TICK_MS;

    /** Every page of one area under one contract. Null when the catalogue does not speak 1.1. */
    async function bundle(contract: Contract) {
      const items: RegionalItem[] = [];
      const freshness: BundlePage['freshness'] = [];
      let cursor: string | null = null;
      let etag: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const params = new URLSearchParams({ from, to, kinds: 'places,events,seasonal', limit: String(PAGE_LIMIT[contract]) });
        if (cursor) params.set('cursor', cursor);
        const res = await fetchImpl(`${config!.url}/v1/regions/${cell}/bundle?${params}`, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { authorization: `Bearer ${config!.token}`, accept: 'application/json', 'homewick-contract': contract, ...(page === 0 && unchangedOk ? { 'if-none-match': state!.etag! } : {}) },
        });
        if (res.status === 304) return { notModified: true, items, freshness, etag };
        if (res.status === 406 && contract === CONTRACT) return null;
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
        // A 1.0 answer to a 1.1 question is read as what it says it is.
        if ((b.contract !== contract && b.contract !== CONTRACT_1_0) || b.cell !== cell || !Array.isArray(b.items)) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        if (page === 0) etag = res.headers.get('etag');
        items.push(...b.items.slice(0, 500));
        freshness.push(...(Array.isArray(b.freshness) ? b.freshness : []));
        cursor = typeof b.next === 'string' ? b.next : null;
        if (!cursor) break;
      }
      return { notModified: false, items, freshness, etag };
    }

    try {
      const { notModified, items, freshness, etag } = (await bundle(CONTRACT)) ?? (await bundle(CONTRACT_1_0))!;
      const at = now();
      if (notModified) {
        q.putState.run({ cell, etag: state?.etag ?? null, fetched_at: at.toISOString(), expires_at: state?.expires_at ?? null, stale_after: (q.state.get(cell) as { stale_after: string | null } | undefined)?.stale_after ?? null, last_error: null, next_try_at: null });
      } else {
        const expired = new Set(freshness.filter((f) => f.status === 'expired').map((f) => f.provider));
        // Sessions go out of date within a day; that says nothing about the places beside them.
        const places = freshness.filter((f) => f.provider !== 'openactive');
        const staleAfter = (places.length ? places : freshness).map((f) => f.staleAfter).sort()[0] ?? null;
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
            putItem(`r:${cell}:${i.id}`, i.provider, cell, i, at, expires);
          }
          q.putState.run({ cell, etag, fetched_at: at.toISOString(), expires_at: firstExpiry, stale_after: staleAfter, last_error: null, next_try_at: null });
        })();
      }
      if (state?.last_error) app.log.info('discover: the regional catalogue answered again');
    } catch (err) {
      const code = (err as { code?: string }).code ?? (err instanceof Error && err.name === 'TimeoutError' ? 'unavailable' : 'unavailable');
      const retry = (err as { retry?: number | null }).retry;
      const wait = retry ? Math.max(1, Math.ceil(retry / 60)) : BACKOFF[code] ?? 15;
      // Keep the last good fetch time: settings shows when the catalogue last updated even while an area is retrying.
      q.putState.run({ cell, etag: state?.etag ?? null, fetched_at: state?.fetched_at ?? null, expires_at: state?.expires_at ?? null, stale_after: (state as { stale_after?: string | null } | undefined)?.stale_after ?? null, last_error: code, next_try_at: new Date(Date.now() + wait * 60_000).toISOString() });
      // The log gets the code only: never the area, which says roughly where the home is.
      if (code !== 'unknown_cell' && state?.last_error !== code) app.log.warn({ code }, 'discover: the regional catalogue could not be read');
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

  /** Every covered area near home is failing. Outside the catalogue's coverage is not a fault. */
  function failing(): boolean {
    if (config?.mode !== 'on') return false;
    const covered = (q.states.all() as (CellState & { cell: string })[]).filter((x) => x.last_error !== 'unknown_cell');
    return covered.length > 0 && covered.every((x) => x.last_error);
  }

  /** The household's own OpenStreetMap places: switched on, and allowed to be. */
  function ownSourceOn(): boolean {
    const source = db.prepare("SELECT enabled FROM discover_sources WHERE id = 'osm-places'").get() as { enabled: number | null } | undefined;
    return source?.enabled === 1 && app.providers.sourcePermitted('osm-places');
  }

  /** Whose information is held and may be shown, so that only they are credited. */
  function dataSources(): PlaceDataSources {
    if (app.config.demo) return { sources: ['sample'], catalogue: false };
    const rows = [app.providers.sourceVisible('osm-places') ? "cell = 'local'" : null, config?.mode === 'on' ? "cell != 'local'" : null].filter(Boolean);
    const at = now().toISOString();
    const held = rows.length ? `(${rows.join(' OR ')}) AND expires_at > ?` : null;
    const providers = new Set(held ? (db.prepare(`SELECT DISTINCT provider FROM planner_places WHERE ${held}`).all(at) as { provider: string }[]).map((r) => r.provider) : []);
    const fact = (key: string) => !!held && !!db.prepare(`SELECT 1 FROM planner_places WHERE ${held} AND instr(body, ?) > 0 LIMIT 1`).get(at, `"${key}":{`);
    const has: [PlaceDataSource, boolean][] = [
      ['osm', providers.has('osm-overpass') || ownSourceOn()],
      ['os-greenspace', providers.has('os-greenspace')],
      ['overture', providers.has('overture')],
      ['openactive', providers.has('openactive')],
      ['food-hygiene', fact('hygiene')],
      ['wikidata', fact('wikidata')],
      ['datathistle', providers.has('datathistle')],
    ];
    return {
      sources: has.filter(([, yes]) => yes).map(([source]) => source),
      catalogue: config?.mode === 'on' && !!db.prepare("SELECT 1 FROM planner_places WHERE cell != 'local' AND expires_at > ? LIMIT 1").get(at),
    };
  }

  /**
   * Why no places are held around home, for "Places near you". `ok`: places were looked for and none are near.
   * `failing`: nothing usable is held and the last try to get places did not work.
   */
  function placesStatus(): NearbyPlacesStatus {
    const held = (where: string) => !!db.prepare(`SELECT 1 FROM planner_places WHERE ${where} AND expires_at > ? LIMIT 1`).get(now().toISOString());
    if (config?.mode === 'on') {
      const states = q.states.all() as (CellState & { cell: string })[];
      if (states.length && states.every((x) => x.last_error === 'unknown_cell')) return 'not-covered';
      const covered = states.filter((x) => x.last_error !== 'unknown_cell');
      if (!held("cell != 'local'") && covered.some((x) => x.last_error) && !covered.some((x) => x.fetched_at && !x.last_error)) return 'failing';
      return states.some((x) => x.fetched_at) ? 'ok' : 'not-yet';
    }
    const source = db.prepare("SELECT enabled, last_success_at, consecutive_failures FROM discover_sources WHERE id = 'osm-places'").get() as { enabled: number | null; last_success_at: string | null; consecutive_failures: number } | undefined;
    if (source?.enabled !== 1 || !app.providers.sourcePermitted('osm-places')) return 'off';
    if (!source.last_success_at) return source.consecutive_failures ? 'failing' : 'not-yet';
    // Past the week places are kept, or a failed try with nothing left to show.
    const old = now().getTime() - Date.parse(source.last_success_at) > 7 * 86_400_000;
    return !held("cell = 'local'") && (old || source.consecutive_failures) ? 'failing' : 'ok';
  }

  return { failing, placesStatus, dataSources, ingestLocal, near, spotsNear, spotsNearSoon, spotOf, spotsOf, eventItems, refresh, status, config, REFRESH_MS, TICK_MS };
}

export type PlaceCache = ReturnType<typeof placeCache>;
