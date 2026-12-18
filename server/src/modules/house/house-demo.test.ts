/**
 * The emergency page in a public demo: the server says the numbers are examples, and a real
 * household's page carries no such flag (so the web app keeps its call links there).
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { HouseEmergencyInfo } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../test/helpers.js';

let t: TestApp;
afterEach(async () => {
  await t.close();
});

describe('emergency page in demo mode', () => {
  it('is marked as a demo for the signed-in person (a demo takes no new members or displays)', async () => {
    t = await createTestApp({ config: { demo: true } });
    const res = await t.app.inject({ method: 'GET', url: '/api/house/emergency', headers: { cookie: t.cookie } });
    expect(res.statusCode).toBe(200);
    expect((res.json() as HouseEmergencyInfo).demo).toBe(true);
  });

  it('is not marked in a real household', async () => {
    t = await createTestApp();
    const child = await t.addMember({ name: 'Maya', role: 'child' });
    for (const cookie of [t.cookie, child.cookie]) {
      const res = await t.app.inject({ method: 'GET', url: '/api/house/emergency', headers: { cookie } });
      const body = res.json() as HouseEmergencyInfo;
      expect(body.demo).toBeUndefined();
      expect(body.numbers.length).toBeGreaterThan(0);
    }
  });
});
