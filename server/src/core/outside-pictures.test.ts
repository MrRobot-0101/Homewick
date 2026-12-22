/** The household setting that hides event and deal pictures, which load straight from outside websites. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdSettings } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';

describe('hiding pictures from outside websites', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const read = async (cookie = t.cookie) => {
    const res = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } });
    expect(res.statusCode).toBe(200);
    return res.json() as HouseholdSettings;
  };

  it('is off until an admin chooses, then kept when something else is saved', async () => {
    expect((await read()).hideOutsidePictures).toBe(false);
    const saved = await t.api<HouseholdSettings>('PATCH', '/api/settings', { hideOutsidePictures: true });
    expect(saved.status).toBe(200);
    expect(saved.body.hideOutsidePictures).toBe(true);
    await t.api('PATCH', '/api/settings', { units: 'imperial' });
    expect((await read()).hideOutsidePictures).toBe(true);
    await t.api('PATCH', '/api/settings', { hideOutsidePictures: false });
    expect((await read()).hideOutsidePictures).toBe(false);
  });

  it('refuses anything but on or off', async () => {
    for (const bad of ['yes', 1, null]) expect((await t.api('PATCH', '/api/settings', { hideOutsidePictures: bad })).status, String(bad)).toBe(400);
    expect((await read()).hideOutsidePictures).toBe(false);
  });

  it('always tells a wall display to hide them, whatever the household chose', async () => {
    const display = await t.pairDisplay('Kitchen');
    expect((await read()).hideOutsidePictures).toBe(false);
    expect((await read(display.cookie)).hideOutsidePictures).toBe(true);
  });
});
