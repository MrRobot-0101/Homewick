import { describe, expect, it } from 'vitest';

describe('the maps proxy path in the outbound helper', () => {
  it('refuses what cannot be checked before the proxy resolves it', async () => {
    const { outboundRequest, OutboundBlockedError } = await import('./outbound.js');
    const proxy = 'http://127.0.0.1:9';
    for (const target of ['https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://localhost/x', 'https://intranet/x', 'https://nas.local/x', 'http://nominatim.openstreetmap.org/x']) {
      await expect(outboundRequest(new URL(target), { proxy }), target).rejects.toBeInstanceOf(OutboundBlockedError);
    }
  });

  it('tunnels with CONNECT to the host and port asked for, and reports a refusal', async () => {
    const http = await import('node:http');
    const { outboundRequest } = await import('./outbound.js');
    const seen: string[] = [];
    const server = http.createServer();
    server.on('connect', (req, socket) => {
      seen.push(req.url ?? '');
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const port = (server.address() as { port: number }).port;
      await expect(outboundRequest(new URL('https://nominatim.openstreetmap.org/search?q=x'), { proxy: `http://127.0.0.1:${port}` })).rejects.toThrow(/refused the connection \(HTTP 403\)/);
      expect(seen).toEqual(['nominatim.openstreetmap.org:443']);
    } finally {
      server.close();
    }
  });

  it('sends the request itself through the tunnel, and checks the certificate at the far end', async () => {
    const http = await import('node:http');
    const tls = await import('node:tls');
    const dns = (await import('node:dns')).default;
    const { vi } = await import('vitest');
    const { outboundRequest } = await import('./outbound.js');
    const { FAKE_TLS_CERT, FAKE_TLS_KEY } = await import('../modules/smarthome/fake/tls.js');
    // A name no resolver knows: if the request left the tunnel and looked the host up itself, it would fail with ENOTFOUND.
    const host = 'fake-home-assistant.invalid';
    const lookups = vi.spyOn(dns, 'lookup');
    let handshakes = 0;
    const proxy = http.createServer();
    proxy.on('connect', (_req, socket) => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      // The far end of the tunnel: a TLS server whose certificate this computer has no reason to trust.
      const far = new tls.TLSSocket(socket, { isServer: true, key: FAKE_TLS_KEY, cert: FAKE_TLS_CERT });
      far.on('error', () => undefined);
      handshakes += 1;
    });
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    try {
      const port = (proxy.address() as { port: number }).port;
      const failure = await outboundRequest(new URL(`https://${host}/forecast`), { proxy: `http://127.0.0.1:${port}` }).then(
        () => null,
        (err: NodeJS.ErrnoException) => err,
      );
      expect(handshakes).toBe(1);
      // Refused because of the certificate it was shown through the tunnel: so it spoke to the far end, and checked it.
      expect(failure?.code).toMatch(/SELF_SIGNED|UNABLE_TO_VERIFY|CERT_/);
      expect(lookups.mock.calls.some((c) => c[0] === host)).toBe(false);
    } finally {
      lookups.mockRestore();
      proxy.close();
    }
  });
});
