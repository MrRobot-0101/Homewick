import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { ProviderId, ProviderInfo, ProvidersOverview, ProviderState } from '@homewick/shared';
import type { Config } from '../config.js';
import type { Migration } from '../types.js';
import { appVersion } from '../backup.js';
import { diagnosticsRoute } from '../diagnostics.js';
import { httpError, nowIso, parse } from '../util.js';
import { PROVIDERS, providerDefinition, providerForSource, type ProviderDefinition, type ProviderNeed } from './registry.js';

/**
 * "May this provider run here, now?" (see registry.ts for the providers themselves).
 *
 * The answer combines, in this order: the licence (withdrawn providers never run), where Homewick runs (Cloud
 * or self-hosted), whether that is commercial use (Cloud always is), the operator's recorded approvals
 * (HOMEWICK_PROVIDER_APPROVALS, server environment only), what the operator has configured (keys and feed
 * addresses, server environment only), and finally the admin's on/off switch. An admin can switch a provider
 * off at any time, but can only switch on one whose licence and deployment already allow it: approvals are not
 * something a household can grant itself.
 *
 * Everything that reaches a provider asks `permits(id)` first, so a provider that is not active makes no
 * outbound request at all. Content already stored from a provider that is no longer active is hidden rather
 * than deleted (Discover reads ask `sourceVisible`), and content from a provider whose licence does not cover
 * AI summaries never reaches Ember (`allowsAi`, `allowsSpoken`).
 */

export const providerMigrations: Migration[] = [
  {
    id: 'providers-001-controls',
    sql: `CREATE TABLE provider_controls (
      id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT
    );`,
  },
];

export interface ProviderService {
  readonly commercial: boolean;
  readonly deployment: 'cloud' | 'self-hosted';
  state(id: ProviderId): ProviderState;
  /** Plain words for the state, for health reports and the admin page. */
  stateMessage(id: ProviderId): string;
  /** True only when the provider is active: the one test every outbound request makes. */
  permits(id: ProviderId): boolean;
  /** The key, feeds or agreement it needs are in place on this server, whatever its switch says. True when it needs none. */
  configured(id: ProviderId): boolean;
  /** Its licence and deployment let an admin switch it on and off here. */
  switchable(id: ProviderId): boolean;
  /** A Discover source may run (its provider is active; sources with no provider, the demo ones, may). */
  sourcePermitted(sourceId: string): boolean;
  /** Stored content from this source may be shown (same rule: hidden, never deleted, while not active). */
  sourceVisible(sourceId: string): boolean;
  /** Content from this source may be given to an AI model / read aloud in a spoken briefing. */
  sourceAllowsAi(sourceId: string): boolean;
  sourceAllowsSpoken(sourceId: string): boolean;
  /**
   * Ember may be given this source's listings *to choose from* (title, start, price, locality, category, age guidance
   * and an id; never a description) and the app shows each one it picks as the provider's own card: "Ember picks, app
   * shows". True wherever AI use is allowed, and for the catalogue sources in AI_PICK_SOURCES (owner decision).
   */
  sourceAllowsAiPicks(sourceId: string): boolean;
  /** Stored content from this source may go into the household's calendar feeds (ICS links that leave the server). */
  sourceAllowsFeeds(sourceId: string): boolean;
  allowsAi(id: ProviderId): boolean;
  /**
   * Homewick Cloud's regional catalogue: its providers are not in this registry, because their rights travel with
   * each item. Discover registers each catalogue source (`catalogue-<provider>`) with the rights its items carry
   * (null to forget it). An unregistered catalogue source is never shown.
   */
  setCatalogueSource(sourceId: string, rights: CatalogueRights | null): void;
  /** The User-Agent that identifies Homewick (and how to reach its operator) to every provider. */
  userAgent(): string;
  approval(id: ProviderId): string | null;
  overview(): ProvidersOverview;
  setEnabled(id: ProviderId, enabled: boolean, by: string | null): ProviderInfo;
}

const STATE_MESSAGES: Record<ProviderState, string> = {
  active: 'Running.',
  'off-by-admin': 'Switched off.',
  'off-by-default': 'Off by default.',
  'needs-setup': 'Needs server setup.',
  'awaiting-approval': 'Awaiting provider agreement.',
  'not-for-commercial-use': 'Not licensed for commercial use.',
  'not-for-this-deployment': 'Not licensed for this server.',
  'provided-by-cloud': 'Provided by Homewick Cloud for every household: nothing to set up here.',
  withdrawn: 'No longer used.',
};

const NEED_MESSAGES: Record<ProviderNeed, string> = {
  'open-meteo-key': 'Needs HOMEWICK_OPEN_METEO_API_KEY on the server.',
  'awin-key': 'Needs HOMEWICK_AWIN_API_KEY and HOMEWICK_AWIN_FEED_IDS on the server.',
  'skiddle-feeds': 'Needs HOMEWICK_SKIDDLE_FEED_URLS on the server.',
  'ticketmaster-key': 'Needs a Ticketmaster API key.',
};

export interface ProviderInputs {
  config: Pick<Config, 'providers' | 'cloud'>;
  /** Admin switch per provider (absent: the default). */
  controls: ReadonlyMap<string, boolean>;
  /** Is this need met? (keys and feeds are read on every call, so a change applies without a restart) */
  hasNeed(need: ProviderNeed): boolean;
}

interface Evaluation {
  state: ProviderState;
  message: string;
  /** May the admin switch it on? (its licence and deployment allow it) */
  switchable: boolean;
}

/** Pure: the state of one provider for these inputs. Exported for the tests. */
export function evaluate(def: ProviderDefinition, inputs: ProviderInputs): Evaluation {
  const { providers } = inputs.config;
  const cloud = Boolean(inputs.config.cloud);
  const commercial = providers.commercial || cloud;
  const approved = Boolean(providers.approvals[def.id]);
  const { status } = def.licence;
  const perm = def.permissions;
  const blocked = (state: ProviderState, message = STATE_MESSAGES[state]): Evaluation => ({ state, message, switchable: false });

  if (status === 'withdrawn') return blocked('withdrawn');
  // Fetched centrally by Homewick Cloud: no local requests, keys or switches on a Cloud household.
  if (cloud && def.cloudProvided) return blocked('provided-by-cloud');
  // Checked before the admin's switch, so a stored "on" can never bring it back here.
  if (cloud ? !perm.cloud : !perm.selfHosted) return blocked('not-for-this-deployment', cloud && def.notOnCloud ? def.notOnCloud : undefined);

  const licensedCommercially =
    ((status === 'approved' || status === 'household-supplied') && perm.commercial) ||
    (status === 'agreement-required' && perm.commercial && approved) ||
    (status === 'non-commercial' && def.commercialWithAgreement === true && approved);
  if (commercial && !licensedCommercially) {
    if (status === 'agreement-required' || (status === 'non-commercial' && def.commercialWithAgreement)) return blocked('awaiting-approval');
    return blocked('not-for-commercial-use');
  }
  if (!commercial && status === 'agreement-required' && !approved && !def.personalUseWithoutAgreement) return blocked('awaiting-approval');

  const need = commercial && def.needsWhenCommercial ? def.needsWhenCommercial : def.needs;
  const unmet = need && !inputs.hasNeed(need) ? need : null;
  const control = inputs.controls.get(def.id);
  if (control === false) return { state: 'off-by-admin', message: STATE_MESSAGES['off-by-admin'], switchable: true };
  if (unmet) return { state: 'needs-setup', message: NEED_MESSAGES[unmet], switchable: true };
  if (control === undefined && !def.enabledByDefault) return { state: 'off-by-default', message: STATE_MESSAGES['off-by-default'], switchable: true };
  return { state: 'active', message: STATE_MESSAGES.active, switchable: true };
}

/** What a catalogue source's items allow, combined (every item must allow it). */
export interface CatalogueRights {
  /** Switched on here (HOMEWICK_REGIONAL=on). Shadow mode: fetched, never shown. */
  visible: boolean;
  aiSummaries: boolean;
  spokenBriefings: boolean;
  redistribution: boolean;
}

export const CATALOGUE_SOURCE_PREFIX = 'catalogue-';
/**
 * Catalogue sources whose listings Ember may pick from without AI summaries: Data Thistle, by the owner's decision of
 * 16 Dec 2026 ("Ember picks, app shows": Ember receives listings to choose from, never rewrites them; the app renders
 * each pick as Data Thistle's own card with its credit and link; no AI summary, no spoken briefing of their text).
 */
export const AI_PICK_SOURCES: ReadonlySet<string> = new Set(['catalogue-datathistle']);
export const isCatalogueSource = (sourceId: string): boolean => sourceId.startsWith(CATALOGUE_SOURCE_PREFIX);

const patchSchema = z.object({ enabled: z.boolean() }).strict();

export function createProviderService(app: FastifyInstance): ProviderService {
  const { config, db } = app;
  const cloud = Boolean(config.cloud);
  const commercial = config.providers.commercial || cloud;

  const controls = (): Map<string, boolean> => {
    const rows = db.prepare('SELECT id, enabled FROM provider_controls').all() as { id: string; enabled: number }[];
    return new Map(rows.map((r) => [r.id, r.enabled === 1]));
  };
  const hasNeed = (need: ProviderNeed): boolean => {
    const p = config.providers;
    switch (need) {
      case 'open-meteo-key':
        return p.openMeteoApiKey !== '';
      case 'awin-key':
        return p.awinApiKey !== '' && p.awinFeedIds.length > 0;
      case 'skiddle-feeds':
        return p.skiddleFeedUrls.length > 0;
      case 'ticketmaster-key':
        return (app.settings.get().integrations.ticketmasterApiKey ?? '').trim() !== '';
    }
  };
  const evaluateId = (id: ProviderId, ctl = controls()): Evaluation =>
    evaluate(providerDefinition(id), { config, controls: ctl, hasNeed });

  const info = (def: ProviderDefinition, ctl: Map<string, boolean>): ProviderInfo => {
    const e = evaluate(def, { config, controls: ctl, hasNeed });
    return {
      id: def.id,
      label: def.label,
      category: def.category,
      homepage: def.homepage,
      licence: { ...def.licence, approvalReference: config.providers.approvals[def.id] ?? null },
      permissions: { ...def.permissions },
      attribution: def.attribution,
      rateLimit: def.rateLimit.summary,
      requestIdentification: def.requestIdentification,
      notes: def.notes ?? null,
      switchable: e.switchable,
      enabled: e.state === 'active',
      state: e.state,
      stateMessage: e.message,
    };
  };

  const catalogue = new Map<string, CatalogueRights>();
  const cat = (sourceId: string): CatalogueRights | null | undefined => (isCatalogueSource(sourceId) ? (catalogue.get(sourceId) ?? null) : undefined);

  const ua = `Homewick/${appVersion()} (+https://homewick.app/; ${config.providers.contact})`;

  const service: ProviderService = {
    commercial,
    deployment: cloud ? 'cloud' : 'self-hosted',
    state: (id) => evaluateId(id).state,
    stateMessage: (id) => evaluateId(id).message,
    permits: (id) => evaluateId(id).state === 'active',
    configured(id) {
      const def = providerDefinition(id);
      const need = commercial && def.needsWhenCommercial ? def.needsWhenCommercial : def.needs;
      return evaluateId(id).switchable && (!need || hasNeed(need));
    },
    switchable: (id) => evaluateId(id).switchable,
    sourcePermitted(sourceId) {
      const def = providerForSource(sourceId);
      // A source with no provider entry is a demo or test source; in a commercial deployment nothing unregistered runs.
      if (!def) return !commercial;
      return evaluateId(def.id).state === 'active';
    },
    sourceVisible(sourceId) {
      const c = cat(sourceId);
      if (c !== undefined) return !!c && c.visible;
      const def = providerForSource(sourceId);
      if (!def) return !commercial;
      return evaluateId(def.id).state === 'active';
    },
    sourceAllowsAi(sourceId) {
      const c = cat(sourceId);
      if (c !== undefined) return !!c && c.visible && c.aiSummaries;
      const def = providerForSource(sourceId);
      if (!def) return !commercial;
      return def.permissions.aiSummaries && evaluateId(def.id).state === 'active';
    },
    sourceAllowsSpoken(sourceId) {
      const c = cat(sourceId);
      if (c !== undefined) return !!c && c.visible && c.spokenBriefings;
      const def = providerForSource(sourceId);
      if (!def) return !commercial;
      return def.permissions.spokenBriefings && evaluateId(def.id).state === 'active';
    },
    sourceAllowsAiPicks(sourceId) {
      if (service.sourceAllowsAi(sourceId)) return true;
      const c = cat(sourceId);
      return AI_PICK_SOURCES.has(sourceId) && !!c && c.visible;
    },
    sourceAllowsFeeds(sourceId) {
      const c = cat(sourceId);
      if (c !== undefined) return !!c && c.visible && c.redistribution;
      return service.sourceVisible(sourceId);
    },
    setCatalogueSource(sourceId, rights) {
      if (!isCatalogueSource(sourceId)) throw new Error(`Not a catalogue source: ${sourceId}`);
      if (rights) catalogue.set(sourceId, { ...rights });
      else catalogue.delete(sourceId);
    },
    allowsAi: (id) => providerDefinition(id).permissions.aiSummaries && evaluateId(id).state === 'active',
    userAgent: () => ua,
    approval: (id) => config.providers.approvals[id] ?? null,
    overview() {
      const ctl = controls();
      return { deployment: cloud ? 'cloud' : 'self-hosted', commercial, providers: PROVIDERS.filter((d) => d.licence.status !== 'withdrawn').map((d) => info(d, ctl)) };
    },
    setEnabled(id, enabled, by) {
      const def = PROVIDERS.find((d) => d.id === id);
      if (!def) throw httpError(404, 'not_found', 'There is no provider with that name.');
      if (enabled && !evaluateId(id).switchable) {
        throw httpError(409, 'provider_not_permitted', `${def.label} can’t be switched on here: ${evaluateId(id).message}`);
      }
      db.prepare(
        `INSERT INTO provider_controls (id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
      ).run(id, enabled ? 1 : 0, nowIso(), by);
      return info(def, controls());
    },
  };
  return service;
}

export function registerProviders(app: FastifyInstance): ProviderService {
  const service = createProviderService(app);
  app.decorate('providers', service);
  // The registry as this server sees it: licences, limits and states. Households choose in plain words (modules/integrations).
  const admin = diagnosticsRoute(app);

  app.get('/api/admin/providers', admin, async (): Promise<ProvidersOverview> => service.overview());

  app.patch<{ Params: { id: string } }>('/api/admin/providers/:id', admin, async (req): Promise<ProviderInfo> => {
    const { enabled } = parse(patchSchema, req.body);
    const id = req.params.id as ProviderId;
    const result = service.setEnabled(id, enabled, req.auth?.memberId ?? null);
    try {
      app.services.activity?.record({
        module: 'settings',
        action: enabled ? 'provider-enabled' : 'provider-disabled',
        recordType: 'provider',
        recordId: id,
        summary: `${result.label} ${enabled ? 'switched on' : 'switched off'} for this server`,
        url: null,
        actor: req,
        adminOnly: true,
      });
    } catch (err) {
      app.log.warn({ err }, 'could not write to the activity log');
    }
    app.bus.publish('settings');
    app.bus.publish('discover');
    app.bus.publish('weather');
    return result;
  });

  return service;
}
