/**
 * Import a recipe from a web page: fetch the address the person pasted and read the
 * schema.org `Recipe` JSON-LD that most recipe sites publish.
 *
 * Fetching a URL someone typed is risky on a home server, so:
 * - only http(s) on the standard ports, no credentials in the address;
 * - private, loopback, link-local and other non-public addresses are refused — checked on the
 *   name, and again on the address the name actually resolves to at connect time (so a public
 *   name pointing at 192.168.x.x, or a redirect to one, does not get through);
 * - at most 3 redirects, 2 MB, and 8 seconds overall — a hard deadline that destroys the request,
 *   so a server that drips one byte a second cannot hold it open.
 * Reading the page is linear: no pattern can backtrack over a hostile body, and every string is cut
 * to a sensible length before it is cleaned up.
 * The fetcher is injectable; tests never touch the network.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { RecipeImportResult, RecipeInput } from '@homewick/shared';
import { badRequest, httpError } from '../../core/util.js';
import { guessSection } from './data.js';
import { parseIngredientLine } from './units.js';

export interface FetchedPage {
  status: number;
  contentType: string;
  body: string;
}
export type PageFetcher = (url: string) => Promise<FetchedPage>;

export const MAX_BYTES = 2 * 1024 * 1024;
export const TIMEOUT_MS = 8000;
const MAX_REDIRECTS = 3;

/* ───────────────────────────── Address checks ───────────────────────────── */

function ipv4Private(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && p[2] === 100) ||
    (a === 203 && b === 0 && p[2] === 113) ||
    a >= 224
  );
}

/** The eight 16-bit groups of an IPv6 address (any spelling: "::", embedded IPv4, leading zeros); null if it is not one. */
export function ipv6Groups(ip: string): number[] | null {
  let text = ip.toLowerCase().replace(/%.*$/, '');
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (v4) {
    const p = v4.slice(1).map(Number);
    if (p.some((n) => n > 255)) return null;
    text = `${text.slice(0, v4.index)}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const part = (h: string) => (h ? h.split(':') : []);
  const head = part(halves[0]);
  const tail = halves.length === 2 ? part(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? fill : 0).fill('0'), ...tail];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/** True for any address that is not an ordinary public internet address. */
export function isPrivateAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  const kind = net.isIP(ip.replace(/%.*$/, ''));
  if (kind === 4) return ipv4Private(ip);
  if (kind !== 6) return true;
  const g = ipv6Groups(ip);
  if (!g) return true;
  // Only global unicast (2000::/3) is public. That alone shuts out ::/96 and ::ffff:0:0/96 (IPv4 inside
  // IPv6, however it is written), 64:ff9b::/96 (NAT64), fc00::/7, fe80::/10, multicast, :: and ::1.
  if ((g[0] & 0xe000) !== 0x2000) return true;
  if (g[0] === 0x2002) return true; // 6to4: an IPv4 address in disguise
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return true; // documentation, Teredo
  return false;
}

const LOCAL_SUFFIXES = ['.local', '.localhost', '.internal', '.lan', '.home', '.home.arpa', '.intranet', '.corp'];

/** Parse and vet an address before anything is fetched. Throws a friendly 400. */
export function assertPublicUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw badRequest('That does not look like a web address');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw badRequest('Only http and https addresses can be imported');
  if (url.username || url.password) throw badRequest('Addresses with a username or password cannot be imported');
  if (url.port && url.port !== '80' && url.port !== '443') throw badRequest('That address uses an unusual port, so Homewick will not fetch it');
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const literal = net.isIP(host.replace(/^\[|\]$/g, '').replace(/%.*$/, ''));
  const refused = badRequest('Homewick only imports recipes from public websites, not from addresses on your own network');
  if (literal) {
    if (isPrivateAddress(host)) throw refused;
  } else if (host === 'localhost' || !host.includes('.') || LOCAL_SUFFIXES.some((s) => host.endsWith(s))) {
    throw refused;
  }
  return url;
}

/** `dns.lookup` that refuses to hand back a non-public address — used as the socket's resolver, so the check and the connection cannot disagree. */
function guardedLookup(hostname: string, options: dns.LookupOptions, callback: (err: NodeJS.ErrnoException | null, address?: string | dns.LookupAddress[], family?: number) => void): void {
  dns.lookup(hostname, options, (err, address, family) => {
    if (err) return callback(err);
    const list = Array.isArray(address) ? address : [{ address: address as string, family: family ?? 4 }];
    if (!list.length || list.some((a) => isPrivateAddress(a.address))) {
      const blocked: NodeJS.ErrnoException = new Error('address is not public');
      blocked.code = 'EHEARTHPRIVATE';
      return callback(blocked);
    }
    callback(null, address as never, family);
  });
}

function requestOnce(url: URL, deadline: number): Promise<FetchedPage & { location: string | null }> {
  return new Promise((done, fail) => {
    const lib = url.protocol === 'https:' ? https : http;
    let timer: NodeJS.Timeout | undefined;
    const resolve = (page: FetchedPage & { location: string | null }) => {
      clearTimeout(timer);
      done(page);
    };
    const reject = (err: unknown) => {
      clearTimeout(timer);
      fail(err);
    };
    const req = lib.request(
      url,
      {
        method: 'GET',
        timeout: TIMEOUT_MS,
        lookup: guardedLookup as never,
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; Homewick recipe import)', accept: 'text/html,application/xhtml+xml', 'accept-encoding': 'identity' },
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const location = typeof res.headers.location === 'string' ? res.headers.location : null;
        if (status >= 300 && status < 400 && location) {
          res.resume();
          return resolve({ status, contentType: '', body: '', location });
        }
        if (Number(res.headers['content-length'] ?? 0) > MAX_BYTES) {
          req.destroy();
          return reject(httpError(400, 'too_large', 'That page is too big to import'));
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BYTES) {
            req.destroy();
            reject(httpError(400, 'too_large', 'That page is too big to import'));
          } else chunks.push(chunk);
        });
        res.on('end', () => resolve({ status, contentType: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks).toString('utf8'), location: null }));
        res.on('error', reject);
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    // The socket timeout only notices silence; this ends the whole request at the deadline, however it is going.
    timer = setTimeout(() => req.destroy(new Error('timed out')), Math.max(1, deadline - Date.now()));
    req.end();
  });
}

/** The real fetcher: guarded resolver, redirect cap, size cap, timeout. */
export const fetchPublicPage: PageFetcher = async (address) => {
  let url = assertPublicUrl(address);
  const deadline = Date.now() + TIMEOUT_MS;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (Date.now() > deadline) throw new Error('timed out');
    const res = await requestOnce(url, deadline);
    if (!res.location) return { status: res.status, contentType: res.contentType, body: res.body };
    url = assertPublicUrl(new URL(res.location, url).toString());
  }
  throw httpError(400, 'too_many_redirects', 'That address kept sending us somewhere else');
};

/* ───────────────────────────── Reading the page ───────────────────────────── */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', deg: '°', frac12: '½', frac14: '¼', frac34: '¾', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', eacute: 'é', egrave: 'è', times: '×' };

/** Longest piece of text read from a page; anything longer is cut before any cleaning. */
export const MAX_TEXT = 2000;

const codePoint = (n: number): string => (Number.isInteger(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ');

/**
 * Plain text from a JSON-LD string: tags stripped, entities decoded, whitespace tidied. The input is
 * cut to `max` characters first and every pattern is linear (a tag cannot contain "<", an entity is
 * a few characters at most), so no page can make this slow.
 */
export function plain(value: unknown, max = MAX_TEXT): string {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .slice(0, max)
    .replace(/<br ?\/?>/gi, '\n')
    .replace(/<[^<>]{0,500}>/g, ' ')
    .replace(/&#(\d{1,7});/g, (_m, n: string) => codePoint(Number(n)))
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, n: string) => codePoint(parseInt(n, 16)))
    .replace(/&([a-z0-9]{1,8});/gi, (m, name: string) => ENTITIES[name.toLowerCase()] ?? m)
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ ?\n[\n ]*/g, '\n')
    .trim();
}

/** Minutes from an ISO 8601 duration ("PT1H30M"); null when it is not one. */
export function durationMinutes(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const m = /^P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(value.trim());
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
  const minutes = Number(m[1] ?? 0) * 1440 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0) + Number(m[4] ?? 0) / 60;
  return minutes > 0 && minutes < 60 * 48 ? Math.round(minutes) : null;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

function isRecipeNode(node: Json): boolean {
  return list(node['@type']).some((t) => typeof t === 'string' && /(^|[/:#])Recipe$/i.test(t));
}

/** Find the first Recipe node anywhere in a JSON-LD document (top level, arrays, @graph, mainEntity). */
function findRecipe(doc: unknown, depth = 0): Json | null {
  if (depth > 6) return null;
  if (Array.isArray(doc)) {
    for (const item of doc) {
      const found = findRecipe(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (!isObject(doc)) return null;
  if (isRecipeNode(doc)) return doc;
  for (const key of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'item']) {
    const found = findRecipe(doc[key], depth + 1);
    if (found) return found;
  }
  return null;
}

function instructions(value: unknown, out: string[] = [], depth = 0): string[] {
  if (depth > 4) return out;
  for (const item of list(value)) {
    if (out.length >= 60) break;
    if (typeof item === 'string') {
      // One long string (some sites put the whole method in one): split on line breaks or numbered steps.
      for (const part of plain(item, MAX_TEXT * 10).split(/\n+|(?<=\.) (?=\d{1,3}[.)] )/)) {
        const step = part.replace(/^ ?(?:step ?)?\d{1,3}[.):] ?/i, '').trim();
        if (step) out.push(step);
      }
    } else if (isObject(item)) {
      if (item.itemListElement) instructions(item.itemListElement, out, depth + 1);
      else {
        const text = plain(item.text ?? item.name ?? '');
        if (text) out.push(text);
      }
    }
  }
  return out;
}

function servingsOf(value: unknown): number | null {
  for (const item of list(value).slice(0, 10)) {
    const m = /\d{1,4}/.exec(String(item).slice(0, 100));
    if (m) {
      const n = Number(m[0]);
      if (n >= 1 && n <= 100) return n;
    }
  }
  return null;
}

function keywords(...values: unknown[]): string[] {
  const out: string[] = [];
  for (const value of values) {
    for (const item of list(value).slice(0, 40)) {
      for (const word of plain(item, 500).split(/[,;\n]/)) {
        const tag = word.trim().toLowerCase();
        if (tag && tag.length <= 24 && !out.includes(tag)) out.push(tag);
      }
    }
  }
  return out.slice(0, 8);
}

/** Read the first schema.org Recipe out of a page's JSON-LD. Null when the page has none. */
/**
 * The contents of every `<script type="application/ld+json">` block, found with indexOf: linear
 * whatever the page holds (a regex here could be made to take minutes).
 */
export function ldJsonBlocks(html: string, limit = 20): string[] {
  const lower = html.toLowerCase();
  const out: string[] = [];
  let at = 0;
  while (out.length < limit) {
    const open = lower.indexOf('<script', at);
    if (open < 0) break;
    const close = lower.indexOf('>', open);
    if (close < 0) break;
    // Carry on from the end of this tag, never from inside it.
    at = close + 1;
    if (close - open > 300 || !lower.slice(open, close).includes('ld+json')) continue;
    const end = lower.indexOf('</script', at);
    if (end < 0) break;
    out.push(html.slice(at, end));
    at = end + 8;
  }
  return out;
}

export function extractRecipe(html: string, pageUrl: string): RecipeImportResult | null {
  let node: Json | null = null;
  for (const block of ldJsonBlocks(html)) {
    try {
      // Some sites wrap the JSON in comments or leave stray control characters in it.
      let text = block.trim();
      if (text.startsWith('<!--')) text = text.slice(4);
      if (text.endsWith('-->')) text = text.slice(0, -3);
      node = findRecipe(JSON.parse(text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ')));
    } catch {
      node = null;
    }
    if (node) break;
  }
  if (!node) return null;

  const title = plain(node.name ?? node.headline ?? '').slice(0, 120);
  if (!title) return null;
  const notes: string[] = [];

  const lines = list(node.recipeIngredient ?? node.ingredients)
    .slice(0, 120)
    .map((v) => plain(v, 500))
    .filter(Boolean)
    .slice(0, 80);
  const ingredients = lines.map((line) => {
    const p = parseIngredientLine(line);
    return { ...p, section: guessSection(p.name) };
  });
  const unmeasured = ingredients.filter((ing) => ing.quantity === null).length;
  if (!ingredients.length) notes.push('The page did not list its ingredients in a way Homewick could read — add them by hand.');
  else if (unmeasured) notes.push(`${unmeasured} ingredient${unmeasured === 1 ? ' has' : 's have'} no amount — check ${unmeasured === 1 ? 'it' : 'them'} before saving.`);

  const steps = instructions(node.recipeInstructions)
    .map((s) => s.slice(0, 2000))
    .slice(0, 60);
  if (!steps.length) notes.push('No method was found on the page.');

  const servings = servingsOf(node.recipeYield);
  if (!servings) notes.push('The page did not say how many it serves, so it is set to 4.');

  let prep = durationMinutes(node.prepTime);
  let cook = durationMinutes(node.cookTime);
  const total = durationMinutes(node.totalTime);
  if (total !== null && prep === null && cook === null) cook = total;
  else if (total !== null && cook === null && prep !== null && total > prep) cook = total - prep;
  else if (total !== null && prep === null && cook !== null && total > cook) prep = total - cook;

  const recipe: RecipeInput = {
    title,
    description: plain(node.description ?? '').slice(0, 600),
    servings: servings ?? 4,
    prepMinutes: prep,
    cookMinutes: cook,
    ingredients,
    steps,
    tags: keywords(node.recipeCategory, node.keywords),
    sourceUrl: pageUrl,
  };
  return { recipe, notes };
}

/** Fetch and read. Every failure becomes a friendly message; nothing here can crash a request. */
export async function importRecipe(address: string, fetchPage: PageFetcher): Promise<RecipeImportResult> {
  const url = assertPublicUrl(address);
  let page: FetchedPage;
  try {
    page = await fetchPage(url.toString());
  } catch (err) {
    if (err instanceof Error && 'statusCode' in err) throw err;
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'EHEARTHPRIVATE') throw badRequest('Homewick only imports recipes from public websites, not from addresses on your own network');
    throw httpError(502, 'unreachable', 'Homewick could not reach that page. Check the address, or add the recipe by hand.');
  }
  if (page.status < 200 || page.status >= 300) throw httpError(502, 'unreachable', `That page would not open (it answered ${page.status}). You can still add the recipe by hand.`);
  if (page.body.length > MAX_BYTES) throw httpError(400, 'too_large', 'That page is too big to import');
  const found = extractRecipe(page.body, url.toString());
  if (!found) throw httpError(422, 'no_recipe', 'Homewick could not find a recipe on that page. Not every site labels its recipes — you can add this one by hand.');
  return found;
}
