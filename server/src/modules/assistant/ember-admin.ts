/**
 * Settings → Ember, for family admins: AI providers (this file grows with each part of Ember 2.0).
 * Keys are write-only: they are saved here and only ever shown masked.
 */
import { apiKeyOf } from './model.js';
import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type {
  EmberActivity,
  EmberAdminState,
  EmberCloudAllowance,
  EmberConfig,
  EmberDiagnostics,
  EmberMemberAccess,
  EmberModelRef,
  EmberProvider,
  EmberProviderInfo,
  EmberProviderInput,
  EmberRule,
  EmberRuleTestResult,
  EmberSafetyCategory,
  Role,
} from '@homewick/shared';
import { accessFor, isGrownUp } from './access.js';
import { checkInput } from './safety/index.js';
import { liftsRestriction, loosensConfig, weakensCheck } from './loosening.js';
import { TOOL_POLICY } from './tool-policy.js';
import { toolLabel } from './tools.js';
import { isMaskedSecret } from '../../core/settings.js';
import { httpError, newId, notFound, parse } from '../../core/util.js';
import type { ProviderRow } from './ember-store.js';
import { PROVIDER_CATALOG, PROVIDER_KINDS, publicProvider } from './providers/index.js';
import { checkEndpoint, EndpointError, locationFor } from './providers/endpoint.js';
import { changesManagedSettings, managedByCloud } from './providers/cloud.js';
import type { AssistantState } from './state.js';
import { markAdminChanged } from './upgrade.js';
import { usageSummary } from './usage.js';
import { EMBER_DISCLAIMER_VERSION } from '@homewick/shared';
import { CONSENT_REQUIRED, consentState, hasConsent, recordConsent } from './consent.js';

const admin = { config: { admin: true } } as const;

const price = z.number().min(0).max(10_000).nullable();
const modelSchema = z
  .object({
    id: z.string().trim().min(1).max(200),
    label: z.string().trim().max(80).optional(),
    inputPricePerMillion: price.default(null),
    outputPricePerMillion: price.default(null),
    tools: z.boolean().default(true),
    contextTokens: z.number().int().min(1000).max(10_000_000).nullable().default(null),
  })
  .strict();

const providerSchema = z
  .object({
    kind: z.enum(PROVIDER_KINDS as [string, ...string[]]),
    label: z.string().trim().max(60).optional(),
    location: z.enum(['local', 'cloud']).optional(),
    baseUrl: z.string().trim().max(300).optional(),
    apiKey: z.string().trim().max(500).optional(),
    enabled: z.boolean().optional(),
    timeoutSeconds: z.number().int().min(5).max(600).optional(),
    requestsPerMinute: z.number().int().min(1).max(600).optional(),
    retries: z.number().int().min(0).max(2).optional(),
    models: z.array(modelSchema).max(50).optional(),
  })
  .strict();

const badRequest = (message: string) => httpError(400, 'invalid', message);

/** How long chats are kept, in words. Null: until they are deleted. */
const keptFor = (days: number | null): string => (days === null ? 'until deleted' : days === 1 ? '1 day' : `${days} days`);
/** Whether `next` keeps chats for less time than `before` ("until deleted" is the longest). */
const keepsLess = (next: number | null, before: number | null): boolean => next !== null && (before === null || next < before);
const consentRequired = (message: string = CONSENT_REQUIRED) => httpError(409, 'consent_required', message);

/** Drops routing references to a provider that is gone (or a model it no longer lists). */
function pruneRefs(config: EmberConfig, rows: ProviderRow[]): EmberConfig {
  const ok = (ref: EmberModelRef | null) => {
    if (!ref) return false;
    const row = rows.find((r) => r.id === ref.providerId);
    return Boolean(row && row.models.some((m) => m.id === ref.model));
  };
  return {
    ...config,
    routing: {
      ...config.routing,
      economy: ok(config.routing.economy) ? config.routing.economy : null,
      advanced: ok(config.routing.advanced) ? config.routing.advanced : null,
      fallbacks: config.routing.fallbacks.filter(ok),
    },
    safeguarding: {
      ...config.safeguarding,
      moderationProviderId: rows.some((r) => r.id === config.safeguarding.moderationProviderId) ? config.safeguarding.moderationProviderId : null,
    },
  };
}

/** Whether two provider addresses point at the same place (trailing slashes and case in the host do not count). */
function sameAddress(a: string, b: string): boolean {
  const norm = (v: string) => {
    try {
      const u = new URL(v);
      return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}${u.search}`;
    } catch {
      return v.trim().replace(/\/+$/, '');
    }
  };
  return norm(a) === norm(b);
}

/** Stands in for the model's name in what a Homewick Cloud household is sent. */
const CLOUD_MODEL_NAME = 'homewick-cloud';

export function registerEmberAdmin(app: FastifyInstance, state: AssistantState): void {
  const { ember, cloud } = state;
  /** On Homewick Cloud there is nothing to add: the managed provider is the only one. */
  const catalog = (): EmberProviderInfo[] => (cloud ? [] : PROVIDER_KINDS.map((k) => (k === 'anthropic' && apiKeyOf(app) ? { ...PROVIDER_CATALOG[k], keyOnServer: true } : PROVIDER_CATALOG[k])));
  /** Homewick Cloud sets the provider, its key, address and model: refused before anything is read or saved. */
  const notManaged = () => {
    if (cloud) throw managedByCloud();
  };
  /** What was last heard from Anthropic was about a key or model since changed: not known until Ember is next used. */
  const anthropicChanged = (kind: string) => {
    if (kind === 'anthropic') app.services.health?.report('anthropic', { status: 'unknown', message: 'Not used since its settings changed', verified: false, detail: {} });
  };
  const keyWasRefused = (): boolean => {
    const heard = app.db.prepare("SELECT detail FROM integration_health WHERE name = 'anthropic'").get() as { detail: string | null } | undefined;
    return /"httpStatus":40[13]\b/.test(heard?.detail ?? '');
  };
  /** On Homewick Cloud the settings do not name the model: that is Homewick Cloud's choice. */
  const publicConfig = (c: EmberConfig): EmberConfig => {
    if (!cloud) return c;
    const hide = (r: EmberModelRef | null) => (r ? { ...r, model: CLOUD_MODEL_NAME } : null);
    return { ...c, routing: { ...c.routing, economy: hide(c.routing.economy), advanced: hide(c.routing.advanced), fallbacks: [] } };
  };
  /** A page that sends the routing back whole sends that stand-in: it means "as it is". */
  const realRefs = (sent: Partial<EmberConfig['routing']> | undefined, current: EmberConfig['routing']): Partial<EmberConfig['routing']> => ({
    ...(sent?.economy?.model === CLOUD_MODEL_NAME ? { economy: current.economy } : {}),
    ...(sent?.advanced?.model === CLOUD_MODEL_NAME ? { advanced: current.advanced } : {}),
  });
  /** Looking into the AI service itself: there is nothing of the household's to look into on Homewick Cloud. */
  const notCloud = () => {
    if (cloud) throw notFound('Homewick Cloud looks after Ember’s connection.');
  };
  /**
   * The admin's own PIN, for a change that leaves children less protected (loosening.ts) and the others that ask.
   * A page that sends none and cannot ask for one is told what to do.
   */
  const confirmPin = (req: FastifyRequest, pin: unknown): { id: string; name: string } => {
    try {
      return app.homewickAuth.confirmParent(req, pin);
    } catch (err) {
      if ((err as { code?: string }).code === 'parent_pin_required') throw httpError(403, 'parent_pin_required', 'This needs your PIN. If you are not asked for it, reload Homewick and try again.');
      throw err;
    }
  };
  /** The public demo's Ember is simulated, so no provider is added, changed or contacted from it. */
  const notDemo = () => {
    if (app.config.demo) throw httpError(403, 'demo', 'This demo household uses a simulated Ember, so AI providers cannot be changed or tested.');
  };

  async function validated(input: EmberProviderInput, existing: ProviderRow | null): Promise<Omit<ProviderRow, 'id' | 'createdAt' | 'healthStatus' | 'healthMessage' | 'healthCheckedAt'>> {
    const kind = existing?.kind ?? input.kind;
    if (existing && input.kind !== existing.kind) throw badRequest('The type of a provider cannot change. Add a new one instead.');
    const info = PROVIDER_CATALOG[kind];
    const location = locationFor(kind, input.location ?? existing?.location);
    let apiKey = existing?.apiKey ?? '';
    if (input.apiKey !== undefined && !isMaskedSecret(input.apiKey)) apiKey = input.apiKey;
    // A saved key never follows a changed address or location: the key has to be entered again with it.
    else if (existing && info.baseUrlEditable && location !== existing.location) apiKey = '';
    else if (existing && info.baseUrlEditable && input.baseUrl !== undefined && sameAddress(input.baseUrl, existing.baseUrl) === false) apiKey = '';
    // Without a key of its own, an Anthropic provider uses the server's (ANTHROPIC_API_KEY).
    const legacyAnthropic = kind === 'anthropic' && existing !== null && existing.apiKey === '';
    const serverKey = kind === 'anthropic' && apiKeyOf(app) !== '';
    if (info.needsKey && !apiKey && !legacyAnthropic && !serverKey) throw badRequest(`${info.label} needs an API key.`);
    let baseUrl: string;
    try {
      const url = await checkEndpoint({ kind, location, baseUrl: input.baseUrl ?? existing?.baseUrl ?? '', ownPort: app.config.port });
      baseUrl = info.baseUrlEditable ? url.toString().replace(/\/+$/, '') : '';
    } catch (err) {
      if (err instanceof EndpointError) throw badRequest(err.message);
      throw err;
    }
    const models = (input.models ?? existing?.models ?? []).map((m) => ({
      id: m.id,
      label: m.label || m.id,
      inputPricePerMillion: m.inputPricePerMillion ?? null,
      outputPricePerMillion: m.outputPricePerMillion ?? null,
      tools: m.tools ?? true,
      contextTokens: m.contextTokens ?? null,
    }));
    if (new Set(models.map((m) => m.id)).size !== models.length) throw badRequest('Each model can be listed once.');
    return {
      kind,
      label: input.label || existing?.label || info.label,
      location,
      baseUrl,
      apiKey,
      enabled: input.enabled ?? existing?.enabled ?? true,
      timeoutSeconds: input.timeoutSeconds ?? existing?.timeoutSeconds ?? (location === 'local' ? 180 : 60),
      requestsPerMinute: input.requestsPerMinute ?? existing?.requestsPerMinute ?? 20,
      retries: input.retries ?? existing?.retries ?? 1,
      models,
    };
  }

  const providerOr404 = (id: string): ProviderRow => {
    const row = ember.provider(id);
    if (!row) throw notFound('No such provider');
    return row;
  };

  /**
   * The same change in the household's activity log (admins only), next to the other security changes. Only names
   * from Homewick's own list and the address's host: a key pasted into the wrong box never reaches the log.
   */
  const recordService = (req: FastifyRequest, action: string, summary: string, changes: { field: string; from: string | null; to: string | null }[] = []) =>
    app.services.activity?.record({ module: 'admin', action, recordType: 'ai-service', recordId: null, summary, changes, url: '/settings/ember-admin', actor: req, adminOnly: true });
  const hostOf = (row: ProviderRow | null): string | null => (row?.baseUrl && URL.canParse(row.baseUrl) ? new URL(row.baseUrl).host : null);

  /** Changing or removing the moderation service can weaken the content check for children. `after` null: removed. */
  const confirmProviderChange = (req: FastifyRequest, pin: unknown, id: string, after: ProviderRow | null): void => {
    const rows = ember.providers();
    const nextRows = rows.flatMap((r) => (r.id !== id ? [r] : after ? [after] : []));
    const config = ember.config();
    if (weakensCheck(config, rows, pruneRefs(config, nextRows), nextRows)) confirmPin(req, pin);
  };

  app.get('/api/admin/ember/providers', admin, async (): Promise<{ providers: EmberProvider[]; catalog: EmberProviderInfo[] }> => {
    notCloud();
    return { providers: ember.providers().map(publicProvider), catalog: catalog() };
  });

  app.post('/api/admin/ember/providers', admin, async (req): Promise<EmberProvider> => {
    notManaged();
    notDemo();
    const input = parse(providerSchema, req.body ?? {}) as EmberProviderInput;
    const row = ember.insertProvider(await validated(input, null));
    markAdminChanged(ember);
    anthropicChanged(row.kind);
    ember.log('provider', req.auth?.memberId ?? null, `Added provider ${row.label}`);
    recordService(req, 'ai-service-added', `Added an AI service for Ember: ${PROVIDER_CATALOG[row.kind].label}`, [{ field: 'Address', from: null, to: hostOf(row) }]);
    app.bus.publish('assistant');
    return publicProvider(row);
  });

  app.put<{ Params: { id: string } }>('/api/admin/ember/providers/:id', admin, async (req): Promise<EmberProvider> => {
    notManaged();
    notDemo();
    const existing = providerOr404(req.params.id);
    const { parentPin, ...body } = (req.body ?? {}) as { parentPin?: unknown };
    const input = parse(providerSchema, { kind: existing.kind, ...body }) as EmberProviderInput;
    const next = await validated(input, existing);
    confirmProviderChange(req, parentPin, existing.id, { ...existing, ...next });
    const row = ember.updateProvider(existing.id, next)!;
    ember.saveConfig(pruneRefs(ember.config(), ember.providers()));
    markAdminChanged(ember);
    anthropicChanged(row.kind);
    ember.log('provider', req.auth?.memberId ?? null, `Changed provider ${row.label}`);
    recordService(req, 'ai-service-changed', `Changed an AI service Ember uses: ${PROVIDER_CATALOG[row.kind].label}${next.apiKey && next.apiKey !== existing.apiKey ? ' (with a new key)' : ''}`, [
      { field: 'Address', from: hostOf(existing), to: hostOf(row) },
      { field: 'Switched on', from: existing.enabled ? 'yes' : 'no', to: row.enabled ? 'yes' : 'no' },
    ]);
    app.bus.publish('assistant');
    return publicProvider(row);
  });

  app.delete<{ Params: { id: string } }>('/api/admin/ember/providers/:id', admin, async (req) => {
    notManaged();
    notDemo();
    const existing = providerOr404(req.params.id);
    confirmProviderChange(req, (req.body as { parentPin?: unknown } | undefined)?.parentPin, existing.id, null);
    ember.deleteProvider(existing.id);
    ember.saveConfig(pruneRefs(ember.config(), ember.providers()));
    markAdminChanged(ember);
    anthropicChanged(existing.kind);
    ember.log('provider', req.auth?.memberId ?? null, `Removed provider ${existing.label}`);
    recordService(req, 'ai-service-removed', `Removed an AI service from Ember: ${PROVIDER_CATALOG[existing.kind].label}`);
    app.bus.publish('assistant');
    return { ok: true };
  });

  /** Connection test. Lists models, which no provider charges for. */
  app.post<{ Params: { id: string } }>('/api/admin/ember/providers/:id/test', admin, async (req) => {
    notCloud();
    notDemo();
    const row = providerOr404(req.params.id);
    const result = await state.providers.test(row);
    // The key works again. (A missing model is not shown to be there by listing models, so that stays.)
    if (result.ok && row.kind === 'anthropic' && keyWasRefused()) anthropicChanged(row.kind);
    ember.log('provider', req.auth?.memberId ?? null, `Tested ${row.label}: ${result.ok ? 'connected' : 'failed'}`);
    return { ...result, provider: publicProvider(ember.provider(row.id)!) };
  });
  /* ───────── Everything Settings → Ember shows, in one request ───────── */

  const toolGroups = Object.keys(TOOL_POLICY);
  const membersView = (): EmberMemberAccess[] => {
    const config = ember.config();
    return app.listMembers().map((m) => {
      const row = ember.access(m.id);
      const a = accessFor(ember, config, m.id, m.role as Role);
      return {
        memberId: m.id,
        name: m.name,
        role: m.role as EmberMemberAccess['role'],
        enabled: a.allowed,
        explicit: Boolean(row),
        dailyMessages: row?.dailyMessages ?? null,
        groups: row?.groups ?? null,
        localOnly: row?.localOnly ?? false,
        approvedBy: row?.approvedBy ?? null,
        approvedAt: row?.approvedAt ?? null,
      };
    });
  };

  app.get('/api/admin/ember', admin, async (): Promise<EmberAdminState> => {
    // Homewick Cloud: learn the gateway's model (cached for a minute), so that the next chats are counted under its name.
    // It is not in the answer.
    await cloud?.currentModel();
    const config = ember.config();
    return {
      managed: Boolean(cloud),
      consent: consentState(app, ember),
      config: publicConfig(config),
      providers: cloud ? [] : ember.providers().map(publicProvider),
      catalog: catalog(),
      members: membersView(),
      rules: ember.rules(),
      safety: ember.safety(),
      tools: toolGroups.map((id) => {
        const p = TOOL_POLICY[id];
        const groupOff = (p.group === 'money' && !config.tools.money) || (p.group === 'smarthome' && !config.tools.smarthome);
        return { id, label: toolLabel(id).replace(/…$/, ''), group: p.group, access: p.access, confirm: p.confirm, children: p.children, sensitivity: p.sensitivity, enabled: !groupOff && !config.tools.disabled.includes(id) };
      }),
    };
  });

  /* ───────── Settings ───────── */

  const ref = z.object({ providerId: z.string().min(1).max(64), model: z.string().trim().min(1).max(200) }).strict();
  const money = z.number().min(0).max(100_000).nullable();
  // A page sends only what it changed; whatever it leaves out stays as it is.
  const configSchema = z
    .object({
      enabled: z.boolean(),
      currency: z.enum(['GBP', 'EUR', 'USD']),
      routing: z.object({ mode: z.enum(['auto', 'economy', 'advanced']), builtInFirst: z.boolean(), economy: ref.nullable(), advanced: ref.nullable(), fallbacks: z.array(ref).max(5) }).strict().partial(),
      limits: z
        .object({
          monthlySpend: money,
          dailySpend: money,
          dailyMessages: z.number().int().min(0).max(10_000).nullable(),
          memberDailyMessages: z.number().int().min(0).max(5_000),
          maxInputTokens: z.number().int().min(1_000).max(1_000_000),
          maxOutputTokens: z.number().int().min(200).max(64_000),
          maxConversationMessages: z.number().int().min(2).max(30),
          backgroundDailyRequests: z.number().int().min(0).max(1_000),
          maxToolRounds: z.number().int().min(1).max(8),
          maxConcurrent: z.number().int().min(1).max(20),
          warnAtPercent: z.number().int().min(10).max(100),
        })
        .strict()
        .partial(),
      access: z.object({ adultsByDefault: z.boolean() }).strict().partial(),
      safeguarding: z.object({ providerModeration: z.boolean(), moderationProviderId: z.string().max(64).nullable(), requireModerationForChildren: z.boolean() }).strict().partial(),
      tools: z.object({ money: z.boolean(), smarthome: z.boolean(), disabled: z.array(z.string().max(64)).max(100) }).strict().partial(),
      // shareDietary (early 0.9.1 pages) is ignored.
      privacy: z
        .object({ memory: z.boolean(), retentionDays: z.number().int().min(1).max(3650).nullable(), allowCloud: z.boolean(), dietaryOptIn: z.boolean(), shareDietary: z.boolean() })
        .strict()
        .partial(),
      briefings: z.object({ aiWritten: z.boolean() }).strict().partial(),
    })
    .strict()
    .partial()
    /** Not a setting: the admin's PIN, needed to keep chats for less time or to protect children less. */
    .extend({ parentPin: z.string().max(12).optional() });

  /** Keeping chats for less time goes in the household's activity log and is told to the other admins. */
  const noteShorterRetention = (req: FastifyRequest, who: { id: string; name: string }, before: number | null, next: number | null) => {
    const [from, to] = [keptFor(before), keptFor(next)];
    ember.log('settings', who.id, `Ember chats are now kept for ${to} (before: ${from})`);
    recordService(req, 'ember-chats-kept-less', `Set Ember to keep chats for ${to} instead of ${from}`, [{ field: 'Ember chats kept for', from, to }]);
    const others = app
      .listMembers()
      .filter((m) => m.role === 'admin' && m.id !== who.id)
      .map((m) => m.id);
    // An empty list would mean everyone.
    if (!others.length) return;
    void Promise.resolve(
      app.services.notify?.send({
        kind: 'system',
        title: 'Ember chats are now kept for less time',
        body: `${who.name} set Ember to keep chats for ${to} (before: ${from}). Older chats are deleted for everyone.`,
        url: '/settings/ember-admin',
        memberIds: others,
        dedupeKey: `ember-retention:${newId()}`,
      }),
    ).catch((err) => app.log.warn({ err }, 'assistant: could not tell the other admins about the chat retention change'));
  };

  app.put('/api/admin/ember/config', admin, async (req): Promise<EmberConfig> => {
    const { parentPin, ...parsed } = parse(configSchema, req.body ?? {});
    const current = ember.config();
    const { shareDietary: _legacy, ...privacy } = parsed.privacy ?? {};
    // The dietary gate only ever takes sharing away: each person's own yes is what lets Ember see their allergies and diets (dietary-consent.ts).
    const next: EmberConfig = {
      enabled: parsed.enabled ?? current.enabled,
      currency: parsed.currency ?? current.currency,
      routing: { ...current.routing, ...parsed.routing, ...(cloud ? realRefs(parsed.routing, current.routing) : {}) },
      limits: { ...current.limits, ...parsed.limits },
      access: { ...current.access, ...parsed.access },
      safeguarding: { ...current.safeguarding, ...parsed.safeguarding },
      tools: { ...current.tools, ...parsed.tools },
      privacy: { ...current.privacy, ...privacy },
      briefings: { ...current.briefings, ...parsed.briefings },
    };
    // Homewick Cloud: the provider, model and spending limits are not the household's to change.
    if (cloud && changesManagedSettings(next, cloud)) throw managedByCloud();
    // Ember is switched on only by agreeing to the note (the consent route).
    if (next.enabled && !current.enabled && !hasConsent(ember)) throw consentRequired();
    const rows = ember.providers();
    const check = (r: EmberModelRef | null, what: string) => {
      if (!r) return;
      const row = rows.find((p) => p.id === r.providerId);
      if (!row) throw badRequest(`The ${what} provider no longer exists.`);
      if (!row.models.some((m) => m.id === r.model)) throw badRequest(`Add ${r.model} to ${row.label}'s models first.`);
    };
    check(next.routing.economy, 'everyday');
    check(next.routing.advanced, 'advanced');
    next.routing.fallbacks.forEach((f) => check(f, 'fallback'));
    if (next.safeguarding.moderationProviderId && !rows.some((p) => p.id === next.safeguarding.moderationProviderId)) throw badRequest('The moderation provider no longer exists.');
    next.tools.disabled = next.tools.disabled.filter((id) => id in TOOL_POLICY);
    const before = ember.config();
    // Older chats are deleted for good, everyone's and the children's safeguarding record included.
    const shorter = keepsLess(next.privacy.retentionDays, before.privacy.retentionDays);
    const childMayUseCloud = app.listMembers().some((m) => {
      if (isGrownUp(m.role)) return false;
      const access = accessFor(ember, { ...before, enabled: true }, m.id, m.role as Role);
      // Their own local-only choice does not count: they can switch it off again themselves.
      return access.allowed && !access.localOnly;
    });
    // One PIN covers both.
    const parent = shorter || loosensConfig(before, next, rows, app.listMembers().some((m) => !isGrownUp(m.role)), childMayUseCloud) ? confirmPin(req, parentPin) : null;
    ember.saveConfig(next);
    if (shorter && parent) noteShorterRetention(req, parent, before.privacy.retentionDays, next.privacy.retentionDays);
    if (before.privacy.dietaryOptIn !== next.privacy.dietaryOptIn) {
      ember.log(
        'settings',
        req.auth?.memberId ?? null,
        next.privacy.dietaryOptIn
          ? 'Let people choose to share their allergies and diets with Ember (each grown-up agrees for themselves; never children)'
          : 'Stopped sharing allergies and diets with Ember for everyone in the household',
      );
    }
    markAdminChanged(ember);
    const changed = (Object.keys(next) as (keyof EmberConfig)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(before[k]));
    if (changed.includes('routing')) {
      const service = (r: EmberModelRef | null) => {
        const row = rows.find((p) => p.id === r?.providerId);
        return row ? PROVIDER_CATALOG[row.kind].label : 'not set';
      };
      recordService(req, 'ai-service-chosen', 'Changed which AI services or models Ember uses', [
        { field: 'Everyday model', from: service(before.routing.economy), to: service(next.routing.economy) },
        { field: 'Advanced model', from: service(before.routing.advanced), to: service(next.routing.advanced) },
      ]);
    }
    if (changed.length) ember.log('settings', req.auth?.memberId ?? null, `Changed Ember settings: ${changed.join(', ')}`);
    if (before.enabled !== next.enabled) ember.log('settings', req.auth?.memberId ?? null, next.enabled ? 'Switched Ember on for the household' : 'Switched Ember off for the household');
    app.bus.publish('assistant');
    return publicConfig(next);
  });

  /* ───────── Agreeing to the privacy note ───────── */

  const agreeSchema = z.object({ version: z.string().max(40), accept: z.literal(true), enable: z.boolean().optional() }).strict();

  /**
   * An admin has read Ember's privacy note and agrees. `version` must be the note this server shows now, so
   * nobody agrees to a page left open from before it changed. `enable` also switches Ember on for the household.
   */
  app.post('/api/admin/ember/consent', admin, async (req): Promise<EmberAdminState['consent']> => {
    const input = parse(agreeSchema, req.body ?? {});
    if (input.version !== EMBER_DISCLAIMER_VERSION) throw httpError(409, 'consent_outdated', 'Ember’s privacy note has changed. Read it again, then agree.');
    const by = req.auth?.memberId ?? null;
    recordConsent(app, ember, by);
    ember.log('settings', by, `Agreed to Ember’s privacy note (version ${EMBER_DISCLAIMER_VERSION})`);
    if (input.enable) {
      const config = ember.config();
      if (!config.enabled) {
        ember.saveConfig({ ...config, enabled: true });
        ember.log('settings', by, 'Switched Ember on for the household');
      }
    }
    // Not markAdminChanged: agreeing is not a change to the set-up, so a key added in Settings → Integrations is still picked up.
    app.bus.publish('assistant');
    return consentState(app, ember);
  });

  /* ───────── Who may use Ember ───────── */

  const accessSchema = z
    .object({
      enabled: z.boolean().optional(),
      dailyMessages: z.number().int().min(0).max(5_000).nullable().optional(),
      groups: z.array(z.string().max(32)).max(30).nullable().optional(),
      localOnly: z.boolean().optional(),
      /** Letting a child use Ember, or loosening their limits, is a parent's decision, confirmed with their PIN. */
      parentPin: z.string().max(12).optional(),
    })
    .strict();

  app.put<{ Params: { id: string } }>('/api/admin/ember/members/:id', admin, async (req): Promise<EmberMemberAccess> => {
    const member = app.getMember(req.params.id);
    if (!member) throw notFound('No such family member');
    const input = parse(accessSchema, req.body ?? {});
    const cur = ember.access(member.id);
    // Left out: the person's own setting stays, whether or not Ember is on for the household just now.
    const enabled = input.enabled ?? cur?.enabled ?? (isGrownUp(member.role) && ember.config().access.adultsByDefault);
    // A child's access counts only with an admin's approval of them as a child (access.ts).
    const child = !isGrownUp(member.role);
    const approved = child && Boolean(cur?.enabled && cur.approvedBy);
    const approving = child && input.enabled === true && !approved;
    const knownGroups = new Set(Object.values(TOOL_POLICY).map((p) => p.group));
    const groups = input.groups === undefined ? (cur?.groups ?? null) : input.groups === null ? null : (input.groups.filter((g) => knownGroups.has(g as never)) as EmberMemberAccess['groups']);
    const dailyMessages = input.dailyMessages === undefined ? (cur?.dailyMessages ?? null) : input.dailyMessages;
    const localOnly = input.localOnly ?? cur?.localOnly ?? false;
    // For a child: more messages a day (none of their own means the household's), another area, or cloud AI again.
    const household = ember.config().limits.memberDailyMessages;
    const before = cur?.groups;
    const loosening =
      (dailyMessages ?? household) > (cur?.dailyMessages ?? household) ||
      (before != null && (groups ?? [...knownGroups]).some((g) => !before.includes(g))) ||
      (Boolean(cur?.localOnly) && !localOnly);
    if (approving || (child && loosening)) confirmPin(req, input.parentPin);
    ember.setAccess({
      memberId: member.id,
      enabled,
      dailyMessages,
      groups,
      localOnly,
      // A child's access is an admin's explicit approval, recorded. A grown-up's row holds none.
      approvedBy: approving ? (req.auth?.memberId ?? null) : child && enabled ? (cur?.approvedBy ?? null) : null,
      approvedAt: approving ? new Date().toISOString() : child && enabled ? (cur?.approvedAt ?? null) : null,
    });
    markAdminChanged(ember);
    ember.log('access', req.auth?.memberId ?? null, `${input.enabled === undefined ? 'Changed limits on' : input.enabled ? 'Allowed' : 'Switched off'} Ember for ${member.name}${member.role === 'child' ? ' (child)' : ''}`);
    app.bus.publish('assistant');
    return membersView().find((m) => m.memberId === member.id)!;
  });

  /* ───────── Blocked words and restricted categories ───────── */

  const CATEGORIES: EmberSafetyCategory[] = ['sexual', 'grooming', 'violence', 'weapons', 'dangerous', 'substances', 'gambling', 'harassment', 'self_harm', 'privacy'];
  const ruleSchema = z.object({ text: z.string().trim().min(1).max(80), scope: z.enum(['household', 'children']) }).strict();

  app.post('/api/admin/ember/rules', admin, async (req): Promise<EmberRule> => {
    const input = parse(ruleSchema, req.body ?? {});
    if (/[\u0000-\u001f]/.test(input.text)) throw badRequest('Use plain words.');
    if (ember.rules().some((r) => r.scope === input.scope && r.text.toLowerCase() === input.text.toLowerCase())) throw badRequest('That rule is already there.');
    const rule = ember.addRule(input.text.includes(' ') ? 'phrase' : 'word', input.scope, input.text, req.auth?.memberId ?? null);
    ember.log('rule', req.auth?.memberId ?? null, `Added a blocked ${rule.kind} (${input.scope === 'children' ? 'children' : 'everyone'})`);
    return rule;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/ember/rules/:id', admin, async (req) => {
    if (!ember.rules().some((r) => r.id === req.params.id)) throw notFound('No such rule');
    // The household's words apply to children too, so removing either kind asks.
    confirmPin(req, (req.body as { parentPin?: unknown } | undefined)?.parentPin);
    ember.deleteRule(req.params.id);
    ember.log('rule', req.auth?.memberId ?? null, 'Removed a blocked word or phrase');
    return { ok: true };
  });

  app.put('/api/admin/ember/safety', admin, async (req) => {
    const list = z.array(z.enum(CATEGORIES as [string, ...string[]])).max(20).optional();
    const input = parse(z.object({ childRestricted: list, householdRestricted: list, parentPin: z.string().max(12).optional() }).strict(), req.body ?? {});
    // A list left out stays as it is.
    const current = ember.safety();
    const next = {
      childRestricted: [...new Set(input.childRestricted ?? current.childRestricted)] as EmberSafetyCategory[],
      householdRestricted: [...new Set(input.householdRestricted ?? current.householdRestricted)] as EmberSafetyCategory[],
    };
    if (liftsRestriction(current, next)) confirmPin(req, input.parentPin);
    ember.saveSafety(next);
    ember.log('rule', req.auth?.memberId ?? null, 'Changed restricted categories');
    app.bus.publish('assistant');
    return next;
  });

  /** The rule tester: what would happen to this message, for a grown-up or a child. Nothing is stored. */
  app.post('/api/admin/ember/rules/test', admin, async (req): Promise<EmberRuleTestResult> => {
    const input = parse(z.object({ text: z.string().max(2_000), child: z.boolean() }).strict(), req.body ?? {});
    return checkInput(input.text, { child: input.child, safety: ember.safety(), rules: ember.rules() });
  });

  /* ───────── Activity and diagnostics ───────── */

  app.get<{ Querystring: { days?: string } }>('/api/admin/ember/usage', admin, async (req) => {
    const days = Math.min(400, Math.max(1, Math.floor(Number(req.query.days ?? 30)) || 30));
    const usage = usageSummary(app, state, days);
    if (!cloud) return usage;
    // On Homewick Cloud: who used Ember and how often.
    return { ...usage, totals: { ...usage.totals, inputTokens: 0, outputTokens: 0 }, byModel: [], providers: [], warnings: [] };
  });

  app.get('/api/admin/ember/activity', admin, async (): Promise<EmberActivity[]> => {
    const lines = ember.activity(200);
    // The AI service's own faults are for whoever runs it. Everything about the family's use of Ember stays.
    return cloud ? lines.filter((a) => a.kind !== 'failure') : lines;
  });

  /** Homewick Cloud: this household's Ember allowance, as the AI gateway reports it (cached for a minute). */
  app.get('/api/admin/ember/allowance', admin, async (): Promise<EmberCloudAllowance> => {
    if (!cloud) throw notFound('Ember is not provided by Homewick Cloud on this server.');
    // Which model is Homewick Cloud's business: the household sees what is left and when it starts again.
    return { ...(await cloud.allowance()), model: null };
  });

  app.post('/api/admin/ember/diagnostics', admin, async (): Promise<EmberDiagnostics> => {
    notCloud();
    const config = ember.config();
    const rows = ember.providers();
    const providers = await Promise.all(
      rows.map(async (row) => {
        if (!row.enabled) return { id: row.id, label: row.label, location: row.location, ok: false, message: 'Switched off', models: [], latencyMs: null };
        const r = await state.providers.test(row);
        return { id: row.id, label: row.label, location: row.location, ...r };
      }),
    );
    const name = (r: EmberModelRef | null) => {
      if (!r) return null;
      const row = rows.find((p) => p.id === r.providerId);
      return row ? `${row.label}: ${r.model}` : null;
    };
    const problems: string[] = [];
    if (!config.enabled) problems.push('Ember is switched off for the household.');
    if (!config.routing.economy && !config.routing.advanced) problems.push('No model is chosen, so Ember can only give built-in answers.');
    const hasCap = config.limits.monthlySpend !== null || config.limits.dailySpend !== null;
    for (const r of [config.routing.economy, config.routing.advanced, ...config.routing.fallbacks]) {
      if (!r) continue;
      const row = rows.find((p) => p.id === r.providerId);
      const m = row?.models.find((x) => x.id === r.model);
      if (row?.location === 'cloud' && hasCap && (m?.inputPricePerMillion == null || m?.outputPricePerMillion == null)) problems.push(`${row.label}: ${r.model} has no price, so it is blocked while a spending limit is set.`);
      if (row?.location === 'cloud' && !config.privacy.allowCloud) problems.push(`${row.label} is a cloud provider, but cloud processing is switched off.`);
    }
    for (const p of providers) if (!p.ok && p.message !== 'Switched off') problems.push(`${p.label}: ${p.message}`);
    return { providers, routing: { economy: name(config.routing.economy), advanced: name(config.routing.advanced), fallbacks: config.routing.fallbacks.map(name).filter((x): x is string => Boolean(x)) }, problems };
  });

  /** Models the provider says it has, to pick from (no charge). */
  app.get<{ Params: { id: string } }>('/api/admin/ember/providers/:id/models', admin, async (req) => {
    notCloud();
    notDemo();
    const row = providerOr404(req.params.id);
    const result = await state.providers.test(row);
    return { ok: result.ok, message: result.message, models: result.models };
  });
}
