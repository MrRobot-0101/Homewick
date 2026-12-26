/**
 * Ember's providers as a service: builds the adapter for a saved provider, and calls a model with
 * the provider's own rate limit, timeout and (limited) retries, recording health as it goes.
 *
 * Fallbacks are only the ones an admin listed. A local model never falls back to a cloud one, and
 * when cloud processing is off (household or member) cloud models are never used at all.
 */
import type { FastifyInstance } from 'fastify';
import type { EmberModelRef, EmberProvider, EmberProviderHealth, EmberProviderLocation } from '@homewick/shared';
import { SECRET_MASK } from '../../../core/settings.js';
import type { EmberStore, ProviderRow } from '../ember-store.js';
import { apiKeyOf, BRIEFING_EFFORT, type LlmClientFactory } from '../model.js';
import { RateLimiter } from '../state.js';
import { AnthropicAdapter } from './anthropic.js';
import { GeminiAdapter } from './gemini.js';
import { OpenAiCompatAdapter } from './openai-compat.js';
import { ProviderError, type ChatRequest, type ChatResult, type ProviderAdapter, type ProviderCapabilities } from './types.js';
import type { EndpointCheck } from './endpoint.js';
import type { CloudAi } from './cloud.js';
import { entitled } from '../../../core/licensing/index.js';
import { CONSENT_MESSAGE, hasConsent } from '../consent.js';

/** Said when an AI model would be needed on an installation without Plus. */
export const PLUS_AI_MESSAGE = 'Chatting with an AI model is part of Homewick Plus. I can still answer everyday questions from your household’s own information.';

export * from './types.js';
export { answerLimit } from './openai-compat.js';
export { PROVIDER_CATALOG, PROVIDER_KINDS } from './catalog.js';

/** Answers that say the request was turned away or failed: busy, or a fault at the provider. */
const NOT_DONE: ReadonlySet<number> = new Set([429, 500, 502, 503, 529]);

export interface ProviderDeps {
  app: FastifyInstance;
  store: EmberStore;
  llmFactory: () => LlmClientFactory;
  leanModels: Set<string>;
  /** Test seams. */
  resolve?: EndpointCheck['resolve'];
  sleep?: (ms: number) => Promise<void>;
  /** Replace the adapter for a provider (tests, demo). */
  adapterOverride?: (row: ProviderRow) => ProviderAdapter | null;
  /** Homewick Cloud's managed provider, when this server has one (providers/cloud.ts). */
  cloud?: CloudAi | null;
}

export const maskKey = (key: string): string => (key ? `${SECRET_MASK}${key.length >= 12 ? key.slice(-4) : ''}` : '');

export function publicProvider(row: ProviderRow): EmberProvider {
  const health: EmberProviderHealth = { status: row.healthStatus, message: row.healthMessage, checkedAt: row.healthCheckedAt };
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    location: row.location,
    baseUrl: row.baseUrl,
    apiKey: maskKey(row.apiKey),
    enabled: row.enabled,
    timeoutSeconds: row.timeoutSeconds,
    requestsPerMinute: row.requestsPerMinute,
    retries: row.retries,
    models: row.models,
    health,
    createdAt: row.createdAt,
  };
}

export interface ModelCall {
  row: ProviderRow;
  model: string;
  adapter: ProviderAdapter;
  capabilities: ProviderCapabilities;
}

export class ProviderService {
  private readonly limiters = new Map<string, RateLimiter>();

  constructor(private readonly deps: ProviderDeps) {}

  /** Tests and the demo: answer for some providers without the network. */
  setOverride(fn: ProviderDeps['adapterOverride'], sleep?: ProviderDeps['sleep']): void {
    this.deps.adapterOverride = fn;
    if (sleep) this.deps.sleep = sleep;
  }

  adapter(row: ProviderRow): ProviderAdapter {
    const override = this.deps.adapterOverride?.(row);
    if (override) return override;
    const modelCaps = (model: string): Partial<ProviderCapabilities> => {
      const m = row.models.find((x) => x.id === model);
      return m ? { tools: m.tools, ...(m.contextTokens ? { contextTokens: m.contextTokens } : {}) } : {};
    };
    const timeoutMs = Math.max(5, row.timeoutSeconds) * 1000;
    if (row.kind === 'homewick-cloud') {
      if (!this.deps.cloud) throw new ProviderError('unsupported', 'Homewick Cloud is not set up on this server.');
      return this.deps.cloud.adapter(this.deps.llmFactory(), this.deps.leanModels);
    }
    if (row.kind === 'anthropic') {
      return new AnthropicAdapter({
        app: this.deps.app,
        // An Anthropic provider without its own key uses the one in Settings → Integrations (the pre-0.6 setup).
        apiKey: row.apiKey || apiKeyOf(this.deps.app),
        timeoutMs,
        factory: this.deps.llmFactory(),
        leanModels: this.deps.leanModels,
        effort: BRIEFING_EFFORT,
        modelCaps,
      });
    }
    if (row.kind === 'gemini') return new GeminiAdapter({ apiKey: row.apiKey, timeoutMs, modelCaps });
    return new OpenAiCompatAdapter({
      kind: row.kind,
      location: row.location,
      baseUrl: row.baseUrl,
      apiKey: row.apiKey,
      timeoutMs,
      ownPort: this.deps.app.config.port,
      modelCaps,
      resolve: this.deps.resolve,
    });
  }

  /** The model reference, if its provider exists, is switched on and allowed here. */
  usable(ref: EmberModelRef | null, allowCloud: boolean): ModelCall | null {
    if (!ref) return null;
    // Until an admin has agreed to Ember's privacy note, no model is usable: local or cloud, for anyone (consent.ts).
    if (!hasConsent(this.deps.store)) return null;
    const row = this.deps.store.provider(ref.providerId);
    if (!row || !row.enabled || !ref.model) return null;
    if (row.location === 'cloud' && !allowCloud) return null;
    const adapter = this.adapter(row);
    return { row, model: ref.model, adapter, capabilities: adapter.capabilities(ref.model) };
  }

  /** Whether the chosen model runs on the household's own network, even while it is switched off. */
  isLocal(ref: EmberModelRef | null): boolean {
    return ref !== null && this.deps.store.provider(ref.providerId)?.location === 'local';
  }

  /**
   * The models to try, in order: the chosen one, then the admin's fallbacks. A local first choice
   * only ever falls back to other local models.
   */
  chain(primary: EmberModelRef | null, fallbacks: EmberModelRef[], allowCloud: boolean): ModelCall[] {
    const first = this.usable(primary, allowCloud);
    const out: ModelCall[] = [];
    const seen = new Set<string>();
    const add = (c: ModelCall | null, mustBe?: EmberProviderLocation) => {
      if (!c) return;
      if (mustBe && c.row.location !== mustBe) return;
      const key = `${c.row.id}\u0000${c.model}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(c);
    };
    add(first);
    const mustBe = this.isLocal(primary) ? 'local' : undefined;
    for (const f of fallbacks) add(this.usable(f, allowCloud), mustBe);
    return out;
  }

  private limiter(row: ProviderRow): RateLimiter {
    const key = `${row.id}:${row.requestsPerMinute}`;
    let l = this.limiters.get(key);
    if (!l) {
      l = new RateLimiter(Math.max(1, row.requestsPerMinute), 60_000);
      this.limiters.set(key, l);
    }
    return l;
  }

  /** One model call with the provider's rate limit and retries. Retries only when nothing reached the person yet. */
  async call(c: ModelCall, request: ChatRequest, onText?: (delta: string) => void): Promise<ChatResult> {
    if (!entitled(this.deps.app, 'ember.aiChat')) throw new ProviderError('unsupported', PLUS_AI_MESSAGE);
    // Belt and braces: a call built some other way is refused here too.
    if (!hasConsent(this.deps.store)) throw new ProviderError('unsupported', CONSENT_MESSAGE);
    const sleep = this.deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const retries = Math.min(2, Math.max(0, c.row.retries));
    for (let attempt = 0; ; attempt++) {
      if (!this.limiter(c.row).take(c.row.id, Date.now()).ok) {
        throw new ProviderError('rate_limited', `${c.row.label} has had a lot of requests in the last minute. Try again shortly.`);
      }
      let streamed = false;
      try {
        const result = await c.adapter.chat({ ...request, model: c.model }, onText ? (d) => ((streamed = true), onText(d)) : undefined);
        this.health(c.row, 'ok', 'Answered');
        return result;
      } catch (err) {
        // Cut off part-way through reading the answer: stopped by the person, or out of time. Neither comes classified.
        const e =
          err instanceof ProviderError
            ? err
            : request.signal.aborted
              ? new ProviderError('aborted', 'Stopped.')
              : err instanceof Error && err.name === 'TimeoutError'
                ? new ProviderError('timeout', 'The provider took too long to answer.')
                : new ProviderError('server', 'The provider had a problem answering.');
        if (e.code === 'aborted') throw e;
        this.health(c.row, e.code === 'rate_limited' || e.code === 'limit_reached' || e.code === 'too_long' ? 'warning' : 'error', e.message);
        // A paid service may charge for a request whose answer never arrived, and only one charge is reserved:
        // it is asked again when it said it could not take the request, and once when the connection failed (a router
        // restarting, a name not found).
        const noConnection = e.code === 'unreachable' && e.status === null && attempt === 0;
        const mayBeCharged = c.row.location === 'cloud' && !noConnection && e.retry !== true && !(e.status !== null && NOT_DONE.has(e.status));
        if (!e.retryable || mayBeCharged || streamed || attempt >= retries || request.signal.aborted) throw e;
        await sleep(Math.min(4000, 500 * 2 ** attempt));
      }
    }
  }

  health(row: ProviderRow, status: 'ok' | 'warning' | 'error', message: string): void {
    try {
      this.deps.store.setHealth(row.id, status, message);
    } catch {
      /* never break a request over health bookkeeping */
    }
  }

  /** Connection test: list models (free); when the provider cannot list them, say so. */
  async test(row: ProviderRow): Promise<{ ok: boolean; message: string; models: string[]; latencyMs: number | null }> {
    if (row.kind === 'homewick-cloud' && this.deps.cloud) return this.deps.cloud.check();
    const adapter = this.adapter(row);
    const started = Date.now();
    try {
      if (!adapter.listModels) return { ok: true, message: 'This provider cannot list its models; send a test message to check it.', models: [], latencyMs: null };
      const models = await adapter.listModels(AbortSignal.timeout(Math.max(5, row.timeoutSeconds) * 1000));
      this.health(row, 'ok', `Connected: ${models.length} models`);
      return { ok: true, message: `Connected. ${models.length} model${models.length === 1 ? '' : 's'} available.`, models, latencyMs: Date.now() - started };
    } catch (err) {
      const message = err instanceof ProviderError ? err.message : 'Could not connect.';
      this.health(row, 'error', message);
      return { ok: false, message, models: [], latencyMs: null };
    }
  }
}
