import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { dataFetch, dataProxy, dataProxyEnv, dataProxyIgnored, warnIfDataProxyIgnored } from './data-proxy.js';
import { OutboundBlockedError, setOutboundTransport, type OutboundInit } from './outbound.js';
import { helperEnv } from '../modules/home/council/helper.js';

const RELAY = 'http://172.29.240.33:18394';

afterEach(() => {
  setOutboundTransport(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('the data relay setting (HOMEWICK_DATA_PROXY)', () => {
  it('accepts only an exact http://host:port address', () => {
    expect(dataProxy('http://172.29.240.33:18394')).toBe('http://172.29.240.33:18394');
    expect(dataProxy(' http://relay.local:18394/ ')).toBe('http://relay.local:18394');
    expect(dataProxy('http://[fd00::1]:3128')).toBe('http://[fd00::1]:3128');
    for (const bad of ['', '   ', undefined, 'https://p:1', 'http://p', 'http://u:p@h:1', 'http://h:1/path', 'h:1', 'http://h:1?x=1', 'http://h:1#x', 'socks5://h:1', 'not a url']) {
      expect(dataProxy(bad), String(bad)).toBeNull();
    }
  });

  it('reads the environment, and knows when a value was set but ignored', () => {
    expect(dataProxy()).toBeNull();
    expect(dataProxyIgnored()).toBe(false);
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    expect(dataProxy()).toBe(RELAY);
    expect(dataProxyIgnored()).toBe(false);
    vi.stubEnv('HOMEWICK_DATA_PROXY', 'https://172.29.240.33:18394');
    expect(dataProxy()).toBeNull();
    expect(dataProxyIgnored()).toBe(true);
  });

  it('warns once when the value is ignored, and never when it is unset or usable', () => {
    const warn = vi.fn();
    const app = { log: { warn } } as unknown as FastifyInstance;
    warnIfDataProxyIgnored(app);
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    warnIfDataProxyIgnored(app);
    expect(warn).not.toHaveBeenCalled();
    vi.stubEnv('HOMEWICK_DATA_PROXY', 'relay:18394');
    warnIfDataProxyIgnored(app);
    warnIfDataProxyIgnored(app);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/HOMEWICK_DATA_PROXY is not an http:\/\/host:port address/);
  });
});

describe('the council helper environment', () => {
  it('has no proxy variables without a relay', () => {
    expect(helperEnv('/tmp/x', 'Europe/London', 'http://selenium:4444')).toEqual({ PATH: expect.any(String), HOME: '/tmp/x', TMPDIR: '/tmp/x', LANG: 'C.UTF-8', TZ: 'Europe/London' });
    expect(dataProxyEnv()).toEqual({});
  });

  it('passes the relay as HTTPS_PROXY (only https), keeping the browser helper and loopback direct', () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    const env = helperEnv('/tmp/x', 'Europe/London', 'http://selenium:4444/wd/hub');
    expect(env).toMatchObject({ HOME: '/tmp/x', TZ: 'Europe/London', HTTPS_PROXY: RELAY, https_proxy: RELAY, NO_PROXY: 'localhost,127.0.0.1,::1,selenium', no_proxy: 'localhost,127.0.0.1,::1,selenium' });
    expect(env.HTTP_PROXY).toBeUndefined();
    expect(env.http_proxy).toBeUndefined();
    expect(helperEnv('/tmp/x', 'Europe/London').NO_PROXY).toBe('localhost,127.0.0.1,::1');
  });

  it('ignores a relay value that is not an http://host:port address', () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', 'socks5://172.29.240.33:1080');
    expect(helperEnv('/tmp/x', 'UTC').HTTPS_PROXY).toBeUndefined();
  });
});

describe('dataFetch', () => {
  it('is plain fetch when no relay is set', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    const transport = vi.fn();
    setOutboundTransport(transport);
    await dataFetch('https://api.met.no/x', { headers: { accept: 'application/json' } });
    expect(fetchMock).toHaveBeenCalledWith('https://api.met.no/x', { headers: { accept: 'application/json' } });
    expect(transport).not.toHaveBeenCalled();
  });

  it('tunnels through the relay when set, follows redirects through it, and never calls fetch', async () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const seen: { url: string; init: OutboundInit }[] = [];
    setOutboundTransport(async (url, init) => {
      seen.push({ url: url.href, init });
      if (url.pathname === '/old') return new Response(null, { status: 301, headers: { location: '/new' } });
      if (url.pathname === '/form') return new Response(null, { status: 303, headers: { location: 'https://other.example-council.gov.uk/done' } });
      return new Response(JSON.stringify({ at: url.href }), { status: 200 });
    });
    const res = await dataFetch('https://bins.example-council.gov.uk/old', { headers: { 'User-Agent': 'Homewick' } });
    expect(await res.json()).toEqual({ at: 'https://bins.example-council.gov.uk/new' });
    expect(seen.map((s) => [s.url, s.init.proxy, s.init.headers?.['user-agent']])).toEqual([
      ['https://bins.example-council.gov.uk/old', RELAY, 'Homewick'],
      ['https://bins.example-council.gov.uk/new', RELAY, 'Homewick'],
    ]);

    seen.length = 0;
    await dataFetch('https://bins.example-council.gov.uk/form', { method: 'POST', body: new URLSearchParams({ uprn: '1' }) });
    expect(seen.map((s) => [s.init.method, s.url, s.init.body])).toEqual([
      ['POST', 'https://bins.example-council.gov.uk/form', 'uprn=1'],
      ['GET', 'https://other.example-council.gov.uk/done', undefined],
    ]);
    expect(seen[0].init.headers?.['content-type']).toMatch(/^application\/x-www-form-urlencoded/);

    // A redirect asked not to be followed comes back as it is.
    expect((await dataFetch('https://bins.example-council.gov.uk/old', { redirect: 'manual' })).status).toBe(301);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('only tunnels https to a public name', async () => {
    vi.stubEnv('HOMEWICK_DATA_PROXY', RELAY);
    const transport = vi.fn();
    setOutboundTransport(transport);
    for (const target of ['http://api.met.no/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://localhost/x', 'https://nas.local/x']) {
      await expect(dataFetch(target), target).rejects.toBeInstanceOf(OutboundBlockedError);
    }
    expect(transport).not.toHaveBeenCalled();
  });

  it('sends a CONNECT for the host on port 443 to the relay, and reports a refusal', async () => {
    const seen: string[] = [];
    const relay = http.createServer();
    relay.on('connect', (req, socket) => {
      seen.push(req.url ?? '');
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    await new Promise<void>((r) => relay.listen(0, '127.0.0.1', r));
    try {
      vi.stubEnv('HOMEWICK_DATA_PROXY', `http://127.0.0.1:${(relay.address() as { port: number }).port}`);
      await expect(dataFetch('https://api.met.no/weatherapi/locationforecast/2.0/complete?lat=51.45&lon=-2.59')).rejects.toThrow(/refused the connection \(HTTP 403\)/);
      await expect(dataFetch('https://www.gov.uk/bank-holidays.json')).rejects.toThrow(/HTTP 403/);
      expect(seen).toEqual(['api.met.no:443', 'www.gov.uk:443']);
    } finally {
      relay.close();
    }
  });
});
