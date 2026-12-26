/**
 * The one place Ember talks to the Claude API.
 *
 * - `DEFAULT_MODEL` is the single model constant (override with ANTHROPIC_MODEL).
 * - The client is injectable (`LlmClientFactory`) so tests script a fake.
 * - `buildRequest` shapes every request: a cached, byte-stable persona block
 *   first, the volatile household context after it, automatic caching for the
 *   growing tail of an agentic turn, and server-side refusal fallback.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';

export type LlmMessage = Anthropic.Beta.BetaMessage;
export type LlmMessageParam = Anthropic.Beta.BetaMessageParam;
export type LlmRequest = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;
export type LlmTool = Anthropic.Beta.BetaTool;
export type LlmContentBlockParam = Anthropic.Beta.BetaContentBlockParam;

/** The slice of the SDK's message stream Ember uses. */
export interface LlmStream {
  /** Called with each text delta as it arrives. */
  onText(listener: (delta: string) => void): void;
  /** Resolves with the complete message; rejects on API errors, aborts and dropped connections. */
  finalMessage(): Promise<LlmMessage>;
}

export interface LlmClient {
  stream(request: LlmRequest, options?: { signal?: AbortSignal }): LlmStream;
}

/** Where the client sends requests, when not to Anthropic itself (the Homewick Cloud AI gateway). */
export interface LlmEndpoint {
  baseURL: string;
  /** Sends every request (guards on redirects and the address live here). */
  fetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  /** Extra headers on every request. */
  headers?: Record<string, string>;
}

export type LlmClientFactory = (apiKey: string, endpoint?: LlmEndpoint) => LlmClient;

/**
 * Default model when ANTHROPIC_MODEL is not set: Claude Sonnet 5.5 — the household
 * owner's choice, a good balance of quality and running cost for a family helper.
 * Set ANTHROPIC_MODEL=claude-opus-5-5 for the most capable tier or
 * claude-haiku-5-5 for the cheapest, without code changes.
 */
export const DEFAULT_MODEL = 'claude-sonnet-5-5';

/** Effort is the speed/cost dial on current models; chat and briefings are short, routine work. */
export const CHAT_EFFORT = 'low' as const;
export const BRIEFING_EFFORT = 'low' as const;

/** Output caps include the model's (hidden) thinking, so they are deliberately roomy; requests are streamed. */
export const CHAT_MAX_TOKENS = 16_000;
export const BRIEFING_MAX_TOKENS = 8_000;

/** The first version of each Claude family that accepts `output_config.effort`. Older models answer it with an error. */
const EFFORT_SINCE: Record<string, [number, number]> = { fable: [5, 0], mythos: [5, 0], opus: [4, 6], sonnet: [4, 6], haiku: [5, 0] };

/** Is this model known to accept the effort setting? False for any name Homewick does not recognise. */
export function takesEffort(model: string): boolean {
  const m = /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-.*)?$/.exec(model);
  const since = m && Object.hasOwn(EFFORT_SINCE, m[1]) ? EFFORT_SINCE[m[1]] : null;
  if (!m || !since) return false;
  const [major, minor] = [Number(m[2]), Number(m[3] ?? 0)];
  return major > since[0] || (major === since[0] && minor >= since[1]);
}

/** Lets the API re-run a turn on a substitute model if a safety classifier declines it by mistake. */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

export function resolveModel(app: FastifyInstance): string {
  return app.config.anthropicModel.trim() || DEFAULT_MODEL;
}

export function apiKeyOf(app: FastifyInstance): string {
  return app.settings.get().integrations.anthropicApiKey.trim();
}

const sdkClients = new Map<string, LlmClient>();

/** Real client: one SDK instance per API key (the key can change in Settings at any time) and endpoint. */
export const defaultClientFactory: LlmClientFactory = (apiKey, endpoint) => {
  const cacheKey = endpoint ? `${endpoint.baseURL}\u0000${apiKey}` : apiKey;
  let client = sdkClients.get(cacheKey);
  if (!client) {
    const sdk = endpoint
      ? // Nothing from the environment (ANTHROPIC_BASE_URL, ANTHROPIC_LOG…) changes where this goes or what it logs.
        // No retries here: the gateway may charge for each one. providers/cloud.ts decides when asking again is safe.
        new Anthropic({ apiKey, baseURL: endpoint.baseURL, fetch: endpoint.fetch as never, defaultHeaders: endpoint.headers, logLevel: 'off', maxRetries: 0 })
      : // No retries of the SDK's own: each one could be charged, and ProviderService decides (providers/index.ts).
        new Anthropic({ apiKey, maxRetries: 0 });
    client = {
      stream(request, options) {
        const stream = sdk.beta.messages.stream(request, options);
        return {
          onText(listener) {
            stream.on('text', (delta) => listener(delta));
          },
          finalMessage: () => stream.finalMessage(),
        };
      },
    };
    if (sdkClients.size > 8) sdkClients.clear();
    sdkClients.set(cacheKey, client);
  }
  return client;
};

export interface RequestInput {
  model: string;
  /** Byte-stable instructions shared by every member and every turn — the cached prefix. */
  stableSystem: string;
  /** Per-turn context (household, who is asking, the time). Changes often, so it sits after the cache breakpoint. */
  contextSystem: string;
  messages: LlmMessageParam[];
  tools?: LlmTool[];
  maxTokens: number;
  effort: 'low' | 'medium' | 'high';
  /**
   * Lean mode sends only long-standing request fields. Used after the API
   * rejects a request as malformed, which is what an older model or a gateway
   * in front of the API does with fields it does not know.
   */
  lean: boolean;
  /** Let the API switch to another model when this one is overloaded. Off for Ember 2.0: only the admin's fallbacks are used. */
  serverFallback?: boolean;
  /**
   * The plainest request: lean, and no prompt caching at all. For the Homewick Cloud AI gateway, which
   * takes only text and client-defined tools (no caching, betas or fallbacks). The effort setting is the one
   * newer field it carries, and only for models known to accept it.
   */
  plain?: boolean;
}

export function buildRequest(input: RequestInput): LlmRequest {
  const request: LlmRequest = {
    model: input.model,
    max_tokens: input.maxTokens,
    system: [
      input.plain ? { type: 'text', text: input.stableSystem } : { type: 'text', text: input.stableSystem, cache_control: { type: 'ephemeral' } },
      { type: 'text', text: input.contextSystem },
    ],
    messages: input.messages,
  };
  const lean = input.lean || input.plain;
  if (input.tools?.length) {
    request.tools = lean ? input.tools : input.tools.map((tool) => ({ ...tool, eager_input_streaming: true }));
  }
  if (!lean) {
    // Cache the growing conversation tail too, so each round of a tool loop re-reads the previous one.
    request.cache_control = { type: 'ephemeral' };
    request.output_config = { effort: input.effort };
    if (input.serverFallback !== false) {
      request.betas = [FALLBACK_BETA];
      request.fallbacks = 'default';
    }
  } else if (input.plain && takesEffort(input.model)) {
    request.output_config = { effort: input.effort };
  }
  return request;
}

/** True when the API rejected the request shape itself (as opposed to auth, rate limits or an outage). */
export const isBadRequest = (err: unknown): boolean => err instanceof Anthropic.BadRequestError;

export const isApiError = (err: unknown): boolean => err instanceof Anthropic.APIError;

export const isAbort = (err: unknown, signal?: AbortSignal): boolean =>
  Boolean(signal?.aborted) || err instanceof Anthropic.APIUserAbortError || (err instanceof Error && err.name === 'AbortError');

/** A sentence a family member can act on, for any failure talking to the model. */
export function friendlyModelError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return "I couldn't sign in to the AI service — the Anthropic API key looks wrong or has been switched off. An admin can check it in Settings → Ember AI.";
  }
  if (err instanceof Anthropic.RateLimitError) {
    return 'The AI service is busy right now (or the account has hit its limit). Give it a minute and try again.';
  }
  if (err instanceof Anthropic.NotFoundError) {
    return "The AI model this Homewick is set to use wasn't found. An admin should check the ANTHROPIC_MODEL setting on the server.";
  }
  if (err instanceof Anthropic.BadRequestError) {
    return "The AI service didn't accept that request. Try starting a new conversation — and if it keeps happening, an admin should check the server log.";
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return "I couldn't reach the AI service. Check that the Homewick server is connected to the internet, then try again.";
  }
  if (err instanceof Anthropic.APIError) {
    return 'The AI service had a wobble. Try again in a moment.';
  }
  return 'Something went wrong on my side while I was working on that. Please try again.';
}

/**
 * Tell the admin's Integrations page how a call to the Anthropic API went. Never throws, never
 * includes the key. Aborts (someone closed the chat) are not failures of the service.
 */
export async function trackHealth<T>(app: FastifyInstance, call: Promise<T>, signal?: AbortSignal): Promise<T> {
  const report = (status: 'ok' | 'warning' | 'error', ok: boolean, message: string, detail?: Record<string, string | number | null>) => {
    try {
      app.services.health?.report('anthropic', { status, ok, message, verified: false, detail: { model: resolveModel(app), ...detail } });
    } catch {
      /* never break a chat over health reporting */
    }
  };
  try {
    const result = await call;
    report('ok', true, 'Ember answered');
    return result;
  } catch (err) {
    if (!isAbort(err, signal)) {
      const status = err instanceof Anthropic.APIError ? (err.status ?? null) : null;
      if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
        report('error', false, 'The Anthropic API key was turned down. Check it in Settings → Ember AI.', { httpStatus: status });
      } else if (err instanceof Anthropic.RateLimitError) {
        report('warning', false, 'The Anthropic account is busy or has hit its limit.', { httpStatus: status });
      } else if (err instanceof Anthropic.NotFoundError) {
        report('error', false, "The AI model Homewick is set to use wasn't found. Check ANTHROPIC_MODEL on the server.", { httpStatus: status });
      } else if (err instanceof Anthropic.BadRequestError) {
        report('warning', false, 'The Anthropic API turned a request down as malformed.', { httpStatus: status });
      } else if (err instanceof Anthropic.APIConnectionError) {
        report('error', false, "Homewick couldn't reach the Anthropic API. Check the server's internet connection.");
      } else if (err instanceof Anthropic.APIError) {
        report('error', false, 'The Anthropic API had a problem answering.', { httpStatus: status });
      } else {
        report('error', false, 'A call to the Anthropic API failed.');
      }
    }
    throw err;
  }
}

/** All visible text of a model message, in order. */
export function textOf(message: LlmMessage): string {
  return message.content
    .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

export function toolUsesOf(message: LlmMessage): Anthropic.Beta.BetaToolUseBlock[] {
  return message.content.filter((block): block is Anthropic.Beta.BetaToolUseBlock => block.type === 'tool_use');
}
