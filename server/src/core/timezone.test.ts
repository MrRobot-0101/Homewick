import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HouseholdSettings } from '@homewick/shared';
import { buildApp } from '../app.js';
import { createTestApp, TEST_PIN, type TestApp } from '../test/helpers.js';
import { createSettingsStore } from './settings.js';

describe('the household time zone', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('refuses a zone this server does not know, and changes nothing else in the same save', async () => {
    const before = t.app.settings.get();
    const bad = await t.api('PATCH', '/api/settings', { timezone: 'Europe/Londno', householdName: 'Renamed', locationName: 'Bath' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('validation');
    expect(bad.body.message).toMatch(/time ?zone/i);
    const after = (await t.api<HouseholdSettings>('GET', '/api/settings')).body;
    expect(after.timezone).toBe('Europe/London');
    expect(after.householdName).toBe(before.householdName);
    expect(after.locationName).toBe(before.locationName);
    const row = t.app.db.prepare(`SELECT value FROM settings WHERE key = 'household'`).get() as { value: string };
    expect(JSON.parse(row.value).timezone).toBe('Europe/London');

    for (const timezone of ['', 'Not/AZone', '+01:00', 42, null]) {
      expect((await t.api('PATCH', '/api/settings', { timezone })).status, String(timezone)).toBe(400);
    }
  });

  it('accepts real zones, including aliases', async () => {
    for (const timezone of ['America/New_York', 'Asia/Kolkata', 'Asia/Calcutta', 'UTC', 'Europe/London']) {
      const ok = await t.api<HouseholdSettings>('PATCH', '/api/settings', { timezone });
      expect(ok.status, timezone).toBe(200);
      expect(ok.body.timezone).toBe(timezone);
    }
  });

  it('keeps working when a zone the server does not know was saved before, until an admin picks a real one', async () => {
    const row = t.app.db.prepare(`SELECT value FROM settings WHERE key = 'household'`).get() as { value: string };
    t.app.db.prepare(`UPDATE settings SET value = ? WHERE key = 'household'`).run(JSON.stringify({ ...JSON.parse(row.value), timezone: 'Europe/Londno' }));
    // A fresh read, as after a restart.
    t.app.settings.patch({});

    const statuses: Record<string, number> = {};
    for (const url of ['/api/events?from=2026-06-01&to=2026-06-07', '/api/discover/free-days', '/api/notifications/upcoming']) statuses[url] = (await t.api('GET', url)).status;
    expect(statuses).toEqual({ '/api/events?from=2026-06-01&to=2026-06-07': 200, '/api/discover/free-days': 200, '/api/notifications/upcoming': 200 });
    expect((await t.api<HouseholdSettings>('GET', '/api/settings')).body.timezone).toBe('Europe/London');

    // Said once in the server log, not on every read.
    const warn = vi.fn();
    const store = createSettingsStore(t.app.db, t.app.config, warn);
    expect(store.get().timezone).toBe('Europe/London');
    store.patch({ householdName: 'Still broken' });
    expect(store.get().timezone).toBe('Europe/London');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('Europe/Londno');

    // The way out: saving a real zone (other changes in the same save are kept too).
    const fixed = await t.api<HouseholdSettings>('PATCH', '/api/settings', { timezone: 'Europe/Paris', householdName: 'Fixed' });
    expect(fixed.status).toBe(200);
    expect(fixed.body.timezone).toBe('Europe/Paris');
    expect(t.app.settings.get().householdName).toBe('Fixed');
  });
});

describe('first-run setup', () => {
  it('refuses a time zone this server does not know', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hearth-tz-'));
    const app = await buildApp({ dbFile: ':memory:', dataDir, disableJobs: true, webDist: path.join(dataDir, 'none') });
    try {
      const payload = (timezone: string) => ({ householdName: 'H', member: { name: 'Pat', pin: TEST_PIN }, timezone });
      const bad = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: payload('Europe/Londno') });
      expect(bad.statusCode).toBe(400);
      expect(bad.json().message).toMatch(/time ?zone/i);
      // Nothing was set up: the household can still be set up properly.
      expect((app.db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n).toBe(0);
      const ok = await app.inject({ method: 'POST', url: '/api/auth/setup', payload: payload('America/Chicago') });
      expect(ok.statusCode).toBe(200);
      expect(app.settings.get().timezone).toBe('America/Chicago');
    } finally {
      await app.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
