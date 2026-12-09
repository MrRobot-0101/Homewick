/** HEARTH_TRUST_PROXY: which reverse proxies' forwarded headers Homewick believes (core/proxy.ts). */
import { describe, expect, it } from 'vitest';
import { DEFAULT_TRUST_PROXY, parseTrustProxy, redactFeedUrl, TrustProxyError } from './proxy.js';

describe('trusted reverse proxies', () => {
  it('by default believes this machine only: not Docker networks, not the home network', () => {
    const p = parseTrustProxy('');
    expect(p.entries.join(',')).toBe(DEFAULT_TRUST_PROXY);
    expect(DEFAULT_TRUST_PROXY).toBe('loopback');
    for (const a of ['127.0.0.1', '127.8.9.10', '::1', '::ffff:127.0.0.1']) expect(p.trusts(a), a).toBe(true);
    for (const a of ['172.17.0.1', '172.30.57.10', '192.168.1.20', '10.0.0.5', '8.8.8.8', '2001:db8::1', 'fd00::1', '', 'not-an-ip']) expect(p.trusts(a), a).toBe(false);
    expect(p.trusts(undefined)).toBe(false);
  });

  it('takes explicit addresses and ranges (a Docker proxy by its own address)', () => {
    const p = parseTrustProxy('172.30.57.10, 192.168.1.20, fd00::/8, loopback');
    expect(p.trusts('172.30.57.10')).toBe(true);
    expect(p.trusts('172.30.57.11')).toBe(false);
    expect(p.trusts('192.168.1.20')).toBe(true);
    expect(p.trusts('::ffff:192.168.1.20')).toBe(true);
    expect(p.trusts('192.168.1.21')).toBe(false);
    expect(p.trusts('fd12::3')).toBe(true);
    expect(p.trusts('127.0.0.1')).toBe(true);
    expect(p.trusts('172.17.0.1')).toBe(false);
    const range = parseTrustProxy('172.30.57.0/24');
    expect(range.trusts('172.30.57.200')).toBe(true);
    expect(range.trusts('127.0.0.1')).toBe(false);
    expect(parseTrustProxy('none').trusts('127.0.0.1')).toBe(false);
  });

  it('has no shortcut for whole Docker or private ranges', () => {
    for (const named of ['docker', 'private', 'Docker', 'loopback,private']) expect(() => parseTrustProxy(named), named).toThrow(TrustProxyError);
  });

  it('refuses what it cannot use, or what would believe everyone', () => {
    for (const bad of ['all', '*', 'true', 'yes', '0.0.0.0/0', '::/0', 'proxy.local', '10.0.0.0/33', '10.0.0.0/0', '300.1.1.1', '10.0.0.0/x']) {
      expect(() => parseTrustProxy(bad), bad).toThrow(TrustProxyError);
    }
  });
});

describe('calendar feed addresses in the log', () => {
  it('are written without their secret', () => {
    expect(redactFeedUrl('/ical/AbC_123-xyz.ics')).toBe('/ical/[secret]');
    expect(redactFeedUrl('/ical/discover/AbC_123/me.ics')).toBe('/ical/discover/[secret]/me.ics');
    expect(redactFeedUrl('/api/lists?x=1')).toBe('/api/lists?x=1');
  });
});
