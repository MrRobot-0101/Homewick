/** Requests to a local or custom AI server: they go to the address that was checked, and nowhere else. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setOutboundTransport, type ResolvedAddress } from '../../../core/outbound.js';
import { isHouseholdAddress, providerFetch, readJson, sseEvents, type EndpointCheck, type ProviderRequest } from './endpoint.js';
import type { ProviderError } from './types.js';

const servers: http.Server[] = [];
afterEach(async () => {
  setOutboundTransport(null);
  vi.unstubAllGlobals();
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
});

/** A server on this computer; returns its port. */
async function serve(handler: http.RequestListener, host = '127.0.0.1'): Promise<number> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return (server.address() as AddressInfo).port;
}

const ask = (check: Partial<EndpointCheck> & { baseUrl: string }, over: Partial<ProviderRequest> = {}): Promise<Response> =>
  providerFetch({ check: { kind: 'custom', location: 'local', ...check }, path: '/models', method: 'GET', headers: {}, timeoutMs: 5000, secrets: [], ...over });
const failure = (p: Promise<unknown>): Promise<ProviderError> => p.then(() => Promise.reject(new Error('it was allowed')), (e: ProviderError) => e);

describe('the address a request goes to', () => {
  it('is the one that was checked: the name is looked up once and never again', async () => {
    const seen: (string | undefined)[] = [];
    const port = await serve((req, res) => {
      seen.push(req.headers.host);
      res.end('{"ok":true}');
    });
    // A name whose answer changes after the check: at home first, then the cloud metadata address.
    const answers = [['127.0.0.1'], ['169.254.169.254']];
    const resolve = vi.fn(async () => answers.shift() ?? ['169.254.169.254']);
    const res = await ask({ baseUrl: `http://models.example.test:${port}/v1`, resolve });
    expect(await readJson(res, [])).toEqual({ ok: true });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([`models.example.test:${port}`]); // the server is still asked for by its name
  });

  it('is checked again for every request, not carried over from an open connection', async () => {
    let hits = 0;
    const port = await serve((_req, res) => {
      hits++;
      res.end('{}');
    });
    const answers = [['127.0.0.1'], ['169.254.169.254']];
    const check = { baseUrl: `http://models.example.test:${port}/v1`, resolve: async () => answers.shift()! };
    await readJson(await ask(check), []);
    expect((await failure(ask(check))).code).toBe('unsafe_endpoint');
    expect(hits).toBe(1);
  });

  it('is pinned for a custom cloud service too', async () => {
    const sent: { url: string; pinned: ResolvedAddress[] | null }[] = [];
    setOutboundTransport(async (url, _init, pinned) => {
      sent.push({ url: url.toString(), pinned });
      return new Response('{}');
    });
    await ask({ location: 'cloud', baseUrl: 'https://api.example.test/v1', resolve: async () => ['93.184.216.34'] });
    expect(sent).toEqual([{ url: 'https://api.example.test/v1/models', pinned: [{ address: '93.184.216.34', family: 4 }] }]);
    // Any private answer refuses the lot.
    expect((await failure(ask({ location: 'cloud', baseUrl: 'https://api.example.test/v1', resolve: async () => ['93.184.216.34', '10.0.0.5'] }))).code).toBe('unsafe_endpoint');
    expect(sent).toHaveLength(1);
  });

  it.each([
    ['cloud metadata', ['169.254.169.254']],
    ['a home address together with cloud metadata', ['192.168.1.20', '169.254.169.254']],
    ['a home address together with a public one', ['192.168.1.20', '93.184.216.34']],
    ['a link-local IPv6 address', ['fe80::1']],
    ['cloud metadata inside a private IPv6 range', ['fd00:ec2::254']],
    ['cloud metadata inside the 100.64.0.0/10 range', ['100.100.100.200']],
    ['"this network"', ['0.0.0.0']],
  ])('is never %s for a local server', async (_label, answers) => {
    const sent = vi.fn(async () => new Response('{}'));
    setOutboundTransport(sent);
    vi.stubGlobal('fetch', sent);
    expect((await failure(ask({ baseUrl: 'http://models.example.test:11434/v1', resolve: async () => answers }))).code).toBe('unsafe_endpoint');
    expect(sent).not.toHaveBeenCalled();
  });

  it.each([
    ['http://host.docker.internal:11434/v1', '172.17.0.1'],
    ['http://ollama.local:11434/v1', '192.168.1.20'],
    ['http://ai-box:1234/v1', '10.0.0.4'],
    ['http://box.tailnet.example.test/v1', '100.101.102.103'],
    ['https://models.home.example.test/v1', 'fd12:3456::20'],
    ['http://192.168.1.20:11434/v1', '192.168.1.20'],
    ['http://[fd12:3456::20]:11434/v1', 'fd12:3456::20'],
  ])('still reaches %s', async (baseUrl, address) => {
    const pinnedTo: (string[] | undefined)[] = [];
    setOutboundTransport(async (_url, _init, pinned) => {
      pinnedTo.push(pinned?.map((a) => a.address));
      return new Response('{}');
    });
    expect((await ask({ baseUrl, resolve: async () => [address] })).status).toBe(200);
    expect(pinnedTo).toEqual([[address]]);
  });

  it('reaches a server on this computer by the name localhost', async () => {
    const port = await serve((_req, res) => res.end('{"on":"v4"}'));
    expect(await readJson(await ask({ baseUrl: `http://localhost:${port}/v1` }), [])).toEqual({ on: 'v4' });
  });

  it('is told who is asking: some firewalls refuse a request with no user agent', async () => {
    const seen: (string | undefined)[] = [];
    const port = await serve((req, res) => {
      seen.push(req.headers['user-agent']);
      res.end('{}');
    });
    await ask({ baseUrl: `http://127.0.0.1:${port}/v1` });
    setOutboundTransport(async (_url, init) => {
      seen.push(init.headers?.['user-agent']);
      return new Response('{}');
    });
    await ask({ location: 'cloud', baseUrl: 'https://api.example.test/v1', resolve: async () => ['93.184.216.34'] });
    expect(seen).toEqual(['Homewick (+https://homewick.app/)', 'Homewick (+https://homewick.app/)']);
  });

  it('knows the metadata addresses however they are written', () => {
    for (const ip of ['100.100.100.200', '::ffff:100.100.100.200', 'FD00:EC2::254', 'fd00:ec2::254%eth0', '169.254.169.254', '::ffff:169.254.169.254']) expect(isHouseholdAddress(ip), ip).toBe(false);
    for (const ip of ['100.100.100.201', 'fd00:ec2::253']) expect(isHouseholdAddress(ip), ip).toBe(true);
  });
});

describe('redirects, streams and waiting', () => {
  it('never follows a redirect, so the key goes nowhere else', async () => {
    let reached = false;
    const elsewhere = await serve((_req, res) => {
      reached = true;
      res.end('{}');
    });
    const port = await serve((_req, res) => {
      res.writeHead(307, { location: `http://127.0.0.1:${elsewhere}/v1/models` });
      res.end();
    });
    expect((await failure(ask({ baseUrl: `http://127.0.0.1:${port}/v1` }, { headers: { authorization: 'Bearer secret-key' } }))).code).toBe('unreachable');
    expect(reached).toBe(false);
  });

  it('passes on a streamed answer as it arrives', async () => {
    let finish = () => undefined as void;
    const port = await serve((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.parse(body).model}\n\n`);
        // The rest is only sent once the first part has been read.
        finish = () => void res.end('data: two\n\ndata: [DONE]\n\n');
      });
    });
    const res = await ask({ baseUrl: `http://localhost:${port}/v1` }, { method: 'POST', body: { model: 'one' } });
    const got: string[] = [];
    for await (const data of sseEvents(res)) {
      got.push(data);
      if (got.length === 1) finish();
    }
    expect(got).toEqual(['one', 'two', '[DONE]']);
  });

  it('reads only the start of an error answer', async () => {
    let parts = 0;
    let cancelled = false;
    setOutboundTransport(async () => {
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (parts++ < 2000) c.enqueue(new Uint8Array(4096).fill(120));
          else c.close();
        },
        cancel() {
          cancelled = true;
        },
      });
      return new Response(body, { status: 500 });
    });
    expect((await failure(ask({ baseUrl: 'http://192.168.1.20:11434/v1' }))).code).toBe('server');
    expect(parts).toBeLessThan(10);
    expect(cancelled).toBe(true);
  });

  it('puts events together however the pieces are cut', async () => {
    const bytes = new TextEncoder().encode('data: one\r\n\r\ndata: two\ndata: more\n\ndata: three\n\ndata: last');
    for (const size of [1, 2, 3, 5, bytes.length]) {
      let at = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(c) {
          if (at >= bytes.length) return c.close();
          c.enqueue(bytes.slice(at, (at += size)));
        },
      });
      const got: string[] = [];
      for await (const data of sseEvents(new Response(body))) got.push(data);
      expect(got, `pieces of ${size}`).toEqual(['one', 'two\nmore', 'three', 'last']);
    }
  });

  it('reads a long streamed event quickly', async () => {
    const piece = new TextEncoder().encode('x'.repeat(128));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent === 0) c.enqueue(new TextEncoder().encode('data: '));
        if (sent++ < 30_000) c.enqueue(piece);
        else {
          c.enqueue(new TextEncoder().encode('\n\n'));
          c.close();
        }
      },
    });
    const started = Date.now();
    const got: number[] = [];
    for await (const data of sseEvents(new Response(body))) got.push(data.length);
    expect(got).toEqual([30_000 * 128]);
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('stops part-way through a stream when the person stops it, and closes the connection', async () => {
    let closed: () => void;
    const gone = new Promise<void>((resolve) => (closed = resolve));
    const port = await serve((_req, res) => {
      res.on('close', () => closed());
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
    });
    const ctl = new AbortController();
    const res = await ask({ baseUrl: `http://127.0.0.1:${port}/v1` }, { signal: ctl.signal });
    const read = (async () => {
      for await (const _ of sseEvents(res)) ctl.abort();
    })();
    await expect(read).rejects.toThrow();
    await gone;
  });

  it('gives up after the time allowed, before an answer or part-way through one', async () => {
    const port = await serve((req, res) => {
      if (req.url === '/v1/silent') return;
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: one\n\n');
    });
    const baseUrl = `http://127.0.0.1:${port}/v1`;
    expect((await failure(ask({ baseUrl }, { path: '/silent', timeoutMs: 150 }))).code).toBe('timeout');
    const res = await ask({ baseUrl }, { timeoutMs: 150 });
    await expect(readJson(res, [])).rejects.toThrow();
  });

  it('says why a server could not be reached', async () => {
    const port = await serve(() => undefined);
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
    const err = await failure(ask({ baseUrl: `http://127.0.0.1:${port}/v1` }));
    expect(err.code).toBe('unreachable');
    expect(err.message).toContain('ECONNREFUSED');
  });
});
