import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppNotification, VehicleDetail } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { getRuntime } from '../../modules/notifications/service.js';
import { runDailyReminders } from '../../modules/renewals/index.js';
import { renewalsState } from '../../modules/renewals/state.js';
import { vehiclesState } from '../../modules/vehicles/state.js';

// A button on a reminder does what a route does, so it needs what that route needs: when Plus ends, records it made
// read-only stay that way from an old notification too.
const TODAY = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/London' });
const plusDays = (days: number): string => new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

let t: TestApp;
const feed = async () => (await t.api<AppNotification[]>('GET', '/api/notifications')).body;
const press = (id: string, action: string) => t.api('POST', '/api/notifications/act', { id, action });
const remind = async () => {
  await t.app.registry.sendDueReminders(new Date(`${TODAY}T10:00:00Z`));
  await getRuntime(t.app).idle();
};
const ok = async <T>(method: 'POST' | 'PATCH' | 'PUT', url: string, body: unknown): Promise<T> => {
  const res = await t.api<T>(method, url, body);
  expect(res.status, `${method} ${url}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
  return res.body;
};

beforeEach(async () => {
  t = await createTestApp();
  vehiclesState(t.app).fetch = vi.fn(async () => {
    throw new TypeError('network is off in tests');
  });
});
afterEach(() => t.close());

describe('buttons on reminders when Plus ends', () => {
  const cases: Record<string, { set: () => Promise<unknown>; now: () => Promise<unknown> }> = {
    'an upkeep job': {
      set: () => ok('POST', '/api/house/jobs', { templateKey: 'smoke-alarms', nextDue: plusDays(3), remindDaysBefore: [3] }),
      now: async () => (await t.api('GET', '/api/house/jobs')).body,
    },
    'a vehicle date': {
      set: () => ok('POST', '/api/vehicles', { nickname: 'Polestar', registration: 'ab12 cde', make: 'Polestar', model: '2', year: 2023, fuel: 'electric', taxDue: plusDays(3) }),
      // Only the dates: what a vehicle's running costs show also depends on the edition.
      now: async () => (await t.api<VehicleDetail[]>('GET', '/api/vehicles')).body.map((v) => v.keyDates),
    },
    'a vet visit': {
      set: async () => {
        const pet = await ok<{ id: string }>('POST', '/api/pets', { name: 'Biscuit', species: 'dog' });
        await ok('POST', `/api/pets/${pet.id}/appointments`, { title: 'Check-up', kind: 'vet', date: TODAY });
      },
      now: async () => (await t.api('GET', '/api/pets')).body,
    },
  };
  for (const [name, c] of Object.entries(cases)) {
    it(`${name}: no button, and an old one changes nothing`, async () => {
      await c.set();
      await remind();
      const mine = (await feed()).find((n) => n.actions?.includes('done'))!;
      expect(mine, 'a reminder with a Done button').toBeDefined();
      const before = await c.now();
      t.app.entitlements.removeLicences();
      expect((await feed()).find((n) => n.id === mine.id)!.actions).toBeUndefined();
      expect((await press(mine.id, 'done')).status).toBe(409);
      expect(await c.now()).toEqual(before);
    });
  }

  it('a renewal keeps its button: renewals are part of Free', async () => {
    await ok('POST', '/api/renewals', { kind: 'broadband', title: 'Broadband', renewalDate: plusDays(3), remindDaysBefore: [3] });
    t.app.entitlements.removeLicences();
    renewalsState(t.app).now = () => new Date(`${TODAY}T10:00:00.000Z`);
    await runDailyReminders(t.app);
    await getRuntime(t.app).idle();
    const mine = (await feed()).find((n) => n.actions?.includes('renewed'))!;
    expect((await press(mine.id, 'renewed')).body.result).toBe('done');
  });

  it('the areas that answer for their own notifications only stand in for routes that are Free', () => {
    const audit = JSON.parse(fs.readFileSync(new URL('../../../../docs/licensing/route-audit.json', import.meta.url), 'utf8')) as { routes: Record<string, string> };
    for (const route of [
      'POST /api/chores/:id/complete',
      'PATCH /api/lists/:id/items/:itemId',
      'POST /api/bins/out',
      'POST /api/medicines/:id/log',
      'POST /api/pets/meals/:mealId/fed',
      'POST /api/pets/medications/:medId/given',
      'POST /api/renewals/:id/renewed',
    ]) {
      expect(audit.routes[route], route).toBe('Free');
    }
  });
});
