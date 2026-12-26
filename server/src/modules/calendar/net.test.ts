import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routeOutboundThroughFetch } from '../../test/outbound-fetch.js';
import { fetchCalendarText, isPrivateAddress, MAX_FEED_BYTES, normaliseFeedUrl } from './net.js';

const dns = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: dns.lookup, default: { lookup: dns.lookup } }));

routeOutboundThroughFetch();

const ICS = 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n';

beforeEach(() => {
  dns.lookup.mockReset();
  dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
});
afterEach(() => vi.unstubAllGlobals());

describe('calendar feed fetching', () => {
  it('shares the one address classifier with every other outbound fetch', () => {
    for (const ip of ['64:ff9b::a9fe:a9fe', '64:ff9b::c0a8:101', '2002:c0a8:101::1', '::127.0.0.1', 'fec0::1', '::ffff:0:7f00:1']) expect(isPrivateAddress(ip), ip).toBe(true);
    expect(isPrivateAddress('2606:4700::1111')).toBe(false);
  });

  it('refuses a redirect to an IPv6 form that hides a private address', async () => {
    for (const hidden of ['http://[64:ff9b::a9fe:a9fe]/latest', 'http://[2002:c0a8:101::1]/', 'http://[::ffff:0:7f00:1]/']) {
      const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: hidden } }));
      vi.stubGlobal('fetch', fetchMock);
      await expect(fetchCalendarText('https://calendar.example.com/a.ics'), hidden).rejects.toThrow(/home network/);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
  });

  it('resolves each hop once and refuses when any answer is private', async () => {
    const fetchMock = vi.fn(async () => new Response(ICS, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.7', family: 4 }]);
    await expect(fetchCalendarText('https://calendar.example.com/a.ics')).rejects.toThrow(/home network/);
    expect(fetchMock).not.toHaveBeenCalled();
    dns.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    expect(await fetchCalendarText('https://calendar.example.com/a.ics')).toBe(ICS);
    expect(dns.lookup).toHaveBeenCalledTimes(2);
  });

  it('refuses a calendar bigger than 2 MB, declared or actual', async () => {
    expect(MAX_FEED_BYTES).toBe(2 * 1024 * 1024);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 200, headers: { 'content-length': String(3 * 1024 * 1024) } })));
    await expect(fetchCalendarText('https://calendar.example.com/a.ics')).rejects.toThrow(/too large/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('A'.repeat(MAX_FEED_BYTES + 1), { status: 200 })));
    await expect(fetchCalendarText('https://calendar.example.com/a.ics')).rejects.toThrow(/too large/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('A'.repeat(MAX_FEED_BYTES - 10), { status: 200 })));
    await expect(fetchCalendarText('https://calendar.example.com/a.ics')).resolves.toHaveLength(MAX_FEED_BYTES - 10);
  });

  it('says what to do when an http address with a password cannot be read over https', async () => {
    const read = (address: string) => fetchCalendarText(address);
    const needsHttps = /password in it, so Homewick only reads it over https.*https address/;
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    await expect(read('http://sam:word@calendar.example.com:8080/a.ics')).rejects.toThrow(needsHttps);
    // An address already on https, or with no password, is reported as ever.
    await expect(read('https://sam:word@calendar.example.com/a.ics')).rejects.toThrow('Could not reach calendar.example.com');
    await expect(read('http://calendar.example.com/a.ics')).rejects.toThrow('Could not reach calendar.example.com');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    await expect(read('http://sam:word@calendar.example.com/a.ics')).rejects.toThrow(needsHttps);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    await expect(read('http://sam:word@calendar.example.com/a.ics')).rejects.toThrow(/refused access/);
  });

  it('still tidies webcal addresses and refuses local ones', () => {
    expect(normaliseFeedUrl('webcal://calendar.example.com/a.ics#x')).toBe('https://calendar.example.com/a.ics');
    expect(() => normaliseFeedUrl('http://[64:ff9b::a9fe:a9fe]/')).toThrow();
  });
});
