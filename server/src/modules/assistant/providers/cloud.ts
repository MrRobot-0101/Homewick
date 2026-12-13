/**
 * Homewick Cloud: managed Ember.
 *
 * A Homewick Cloud household's server is started with HOMEWICK_AI_GATEWAY_URL and HOMEWICK_AI_GATEWAY_TOKEN
 * (core/config.ts). Then, and only then, Ember's one AI provider is the Homewick Cloud AI gateway, which
 * speaks the Anthropic Messages API, holds the real Anthropic key and enforces this household's (and
 * Homewick Cloud's) usage limits. The contract is docs/cloud/ember-gateway-contract.md.
 *
 * - The managed provider is decided here, from the environment. It is never stored in the database, and
 *   nothing an admin does can add, change or remove it, pick another model, or set a spending limit
 *   (managedStore below; the admin routes refuse with 409 managed_by_cloud).
 * - The token only ever goes to the gateway, in the x-api-key header: never to a redirect, never into a
 *   response, the database, an export, an error or the log.
 * - The gateway names the model (GET /v1/models, the first one); Ember sends that one and no other.
 * - Requests carry only text and client-defined tools: no prompt caching, betas or fallbacks.
 * - Every 429 means an allowance is used up; it becomes a plain sentence for the person chatting.
 * - The allowance (GET /v1/allowance) is optional: a gateway without it is fine.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { EmberCloudAllowance, EmberCloudStatus, EmberConfig, EmberModelRef } from '@homewick/shared';
import type { AiGatewayConfig } from '../../../core/config.js';
import { httpError } from '../../../core/util.js';
import type { EmberStore, ProviderRow } from '../ember-store.js';
import { BRIEFING_EFFORT, type LlmClientFactory, type LlmEndpoint } from '../model.js';
import { AnthropicAdapter } from './anthropic.js';
import { ProviderError, type ProviderAdapter, type UsageLimit } from './types.js';

export const CLOUD_PROVIDER_ID = 'homewick-cloud';
export const CLOUD_LABEL = 'Homewick Cloud';
/** Sent on every request to the gateway, whatever the SDK would send by itself. */
export const GATEWAY_ANTHROPIC_VERSION = '2023-06-01';
/** How long the model and the allowance are reused; after a failure they are asked for again sooner. */
export const GATEWAY_CACHE_MS = 60_000;
export const GATEWAY_RETRY_MS = 15_000;
/** GET /v1/models and GET /v1/allowance. */
export const GATEWAY_LOOKUP_TIMEOUT_MS = 5_000;
/** One chat request to the gateway, streaming included. */
export const GATEWAY_CHAT_TIMEOUT_SECONDS = 120;
/** Stands in for the model in Ember's own records until the gateway has named one. Never sent. */
const MODEL_PENDING = 'homewick-cloud';
const MAX_LOOKUP_CHARS = 256 * 1024;
/** How long members are told the allowance is used up after a 429 that gave no reset time. */
const LIMIT_REMEMBERED_MS = 60 * 60_000;

export const MANAGED_MESSAGE = 'Ember is provided by Homewick Cloud here, so its AI provider, model and spending limits are set by Homewick Cloud.';
export const ALLOWANCE_UNAVAILABLE = 'Allowance unavailable right now.';
export const ALLOWANCE_NOT_OFFERED = "Your household's AI allowance is managed by Homewick Cloud.";
const ADMIN_REFUSED = "Homewick Cloud didn't accept this household's Ember credential. Check the household's Homewick Cloud account.";
/** For the person chatting. */
export const LIMIT_MESSAGE = "This month's Ember allowance has been used.";
export const CLOUD_BUSY_MESSAGE = 'Ember is busy across Homewick Cloud right now. Try again later.';
export const CLOUD_REFUSED_MESSAGE = "Ember can't use Homewick Cloud's AI for this household right now. An admin can check the household's Homewick Cloud account.";
const NO_MODEL_MESSAGE = "Homewick Cloud didn't say which AI model Ember may use.";

/** What an admin route answers when asked to change something Homewick Cloud sets. */
export const managedByCloud = () => httpError(409, 'managed_by_cloud', MANAGED_MESSAGE);

/** The gateway this server uses, or null when self-hosted. A demo never talks to one. */
export function gatewayOf(app: FastifyInstance): AiGatewayConfig | null {
  return app.config.demo ? null : (app.config.aiGateway ?? null);
}

const safeJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

/** The gateway's own sentence, kept only when it is short and plain, and never if it holds the credential. */
function plainSentence(value: unknown, secrets: string[]): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim().replace(/\s+/g, ' ');
  if (text.length < 3 || text.length > 200) return null;
  if (/[\u0000-\u001f\u007f<>{}]|https?:|www\./i.test(text)) return null;
  for (const s of secrets) if (s && (text.includes(s) || text.includes(s.slice(0, 12)) || text.includes(s.slice(-12)))) return null;
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

/**
 * What a 429 from the gateway says. Every 429 means an allowance is used up; its body is not fixed, so
 * the scope, reset time and message are read only when present and well formed.
 */
export function limitOf(body: unknown, secrets: string[] = []): UsageLimit {
  const e = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  const err = e && typeof e === 'object' ? (e as Record<string, unknown>) : {};
  const at = typeof err.resets_at === 'string' && iso.safeParse(err.resets_at).success ? new Date(err.resets_at).toISOString() : null;
  return { scope: err.scope === 'global' ? 'global' : 'household', resetsAt: at, message: plainSentence(err.message, secrets) };
}

/** A whole Messages API reply as the server-sent events of a streamed one, for a gateway that answers a stream with JSON. */
export function messageToEvents(message: Record<string, unknown>): string {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify({ type, ...(data as object) })}\n\n`;
  const content = Array.isArray(message.content) ? (message.content as Record<string, unknown>[]) : [];
  const usage = (message.usage ?? {}) as Record<string, unknown>;
  let out = ev('message_start', { message: { ...message, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 0 } } });
  content.forEach((block, index) => {
    if (block.type === 'text') {
      out += ev('content_block_start', { index, content_block: { type: 'text', text: '' } });
      out += ev('content_block_delta', { index, delta: { type: 'text_delta', text: String(block.text ?? '') } });
    } else if (block.type === 'tool_use') {
      out += ev('content_block_start', { index, content_block: { ...block, input: {} } });
      out += ev('content_block_delta', { index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input ?? {}) } });
    } else {
      out += ev('content_block_start', { index, content_block: block });
    }
    out += ev('content_block_stop', { index });
  });
  out += ev('message_delta', { delta: { stop_reason: message.stop_reason ?? 'end_turn', stop_sequence: message.stop_sequence ?? null }, usage: { output_tokens: Number(usage.output_tokens ?? 0) } });
  out += ev('message_stop', {});
  return out;
}

/**
 * Sends a request to the gateway, and nowhere else:
 * - only to the gateway's own origin, at the exact path (no query string), never following a redirect;
 * - with the credential in x-api-key (never Authorization), anthropic-version 2023-06-01 and no anthropic-beta;
 * - a 429 is marked as not worth retrying (it means an allowance is used up), so the SDK does not ask again;
 * - a whole JSON reply to a streamed request is turned into the stream the SDK expects.
 */
export function gatewayFetch(gateway: AiGatewayConfig): LlmEndpoint['fetch'] {
  const origin = new URL(gateway.url).origin;
  return async (input, init) => {
    const target = new URL(input instanceof Request ? input.url : String(input));
    if (target.origin !== origin) throw new Error('Homewick Cloud requests only go to its AI gateway.');
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    // The credential goes in x-api-key and nowhere else (the SDK would send it as a bearer token).
    headers.delete('authorization');
    headers.set('x-api-key', gateway.token);
    headers.set('anthropic-version', GATEWAY_ANTHROPIC_VERSION);
    headers.delete('anthropic-beta');
    const streamed = typeof init?.body === 'string' && (safeJson(init.body) as { stream?: unknown } | null)?.stream === true;
    const res = await globalThis.fetch(`${target.origin}${target.pathname}`, { ...init, headers, redirect: 'error' });
    const json = (res.headers.get('content-type') ?? '').includes('application/json');
    if (res.status === 429) {
      const text = await res.text().catch(() => '');
      const out = new Headers(res.headers);
      out.delete('content-length');
      out.delete('content-encoding');
      out.set('x-should-retry', 'false');
      return new Response(text, { status: 429, statusText: res.statusText, headers: out });
    }
    if (streamed && res.status === 200 && json) {
      const message = safeJson(await res.text());
      if (message && typeof message === 'object' && (message as { type?: unknown }).type === 'message') {
        return new Response(messageToEvents(message as Record<string, unknown>), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return new Response('', { status: 502, headers: { 'content-type': 'application/json' } });
    }
    return res;
  };
}

const iso = z.string().datetime({ offset: true });
const modelId = z
  .string()
  .trim()
  .regex(/^[\w.:@/-]{1,200}$/);
/** GET /v1/models, in the Anthropic models-list shape. Only the first id is used. */
const modelsSchema = z.object({ data: z.array(z.object({ id: modelId })).min(1) });
/** GET /v1/allowance, when the gateway has it. Fields Homewick does not know are ignored. */
const allowanceSchema = z.object({
  model: modelId.optional(),
  status: z.enum(['ok', 'limited', 'suspended']),
  period: z.object({ start: iso, end: iso }),
  household: z.object({
    unit: z.enum(['tokens', 'requests', 'gbp_pence']),
    limit: z.number().min(0),
    used: z.number().min(0),
    remaining: z.number(),
  }),
});

/** "1 January", in the household's time zone. */
function dayMonth(when: string, timeZone: string): string | null {
  const d = new Date(when);
  if (Number.isNaN(d.getTime())) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(d);
  }
}

interface Cached<T> {
  at: number;
  value: T;
  /** Kept for the full minute (a good answer, or a gateway that has no allowance to give). */
  settled: boolean;
}

/** One cached lookup on the gateway: fresh for a minute, retried sooner after a failure, one request at a time. */
class Lookup<T> {
  cached: Cached<T> | null = null;
  private inflight: Promise<T> | null = null;

  constructor(
    private readonly clock: () => number,
    private readonly load: () => Promise<{ value: T; settled: boolean }>,
  ) {}

  fresh(): boolean {
    const c = this.cached;
    return Boolean(c && this.clock() - c.at < (c.settled ? GATEWAY_CACHE_MS : GATEWAY_RETRY_MS));
  }

  get(force = false): Promise<T> {
    if (!force && this.cached && this.fresh()) return Promise.resolve(this.cached.value);
    if (this.inflight) return this.inflight;
    this.inflight = this.load()
      .then(({ value, settled }) => {
        this.cached = { at: this.clock(), value, settled };
        return value;
      })
      .finally(() => {
        this.inflight = null;
      });
    return this.inflight;
  }

  invalidate(): void {
    this.cached = null;
  }
}

/** The managed provider of one server: its model, allowance, health and adapter. */
export class CloudAi {
  /** The model the gateway named last; kept when a later lookup fails. */
  private lastModel: string | null = null;
  private readonly models: Lookup<string | null>;
  private readonly allowances: Lookup<Omit<EmberCloudAllowance, 'model'>>;
  /** The last "household allowance used up" the gateway answered a chat with. */
  private lastLimit: (UsageLimit & { at: number; text: string }) | null = null;
  private healthState: { status: ProviderRow['healthStatus']; message: string; checkedAt: string | null } = { status: 'unknown', message: '', checkedAt: null };
  private readonly createdAt = new Date().toISOString();
  readonly endpoint: LlmEndpoint;

  constructor(
    private readonly app: FastifyInstance,
    private readonly gateway: AiGatewayConfig,
    private readonly clock: () => number = Date.now,
  ) {
    this.endpoint = { baseURL: gateway.url, fetch: gatewayFetch(gateway), headers: { 'anthropic-version': GATEWAY_ANTHROPIC_VERSION } };
    this.models = new Lookup(clock, () => this.fetchModel());
    this.allowances = new Lookup(clock, () => this.fetchAllowance());
  }

  /** The credential, only so that replies can be checked for it. Never returned or logged. */
  secrets(): string[] {
    return [this.gateway.token];
  }

  /** The model to use: from the gateway's model list (cached for a minute), else the last one it named. */
  async currentModel(force = false): Promise<string | null> {
    const model = await this.models.get(force);
    return model ?? this.lastModel;
  }

  /** The model as Ember's records show it, without waiting. */
  model(): string {
    return this.lastModel ?? MODEL_PENDING;
  }

  ref(): EmberModelRef {
    return { providerId: CLOUD_PROVIDER_ID, model: this.model() };
  }

  /** The managed provider, as the rest of Ember sees a provider. No key and no address: those stay here. */
  row(): ProviderRow {
    const model = this.model();
    return {
      id: CLOUD_PROVIDER_ID,
      kind: 'homewick-cloud',
      label: CLOUD_LABEL,
      location: 'cloud',
      baseUrl: '',
      apiKey: '',
      enabled: true,
      timeoutSeconds: GATEWAY_CHAT_TIMEOUT_SECONDS,
      requestsPerMinute: 30,
      retries: 1,
      models: [{ id: model, label: model, inputPricePerMillion: null, outputPricePerMillion: null, tools: true, contextTokens: null }],
      healthStatus: this.healthState.status,
      healthMessage: this.healthState.message,
      healthCheckedAt: this.healthState.checkedAt,
      createdAt: this.createdAt,
    };
  }

  setHealth(status: ProviderRow['healthStatus'], message: string): void {
    this.healthState = { status, message, checkedAt: new Date(this.clock()).toISOString() };
  }

  /** The allowance (cached for a minute), with the model Ember uses. */
  async allowance(force = false): Promise<EmberCloudAllowance> {
    const [a, model] = await Promise.all([this.allowanceOnly(force), this.currentModel(force)]);
    return { ...a, model };
  }

  private allowanceOnly(force = false): Promise<Omit<EmberCloudAllowance, 'model'>> {
    const startedAt = this.clock();
    return this.allowances.get(force).then((a) => {
      // The allowance is the gateway's word on it: an answer asked for after a limit replaces it.
      if (a.available && this.lastLimit && startedAt >= this.lastLimit.at) this.lastLimit = null;
      return a;
    });
  }

  private timezone(): string {
    try {
      return this.app.settings.get().timezone || 'UTC';
    } catch {
      return 'UTC';
    }
  }

  /** "This month's Ember allowance has been used. It resets on 1 January." */
  limitMessage(limit: Pick<UsageLimit, 'resetsAt' | 'message'> | null): string {
    const resets = limit?.resetsAt ?? this.allowances.cached?.value.periodEnd ?? null;
    const when = resets ? dayMonth(resets, this.timezone()) : null;
    if (when) return `${LIMIT_MESSAGE} It resets on ${when}.`;
    return limit?.message ?? LIMIT_MESSAGE;
  }

  private currentLimit(): (UsageLimit & { at: number; text: string }) | null {
    const l = this.lastLimit;
    // Until it resets; without a reset time, for an hour (a later answer from the gateway clears it sooner).
    if (l && (l.resetsAt ? Date.parse(l.resetsAt) <= this.clock() : this.clock() - l.at > LIMIT_REMEMBERED_MS)) this.lastLimit = null;
    return this.lastLimit;
  }

  /** For GET /api/assistant/status: is chat with AI going to be refused for now, and why. Never waits. */
  status(): EmberCloudStatus {
    if (!this.allowances.fresh()) void this.allowanceOnly().catch(() => undefined);
    const a = this.allowances.cached?.value ?? null;
    const limit = this.currentLimit();
    if (limit) return { limited: true, message: limit.text };
    if (a?.status === 'limited') return { limited: true, message: this.limitMessage(null) };
    if (a?.status === 'suspended') return { limited: true, message: CLOUD_REFUSED_MESSAGE };
    return { limited: false, message: null };
  }

  /** The gateway's own refusals, as sentences for the person chatting. Anything else is classified as usual. */
  classify(err: unknown): ProviderError | null {
    if (!(err instanceof Anthropic.APIError) || !err.status) return null;
    if (err.status === 429) {
      const limit = limitOf(err.error, this.secrets());
      if (limit.scope === 'global') return new ProviderError('limit_reached', CLOUD_BUSY_MESSAGE, 429, limit);
      const text = this.limitMessage(limit);
      this.lastLimit = { ...limit, at: this.clock(), text };
      this.allowances.invalidate();
      return new ProviderError('limit_reached', text, 429, limit);
    }
    if (err.status === 401 || err.status === 403) {
      this.allowances.invalidate();
      this.models.invalidate();
      return new ProviderError('cloud_refused', CLOUD_REFUSED_MESSAGE, err.status);
    }
    return null;
  }

  /** The Anthropic adapter, pointed at the gateway with this household's credential and the gateway's model. */
  adapter(factory: LlmClientFactory, leanModels: Set<string>): ProviderAdapter {
    const inner = new AnthropicAdapter({
      app: this.app,
      apiKey: this.gateway.token,
      timeoutMs: GATEWAY_CHAT_TIMEOUT_SECONDS * 1000,
      factory,
      leanModels,
      effort: BRIEFING_EFFORT,
      endpoint: this.endpoint,
      reportHealth: false,
      plain: true,
      classifyError: (err) => this.classify(err),
    });
    return {
      kind: 'homewick-cloud',
      location: 'cloud',
      capabilities: (model) => inner.capabilities(model),
      chat: async (request, onText) => {
        // Only ever the gateway's model, whatever the request asked for.
        const model = await this.currentModel();
        if (!model) throw new ProviderError('server', NO_MODEL_MESSAGE);
        const result = await inner.chat({ ...request, model }, onText);
        this.lastLimit = null; // the gateway answered, so the allowance is not used up
        return result;
      },
    };
  }

  /** The connection test and diagnostics: asks for the model list (free), never sends a chat message. */
  async check(): Promise<{ ok: boolean; message: string; models: string[]; latencyMs: number | null }> {
    const started = Date.now();
    const model = await this.models.get(true);
    if (!model) {
      const message = `Couldn't reach Homewick Cloud's AI. ${NO_MODEL_MESSAGE}`;
      this.setHealth('error', message);
      return { ok: false, message, models: [], latencyMs: null };
    }
    this.setHealth('ok', 'Connected');
    return { ok: true, message: `Connected to Homewick Cloud. Ember uses ${model}.`, models: [model], latencyMs: Date.now() - started };
  }

  /** GET on the gateway with the credential. Null when it could not be reached. */
  private async lookup(path: '/v1/models' | '/v1/allowance'): Promise<{ status: number; body: unknown } | null> {
    try {
      const res = await this.endpoint.fetch(`${this.gateway.url}${path}`, {
        method: 'GET',
        headers: { 'x-api-key': this.gateway.token, 'anthropic-version': GATEWAY_ANTHROPIC_VERSION, accept: 'application/json' },
        signal: AbortSignal.timeout(GATEWAY_LOOKUP_TIMEOUT_MS),
      });
      const text = await res.text().catch(() => '');
      return { status: res.status, body: text.length > MAX_LOOKUP_CHARS ? null : safeJson(text) };
    } catch {
      this.app.log.warn({ path }, 'Homewick Cloud: could not reach the AI gateway');
      return null;
    }
  }

  private async fetchModel(): Promise<{ value: string | null; settled: boolean }> {
    const res = await this.lookup('/v1/models');
    if (!res) return { value: null, settled: false };
    const parsed = res.status === 200 ? modelsSchema.safeParse(res.body) : null;
    if (!parsed?.success) {
      this.app.log.warn({ status: res.status }, 'Homewick Cloud: the AI gateway did not name a model');
      return { value: null, settled: false };
    }
    this.lastModel = parsed.data.data[0].id;
    return { value: this.lastModel, settled: true };
  }

  private async fetchAllowance(): Promise<{ value: Omit<EmberCloudAllowance, 'model'>; settled: boolean }> {
    const checkedAt = new Date(this.clock()).toISOString();
    const none = (message: string, settled = false) => ({
      value: { available: false, message, status: null, periodStart: null, periodEnd: null, unit: null, limit: null, used: null, remaining: null, checkedAt },
      settled,
    });
    const res = await this.lookup('/v1/allowance');
    if (!res) return none(ALLOWANCE_UNAVAILABLE);
    // A gateway without an allowance endpoint: Homewick Cloud manages it, there are just no figures to show.
    if (res.status === 404 || res.status === 405) return none(ALLOWANCE_NOT_OFFERED, true);
    if (res.status === 401 || res.status === 403) {
      this.app.log.warn({ status: res.status }, 'Homewick Cloud: the AI gateway turned down this household credential');
      return none(ADMIN_REFUSED);
    }
    const parsed = res.status === 200 ? allowanceSchema.safeParse(res.body) : null;
    if (!parsed?.success) {
      this.app.log.warn({ status: res.status }, 'Homewick Cloud: the Ember allowance is unavailable');
      return none(ALLOWANCE_UNAVAILABLE);
    }
    const a = parsed.data;
    return {
      value: {
        available: true,
        message: null,
        status: a.status,
        periodStart: new Date(a.period.start).toISOString(),
        periodEnd: new Date(a.period.end).toISOString(),
        unit: a.household.unit,
        limit: a.household.limit,
        used: a.household.used,
        remaining: a.household.remaining,
        checkedAt,
      },
      settled: true,
    };
  }
}

/** True when a saved config would change what Homewick Cloud sets: the provider, the model or a spending limit. */
export function changesManagedSettings(next: EmberConfig, cloud: CloudAi): boolean {
  const model = cloud.model();
  const isCloud = (r: EmberModelRef | null) => r !== null && r.providerId === CLOUD_PROVIDER_ID && r.model === model;
  return !isCloud(next.routing.economy) || !isCloud(next.routing.advanced) || next.routing.fallbacks.length > 0 || next.limits.monthlySpend !== null || next.limits.dailySpend !== null;
}

/**
 * Ember's store as a Homewick Cloud household sees it: the managed provider is the only one, both tiers
 * use it, there are no fallbacks and no spending limits (the gateway enforces the allowance). Every other
 * setting is the household's own. What a self-hosted setup saved (providers, routing, limits) stays in the
 * database untouched, unused while the server is managed.
 */
export function managedStore(raw: EmberStore, cloud: CloudAi): EmberStore {
  const view = (c: EmberConfig): EmberConfig => {
    const ref = cloud.ref();
    return {
      ...c,
      routing: { ...c.routing, economy: ref, advanced: ref, fallbacks: [] },
      limits: { ...c.limits, monthlySpend: null, dailySpend: null },
      safeguarding: { ...c.safeguarding, moderationProviderId: null },
    };
  };
  const refuse = (): never => {
    throw managedByCloud();
  };
  return {
    ...raw,
    config: () => view(raw.config()),
    saveConfig(next: EmberConfig): EmberConfig {
      const saved = raw.config();
      raw.saveConfig({
        ...next,
        routing: { ...next.routing, economy: saved.routing.economy, advanced: saved.routing.advanced, fallbacks: saved.routing.fallbacks },
        limits: { ...next.limits, monthlySpend: saved.limits.monthlySpend, dailySpend: saved.limits.dailySpend },
        safeguarding: { ...next.safeguarding, moderationProviderId: saved.safeguarding.moderationProviderId },
      });
      return view(raw.config());
    },
    providers: () => [cloud.row()],
    provider: (id) => (id === CLOUD_PROVIDER_ID ? cloud.row() : null),
    setHealth(id, status, message) {
      if (id === CLOUD_PROVIDER_ID) cloud.setHealth(status, message);
    },
    insertProvider: refuse,
    updateProvider: refuse,
    deleteProvider: refuse,
  };
}
