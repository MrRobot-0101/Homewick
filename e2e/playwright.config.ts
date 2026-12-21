import { defineConfig } from '@playwright/test';

/**
 * Browser tests for Homewick. Each test starts its own server on a free port with an empty temporary data folder
 * (see support/server.ts), so tests share nothing and can run in any order.
 *
 * Run from the repository root:  npm run build && npm run test:e2e
 *
 * PLAYWRIGHT_CHROMIUM_PATH: use this Chromium (or Chrome) instead of the one Playwright installed.
 * E2E_WORKERS: how many tests run at once (default 2).
 */
export default defineConfig({
  testDir: './tests',
  outputDir: './test-results',
  fullyParallel: true,
  workers: Number(process.env.E2E_WORKERS) || 2,
  retries: 0,
  // A test starts a server (a few seconds) and then drives the app, so allow more than the 30 s default.
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    trace: 'off',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 15_000,
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {},
  },
});
