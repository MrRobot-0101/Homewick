import { describe, expect, it, vi } from 'vitest';

// In the demo nothing may connect anywhere, loopback and private addresses included, whatever the caller allows.
vi.mock('./demo.js', async (importOriginal) => ({ ...(await importOriginal<typeof import('./demo.js')>()), networkGuardActive: () => true }));

const { outboundRequest } = await import('./outbound.js');
const { DemoNetworkBlockedError } = await import('./demo.js');

describe('outbound requests in the demo', () => {
  it('refuse loopback, private and public addresses alike', async () => {
    for (const url of ['http://127.0.0.1:4000/x', 'http://10.0.0.5/', 'https://example.org/', 'http://localhost/']) {
      await expect(outboundRequest(new URL(url), { allowPrivate: true })).rejects.toBeInstanceOf(DemoNetworkBlockedError);
    }
  });
});
