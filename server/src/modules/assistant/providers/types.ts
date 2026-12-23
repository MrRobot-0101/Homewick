/**
 * The provider-independent shape of a conversation with an AI model.
 *
 * Ember's chat loop, briefings and connection tests speak only these types. Each adapter
 * (anthropic.ts, openai-compat.ts, gemini.ts) translates them to and from one provider's API.
 */
import type { EmberProviderKind, EmberProviderLocation } from '@homewick/shared';

/** What a provider (or one of its models) can do. Never assumed: adapters declare it, admins can narrow it. */
export interface ProviderCapabilities {
  /** Function / tool calling. Without it Ember can only talk, not look things up or act. */
  tools: boolean;
  /** Token-by-token streaming. */
  streaming: boolean;
  /** JSON / schema-constrained output. */
  structuredOutput: boolean;
  /** The response says how many tokens were used. Without it costs are estimates. */
  usage: boolean;
  /** A separate content-moderation endpoint. */
  moderation: boolean;
  /** Largest prompt + reply the model accepts, in tokens, when known. */
  contextTokens: number | null;
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  id: string;
  name: string;
  /** JSON text handed back to the model. */
  content: string;
  isError: boolean;
}

export type NeutralMessage =
  | { role: 'user'; text: string }
  | {
      role: 'assistant';
      text: string;
      toolCalls?: ToolCall[];
      /** The provider's own content for this message, replayed as-is to the same provider (e.g. Anthropic thinking blocks). */
      raw?: { kind: EmberProviderKind; content: unknown };
    }
  | { role: 'tool'; results: ToolResult[]; note?: string };

export interface NeutralTool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
}

export interface ChatRequest {
  model: string;
  /** Byte-stable instructions (cacheable) and the per-turn context after them. */
  system: { stable: string; context: string };
  messages: NeutralMessage[];
  tools?: NeutralTool[];
  maxOutputTokens: number;
  signal: AbortSignal;
}

export type StopReason = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'pause' | 'other';

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  /** Provider-reported cost in US dollars, when the provider reports one (OpenRouter). */
  reportedCostUsd?: number;
}

export interface ChatResult {
  text: string;
  toolCalls: ToolCall[];
  stop: StopReason;
  /** Null when the provider did not report usage. */
  usage: Usage | null;
  /** For replaying this message to the same provider. */
  raw?: { kind: EmberProviderKind; content: unknown };
}

export interface ModerationResult {
  flagged: boolean;
  categories: string[];
}

export interface ProviderAdapter {
  readonly kind: EmberProviderKind;
  readonly location: EmberProviderLocation;
  capabilities(model: string): ProviderCapabilities;
  /** One model call. `onText` receives visible text as it arrives (when streaming is supported). */
  chat(request: ChatRequest, onText?: (delta: string) => void): Promise<ChatResult>;
  /** Model ids the provider offers, when it can list them. */
  listModels?(signal: AbortSignal): Promise<string[]>;
  moderate?(text: string, signal: AbortSignal): Promise<ModerationResult>;
}

/** Homewick Cloud's AI gateway said an allowance is used up: this household's, or Homewick Cloud's as a whole. */
export interface UsageLimit {
  scope: 'household' | 'global';
  /** When it starts again, if the gateway said (and said it in a form Homewick understands). */
  resetsAt: string | null;
  /** The gateway's own sentence, only when it is a short, plain one. */
  message: string | null;
  /** Which allowance: the day's or the month's. Null when the gateway did not say. */
  period: 'day' | 'month' | null;
}

/** A failure talking to a provider, already classified. Never carries the API key. */
export class ProviderError extends Error {
  constructor(
    /**
     * `limit_reached`, `cloud_refused` and `too_long` come only from the Homewick Cloud AI gateway
     * (providers/cloud.ts): an allowance is used up, the gateway turned down this household's credential, or
     * the request is more than the gateway lets a model read. Their message is already written for the person chatting.
     */
    readonly code:
      | 'auth'
      | 'rate_limited'
      | 'not_found'
      | 'bad_request'
      | 'unreachable'
      | 'timeout'
      | 'server'
      | 'unsafe_endpoint'
      | 'unsupported'
      | 'aborted'
      | 'limit_reached'
      | 'cloud_refused'
      | 'too_long',
    message: string,
    readonly status: number | null = null,
    readonly limit: UsageLimit | null = null,
  ) {
    super(message);
    this.name = 'ProviderError';
  }

  /** Set by providers/cloud.ts, which knows whether another try could be charged for. Null: the code decides. */
  retry: boolean | null = null;

  /** Worth one more try: the provider was busy, briefly unreachable or had a server error. */
  get retryable(): boolean {
    if (this.retry !== null) return this.retry;
    return this.code === 'rate_limited' || this.code === 'unreachable' || this.code === 'server' || this.code === 'timeout';
  }
}

export function providerErrorFromStatus(status: number, detail: string): ProviderError {
  if (status === 401 || status === 403) return new ProviderError('auth', 'The provider turned down the API key.', status);
  if (status === 404) return new ProviderError('not_found', 'The provider could not find that model or address.', status);
  if (status === 408) return new ProviderError('timeout', 'The provider took too long to answer.', status);
  if (status === 429) return new ProviderError('rate_limited', 'The provider is busy or the account has hit a limit.', status);
  if (status >= 500) return new ProviderError('server', 'The provider had a problem answering.', status);
  return new ProviderError('bad_request', `The provider did not accept the request${detail ? `: ${detail}` : ''}.`, status);
}
