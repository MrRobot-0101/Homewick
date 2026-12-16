/**
 * Providers that Homewick Cloud fetches once for every household (Ticketmaster, Skiddle, Awin): on a Cloud
 * household they never run locally and there is nothing to set up; a self-hosted server is unchanged.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../test/helpers.js';
import { createSettingsStore } from '../settings.js';
import { PROVIDERS, providerDefinition } from './registry.js';
import { evaluate, type ProviderInputs } from './service.js';

const CLOUD = { installationId: 'hw-test-house', licenceFile: '/nonexistent/licence', statusFile: '/nonexistent/status.json' };
// Everything a self-hosted operator could configure: approvals, keys and feeds all in place.
const providers = {
  commercial: false,
  contact: 'https://homewick.app/',
  approvals: { ticketmaster: 'TM-1', 'skiddle-affiliate': 'SK-1', awin: 'AW-1' } as Record<string, string>,
  openMeteoApiKey: '',
  awinApiKey: 'k',
  awinFeedIds: ['1'],
  skiddleFeedUrls: ['https://feeds.example/sk.xml'],
};
const inputs = (cloud: boolean): ProviderInputs => ({ config: { providers, cloud: cloud ? CLOUD : null } as ProviderInputs['config'], controls: new Map(), hasNeed: () => true });

describe('providers fetched centrally by Homewick Cloud', () => {
  const central = PROVIDERS.filter((p) => p.cloudProvided).map((p) => p.id);

  it('are Ticketmaster, the Skiddle affiliate feeds and Awin', () => {
    expect(central.sort()).toEqual(['awin', 'skiddle-affiliate', 'ticketmaster']);
  });

  it('never run on a Cloud household, even fully configured, and cannot be switched on there', () => {
    for (const id of central) {
      expect(evaluate(providerDefinition(id), inputs(true))).toMatchObject({ state: 'provided-by-cloud', switchable: false });
    }
  });

  it('still run on a self-hosted server that sets them up', () => {
    for (const id of central) expect(evaluate(providerDefinition(id), inputs(false)).state).toBe('active');
  });

  it('leave every other provider on a Cloud household as it was', () => {
    for (const def of PROVIDERS.filter((p) => !p.cloudProvided)) expect(evaluate(def, inputs(true)).state).not.toBe('provided-by-cloud');
    expect(evaluate(providerDefinition('met-norway'), inputs(true)).state).toBe('active');
  });
});

describe('settings on a Cloud household', () => {
  let t: TestApp;
  beforeEach(async () => {
    t = await createTestApp();
  });
  afterEach(async () => {
    await t.close();
  });

  it('say listings come from Cloud and never count a household Ticketmaster key', () => {
    t.app.settings.patch({ integrations: { ticketmasterApiKey: 'household-key-123' } } as never);
    expect(t.app.settings.get().integrationStatus).toMatchObject({ ticketmaster: true, providedByCloud: false });
    const cloud = createSettingsStore(t.app.db, { ...t.app.config, cloud: CLOUD });
    expect(cloud.get().integrationStatus).toMatchObject({ ticketmaster: false, providedByCloud: true });
  });
});
