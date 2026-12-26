/**
 * Anthropic, through the official SDK and the request shape Ember has always used (model.ts):
 * cached persona prefix, effort, server-side fallback, and the "lean" retry for gateways or older
 * models that reject newer fields.
 */
import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance } from 'fastify';
import { PROVIDER_CATALOG } from './catalog.js';
import {
  ProviderError,
  type ChatRequest,
  type ChatResult,
  type NeutralMessage,
  type ProviderAdapter,
  type ProviderCapabilities,
  type StopReason,
} from './types.js';
import { buildRequest, textOf, toolUsesOf, trackHealth, type LlmClientFactory, type LlmContentBlockParam, type LlmEndpoint, type LlmMessage, type LlmMessageParam } from '../model.js';

export interface AnthropicOptions {
  app: FastifyInstance;
  apiKey: string;
  timeoutMs: number;
  factory: LlmClientFactory;
  /** Models known to need the lean request (shared across requests). */
  leanModels: Set<string>;
  effort: 'low' | 'medium' | 'high';
  modelCaps?: (model: string) => Partial<ProviderCapabilities>;
  /** Another address that speaks the Messages API (the Homewick Cloud AI gateway). Default: Anthropic. */
  endpoint?: LlmEndpoint;
  /** Report to Settings → Integrations' Anthropic health (default true; not for the Homewick Cloud gateway). */
  reportHealth?: boolean;
  /** Classify a failure before the usual mapping (the gateway's allowance and credential errors). */
  classifyError?: (err: unknown) => ProviderError | null;
  /** Send only text, client-defined tools and, where the model takes it, effort: no prompt caching or betas (the Homewick Cloud gateway). */
  plain?: boolean;
}

export function toAnthropicMessages(messages: NeutralMessage[]): LlmMessageParam[] {
  const out: LlmMessageParam[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      if (m.raw?.kind === 'anthropic') {
        out.push({ role: 'assistant', content: m.raw.content as LlmContentBlockParam[] });
        continue;
      }
      if (!m.toolCalls?.length) {
        out.push({ role: 'assistant', content: m.text });
        continue;
      }
      const content: LlmContentBlockParam[] = [];
      if (m.text) content.push({ type: 'text', text: m.text });
      for (const c of m.toolCalls ?? []) content.push({ type: 'tool_use', id: c.id, name: c.name, input: (c.input ?? {}) as Record<string, unknown> });
      out.push({ role: 'assistant', content: content.length ? content : m.text });
    } else {
      const content: LlmContentBlockParam[] = m.results.map((r) => ({
        type: 'tool_result' as const,
        tool_use_id: r.id,
        content: r.content,
        ...(r.isError ? { is_error: true } : {}),
      }));
      if (m.note) content.push({ type: 'text', text: m.note });
      out.push({ role: 'user', content });
    }
  }
  return out;
}

const STOPS: Record<string, StopReason> = {
  end_turn: 'end',
  stop_sequence: 'end',
  tool_use: 'tool_use',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
  pause_turn: 'pause',
};

/** Classify an SDK error. Abort and our own errors pass through. */
export function fromAnthropicError(err: unknown, signal?: AbortSignal): ProviderError {
  if (err instanceof ProviderError) return err;
  if (signal?.aborted || err instanceof Anthropic.APIUserAbortError || (err instanceof Error && err.name === 'AbortError')) {
    return new ProviderError('aborted', 'Stopped.');
  }
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) return new ProviderError('auth', 'The provider turned down the API key.', err.status ?? null);
  if (err instanceof Anthropic.RateLimitError) return new ProviderError('rate_limited', 'The provider is busy or the account has hit a limit.', 429);
  if (err instanceof Anthropic.NotFoundError) return new ProviderError('not_found', "The model Ember is set to use wasn't found.", 404);
  if (err instanceof Anthropic.BadRequestError) return new ProviderError('bad_request', 'The provider did not accept the request.', 400);
  if (err instanceof Anthropic.APIConnectionError) return new ProviderError('unreachable', 'Could not reach the provider.');
  if (err instanceof Anthropic.APIError) return new ProviderError('server', 'The provider had a problem answering.', err.status ?? null);
  // A dropped stream or a tool input the SDK could not parse: part of the answer had arrived, and may be charged for.
  const dropped = new ProviderError('unreachable', 'The connection to the provider dropped.');
  dropped.retry = false;
  return dropped;
}

export class AnthropicAdapter implements ProviderAdapter {
  readonly kind = 'anthropic' as const;
  readonly location = 'cloud' as const;

  constructor(private readonly opts: AnthropicOptions) {}

  capabilities(model: string): ProviderCapabilities {
    return { ...PROVIDER_CATALOG.anthropic.capabilities, ...(this.opts.modelCaps?.(model) ?? {}) };
  }

  async chat(request: ChatRequest, onText?: (delta: string) => void): Promise<ChatResult> {
    const caps = this.capabilities(request.model);
    const tools = caps.tools && request.tools?.length ? request.tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema as never })) : undefined;
    const client = this.opts.endpoint ? this.opts.factory(this.opts.apiKey, this.opts.endpoint) : this.opts.factory(this.opts.apiKey);
    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    const signal = AbortSignal.any([request.signal, timeout]);
    let lean = Boolean(this.opts.plain) || this.opts.leanModels.has(request.model);
    for (;;) {
      let streamed = false;
      try {
        const stream = client.stream(
          buildRequest({
            model: request.model,
            stableSystem: request.system.stable,
            contextSystem: request.system.context,
            messages: toAnthropicMessages(request.messages),
            tools,
            maxTokens: request.maxOutputTokens,
            effort: this.opts.effort,
            lean,
            plain: this.opts.plain,
            serverFallback: false,
          }),
          { signal },
        );
        if (onText) {
          stream.onText((delta) => {
            if (!delta) return;
            streamed = true;
            onText(delta);
          });
        }
        const message: LlmMessage = this.opts.reportHealth === false ? await stream.finalMessage() : await trackHealth(this.opts.app, stream.finalMessage(), request.signal);
        if (lean && !this.opts.plain) this.opts.leanModels.add(request.model);
        const usage = message.usage
          ? {
              inputTokens: (message.usage.input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0),
              outputTokens: message.usage.output_tokens ?? 0,
            }
          : null;
        return {
          text: textOf(message),
          toolCalls: toolUsesOf(message).map((u) => ({ id: u.id, name: u.name, input: u.input })),
          stop: STOPS[message.stop_reason ?? ''] ?? 'other',
          usage,
          raw: { kind: 'anthropic', content: message.content },
        };
      } catch (err) {
        if (timeout.aborted && !request.signal.aborted) throw new ProviderError('timeout', 'The provider took too long to answer.');
        if (err instanceof Anthropic.BadRequestError && !lean && !streamed) {
          lean = true; // an older model or a gateway rejected a newer field: retry with the long-standing shape
          continue;
        }
        if (!request.signal.aborted) {
          const special = this.opts.classifyError?.(err);
          if (special) throw special;
        }
        throw fromAnthropicError(err, request.signal);
      }
    }
  }

  async listModels(signal: AbortSignal): Promise<string[]> {
    // The SDK below talks to Anthropic itself: never with a credential meant for another address.
    if (this.opts.endpoint) throw new ProviderError('unsupported', 'This provider cannot list its models.');
    try {
      const sdk = new Anthropic({ apiKey: this.opts.apiKey, timeout: this.opts.timeoutMs, maxRetries: 0 });
      const page = await sdk.models.list({ limit: 100 }, { signal });
      return page.data.map((m) => m.id).sort();
    } catch (err) {
      throw fromAnthropicError(err, signal);
    }
  }
}
