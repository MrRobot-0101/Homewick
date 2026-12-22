import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { startServer, type TestServer } from './server.ts';

export interface Device {
  context: BrowserContext;
  page: Page;
}

export interface DeviceOptions {
  /** A tall screen, as a wall display has. */
  portrait?: boolean;
  /**
   * Let the app's service worker run (it is blocked by default, because it answers requests out of sight of the guard
   * below). The guard still covers it: see the note in the README.
   */
  serviceWorkers?: boolean;
  /** Allow this device to show notifications (the browser's permission, as if the person had tapped Allow). */
  notifications?: boolean;
}

interface Fixtures {
  /** A fresh Homewick server with an empty data folder, stopped and deleted after the test. */
  server: TestServer;
  /** A new browser profile (cookies and storage of its own), like another phone or computer. */
  newDevice: (options?: DeviceOptions) => Promise<Device>;
  /** Addresses the browser asked for that are not the test server. Any at all fails the test. */
  strayRequests: string[];
}

interface Options {
  /**
   * Other machines the server is expected to try to reach, and be refused, during the test. Empty for almost every
   * test. A test of what people see when an outside service is down names that service here with `test.use`.
   */
  expectedRefusals: string[];
  /** The server can be told to send today's chore reminders (support/serve.ts). Off for almost every test. */
  reminders: boolean;
}

const local = (url: string, server: TestServer) => {
  if (url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') return true;
  try {
    return new URL(url).origin === server.url;
  } catch {
    return false;
  }
};

export const test = base.extend<Fixtures & Options>({
  expectedRefusals: [[], { option: true }],
  reminders: [false, { option: true }],

  server: async ({ expectedRefusals, reminders }, use) => {
    const server = await startServer({ reminders });
    try {
      await use(server);
      // The server must not have tried to reach the internet either (support/no-outbound.mjs refuses it and logs it),
      // apart from the machines a test said it expects to be refused.
      const refused = [...new Set(server.blockedOutbound())].sort();
      expect(refused, 'the server tried to connect to another machine').toEqual([...expectedRefusals].sort());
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
        // Blocked unless the test is about the service worker: it would cache and answer requests out of sight of the guard below.
        serviceWorkers: options.serviceWorkers ? 'allow' : 'block',
        ...(options.portrait ? { viewport: { width: 1080, height: 1920 } } : {}),
      });
      opened.push(context);
      if (options.notifications) await context.grantPermissions(['notifications'], { origin: server.url });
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
