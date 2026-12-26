import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterEach, beforeAll, afterAll, describe, expect, it, vi } from 'vitest';
import { isPrivateAddress, OutboundBlockedError, outboundRequest, pinnedLookup, resolveChecked, setOutboundTransport } from './outbound.js';

/** What `new URL` makes of the odd ways of writing an address, which is what the checks are given. */
const hostOfUrl = (raw: string) => new URL(raw).hostname.replace(/^\[|\]$/g, '');

describe('the address classifier', () => {
  it.each([
    '0.0.0.0',
    '0.1.2.3',
    '10.0.0.1',
    '10.255.255.255',
    '100.64.0.1', // carrier-grade NAT
    '100.127.255.254',
    '127.0.0.1',
    '127.255.255.255',
    '169.254.169.254', // cloud metadata
    '172.16.0.1',
    '172.31.255.255',
    '192.0.0.1',
    '192.0.2.1',
    '192.168.0.1',
    '192.168.255.255',
    '198.18.0.1',
    '198.19.255.255',
    '198.51.100.7',
    '203.0.113.9',
    '224.0.0.1',
    '239.255.255.250',
    '240.0.0.1',
    '255.255.255.255',
    '::',
    '::1',
    '0:0:0:0:0:0:0:1',
    'fe80::1', // link-local
    'fe80::abcd:1%eth0',
    'fec0::1', // site-local
    'fc00::1', // unique local
    'fd12:3456:789a::1',
    'ff02::1', // multicast
    '::ffff:127.0.0.1', // IPv4-mapped
    '::ffff:7f00:1',
    '::ffff:10.0.0.1',
    '::ffff:8.8.8.8', // mapped addresses are never an ordinary public answer
    '::127.0.0.1', // IPv4-compatible
    '::ffff:0:7f00:1', // SIIT
    '64:ff9b::7f00:1', // NAT64
    '64:ff9b::a9fe:a9fe', // NAT64 of the metadata address
    '64:ff9b::c0a8:101',
    '64:ff9b:1::1', // local-use NAT64
    '2002:c0a8:101::1', // 6to4 of 192.168.1.1
    '2002:7f00:1::1',
    '2001:db8::1', // documentation
    '2001::1', // Teredo
    '3fff::1', // documentation
    'not-an-ip',
    '',
    '256.1.1.1',
    '1.2.3',
    '[::1]',
  ])('treats %s as private', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each([
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '100.63.255.255',
    '100.128.0.1',
    '169.253.1.1',
    '192.169.0.1',
    '198.17.0.1',
    '223.255.255.255',
    '2606:4700:4700::1111',
    '2a00:1450:4009:81a::200e',
    '2001:4860:4860::8888',
    '2620:fe::fe',
  ])('treats %s as public', (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });

  it('judges addresses as the URL parser writes them (decimal, octal, hex and short forms)', () => {
    for (const raw of ['http://2130706433/', 'http://0x7f.1/', 'http://017700000001/', 'http://127.1/', 'http://0/', 'http://[::ffff:7f00:1]/', 'http://[::ffff:127.0.0.1]/', 'http://[0:0:0:0:0:ffff:a00:1]/', 'http://3232235777/']) {
      expect(isPrivateAddress(hostOfUrl(raw)), raw).toBe(true);
    }
    expect(isPrivateAddress(hostOfUrl('http://134744072/'))).toBe(false); // 8.8.8.8 as one number
  });
});

describe('giving up while a name is still being looked up', () => {
  it('rejects as soon as the signal aborts, however slow the name server is', async () => {
    const never = () => new Promise<never>(() => undefined);
    const give = new AbortController();
    setTimeout(() => give.abort(), 20);
    await expect(outboundRequest(new URL('https://slow.example/'), { resolver: never, signal: give.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(outboundRequest(new URL('https://slow.example/'), { resolver: never, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
  }, 5_000);
});

describe('resolving and pinning', () => {
  it('refuses a name when any answer is private, and a name that does not resolve', async () => {
    await expect(resolveChecked('mixed.test', { resolver: async () => [{ address: '93.184.216.34' }, { address: '10.0.0.5' }] })).rejects.toMatchObject({ kind: 'private' });
    await expect(resolveChecked('nothing.test', { resolver: async () => [] })).rejects.toMatchObject({ kind: 'unresolved' });
    await expect(
      resolveChecked('gone.test', {
        resolver: async () => {
          throw new Error('ENOTFOUND');
        },
      }),
    ).rejects.toBeInstanceOf(OutboundBlockedError);
    await expect(resolveChecked('127.0.0.1')).rejects.toMatchObject({ kind: 'private' });
    await expect(resolveChecked('[::1]')).rejects.toMatchObject({ kind: 'private' });
    expect(await resolveChecked('93.184.216.34')).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('hands the socket only the addresses that were checked', async () => {
    const lookup = pinnedLookup([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700:4700::1111', family: 6 },
    ]);
    const ask = (options: object) => new Promise<unknown>((resolve) => lookup('anything.test', options as never, (...args: unknown[]) => resolve(args)));
    expect(await ask({})).toEqual([null, '93.184.216.34', 4]);
    expect(await ask({ all: true })).toEqual([null, [{ address: '93.184.216.34', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]]);
    expect(await ask({ family: 6 })).toEqual([null, '2606:4700:4700::1111', 6]);
  });

  describe('against a real server', () => {
    let server: http.Server;
    let port: number;
    const seen: { host: string | undefined; url: string | undefined }[] = [];
    beforeAll(async () => {
      server = http.createServer((req, res) => {
        seen.push({ host: req.headers.host, url: req.url });
        if (req.url === '/gzip') {
          res.writeHead(200, { 'content-type': 'text/plain', 'content-encoding': 'gzip' });
          return res.end(zlib.gzipSync('hello from the far end'));
        }
        if (req.url === '/redirect') {
          res.writeHead(302, { location: 'http://elsewhere.test/' });
          return res.end();
        }
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = (server.address() as AddressInfo).port;
    });
    afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));
    afterEach(() => {
      seen.length = 0;
      setOutboundTransport(null);
    });

    it('connects to the first answer and never asks the name again', async () => {
      // A name that answers the loopback address the first time and a private LAN address after that.
      const resolver = vi.fn().mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }]).mockResolvedValue([{ address: '10.9.9.9', family: 4 }]);
      const res = await outboundRequest(new URL(`http://flip.test:${port}/first`), { allowPrivate: true, resolver });
      expect(await res.text()).toBe('ok');
      expect(seen).toEqual([{ host: `flip.test:${port}`, url: '/first' }]);
      expect(resolver).toHaveBeenCalledTimes(1);
    });

    it('does not connect at all when the first answer is private and private addresses are not allowed', async () => {
      const resolver = vi.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
      await expect(outboundRequest(new URL(`http://rebind.test:${port}/`), { resolver })).rejects.toMatchObject({ kind: 'private' });
      expect(seen).toEqual([]);
      await expect(outboundRequest(new URL(`http://127.0.0.1:${port}/`))).rejects.toBeInstanceOf(OutboundBlockedError);
      expect(seen).toEqual([]);
    });

    it('reads compressed answers and hands redirects back without following them', async () => {
      const resolver = async () => [{ address: '127.0.0.1', family: 4 }];
      const zipped = await outboundRequest(new URL(`http://flip.test:${port}/gzip`), { allowPrivate: true, resolver });
      expect(await zipped.text()).toBe('hello from the far end');
      const moved = await outboundRequest(new URL(`http://flip.test:${port}/redirect`), { allowPrivate: true, resolver });
      expect(moved.status).toBe(302);
      expect(moved.headers.get('location')).toBe('http://elsewhere.test/');
      expect(seen.map((s) => s.url)).toEqual(['/gzip', '/redirect']);
    });

    it('stops a request when its signal fires', async () => {
      const slow = http.createServer(() => undefined);
      await new Promise<void>((resolve) => slow.listen(0, '127.0.0.1', resolve));
      try {
        const p = (slow.address() as AddressInfo).port;
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 50);
        await expect(outboundRequest(new URL(`http://127.0.0.1:${p}/`), { allowPrivate: true, signal: controller.signal })).rejects.toThrow();
      } finally {
        slow.closeAllConnections();
        await new Promise<void>((resolve) => slow.close(() => resolve()));
      }
    });
  });
});

describe('an answer that can’t be used', () => {
  /** A server that answers every request with exactly this status line. */
  async function answering(status: string, run: (url: URL) => Promise<void>): Promise<void> {
    const server = net.createServer((socket) => {
      socket.on('error', () => undefined);
      socket.once('data', () => socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\n\r\n`));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await run(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`));
    } finally {
      server.close();
    }
  }

  it.each(['099 Low', '101 Switching Protocols', '101 Switching Protocols\r\nUpgrade: h2c\r\nConnection: upgrade', '600 High', '999 High'])(
    'is a failed request: %s',
    async (status) => {
      await answering(status, async (url) => {
        await expect(outboundRequest(url, { allowPrivate: true, signal: AbortSignal.timeout(3_000) })).rejects.toThrow(/can't be used \(HTTP \d+\)/);
      });
    },
  );

  it('keeps every status from 200 to 599', async () => {
    for (const status of [200, 299, 599]) {
      await answering(`${status} Fine`, async (url) => {
        expect((await outboundRequest(url, { allowPrivate: true })).status).toBe(status);
      });
    }
  });

  it('is a failed request from fetch too', async () => {
    vi.stubEnv('NODE_USE_ENV_PROXY', '1');
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:9');
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 999, body: null } as Response);
    try {
      const resolver = async () => Promise.reject(new Error('no DNS here'));
      await expect(outboundRequest(new URL('https://calendar.example.com/x'), { resolver })).rejects.toThrow(/HTTP 999/);
    } finally {
      fetched.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('leaves a name that does not resolve to the proxy only when the proxy would carry it', async () => {
    vi.stubEnv('NODE_USE_ENV_PROXY', '1');
    vi.stubEnv('HTTPS_PROXY', 'http://127.0.0.1:9');
    vi.stubEnv('https_proxy', '');
    for (const name of ['HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy']) vi.stubEnv(name, '');
    const fetched = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ status: 200, body: null } as Response);
    try {
      const resolver = async () => Promise.reject(new Error('no DNS here'));
      const ask = (url: string) => outboundRequest(new URL(url), { resolver });
      const unresolved = { name: 'OutboundBlockedError', kind: 'unresolved' };
      // No proxy for plain http: the connection would be made from here.
      await expect(ask('http://calendar.example.com/x')).rejects.toMatchObject(unresolved);
      expect((await ask('https://calendar.example.com/x')).status).toBe(200);
      vi.stubEnv('HTTP_PROXY', 'http://127.0.0.1:9');
      expect((await ask('http://calendar.example.com/x')).status).toBe(200);
      // Named in NO_PROXY: connected to directly, so the address has to be checked here.
      for (const list of ['*', 'localhost, calendar.example.com', '.example.com', '*.example.com:443']) {
        vi.stubEnv('NO_PROXY', list);
        await expect(ask('https://calendar.example.com/x'), list).rejects.toMatchObject(unresolved);
      }
      expect(fetched).toHaveBeenCalledTimes(2);
    } finally {
      fetched.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('a request whose time had already run out fails, and nothing else happens', async () => {
    await answering('200 OK', async (url) => {
      await expect(outboundRequest(url, { allowPrivate: true, signal: AbortSignal.abort() })).rejects.toMatchObject({ name: 'AbortError' });
      // Long enough for a late error from the dropped request to be raised.
      await new Promise((resolve) => setTimeout(resolve, 100));
    });
  });
});
