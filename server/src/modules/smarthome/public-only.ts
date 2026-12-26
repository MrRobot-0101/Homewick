/**
 * Home Assistant on Homewick Cloud.
 *
 * On a self-hosted server the "home network" is the household's own, so pointing Home Assistant at a
 * LAN address is the whole point. On Homewick Cloud the server sits on the host's network, where a LAN
 * address means something else entirely. So there Home Assistant must be reachable at a public address
 * (a Nabu Casa or other internet address): the name is resolved and checked on every request, and the
 * connection is made to the address that was checked (`core/outbound.ts`). It has to be https, because
 * the access token travels with every request over the internet.
 *
 * The live WebSocket cannot be pinned the same way, so on Cloud Home Assistant is read by polling only.
 */
import { OutboundBlockedError, outboundRequest } from '../../core/outbound.js';
import { parsePublicUrl, UnsafeUrlError } from '../discover/safeFetch.js';
import { badRequest } from '../../core/util.js';

/** Refuse (with a 400 wording an admin can act on) an address that is plainly local (a private address, `.local`, a single-word name) or not https. */
export function assertPublicHaAddress(url: string): void {
  try {
    parsePublicUrl(url);
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw badRequest('On Homewick Cloud, Home Assistant has to be reachable from the internet. Use its public address, not one on your home network.');
    throw err;
  }
  if (new URL(url).protocol !== 'https:') throw badRequest('On Homewick Cloud the Home Assistant address has to start with https:// so that your access token is protected.');
}

/** A `fetch` that only ever talks to public addresses, never follows a redirect, and connects to the address it checked. */
export const publicOnlyFetch: typeof fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : (input as Request).url);
  if (url.protocol !== 'https:') throw new TypeError('Home Assistant has to be reached over https');
  // A local name or a private address is refused as written, also where a proxy would be the one to look the name up.
  try {
    parsePublicUrl(url.href);
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw new TypeError('Home Assistant is not at a public address');
    throw err;
  }
  const headers: Record<string, string> = {};
  new Headers(init?.headers).forEach((value, name) => {
    headers[name] = value;
  });
  let res: Response;
  try {
    res = await outboundRequest(url, { method: init?.method ?? 'GET', headers, body: typeof init?.body === 'string' ? init.body : undefined, signal: init?.signal ?? undefined });
  } catch (err) {
    if (err instanceof OutboundBlockedError) throw new TypeError('Home Assistant is not at a public address');
    throw err;
  }
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel().catch(() => undefined);
    throw new TypeError('Redirects are not followed');
  }
  return res;
};

/** The fetch used to talk to Home Assistant: the household's own choice (tests) or the real one on a self-hosted server; public addresses only on Cloud. */
export function haFetch(app: { config: { cloud: unknown } }, seams: { fetchImpl?: typeof fetch }): typeof fetch | undefined {
  return seams.fetchImpl ?? (app.config.cloud ? publicOnlyFetch : undefined);
}
