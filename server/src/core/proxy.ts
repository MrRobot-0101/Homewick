/**
 * Which reverse proxies Homewick believes (HOMEWICK_TRUST_PROXY).
 *
 * A proxy in front of Homewick says who the real client is (`X-Forwarded-For`), how they connected
 * (`X-Forwarded-Proto`) and which address they used (`X-Forwarded-Host`). Anyone can send those headers,
 * so they are only believed when the connection itself comes from a proxy listed here. From anywhere else
 * they are ignored: the address is the connection's own, the scheme is plain http.
 *
 * What the client address is used for: the limits on wrong PINs and on asking to be trusted (per address),
 * and the rough "home network / internet" hint on a device request, which is informational only. No
 * address, network or location ever approves a device or signs anyone in.
 *
 * The setting is a comma-separated list of:
 *   loopback  127.0.0.0/8 and ::1 (a proxy or tunnel on the same machine, outside Docker)
 *   none      believe no proxy
 *   an address (172.30.57.10, 192.168.1.20) or a range (172.30.57.0/24, fd00::/8)
 * Unset means "loopback" only. Anything in Docker (Caddy or Pangolin's connector in the Compose file, or a
 * proxy on the host reaching the container) or elsewhere on the network must be listed by its own address or
 * range: there is no shortcut for "every Docker network" or "every private address", because on many home
 * networks those ranges also hold ordinary devices. Anything else, including "all" or "*", stops the server
 * with a message saying what is wrong: believing every address would let anyone pretend to be anyone and walk
 * around the per-address limits.
 */
import net from 'node:net';

export const DEFAULT_TRUST_PROXY = 'loopback';

const PRESETS: Record<string, [string, number, 'ipv4' | 'ipv6'][]> = {
  loopback: [
    ['127.0.0.0', 8, 'ipv4'],
    ['::1', 128, 'ipv6'],
  ],
};

export class TrustProxyError extends Error {}

export interface ProxyTrust {
  /** The entries as configured, for messages. */
  readonly entries: string[];
  /** Does Homewick believe forwarded headers from a connection at this address? */
  trusts(address: string | undefined | null): boolean;
}

/** `::ffff:10.0.0.1` is an IPv4 client on a dual-stack socket. */
const plain = (address: string): string => {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return m ? m[1]! : address;
};

/** Parse and check HOMEWICK_TRUST_PROXY. Throws TrustProxyError naming the first entry it cannot use. */
export function parseTrustProxy(raw: string | undefined): ProxyTrust {
  const text = (raw ?? '').trim() || DEFAULT_TRUST_PROXY;
  const entries = text.split(',').map((s) => s.trim()).filter(Boolean);
  const list = new net.BlockList();
  let any = false;
  for (const entry of entries) {
    const lower = entry.toLowerCase();
    if (lower === 'none') continue;
    if (['all', '*', 'true', '1', 'yes', 'any', '0.0.0.0/0', '::/0'].includes(lower)) {
      throw new TrustProxyError(
        `HOMEWICK_TRUST_PROXY=${entry} would believe every address, so anyone could pretend to be anyone. ` +
          'List the address of your reverse proxy instead (for example 192.168.1.20), or leave it unset. See "Reverse proxies" in docs/SECURITY.md.',
      );
    }
    if (lower === 'docker' || lower === 'private') {
      throw new TrustProxyError(
        `HOMEWICK_TRUST_PROXY=${entry} is no longer accepted: it would believe every device in that range. ` +
          'List the address of your reverse proxy instead (for example 172.30.57.10 for the Compose file\'s Caddy or Pangolin connector, or 192.168.1.20). See "Reverse proxies" in docs/SECURITY.md.',
      );
    }
    const preset = PRESETS[lower];
    if (preset) {
      for (const [addr, prefix, type] of preset) list.addSubnet(addr, prefix, type);
      any = true;
      continue;
    }
    const [addr = '', prefixText] = entry.split('/');
    const type = net.isIPv4(addr) ? 'ipv4' : net.isIPv6(addr) ? 'ipv6' : null;
    const max = type === 'ipv4' ? 32 : 128;
    const prefix = prefixText === undefined ? max : /^\d{1,3}$/.test(prefixText) ? Number(prefixText) : NaN;
    if (!type || !Number.isInteger(prefix) || prefix < 1 || prefix > max) {
      throw new TrustProxyError(
        `HOMEWICK_TRUST_PROXY has "${entry}", which is not an address, a range, loopback or none. ` + 'See "Reverse proxies" in docs/SECURITY.md.',
      );
    }
    if (prefix === max) list.addAddress(addr, type);
    else list.addSubnet(addr, prefix, type);
    any = true;
  }
  return {
    entries,
    trusts(address) {
      if (!any || !address) return false;
      const a = plain(address);
      const type = net.isIPv4(a) ? 'ipv4' : net.isIPv6(a) ? 'ipv6' : null;
      return type ? list.check(a, type) : false;
    },
  };
}

/**
 * A request's address as it is written to the log. Some addresses carry something secret: a calendar feed's key,
 * an invite code, the code a sign-in or pairing link holds. Those parts are left out, so a log file (or whoever a
 * log is shared with when asking for help) never holds anything that could be used to get in.
 */
export function redactLogUrl(url: string): string {
  const q = url.indexOf('?');
  const path = redactFeedUrl(q === -1 ? url : url.slice(0, q)).replace(/^(\/api\/auth\/invites\/)[^/]+/i, '$1[secret]');
  if (q === -1) return path;
  // Names are kept (they say what was asked); values are not.
  const names = url
    .slice(q + 1)
    .split('&')
    .map((part) => part.split('=')[0])
    .filter(Boolean)
    .slice(0, 20);
  return names.length ? `${path}?${names.map((n) => `${n}=…`).join('&')}` : path;
}

/** A calendar feed's address is its own key: `/ical/<secret>.ics` and `/ical/discover/<secret>/…` are logged without it. */
export const redactFeedUrl = (url: string): string => url.replace(/^\/ical\/(discover\/)?[^/?]+/i, (_m, d: string | undefined) => `/ical/${d ?? ''}[secret]`);
