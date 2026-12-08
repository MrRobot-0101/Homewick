import { decodeEntities } from '../../text.js';

/** Every JSON-LD object on a page, with `@graph` and top-level arrays flattened. Bad blocks are skipped. */
export function jsonLdObjects(html: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const re = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  for (const m of html.matchAll(re)) {
    let data: unknown;
    try {
      data = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const stack = Array.isArray(data) ? [...data] : [data];
    while (stack.length) {
      const item = stack.shift();
      if (!item || typeof item !== 'object') continue;
      if (Array.isArray(item)) {
        stack.push(...item);
        continue;
      }
      const obj = item as Record<string, unknown>;
      if (Array.isArray(obj['@graph'])) stack.push(...(obj['@graph'] as unknown[]));
      out.push(obj);
    }
  }
  return out;
}

const EVENT_TYPES = /^(Event|TheaterEvent|MusicEvent|ComedyEvent|DanceEvent|ChildrensEvent|FoodEvent|Festival|SportsEvent|ExhibitionEvent|LiteraryEvent|SocialEvent|EducationEvent|ScreeningEvent|VisualArtsEvent|SaleEvent|CourseInstance)$/;

export function isEventType(obj: Record<string, unknown>): boolean {
  const t = obj['@type'];
  return Array.isArray(t) ? t.some((x) => typeof x === 'string' && EVENT_TYPES.test(x)) : typeof t === 'string' && EVENT_TYPES.test(t);
}

export const str = (v: unknown): string => (typeof v === 'string' ? decodeEntities(v).trim() : typeof v === 'number' ? String(v) : '');

/** schema.org Place/PostalAddress → readable parts. */
export function placeParts(loc: unknown): { venue: string; address: string; town: string; postcode: string; latitude: number | null; longitude: number | null } {
  const l = (Array.isArray(loc) ? loc[0] : loc) as Record<string, unknown> | undefined;
  if (!l || typeof l !== 'object') return { venue: '', address: '', town: '', postcode: '', latitude: null, longitude: null };
  const a = l.address;
  let address = '';
  let town = '';
  let postcode = '';
  if (typeof a === 'string') address = decodeEntities(a).trim();
  else if (a && typeof a === 'object') {
    const pa = a as Record<string, unknown>;
    town = str(pa.addressLocality);
    postcode = str(pa.postalCode);
    address = [str(pa.streetAddress), town, str(pa.addressRegion), postcode].filter(Boolean).join(', ');
  }
  const geo = l.geo as Record<string, unknown> | undefined;
  const lat = Number(geo?.latitude);
  const lon = Number(geo?.longitude);
  return {
    venue: str(l.name),
    address,
    town,
    postcode,
    latitude: geo && Number.isFinite(lat) ? lat : null,
    longitude: geo && Number.isFinite(lon) ? lon : null,
  };
}

/** `<meta name|property="…" content="…">` value. */
export function metaContent(html: string, name: string): string {
  const re = new RegExp(`<meta[^>]+(?:name|property)=["']${name.replace(/[.:]/g, '\\$&')}["'][^>]*>`, 'i');
  const tag = re.exec(html)?.[0];
  const c = tag ? /content=["']([^"']*)["']/i.exec(tag)?.[1] : undefined;
  return c ? decodeEntities(c).trim() : '';
}
