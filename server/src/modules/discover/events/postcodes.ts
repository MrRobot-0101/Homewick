/**
 * Where a venue is, from its postcode. Listings from the regional catalogue name the venue, town and postcode but give
 * no position, so their distance is worked out from the postcode and always shown as approximate.
 *
 * Positions come from postcodes.io ('postcodes-io'; 'postcodes-io-ni' for Northern Ireland, under its own rule in
 * core/providers). Only venue postcodes are sent, up to 100 in one request, after a catalogue check: never the
 * household's position, and never while someone waits for a page. Each postcode is asked once and remembered in
 * `discover_postcodes`, which holds the postcode, its position (none: no such postcode) and when it was asked.
 */
import type { FastifyInstance } from 'fastify';
import { fetchJson, isRecord } from '../../home/common.js';
import { POSTCODES_URL } from '../../home/geocode.js';

/** The most postcodes the provider takes in one request. */
export const POSTCODE_BATCH = 100;
/** The most postcodes remembered; the oldest that no listing needs go first. */
export const MAX_POSTCODES = 5_000;
/** A postcode the provider does not know is not asked about again for this long. */
export const UNKNOWN_AGAIN_MS = 90 * 86_400_000;
/** Northern Ireland positions are kept no longer than that provider's cache limit. */
const NI_KEEP_MS = 86_400_000;
/** After a request that fails, the wait before the next: doubled each time, up to a day. */
export const FIRST_RETRY_MS = 15 * 60_000;
const LAST_RETRY_MS = 86_400_000;

const FULL_POSTCODE = /^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/;

/** "fy1 1aa" → "FY11AA"; null when the text is not a full postcode. */
export function postcodeKey(text: string | null | undefined): string | null {
  const key = (text ?? '').replace(/\s+/g, '').toUpperCase();
  return FULL_POSTCODE.test(key) ? key : null;
}

export type PostcodeProvider = 'postcodes-io' | 'postcodes-io-ni';
const providerFor = (key: string): PostcodeProvider => (key.startsWith('BT') ? 'postcodes-io-ni' : 'postcodes-io');

export interface PostcodePosition {
  latitude: number;
  longitude: number;
  provider: PostcodeProvider;
}

/** The remembered position of a postcode, or null. */
export type PostcodeReader = (postcode: string | null | undefined) => PostcodePosition | null;

interface Row {
  postcode: string;
  latitude: number | null;
  longitude: number | null;
  checked_at: string;
}

const stale = (r: Row, now: number): boolean => {
  const age = now - Date.parse(r.checked_at);
  if (r.postcode.startsWith('BT') && age >= NI_KEEP_MS) return true;
  return r.latitude === null && age >= UNKNOWN_AGAIN_MS;
};

export function venuePostcodes(app: FastifyInstance) {
  const all = (): Map<string, Row> =>
    new Map((app.db.prepare('SELECT postcode, latitude, longitude, checked_at FROM discover_postcodes').all() as Row[]).map((r) => [r.postcode, r]));

  /** For one pass over many listings: the table and the provider switches are each read once, when first needed. */
  function reader(): PostcodeReader {
    let rows: Map<string, Row> | null = null;
    const permitted = new Map<PostcodeProvider, boolean>();
    return (postcode) => {
      const key = postcodeKey(postcode);
      if (!key) return null;
      const provider = providerFor(key);
      let ok = permitted.get(provider);
      if (ok === undefined) permitted.set(provider, (ok = app.providers.permits(provider)));
      if (!ok) return null;
      const r = (rows ??= all()).get(key);
      if (!r || r.latitude === null || r.longitude === null || stale(r, Date.now())) return null;
      return { latitude: r.latitude, longitude: r.longitude, provider };
    };
  }

  let failures = 0;
  let notBefore = 0;

  async function ask(batch: string[]): Promise<boolean> {
    const body = await fetchJson(`${POSTCODES_URL}/postcodes?filter=postcode,latitude,longitude`, 15_000, {
      userAgent: app.providers.userAgent(),
      body: { postcodes: batch },
    });
    if (!isRecord(body) || !Array.isArray(body.result)) throw new Error('Unexpected postcode reply');
    const save = app.db.prepare(
      `INSERT INTO discover_postcodes (postcode, latitude, longitude, checked_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(postcode) DO UPDATE SET latitude = excluded.latitude, longitude = excluded.longitude, checked_at = excluded.checked_at`,
    );
    const asked = new Set(batch);
    const at = new Date().toISOString();
    let found = false;
    app.db.transaction(() => {
      for (const item of body.result as unknown[]) {
        const key = isRecord(item) && typeof item.query === 'string' ? postcodeKey(item.query) : null;
        if (!key || !asked.has(key)) continue;
        const r = (item as Record<string, unknown>).result;
        const lat = isRecord(r) ? r.latitude : null;
        const lon = isRecord(r) ? r.longitude : null;
        const placed = typeof lat === 'number' && typeof lon === 'number' && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
        save.run(key, placed ? lat : null, placed ? lon : null, at);
        found ||= placed;
      }
    })();
    return found;
  }

  function trim(wanted: Set<string>): void {
    const rows = app.db.prepare('SELECT postcode FROM discover_postcodes ORDER BY checked_at').all() as { postcode: string }[];
    let over = rows.length - MAX_POSTCODES;
    const drop = app.db.prepare('DELETE FROM discover_postcodes WHERE postcode = ?');
    for (const { postcode } of rows) {
      if (over <= 0) break;
      if (wanted.has(postcode)) continue;
      drop.run(postcode);
      over -= 1;
    }
  }

  /** Delete Northern Ireland positions older than their limit, whether or not a listing or the provider still wants them. */
  function forgetExpired(): void {
    app.db.prepare("DELETE FROM discover_postcodes WHERE postcode LIKE 'BT%' AND checked_at <= ?").run(new Date(Date.now() - NI_KEEP_MS).toISOString());
  }

  let running: Promise<boolean> | null = null;

  /** Look up those of these postcodes not yet known. True when at least one new position was found. Never rejects. */
  function locate(postcodes: (string | null | undefined)[]): Promise<boolean> {
    if (running) return running;
    running = (async () => {
      let found = false;
      try {
        forgetExpired();
        if (app.config.demo || Date.now() < notBefore) return false;
        const keys = [...new Set(postcodes.map(postcodeKey).filter((k): k is string => k !== null))]
          .filter((k) => app.providers.permits(providerFor(k)))
          .slice(0, MAX_POSTCODES);
        const known = all();
        const now = Date.now();
        const due = keys.filter((k) => !known.has(k) || stale(known.get(k)!, now));
        for (let i = 0; i < due.length; i += POSTCODE_BATCH) {
          if (await ask(due.slice(i, i + POSTCODE_BATCH))) found = true;
          failures = 0;
        }
        if (due.length) trim(new Set(keys));
      } catch (err) {
        failures += 1;
        notBefore = Date.now() + Math.min(LAST_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1));
        app.log.warn({ err: (err as Error).message }, 'discover: venue postcodes not looked up');
      }
      return found;
    })().finally(() => {
      running = null;
    });
    return running;
  }

  return { reader, locate, forgetExpired };
}
