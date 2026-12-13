import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { OnboardingState } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';
import { displayCookie } from '../test/scenario-kit.js';

let t: TestApp;
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  await t.close();
});

const get = async () => (await t.api<OnboardingState>('GET', '/api/onboarding')).body;

describe('guided setup', () => {
  it('starts at the first step for a new household and resumes where it was left', async () => {
    let s = await get();
    expect(s.dismissed).toBe(false);
    expect(s.finished).toBe(false);
    expect(s.current).toBe('household');
    expect(s.steps.find((x) => x.id === 'household')?.hasData).toBe(true); // setup gave it a location

    s = (await t.api<OnboardingState>('PUT', '/api/onboarding', { step: 'household', state: 'done' })).body;
    // "Which parts to use" comes next, before the family is asked to fill anything in.
    expect(s.current).toBe('areas');
    expect(s.steps.map((x) => x.id).slice(0, 3)).toEqual(['household', 'areas', 'family']);
    s = (await t.api<OnboardingState>('PUT', '/api/onboarding', { step: 'areas', state: 'done' })).body;
    expect(s.current).toBe('family');
    s = (await t.api<OnboardingState>('PUT', '/api/onboarding', { step: 'family', state: 'skipped' })).body;
    expect(s.current).toBe('permissions');

    // A fresh look (another device, a reload) picks up at the same place.
    s = await get();
    expect(s.current).toBe('permissions');
    expect(s.steps.find((x) => x.id === 'family')?.state).toBe('skipped');

    // Going back to a skipped step.
    s = (await t.api<OnboardingState>('PUT', '/api/onboarding', { step: 'family', state: 'todo' })).body;
    expect(s.current).toBe('family');
  });

  it('finishes when every step is done or skipped, or when dismissed', async () => {
    for (const step of (await get()).steps) await t.api('PUT', '/api/onboarding', { step: step.id, state: 'skipped' });
    let s = await get();
    expect(s.current).toBeNull();
    expect(s.finished).toBe(true);
    await t.api('PUT', '/api/onboarding', { step: 'pets', state: 'todo' });
    expect((await get()).finished).toBe(false);
    s = (await t.api<OnboardingState>('PUT', '/api/onboarding', { dismissed: true })).body;
    expect(s.finished).toBe(true);
    expect(s.current).toBe('pets'); // still resumable from Settings
  });

  it('hides steps for areas that are switched off', async () => {
    t.app.settings.patch({ disabledModules: ['pets', 'vehicles'] });
    const ids = (await get()).steps.map((s) => s.id);
    expect(ids).not.toContain('pets');
    expect(ids).not.toContain('vehicles');
    expect(ids).toContain('areas');
  });

  it('shows hints from what the household already has', async () => {
    expect((await get()).steps.find((s) => s.id === 'family')?.hasData).toBe(false);
    await t.addMember({ name: 'Sam', role: 'adult' });
    expect((await get()).steps.find((s) => s.id === 'family')?.hasData).toBe(true);
  });

  it('a household already in use starts with the card dismissed', async () => {
    t.app.db.prepare('UPDATE members SET created_at = ?').run(new Date(Date.now() - 30 * 86_400_000).toISOString());
    const s = await get();
    expect(s.dismissed).toBe(true);
    expect(s.finished).toBe(true);
  });

  it('rejects nonsense and is admin-only', async () => {
    expect((await t.api('PUT', '/api/onboarding', { step: 'spaceship', state: 'done' })).status).toBe(400);
    expect((await t.api('PUT', '/api/onboarding', { step: 'pets' })).status).toBe(400);
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Kid', role: 'child' });
    const display = await displayCookie(t);
    for (const cookie of [adult.cookie, child.cookie, display]) {
      expect((await t.app.inject({ method: 'GET', url: '/api/onboarding', headers: { cookie } })).statusCode).toBe(403);
      expect((await t.app.inject({ method: 'PUT', url: '/api/onboarding', headers: { cookie }, payload: { dismissed: true } })).statusCode).toBe(403);
    }
    expect((await t.app.inject({ method: 'GET', url: '/api/onboarding' })).statusCode).toBe(401);
  });
});
