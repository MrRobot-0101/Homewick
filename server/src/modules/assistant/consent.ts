/**
 * Ember is off until an admin agrees.
 *
 * Before anything is sent to an AI model, an admin has to read Ember's privacy note
 * (packages/shared/src/ember-disclaimer.ts) and agree. The record (which admin, when, which version of the note)
 * is kept in this household's own database and shown in Settings → Ember AI.
 *
 * The gate is in one place every model call passes through: ProviderService.usable() and .call()
 * (providers/index.ts). Chat, AI-written briefings, moderation and the planner tools in chat all go that way, so
 * neither "Allow cloud AI providers" nor anyone's own settings can send anything before the record exists.
 * Built-in answers and rules-based briefings use no model and are governed by the household switch alone.
 *
 * Households that were already running before 0.9.2 (migrateConsent, run once):
 *  - Homewick Cloud, where Ember's provider was added automatically: Ember is switched off until an admin
 *    agrees. Nothing is deleted; chats already kept stay for their retention period.
 *  - Self-hosted, where an admin added an AI provider themselves: Ember carries on, and admins are shown the
 *    note until one of them has read it ("existing-setup").
 *  - Self-hosted with no provider: nothing changes. Nothing was being sent, and nothing will be until an admin
 *    agrees.
 *
 * A demo left behind (a consent of kind "demo" on a server that is no longer a demo) counts for nothing either.
 */
import type { FastifyInstance } from 'fastify';
import { EMBER_DIETARY_CONSENT_VERSION, EMBER_DISCLAIMER_VERSION, type EmberConsent, type EmberConsentState, type ID } from '@homewick/shared';
import { nowIso } from '../../core/util.js';
import type { EmberStore } from './ember-store.js';
import { gatewayOf } from './providers/cloud.js';

/** Said in chat when a model would be needed and nobody has agreed yet. */
export const CONSENT_MESSAGE =
  'Ember’s AI is waiting for an admin to read and agree to its privacy note in Settings → Ember AI. Until then I can still answer quick questions like "what\'s on today?".';
/** What the admin routes answer when Ember (or allergies and diets) would be switched on without agreeing first. */
export const CONSENT_REQUIRED = 'An admin needs to read and agree to Ember’s privacy note first.';

const MIGRATED = 'consentChecked';

/** Has an admin agreed (or is this an existing set-up or a demo)? Without this, no model is ever called. */
export const hasConsent = (ember: Pick<EmberStore, 'consent'>): boolean => ember.consent() !== null;


/** May Ember's meal tools send allergies and diets? Only with the switch on and its own consent recorded. */
export const dietaryShared = (ember: Pick<EmberStore, 'config' | 'dietaryConsent'>): boolean => ember.config().privacy.shareDietary && ember.dietaryConsent() !== null;

const hostingOf = (app: FastifyInstance): 'cloud' | 'self-hosted' => (gatewayOf(app) ? 'cloud' : 'self-hosted');

export function consentState(app: FastifyInstance, ember: EmberStore): EmberConsentState {
  const record = ember.consent();
  return {
    disclaimerVersion: EMBER_DISCLAIMER_VERSION,
    hosting: hostingOf(app),
    record,
    needed: record === null,
    notice: record !== null && record.kind !== 'demo' && (record.kind === 'existing-setup' || record.version !== EMBER_DISCLAIMER_VERSION),
    dietary: ember.config().privacy.shareDietary ? ember.dietaryConsent() : null,
    dietaryVersion: EMBER_DIETARY_CONSENT_VERSION,
  };
}

/** An admin agreed to the note as it is now. */
export function recordConsent(app: FastifyInstance, ember: EmberStore, memberId: ID | null): EmberConsent {
  const record: EmberConsent = { kind: 'accepted', version: EMBER_DISCLAIMER_VERSION, hosting: hostingOf(app), memberId, memberName: memberId ? (app.getMember(memberId)?.name ?? null) : null, at: nowIso() };
  ember.saveConsent(record);
  return record;
}

export function recordDietaryConsent(app: FastifyInstance, ember: EmberStore, memberId: ID | null): void {
  ember.saveDietaryConsent({ version: EMBER_DIETARY_CONSENT_VERSION, hosting: hostingOf(app), memberId, memberName: memberId ? (app.getMember(memberId)?.name ?? null) : null, at: nowIso() });
}

/**
 * Once per household, the first time 0.9.2 (or later) looks at Ember. `existing` says whether Ember already had
 * saved settings, that is, whether this household was running an earlier version.
 */
export function migrateConsent(app: FastifyInstance, ember: EmberStore, existing: boolean): void {
  // A demo's replies are simulated (demo.ts): nothing is sent anywhere, so it never waits for anyone.
  if (app.config.demo) {
    if (!ember.consent()) ember.saveConsent({ kind: 'demo', version: EMBER_DISCLAIMER_VERSION, hosting: 'self-hosted', memberId: null, memberName: null, at: nowIso() });
    return;
  }
  // The note says where things go. A yes given on a family's own server does not cover Homewick Cloud, or the
  // other way round (a household moved by restoring a backup), and a demo's stands for nothing on a real server:
  // Ember waits for an admin to agree again.
  const held = ember.consent();
  if (held && (held.kind === 'demo' || held.hosting !== hostingOf(app))) {
    ember.saveConsent(null);
    ember.saveDietaryConsent(null);
    const config = ember.config();
    ember.saveConfig({ ...config, enabled: false, privacy: { ...config.privacy, shareDietary: false } });
    ember.log('settings', null, 'Ember is switched off until an admin reads and agrees to its privacy note on this server.');
  }
  if (ember.getJson(MIGRATED)) return;
  if (existing && !ember.consent()) {
    const config = ember.config();
    if (gatewayOf(app)) {
      if (config.enabled) {
        ember.saveConfig({ ...config, enabled: false });
        ember.log('settings', null, 'Ember is switched off until an admin reads and agrees to its privacy note. Nothing was deleted.');
      }
    } else if (config.enabled && ember.providers().length > 0) {
      ember.saveConsent({ kind: 'existing-setup', version: EMBER_DISCLAIMER_VERSION, hosting: 'self-hosted', memberId: null, memberName: null, at: nowIso() });
      ember.log('settings', null, 'Ember carries on with the AI provider already set up. Admins are asked to read its privacy note.');
    }
  }
  ember.putJson(MIGRATED, { at: nowIso(), version: EMBER_DISCLAIMER_VERSION });
}
