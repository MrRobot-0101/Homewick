/**
 * Ember 2.0 on a household's existing data.
 *
 * A household that used Ember before (an Anthropic key in Settings → Integrations, or ANTHROPIC_API_KEY)
 * keeps it working: an Anthropic provider is added that uses that same key, with the model it used, as
 * both the everyday and the advanced model. The key itself stays where it was, so going back to 0.5 still
 * works. Until an admin changes Ember's settings, a key added there later is picked up the same way.
 *
 * Children are never switched on here: an admin approves each child in Settings → Ember.
 *
 * A brand-new household starts with Ember off, whatever keys the server was started with: an admin reads the
 * privacy note and agrees first (consent.ts, which also decides what happens to a household from before 0.9.2).
 */
import type { FastifyInstance } from 'fastify';
import type { EmberConfig } from '@homewick/shared';
import { SIMULATED_KEY } from './demo.js';
import { DEFAULT_CONFIG, type EmberStore } from './ember-store.js';
import { apiKeyOf, resolveModel } from './model.js';
import { gatewayOf } from './providers/cloud.js';
import { migrateConsent } from './consent.js';

const ADMIN_CHANGED = 'adminChanged';

/** Settings → Ember was changed by an admin: from now on their choices stand. */
export const markAdminChanged = (ember: EmberStore): void => ember.putJson(ADMIN_CHANGED, true);

export function upgradeEmber(app: FastifyInstance, ember: EmberStore): void {
  const first = !ember.hasConfig();
  // Homewick Cloud: the managed provider is the only one; a key in Settings → Integrations is never imported.
  if (gatewayOf(app)) {
    if (first) ember.saveConfig(structuredClone(DEFAULT_CONFIG));
    migrateConsent(app, ember, !first);
    return;
  }
  if (!first && (ember.getJson(ADMIN_CHANGED) || ember.providers().length > 0)) return migrateConsent(app, ember, true);
  const config: EmberConfig = first ? structuredClone(DEFAULT_CONFIG) : ember.config();
  const demo = app.config.demo;
  // People already here and no Ember settings: a household from before Ember 2.0, not a new one.
  const settled = first && app.listMembers().length > 0;
  if (demo || apiKeyOf(app)) {
    const model = resolveModel(app);
    const provider = ember.insertProvider({
      kind: 'anthropic',
      label: demo ? 'Demo (simulated)' : 'Anthropic',
      location: 'cloud',
      baseUrl: '',
      // Empty: use the key in Settings → Integrations. A demo answers with simulated replies (demo.ts).
      apiKey: demo ? SIMULATED_KEY : '',
      enabled: true,
      timeoutSeconds: 90,
      requestsPerMinute: 20,
      retries: 1,
      models: [{ id: model, label: model, inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
    });
    // A household that used Ember before keeps it on. A new one, or one that had it off, is never switched on here.
    if (demo || settled) config.enabled = true;
    config.routing.economy = { providerId: provider.id, model };
    config.routing.advanced = { providerId: provider.id, model };
    // As before: briefings were written by AI whenever a key was set.
    config.briefings.aiWritten = !demo;
    // Conversations already kept stay kept until an admin picks a retention period.
    const kept = app.db.prepare('SELECT COUNT(*) AS n FROM assistant_conversations').get() as { n: number };
    if (kept.n > 0) config.privacy.retentionDays = null;
    if (!demo) ember.log('settings', null, 'Ember 2.0: kept the existing Anthropic setup. Children stay off until an admin approves them.');
  } else if (!first) {
    return migrateConsent(app, ember, true);
  } else if (settled) {
    // As before 0.9.2 for a household already in use: built-in answers, which send nothing.
    config.enabled = true;
  }
  ember.saveConfig(config);
  migrateConsent(app, ember, !first || settled);
}
