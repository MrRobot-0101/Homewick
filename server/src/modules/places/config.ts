/**
 * Map settings read from the server's environment (never from the browser).
 *
 *  - HOMEWICK_MAPS_PROXY=http://host:port    a CONNECT proxy for place search and map tiles, for a household with no direct
 *    internet (Homewick Cloud). Only that exact form is accepted; anything else is ignored and logged.
 *  - HOMEWICK_MAP_TILE_URL                   the operator's own tile service: an https template with {z}, {x} and {y}.
 *  - HOMEWICK_MAP_TILE_ATTRIBUTION           the credit to show, "text" or "text|https://link".
 *  - HOMEWICK_MAP_MAX_ZOOM                   the highest zoom that service serves (default 19).
 */

/** Only a plain `http://host:port` address is accepted, so a mistyped value cannot send requests somewhere unexpected. */
export function mapsProxy(raw: string | undefined = process.env.HOMEWICK_MAPS_PROXY): string | null {
  const value = raw?.trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (u.protocol !== 'http:' || !u.hostname || !u.port || u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) return null;
    return `http://${u.host}`;
  } catch {
    return null;
  }
}

/** True when the variable is set to something but `mapsProxy` would ignore it (so the server can say so). */
export const mapsProxyIgnored = (raw: string | undefined = process.env.HOMEWICK_MAPS_PROXY): boolean => Boolean(raw?.trim()) && mapsProxy(raw) === null;

export const OSM_ATTRIBUTION = { text: '© OpenStreetMap contributors', url: 'https://www.openstreetmap.org/copyright' } as const;
export const OSM_MAX_ZOOM = 19;

export interface OperatorTiles {
  /** The template with {z}, {x} and {y}, as given. */
  template: string;
  host: string;
  attribution: { text: string; url: string };
  maxZoom: number;
}

/** The operator's own tile service, or null when none is set (or the value is not a usable https template). */
export function operatorTiles(env: NodeJS.ProcessEnv = process.env): OperatorTiles | null {
  const template = (env.HOMEWICK_MAP_TILE_URL ?? '').trim();
  if (!template) return null;
  if (!/\{z\}/.test(template) || !/\{x\}/.test(template) || !/\{y\}/.test(template)) return null;
  let url: URL;
  try {
    url = new URL(template.replace(/\{[zxy]\}/g, '0'));
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const [text, link] = (env.HOMEWICK_MAP_TILE_ATTRIBUTION ?? '').split('|').map((s) => s.trim());
  const given = Number((env.HOMEWICK_MAP_MAX_ZOOM ?? '').trim());
  return {
    template,
    host: url.hostname,
    attribution: { text: text || 'Map data', url: link && /^https?:\/\//.test(link) ? link : url.origin },
    maxZoom: Number.isInteger(given) && given >= 1 && given <= 22 ? given : OSM_MAX_ZOOM,
  };
}

/** Fill in a tile template. The numbers are validated integers, so nothing else can reach the address. */
export const tileUrl = (template: string, z: number, x: number, y: number): URL =>
  new URL(template.replace(/\{z\}/g, String(z)).replace(/\{x\}/g, String(x)).replace(/\{y\}/g, String(y)));
