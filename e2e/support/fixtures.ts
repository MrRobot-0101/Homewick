import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { startGateway, type Gateway } from './gateway.ts';
import { startServer, type TestServer } from './server.ts';

export interface Device {
  context: BrowserContext;
  page: Page;
}

export interface DeviceOptions {
  /** A tall screen, as a wall display has. */
  portrait?: boolean;
  /** The time zone the device itself is set to (London unless a test is about a device set wrongly). */
  timezoneId?: string;
  /** A touch screen. */
  touch?: boolean;
  /** Reach the server through this gateway rather than directly. */
  through?: Gateway;
  /** Let the app install its service worker, as it does in real use. Its own requests are then not seen by the guard below; the page's still are. */
  serviceWorker?: boolean;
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
  /** A reverse proxy in front of the server that can be told to fail. */
  gateway: Gateway;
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
  /** Let an admin restore a backup from Settings (see ServerOptions). */
  restoreInApp: boolean;
  /** The server can be told to send today's chore reminders (support/serve.ts). Off for almost every test. */
  reminders: boolean;
  /** More server settings, as .env would give them (see ServerOptions). */
  serverEnv: Record<string, string>;
}

const local = (url: string, origins: string[]) => {
  if (url.startsWith('data:') || url.startsWith('blob:') || url === 'about:blank') return true;
  try {
    return origins.includes(new URL(url).origin);
  } catch {
    return false;
  }
};

export const test = base.extend<Fixtures & Options>({
  expectedRefusals: [[], { option: true }],
  reminders: [false, { option: true }],
  restoreInApp: [false, { option: true }],
  serverEnv: [{}, { option: true }],

  server: async ({ expectedRefusals, restoreInApp, reminders, serverEnv }, use) => {
    const server = await startServer({ restoreInApp, reminders, env: serverEnv });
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

  gateway: async ({ server }, use) => {
    const gateway = await startGateway(server);
    try {
      await use(gateway);
    } finally {
      await gateway.stop();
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
        baseURL: options.through?.url ?? server.url,
        locale: 'en-GB',
        timezoneId: options.timezoneId ?? 'Europe/London',
        // The service worker would cache and answer requests out of sight of the guard below.
        serviceWorkers: (options.serviceWorker || options.serviceWorkers) ? 'allow' : 'block',
        hasTouch: options.touch ?? false,
        ...(options.portrait ? { viewport: { width: 1080, height: 1920 } } : {}),
      });
      opened.push(context);
      if (options.notifications) await context.grantPermissions(['notifications'], { origin: server.url });
      // Only the test server may be reached. Anything else is recorded (the test then fails) and refused.
      const origins = [server.url, ...(options.through ? [options.through.url] : [])];
      if (options.serviceWorker) {
        // Intercepting requests would keep the service worker from answering them, so these are only recorded.
        context.on('request', (request) => {
          if (!local(request.url(), origins)) strayRequests.push(request.url());
        });
      } else {
        await context.route('**/*', (route) => {
          const url = route.request().url();
          if (local(url, origins)) return route.continue();
          strayRequests.push(url);
          return route.abort('blockedbyclient');
        });
      }
      const page = await context.newPage();
      return { context, page };
    });
    await Promise.all(opened.map((c) => c.close()));
  },
});

export { expect };
