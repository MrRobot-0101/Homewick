import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { startServer, type TestServer } from './server.ts';

export interface Device {
  context: BrowserContext;
  page: Page;
}

export interface DeviceOptions {
  /** A tall screen, as a wall display has. */
  portrait?: boolean;
}

interface Fixtures {
  /** A fresh Homewick server with an empty data folder, stopped and deleted after the test. */
  server: TestServer;
  /** A new browser profile (cookies and storage of its own), like another phone or computer. */
  newDevice: (options?: DeviceOptions) => Promise<Device>;
  /** Addresses the browser asked for that are not the test server. Any at all fails the test. */
  strayRequests: string[];
}

const local = (url: string, server: TestServer) => {
  if (url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') return true;
  try {
    return new URL(url).origin === server.url;
  } catch {
    return false;
  }
};

export const test = base.extend<Fixtures>({
  server: async ({}, use) => {
    const server = await startServer();
    try {
      await use(server);
      // The server must not have tried to reach the internet either (support/no-outbound.mjs refuses it and logs it).
      expect(server.blockedOutbound(), 'the server tried to connect to another machine').toEqual([]);
    } finally {
      await server.stop();
    }
  },

  strayRequests: async ({}, use) => {
    const seen: string[] = [];
    await use(seen);
    expect(seen, 'the browser asked for an address that is not the test server').toEqual([]);
  },

  newDevice: async ({ browser, server, strayRequests }, use) => {
    const opened: BrowserContext[] = [];
    await use(async (options = {}) => {
      const context = await browser.newContext({
        baseURL: server.url,
        locale: 'en-GB',
        timezoneId: 'Europe/London',
        // The service worker would cache and answer requests out of sight of the guard below.
        serviceWorkers: 'block',
        ...(options.portrait ? { viewport: { width: 1080, height: 1920 } } : {}),
      });
      opened.push(context);
      // Only the test server may be reached. Anything else is recorded (the test then fails) and refused.
      await context.route('**/*', (route) => {
        const url = route.request().url();
        if (local(url, server)) return route.continue();
        strayRequests.push(url);
        return route.abort('blockedbyclient');
      });
      const page = await context.newPage();
      return { context, page };
    });
    await Promise.all(opened.map((c) => c.close()));
  },
});

export { expect };
