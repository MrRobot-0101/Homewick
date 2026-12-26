import type { PlaceSearchResult } from '@homewick/shared';
import { isRecord } from '../home/common.js';

/** Words for the OpenStreetMap category/type pairs people are likely to pick. Anything else is the type, tidied. */
const KINDS: Record<string, string> = {
  'leisure/resort': 'Holiday park',
  'tourism/holiday_park': 'Holiday park',
  'tourism/camp_site': 'Campsite',
  'tourism/caravan_site': 'Caravan site',
  'tourism/hotel': 'Hotel',
  'tourism/guest_house': 'Guest house',
  'tourism/hostel': 'Hostel',
  'tourism/apartment': 'Holiday flat',
  'tourism/chalet': 'Chalet',
  'tourism/theme_park': 'Theme park',
  'tourism/zoo': 'Zoo',
  'tourism/museum': 'Museum',
  'tourism/attraction': 'Attraction',
  'leisure/park': 'Park',
  'leisure/nature_reserve': 'Nature reserve',
  'leisure/sports_centre': 'Sports centre',
  'leisure/swimming_pool': 'Swimming pool',
  'railway/station': 'Train station',
  'railway/halt': 'Train station',
  'aeroway/aerodrome': 'Airport',
  'amenity/restaurant': 'Restaurant',
  'amenity/cafe': 'Café',
  'amenity/pub': 'Pub',
  'amenity/school': 'School',
  'amenity/hospital': 'Hospital',
  'amenity/cinema': 'Cinema',
  'amenity/theatre': 'Theatre',
  'place/house': 'House',
  'place/city': 'City',
  'place/town': 'Town',
  'place/village': 'Village',
  'place/hamlet': 'Hamlet',
  'place/suburb': 'Suburb',
  'natural/beach': 'Beach',
  'highway/bus_stop': 'Bus stop',
};
const BUILDINGS = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'residential', 'bungalow', 'apartments', 'yes']);

export function placeKind(category: unknown, type: unknown): string {
  const c = typeof category === 'string' ? category : '';
  const t = typeof type === 'string' ? type : '';
  const known = KINDS[`${c}/${t}`];
  if (known) return known;
  if (c === 'building' && BUILDINGS.has(t)) return 'House';
  if (!t || t === 'yes') return '';
  const words = t.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** One Nominatim jsonv2 row as a PlaceSearchResult, or null when it has no usable position. */
export function mapPlace(row: unknown): PlaceSearchResult | null {
  if (!isRecord(row)) return null;
  const lat = Number(row.lat);
  const lon = Number(row.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const address = text(row.display_name);
  const named = isRecord(row.namedetails) ? text(row.namedetails.name) : '';
  const name = named || text(row.name) || address.split(',')[0].trim();
  const type = text(row.osm_type);
  const id = typeof row.osm_id === 'number' || typeof row.osm_id === 'string' ? String(row.osm_id) : '';
  return {
    name: name || 'Place',
    address,
    lat,
    lon,
    osmRef: type && /^\d+$/.test(id) ? `${type}/${id}` : null,
    kind: placeKind(row.category ?? row.class, row.type),
  };
}

/** A small least-recently-used cache whose entries expire, bounded by count and, where asked, by size. */
export class LruCache<V> {
  private readonly map = new Map<string, { at: number; ttl: number; value: V }>();
  private bytes = 0;
  constructor(
    private readonly max: number,
    private readonly ttlMs: number,
    private readonly maxBytes = Infinity,
    private readonly sizeOf: (value: V) => number = () => 0,
  ) {}
  private delete(key: string): void {
    const hit = this.map.get(key);
    if (!hit) return;
    this.bytes -= this.sizeOf(hit.value);
    this.map.delete(key);
  }
  get(key: string): V | undefined {
    const hit = this.map.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > hit.ttl) {
      this.delete(key);
      return undefined;
    }
    this.map.delete(key);
    this.map.set(key, hit);
    return hit.value;
  }
  set(key: string, value: V, ttlMs = this.ttlMs): void {
    this.delete(key);
    this.map.set(key, { at: Date.now(), ttl: ttlMs, value });
    this.bytes += this.sizeOf(value);
    while (this.map.size > this.max || this.bytes > this.maxBytes) this.delete(this.map.keys().next().value as string);
  }
  get size(): number {
    return this.map.size;
  }
}

export class QueueFullError extends Error {}

/**
 * One line for every Nominatim request this process makes: they start at least `gapMs` apart (the public service
 * allows one a second for the whole application) and at most `maxWaiting` may be waiting, `maxEach` of them for one
 * person. Never retries.
 */
export class RequestQueue {
  private tail: Promise<unknown> = Promise.resolve();
  private last = 0;
  private waiting = 0;
  private readonly waitingFor = new Map<string, number>();
  constructor(
    private readonly gapMs = 1_000,
    private readonly maxWaiting = 10,
    private readonly maxEach = Infinity,
  ) {}
  get pending(): number {
    return this.waiting;
  }
  run<T>(fn: () => Promise<T>, who = ''): Promise<T> {
    const mine = this.waitingFor.get(who) ?? 0;
    if (this.waiting >= this.maxWaiting || mine >= this.maxEach) return Promise.reject(new QueueFullError('queue full'));
    this.waiting++;
    this.waitingFor.set(who, mine + 1);
    const job = this.tail.then(async () => {
      const wait = this.last + this.gapMs - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      this.last = Date.now();
      this.waiting--;
      const left = this.waitingFor.get(who)! - 1;
      if (left) this.waitingFor.set(who, left);
      else this.waitingFor.delete(who);
      return fn();
    });
    this.tail = job.catch(() => undefined);
    return job;
  }
}
