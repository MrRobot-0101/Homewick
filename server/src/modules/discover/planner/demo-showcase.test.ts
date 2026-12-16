/**
 * The public demo's Plan my day samples: fixed, the same for every visitor, never learned from visitors,
 * and never on a wall display.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ProactiveSuggestion, TasteProfile } from '@homewick/shared';
import { createTestApp, type TestApp } from '../../../test/helpers.js';
import { pauseDemoGuard } from '../../../core/demo-guard.js';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ config: { demo: true } });
});
afterAll(async () => t.close());

describe('demo showcase', () => {
  it('shows fixed sample topics and learns nothing', async () => {
    await t.api('POST', '/api/discover/taste/saved', { categories: ['museum'] });
    const p = (await t.api('GET', '/api/discover/taste')).body as TasteProfile;
    expect(p.sample).toBe(true);
    expect(p.learning).toBe(false);
    expect(p.inferred.map((x) => x.topic)).toEqual(['animals', 'walk', 'museum']);
    expect(t.app.db.prepare('SELECT COUNT(*) AS n FROM planner_signals').get()).toEqual({ n: 0 });
  });

  it('shows one sample suggestion until someone answers it, and never on a wall display', async () => {
    const s = (await t.api('GET', '/api/discover/proactive')).body as ProactiveSuggestion;
    expect(s).toMatchObject({ kind: 'weekend', title: 'Saturday looks free' });
    expect(s.id).toMatch(/^demo-\d{4}-\d{2}-\d{2}$/);
    const shown = (await t.api('POST', `/api/discover/proactive/${s.id}`, { action: 'cheaper' })).body as { request: { date: string; modes: string[] } };
    expect(shown.request).toMatchObject({ date: s.id.slice(5), modes: ['on-a-budget'] });
    expect((await t.api('GET', '/api/discover/proactive')).body).toBeNull();
    // Pairing a display is one of the things a demo visitor cannot do; the test sets one up as the seed would.
    const resume = pauseDemoGuard(t.app);
    const display = (await t.pairDisplay('Hall')).cookie;
    resume();
    expect((await t.app.inject({ method: 'GET', url: '/api/discover/proactive', headers: { cookie: display } })).statusCode).toBe(403);
  });
});
