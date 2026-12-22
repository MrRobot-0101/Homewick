/**
 * Settings → Ember, for family admins: AI providers (this file grows with each part of Ember 2.0).
 * Keys are write-only: they are saved here and only ever shown masked.
 */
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
import { accessFor } from './access.js';
import { checkInput } from './safety/index.js';
import { TOOL_POLICY } from './tool-policy.js';
import { toolLabel } from './tools.js';
import { isMaskedSecret } from '../../core/settings.js';
import { httpError, notFound, parse } from '../../core/util.js';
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

export function registerEmberAdmin(app: FastifyInstance, state: AssistantState): void {
  const { ember, cloud } = state;
  /** On Homewick Cloud there is nothing to add: the managed provider is the only one. */
  const catalog = (): EmberProviderInfo[] => (cloud ? [] : PROVIDER_KINDS.map((k) => PROVIDER_CATALOG[k]));
  /** Homewick Cloud sets the provider, its key, address and model: refused before anything is read or saved. */
  const notManaged = () => {
    if (cloud) throw managedByCloud();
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
    else if (existing && existing.kind === 'custom' && (input.location ?? existing.location) !== existing.location) apiKey = '';
    else if (existing && existing.kind === 'custom' && input.baseUrl !== undefined && sameAddress(input.baseUrl, existing.baseUrl) === false) apiKey = '';
    const legacyAnthropic = kind === 'anthropic' && existing !== null && existing.apiKey === '';
    if (info.needsKey && !apiKey && !legacyAnthropic) throw badRequest(`${info.label} needs an API key.`);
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

  app.get('/api/admin/ember/providers', admin, async (): Promise<{ providers: EmberProvider[]; catalog: EmberProviderInfo[] }> => {
    await cloud?.currentModel();
    return { providers: ember.providers().map(publicProvider), catalog: catalog() };
  });

  app.post('/api/admin/ember/providers', admin, async (req): Promise<EmberProvider> => {
    notManaged();
    notDemo();
    const input = parse(providerSchema, req.body ?? {}) as EmberProviderInput;
    const row = ember.insertProvider(await validated(input, null));
    markAdminChanged(ember);
    ember.log('provider', req.auth?.memberId ?? null, `Added provider ${row.label}`);
    recordService(req, 'ai-service-added', `Added an AI service for Ember: ${PROVIDER_CATALOG[row.kind].label}`, [{ field: 'Address', from: null, to: hostOf(row) }]);
    app.bus.publish('assistant');
    return publicProvider(row);
  });

  app.put<{ Params: { id: string } }>('/api/admin/ember/providers/:id', admin, async (req): Promise<EmberProvider> => {
    notManaged();
    notDemo();
    const existing = providerOr404(req.params.id);
    const input = parse(providerSchema, { kind: existing.kind, ...(req.body as object) }) as EmberProviderInput;
    const next = await validated(input, existing);
    const row = ember.updateProvider(existing.id, next)!;
    ember.saveConfig(pruneRefs(ember.config(), ember.providers()));
    markAdminChanged(ember);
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
    ember.deleteProvider(existing.id);
    ember.saveConfig(pruneRefs(ember.config(), ember.providers()));
    markAdminChanged(ember);
    ember.log('provider', req.auth?.memberId ?? null, `Removed provider ${existing.label}`);
    recordService(req, 'ai-service-removed', `Removed an AI service from Ember: ${PROVIDER_CATALOG[existing.kind].label}`);
    app.bus.publish('assistant');
    return { ok: true };
  });

  /** Connection test. Lists models, which no provider charges for. */
  app.post<{ Params: { id: string } }>('/api/admin/ember/providers/:id/test', admin, async (req) => {
    notDemo();
    const row = providerOr404(req.params.id);
    const result = await state.providers.test(row);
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
    // Homewick Cloud: the model the gateway names (cached for a minute), so the settings show it.
    await cloud?.currentModel();
    const config = ember.config();
    return {
      managed: Boolean(cloud),
      consent: consentState(app, ember),
      config,
      providers: ember.providers().map(publicProvider),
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
  const configSchema = z
    .object({
      enabled: z.boolean(),
      currency: z.enum(['GBP', 'EUR', 'USD']),
      routing: z.object({ mode: z.enum(['auto', 'economy', 'advanced']), builtInFirst: z.boolean(), economy: ref.nullable(), advanced: ref.nullable(), fallbacks: z.array(ref).max(5) }).strict(),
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
        .strict(),
      access: z.object({ adultsByDefault: z.boolean() }).strict(),
      safeguarding: z.object({ providerModeration: z.boolean(), moderationProviderId: z.string().max(64).nullable(), requireModerationForChildren: z.boolean() }).strict(),
      tools: z.object({ money: z.boolean(), smarthome: z.boolean(), disabled: z.array(z.string().max(64)).max(100) }).strict(),
      // dietaryOptIn may be missing from an older page: it then stays as it is. shareDietary (early 0.9.1 pages) is ignored.
      privacy: z
        .object({ memory: z.boolean(), retentionDays: z.number().int().min(1).max(3650).nullable(), allowCloud: z.boolean(), dietaryOptIn: z.boolean().optional(), shareDietary: z.boolean().optional() })
        .strict(),
      briefings: z.object({ aiWritten: z.boolean() }).strict(),
    })
    .strict();

  app.put('/api/admin/ember/config', admin, async (req): Promise<EmberConfig> => {
    const parsed = parse(configSchema, req.body ?? {});
    const current = ember.config();
    const { shareDietary: _legacy, dietaryOptIn, ...privacy } = parsed.privacy;
    // The gate only ever takes sharing away: each person's own yes is what lets Ember see their allergies and diets (dietary-consent.ts).
    const next: EmberConfig = { ...parsed, privacy: { ...privacy, dietaryOptIn: dietaryOptIn ?? current.privacy.dietaryOptIn } };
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
    ember.saveConfig(next);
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
    return next;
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
      enabled: z.boolean(),
      dailyMessages: z.number().int().min(0).max(5_000).nullable().optional(),
      groups: z.array(z.string().max(32)).max(30).nullable().optional(),
      localOnly: z.boolean().optional(),
      /** Letting a child use Ember is a parent's decision, confirmed with their PIN like other safeguards. */
      parentPin: z.string().max(12).optional(),
    })
    .strict();

  app.put<{ Params: { id: string } }>('/api/admin/ember/members/:id', admin, async (req): Promise<EmberMemberAccess> => {
    const member = app.getMember(req.params.id);
    if (!member) throw notFound('No such family member');
    const input = parse(accessSchema, req.body ?? {});
    const cur = ember.access(member.id);
    if (member.role === 'child' && input.enabled && !(cur?.enabled ?? false)) app.homewickAuth.confirmParent(req, input.parentPin);
    const knownGroups = new Set(Object.values(TOOL_POLICY).map((p) => p.group));
    const groups = input.groups === undefined ? (cur?.groups ?? null) : input.groups === null ? null : (input.groups.filter((g) => knownGroups.has(g as never)) as EmberMemberAccess['groups']);
    const turningOn = input.enabled && !(cur?.enabled ?? false);
    ember.setAccess({
      memberId: member.id,
      enabled: input.enabled,
      dailyMessages: input.dailyMessages === undefined ? (cur?.dailyMessages ?? null) : input.dailyMessages,
      groups,
      localOnly: input.localOnly ?? cur?.localOnly ?? false,
      // A child's access is an admin's explicit approval, recorded.
      approvedBy: input.enabled ? (turningOn ? (req.auth?.memberId ?? null) : (cur?.approvedBy ?? req.auth?.memberId ?? null)) : null,
      approvedAt: input.enabled ? (turningOn ? new Date().toISOString() : (cur?.approvedAt ?? new Date().toISOString())) : null,
    });
    markAdminChanged(ember);
    ember.log('access', req.auth?.memberId ?? null, `${input.enabled ? 'Allowed' : 'Switched off'} Ember for ${member.name}${member.role === 'child' ? ' (child)' : ''}`);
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
    if (!ember.deleteRule(req.params.id)) throw notFound('No such rule');
    ember.log('rule', req.auth?.memberId ?? null, 'Removed a blocked word or phrase');
    return { ok: true };
  });

  app.put('/api/admin/ember/safety', admin, async (req) => {
    const input = parse(z.object({ childRestricted: z.array(z.enum(CATEGORIES as [string, ...string[]])).max(20), householdRestricted: z.array(z.enum(CATEGORIES as [string, ...string[]])).max(20) }).strict(), req.body ?? {});
    const next = { childRestricted: [...new Set(input.childRestricted)] as EmberSafetyCategory[], householdRestricted: [...new Set(input.householdRestricted)] as EmberSafetyCategory[] };
    ember.saveSafety(next);
    ember.log('rule', req.auth?.memberId ?? null, 'Changed restricted categories');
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
    return usageSummary(app, state, days);
  });

  app.get('/api/admin/ember/activity', admin, async (): Promise<EmberActivity[]> => ember.activity(200));

  /** Homewick Cloud: this household's Ember allowance, as the AI gateway reports it (cached for a minute). */
  app.get('/api/admin/ember/allowance', admin, async (): Promise<EmberCloudAllowance> => {
    if (!cloud) throw notFound('Ember is not provided by Homewick Cloud on this server.');
    return cloud.allowance();
  });

  app.post('/api/admin/ember/diagnostics', admin, async (): Promise<EmberDiagnostics> => {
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
    notDemo();
    const row = providerOr404(req.params.id);
    const result = await state.providers.test(row);
    return { ok: result.ok, message: result.message, models: result.models };
  });
}
