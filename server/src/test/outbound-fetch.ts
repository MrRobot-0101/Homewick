import { setOutboundTransport } from '../core/outbound.js';

/**
 * Make the guarded outbound request (core/outbound.ts) send what a test has put in place of `fetch`, so a
 * test that stubs `fetch` still decides what "the server" answers. The address checks run as usual.
 * Call it once at the top of a test file; the stub is looked up at call time.
 */
export function routeOutboundThroughFetch(): void {
  setOutboundTransport((url, init) =>
    globalThis.fetch(url.toString(), { method: init.method ?? 'GET', headers: init.headers, body: init.body, signal: init.signal, redirect: 'manual' }),
  );
}
