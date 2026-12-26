/**
 * Where a Home Assistant address is, on a server the household runs itself.
 *
 * The access token travels with every request, so a new address out on the internet has to be https.
 * http is for Home Assistant on the home network. A saved http address on the internet keeps working,
 * and admins are shown how to change it. (Homewick Cloud has its own, stricter rule: `public-only.ts`.)
 */
import net from 'node:net';
import { hostOf, ipv6Groups, isLocalName, isPrivateAddress, resolveChecked } from '../../core/outbound.js';
import { badRequest } from '../../core/util.js';
import { normaliseHaUrl } from './ha.js';

export const HTTPS_NEEDED =
  'That address is on the internet and starts with http://, so your access token would travel unprotected. Use the https:// address instead, for example your Nabu Casa one. The address on your home network works with http.';

export const HTTP_ADDRESS_WARNING =
  'Your Home Assistant address is on the internet and starts with http://, so your access token travels unprotected. Homewick keeps using it. When you can, open Connect, enter the https:// address (for example your Nabu Casa one) and paste the token again. The address on your home network works with http too.';

/**
 * `home` also covers a name with a home address beside a public one: many routers give a device on the home
 * network both. `unknown`: it could not be looked up.
 */
export type Where = 'home' | 'public' | 'unknown';

const LOOKUP_MS = 4_000;

function isHomeIp(address: string): boolean {
  const g = net.isIP(address) === 6 ? ipv6Groups(address) : null;
  // An IPv4 address written inside IPv6 (mapped, or through NAT64) is judged as the IPv4 address it is.
  if (g && ((g[0] === 0 && g[1] === 0 && g[5] === 0xffff) || (g[0] === 0x64 && g[1] === 0xff9b && g[5] === 0)) && g[2] === 0 && g[3] === 0 && g[4] === 0) {
    return isPrivateAddress([g[6] >> 8, g[6] & 255, g[7] >> 8, g[7] & 255].join('.'));
  }
  return isPrivateAddress(address);
}

/** The answer for an address that needs no lookup, or null. */
function whereAtOnce(url: string): Where | null {
  const host = hostOf(new URL(url));
  if (net.isIP(host)) return isHomeIp(host) ? 'home' : 'public';
  // Single-word names, .local, .lan and the like, and Tailscale's names, need no lookup.
  return isLocalName(host) || host.endsWith('.ts.net') ? 'home' : null;
}

export async function whereIs(url: string): Promise<Where> {
  const known = whereAtOnce(url);
  if (known) return known;
  const host = hostOf(new URL(url));
  let timer: NodeJS.Timeout | undefined;
  try {
    const answers = await Promise.race([
      resolveChecked(host, { allowAddress: () => true }),
      new Promise<never>((_, fail) => {
        timer = setTimeout(() => fail(new Error('lookup timed out')), LOOKUP_MS);
      }),
    ]);
    return answers.some((a) => isHomeIp(a.address)) ? 'home' : 'public';
  } catch {
    return 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

export const sameOrigin = (a: string, b: string): boolean => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

/**
 * The address to use for what an admin typed (`url` is it tidied, with http assumed). The saved
 * address stays as it is. An address typed without http or https that is clearly on the internet gets https;
 * one on the home network gets http. Any other http address on the internet is refused with a 400.
 *
 * `keepingToken`: no new token came with it, so a saved https address typed again without the https means
 * that one. With a new token, a home address gets http, so a home that has gone back to http can connect.
 */
export async function addressToUse(typed: string, url: string, saved: string, keepingToken: boolean): Promise<string> {
  if (!url.startsWith('http:') || sameOrigin(url, saved)) return url;
  const secure = /^[a-z][a-z0-9+.-]*:\/\//i.test(typed.trim()) ? null : normaliseHaUrl(typed, 'https')!;
  const again = secure !== null && sameOrigin(secure, saved);
  if (again && keepingToken) return secure;
  const where = await whereIs(url);
  // The saved https address stays unless the name is known to be at home.
  if (where === 'home' || (where === 'unknown' && !again)) return url;
  if (secure) return secure;
  throw badRequest(HTTPS_NEEDED);
}

/**
 * The warning for the saved address, if it needs one. The answer is remembered, and a name is looked up in
 * the background so that pages do not wait for it: `onChange` says when the warning has appeared or gone.
 * With `wait`, the answer comes once the lookup has finished.
 */
export function createAddressWarning(onChange: () => void): (saved: string, wait?: boolean) => Promise<string | null> {
  let last: { url: string; until: number; where: Where | null; pending: Promise<Where> | null } | null = null;
  return async (saved, wait = false) => {
    if (!saved.startsWith('http:')) return null;
    if (last?.url !== saved) last = { url: saved, until: 0, where: whereAtOnce(saved), pending: null };
    const entry = last;
    if (!entry.pending && Date.now() >= entry.until) {
      entry.pending = whereIs(saved).then((where) => {
        const changed = (where === 'public') !== (entry.where === 'public');
        // A name that could not be looked up is asked about again sooner.
        entry.until = Date.now() + (where === 'unknown' ? 300_000 : 3_600_000);
        entry.where = where;
        entry.pending = null;
        if (changed && last === entry) onChange();
        return where;
      });
    }
    const where = wait && entry.pending ? await entry.pending : entry.where;
    return where === 'public' ? HTTP_ADDRESS_WARNING : null;
  };
}
