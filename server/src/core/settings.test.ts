import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdSettings } from '@homewick/shared';
import { createTestApp, type TestApp } from '../test/helpers.js';

describe('integration keys in settings', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  const KEY = 'sk-test-0123456789-abcd';

  it('never sends a saved key back to a browser, even an admin’s', async () => {
    const saved = await t.api<HouseholdSettings>('PATCH', '/api/settings', { integrations: { anthropicApiKey: KEY, homeAssistantToken: 'short' } });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.body)).not.toContain(KEY);
    expect(saved.body.integrations.anthropicApiKey).toBe('••••••••abcd');
    // A short secret gets no tail at all.
    expect(saved.body.integrations.homeAssistantToken).toBe('••••••••');

    const read = await t.api<HouseholdSettings>('GET', '/api/settings');
    expect(JSON.stringify(read.body)).not.toContain(KEY);
    expect(read.body.integrations.anthropicApiKey).toBe('••••••••abcd');
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe(KEY);
  });

  it('keeps the saved key when a form sends its mask back, and removes it when emptied', async () => {
    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: KEY } });
    const read = await t.api<HouseholdSettings>('GET', '/api/settings');
    await t.api('PATCH', '/api/settings', { integrations: { ...read.body.integrations, homeAssistantUrl: 'http://ha.local:8123' } });
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe(KEY);
    expect(t.app.settings.get().integrations.homeAssistantUrl).toBe('http://ha.local:8123');

    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: 'sk-new-key-999999' } });
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe('sk-new-key-999999');

    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: '' } });
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe('');
    expect((await t.api<HouseholdSettings>('GET', '/api/settings')).body.integrations.anthropicApiKey).toBe('');
  });

  it('gives other adults nothing but blanks', async () => {
    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: KEY, homeAssistantUrl: 'http://ha.local:8123' } });
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const res = await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie: adult.cookie } });
    expect(res.json().integrations.anthropicApiKey).toBe('');
    expect(res.json().integrations.homeAssistantUrl).toBe('');
  });
});

describe('wall display panels in settings', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('starts a new household with tonight’s dinner on, and the smart home and pets panels off', async () => {
    const read = await t.api<HouseholdSettings>('GET', '/api/settings');
    expect(read.body.display.panels).toContain('dinner');
    expect(read.body.display.panels).not.toContain('home');
    expect(read.body.display.panels).not.toContain('pets');
  });

  it('stores only known panel names, each once, in the order given', async () => {
    const saved = await t.api<HouseholdSettings>('PATCH', '/api/settings', { display: { panels: ['pets', 'clock', 'made-up', 'pets', 'home'] } });
    expect(saved.status).toBe(200);
    expect(saved.body.display.panels).toEqual(['pets', 'clock', 'home']);
    expect(t.app.settings.get().display.panels).toEqual(['pets', 'clock', 'home']);

    const bad = await t.api('PATCH', '/api/settings', { display: { panels: 'clock' } });
    expect(bad.status).toBe(400);
  });

  it('keeps a household’s own choice: a stored list without the new panels stays as it is', async () => {
    await t.api('PATCH', '/api/settings', { display: { panels: ['clock', 'weather', 'today'] } });
    expect(t.app.settings.get().display.panels).toEqual(['clock', 'weather', 'today']);
  });
});
