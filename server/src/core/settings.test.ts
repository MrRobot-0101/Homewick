import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HouseholdSettings } from '@homewick/shared';
import { googleClient } from './config.js';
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

  it('never sends a saved key back to a browser, not even part of one, even an admin’s', async () => {
    t.app.settings.patch({ integrations: { anthropicApiKey: KEY, homeAssistantToken: 'short', googleClientId: 'client-id-of-ours', dealFeeds: ['https://deals.example/feed'] } });
    for (const res of [await t.api<HouseholdSettings>('GET', '/api/settings'), await t.api<HouseholdSettings>('PATCH', '/api/settings', { units: 'metric' })]) {
      expect(res.status).toBe(200);
      expect(res.body.integrations).toEqual({ ticketmasterApiKey: '', anthropicApiKey: '', googleClientId: '', googleClientSecret: '', dvlaApiKey: '', homeAssistantUrl: '', homeAssistantToken: '', dealFeeds: [] });
      expect(JSON.stringify(res.body)).not.toMatch(/abcd|client-id-of-ours|••••|deals\.example/);
    }
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe(KEY);
  });

  it('keeps the saved key when an older page sends its mask back, removes it when emptied, and takes no new one', async () => {
    t.app.settings.patch({ integrations: { anthropicApiKey: KEY } });
    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: '••••••••abcd', homeAssistantUrl: 'http://ha.local:8123' } });
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe(KEY);
    expect(t.app.settings.get().integrations.homeAssistantUrl).toBe('http://ha.local:8123');

    for (const field of ['ticketmasterApiKey', 'anthropicApiKey', 'googleClientId', 'googleClientSecret', 'dvlaApiKey']) {
      const res = await t.api('PATCH', '/api/settings', { integrations: { [field]: 'new-key-999999' } });
      expect(res.status, field).toBe(409);
      expect(res.body.error).toBe('set_on_server');
    }
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe(KEY);

    await t.api('PATCH', '/api/settings', { integrations: { anthropicApiKey: '' } });
    expect(t.app.settings.get().integrations.anthropicApiKey).toBe('');
  });

  it('gives everyone else nothing but blanks, and says nothing of what is connected', async () => {
    t.app.settings.patch({ integrations: { anthropicApiKey: KEY, ticketmasterApiKey: KEY, homeAssistantUrl: 'http://ha.local:8123', dealFeeds: ['https://deals.example/feed'] } });
    const adult = await t.addMember({ name: 'Sam', role: 'adult' });
    const child = await t.addMember({ name: 'Finn', role: 'child' });
    for (const { cookie } of [adult, child]) {
      const body = (await t.app.inject({ method: 'GET', url: '/api/settings', headers: { cookie } })).json() as HouseholdSettings;
      expect(Object.values(body.integrations).flat().filter(Boolean)).toEqual([]);
      expect(body.integrationStatus).toMatchObject({ ticketmaster: false, ai: false, dealFeeds: 0 });
    }
  });
});

describe('service keys from the server’s environment', () => {
  const env = { ticketmasterApiKey: 'tm-from-env', googleClientId: 'id-from-env', googleClientSecret: 'secret-from-env', dvlaApiKey: 'dvla-from-env', anthropicApiKey: '' };
  let t: TestApp;
  afterEach(async () => {
    await t.close();
  });

  it('are used without being written to the database, and one saved earlier is used first', async () => {
    t = await createTestApp({ config: env });
    expect(t.app.settings.get().integrations).toMatchObject({ ticketmasterApiKey: 'tm-from-env', googleClientId: 'id-from-env', googleClientSecret: 'secret-from-env', dvlaApiKey: 'dvla-from-env' });
    t.app.settings.patch({ units: 'imperial' });
    expect(JSON.stringify(t.app.db.prepare('SELECT value FROM settings').all())).not.toContain('from-env');
    expect(t.app.settings.savedKeys()).toEqual([]);

    t.app.settings.patch({ integrations: { ticketmasterApiKey: 'tm-saved', googleClientId: 'id-saved', googleClientSecret: 'secret-saved' } });
    expect(t.app.settings.get().integrations).toMatchObject({ ticketmasterApiKey: 'tm-saved', googleClientId: 'id-saved', googleClientSecret: 'secret-saved' });
    expect(t.app.settings.savedKeys()).toEqual(['ticketmaster', 'google-calendar']);
    // Removed: the server's own takes over.
    t.app.settings.patch({ integrations: { googleClientId: '', googleClientSecret: '' } });
    expect(t.app.settings.get().integrations).toMatchObject({ googleClientId: 'id-from-env', googleClientSecret: 'secret-from-env' });
  });

  it('never makes a Google client from half of each', async () => {
    t = await createTestApp({ config: env });
    t.app.settings.patch({ integrations: { googleClientId: 'id-saved' } });
    expect(t.app.settings.get().integrations).toMatchObject({ googleClientId: 'id-from-env', googleClientSecret: 'secret-from-env' });
    expect(googleClient({ GOOGLE_CLIENT_ID: 'only-an-id' })).toEqual({ googleClientId: '', googleClientSecret: '' });
    expect(googleClient({ GOOGLE_CLIENT_ID: ' id ', GOOGLE_CLIENT_SECRET: ' s ' })).toEqual({ googleClientId: 'id', googleClientSecret: 's' });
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
