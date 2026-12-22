import https from 'node:https';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { FAKE_SHORT_TLS_CERT, FAKE_SHORT_TLS_KEY } from './fake/tls.js';
import { isCertificateError, testHaConnection } from './ha.js';

describe('a Home Assistant certificate that is too weak', () => {
  it('a short key is named as a certificate problem, never as "could not reach that address"', async () => {
    // The lower security level only lets this pretend Home Assistant offer such a certificate; Homewick keeps its own.
    const server = https.createServer({ key: FAKE_SHORT_TLS_KEY, cert: FAKE_SHORT_TLS_CERT, ciphers: 'DEFAULT@SECLEVEL=0' }, (_req, res) => res.end('{}'));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const url = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
      expect(await testHaConnection(url, 'token')).toEqual({ ok: false, failure: 'untrusted_certificate' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });

  const failed = (message: string, code = 'UNSPECIFIED') => new TypeError('fetch failed', { cause: Object.assign(new Error(message), { code }) });

  it.each(['EE certificate key too weak', 'CA certificate key too weak', 'CA signature digest algorithm too weak'])('knows "%s"', (message) => {
    expect(isCertificateError(failed(message))).toBe(true);
  });

  it('leaves other failures alone', () => {
    expect(isCertificateError(failed('something else went wrong'))).toBe(false);
    expect(isCertificateError(failed('connect ECONNREFUSED 127.0.0.1:8123', 'ECONNREFUSED'))).toBe(false);
  });
});
