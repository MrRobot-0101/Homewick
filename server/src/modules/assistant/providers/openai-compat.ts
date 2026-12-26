/**
 * OpenAI chat-completions protocol: OpenAI, DeepSeek, Groq, OpenRouter, Ollama, LM Studio and any
 * other OpenAI-compatible server. Differences between them are handled by capabilities, not guesses:
 * a model without tool calling is sent no tools; a provider without usage reporting gives estimates.
 */
import type { EmberProviderKind, EmberProviderLocation } from '@homewick/shared';
import { PROVIDER_CATALOG } from './catalog.js';
import { isWholeJson, providerFetch, readJson, sseEvents, type EndpointCheck } from './endpoint.js';
import {
  ProviderError,
  type ChatRequest,
  type ChatResult,
  type ModerationResult,
  type NeutralMessage,
  type ProviderAdapter,
  type ProviderCapabilities,
  type StopReason,
  type ToolCall,
} from './types.js';

export interface OpenAiCompatOptions {
  kind: EmberProviderKind;
  location: EmberProviderLocation;
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  ownPort?: number;
  /** Per-model capability overrides from the admin. */
  modelCaps?: (model: string) => Partial<ProviderCapabilities>;
  resolve?: EndpointCheck['resolve'];
}

/** OpenAI's models that think before they answer: the o-series, and GPT-5 onwards other than the "chat" ones. */
const THINKS = /^(?:ft:)?(?:o\d|gpt-[5-9])(?!.*chat)/i;
const THINKING_ROOM = 4_000;
const MOST_WITH_ROOM = 16_000;

/**
 * The most a model may write for one reply. OpenAI's thinking models count their thinking inside it, so they are
 * given room for that on top of the reply the admin allows. Worked out before the call is reserved against the
 * spending limits.
 */
export const answerLimit = (kind: EmberProviderKind, model: string, reply: number): number =>
  kind === 'openai' && THINKS.test(model) ? Math.max(reply, Math.min(reply + THINKING_ROOM, MOST_WITH_ROOM)) : reply;

interface OaToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type OaMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: OaToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export function toOpenAiMessages(system: ChatRequest['system'], messages: NeutralMessage[]): OaMessage[] {
  const out: OaMessage[] = [{ role: 'system', content: `${system.stable}\n\n${system.context}` }];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.text });
    else if (m.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: m.text || null,
        ...(m.toolCalls?.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: 'function' as const, function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) }
          : {}),
      });
    } else {
      for (const r of m.results) out.push({ role: 'tool', tool_call_id: r.id, content: r.isError ? JSON.stringify({ error: r.content }) : r.content });
      if (m.note) out.push({ role: 'user', content: m.note });
    }
  }
  return out;
}

const STOPS: Record<string, StopReason> = {
  stop: 'end',
  tool_calls: 'tool_use',
  function_call: 'tool_use',
  length: 'max_tokens',
  content_filter: 'refusal',
};

function parseArgs(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    // Handed to the tool runner, which reports a schema error the model can correct.
    return { __unparsed: raw.slice(0, 400) };
  }
}

export class OpenAiCompatAdapter implements ProviderAdapter {
  readonly kind: EmberProviderKind;
  readonly location: EmberProviderLocation;

  constructor(private readonly opts: OpenAiCompatOptions) {
    this.kind = opts.kind;
    this.location = opts.location;
  }

  private check(): EndpointCheck {
    return { kind: this.opts.kind, location: this.opts.location, baseUrl: this.opts.baseUrl, ownPort: this.opts.ownPort, resolve: this.opts.resolve };
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.opts.apiKey) h.authorization = `Bearer ${this.opts.apiKey}`;
    if (this.opts.kind === 'openrouter') h['x-title'] = 'Homewick';
    return h;
  }

  capabilities(model: string): ProviderCapabilities {
    return { ...PROVIDER_CATALOG[this.opts.kind].capabilities, ...(this.opts.modelCaps?.(model) ?? {}) };
  }

  async chat(request: ChatRequest, onText?: (delta: string) => void): Promise<ChatResult> {
    const caps = this.capabilities(request.model);
    if (!caps.streaming || !onText) return this.readWhole(await this.send(request, caps, false));
    let res: Response;
    try {
      res = await this.send(request, caps, true);
    } catch (err) {
      // Some models and servers refuse to stream, and say so. The answer then comes in one piece.
      if (!(err instanceof ProviderError) || err.code !== 'bad_request' || !/stream/i.test(err.message)) throw err;
      return this.readWhole(await this.send(request, caps, false));
    }
    // Others take the request and answer in one piece anyway.
    const answer = await isWholeJson(res);
    return answer.whole ? this.readWhole(answer.res) : this.readStream(answer.res, onText);
  }

  private send(request: ChatRequest, caps: ProviderCapabilities, stream: boolean): Promise<Response> {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: toOpenAiMessages(request.system, request.messages),
      // OpenAI's newer models refuse max_tokens; the other compatible servers know only that.
      ...(this.opts.kind === 'openai' ? { max_completion_tokens: request.maxOutputTokens } : { max_tokens: request.maxOutputTokens }),
      stream,
    };
    if (caps.tools && request.tools?.length) {
      body.tools = request.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
    }
    if (stream) body.stream_options = { include_usage: true };
    if (this.opts.kind === 'openrouter') body.usage = { include: true };

    return providerFetch({
      check: this.check(),
      path: '/chat/completions',
      method: 'POST',
      headers: this.headers(),
      body,
      timeoutMs: this.opts.timeoutMs,
      signal: request.signal,
      secrets: [this.opts.apiKey],
    });
  }

  private async readWhole(res: Response): Promise<ChatResult> {
    const data = await readJson<{
      choices?: { message?: { content?: string | null; tool_calls?: OaToolCall[]; refusal?: string | null }; finish_reason?: string }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    }>(res, [this.opts.apiKey]);
    const choice = data.choices?.[0];
    if (!choice) throw new ProviderError('server', 'The provider sent an empty answer.');
    const toolCalls: ToolCall[] = (choice.message?.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, input: parseArgs(c.function.arguments) }));
    const refused = Boolean(choice.message?.refusal);
    return {
      text: choice.message?.content ?? '',
      toolCalls,
      stop: refused ? 'refusal' : toolCalls.length ? 'tool_use' : (STOPS[choice.finish_reason ?? ''] ?? 'other'),
      usage: this.usageOf(data.usage),
    };
  }

  private usageOf(u: { prompt_tokens?: number; completion_tokens?: number; cost?: number } | undefined): ChatResult['usage'] {
    if (!u || typeof u.prompt_tokens !== 'number') return null;
    return {
      inputTokens: u.prompt_tokens,
      outputTokens: u.completion_tokens ?? 0,
      ...(typeof u.cost === 'number' ? { reportedCostUsd: u.cost } : {}),
    };
  }

  private async readStream(res: Response, onText: (delta: string) => void): Promise<ChatResult> {
    let text = '';
    let finish = '';
    let refusal = false;
    let usage: ChatResult['usage'] = null;
    const calls = new Map<number, { id: string; name: string; args: string }>();
    for await (const data of sseEvents(res)) {
      if (data === '[DONE]') break;
      let chunk: {
        choices?: { delta?: { content?: string | null; refusal?: string | null; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] }; finish_reason?: string | null }[];
        usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
        error?: { message?: string };
      };
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk.error) throw new ProviderError('server', 'The provider stopped with an error part-way through.');
      if (chunk.usage) usage = this.usageOf(chunk.usage);
      const choice = chunk.choices?.[0];
      if (!choice) continue;
      const delta = choice.delta;
      if (delta?.content) {
        text += delta.content;
        onText(delta.content);
      }
      if (delta?.refusal) refusal = true;
      for (const tc of delta?.tool_calls ?? []) {
        const cur = calls.get(tc.index) ?? { id: '', name: '', args: '' };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(tc.index, cur);
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    }
    const toolCalls = [...calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([i, c]) => ({ id: c.id || `call_${i}`, name: c.name, input: parseArgs(c.args) }))
      .filter((c) => c.name);
    return {
      text,
      toolCalls,
      stop: refusal ? 'refusal' : toolCalls.length ? 'tool_use' : (STOPS[finish] ?? (finish ? 'other' : 'end')),
      usage,
    };
  }

  async listModels(signal: AbortSignal): Promise<string[]> {
    const res = await providerFetch({
      check: this.check(),
      path: '/models',
      method: 'GET',
      headers: this.headers(),
      timeoutMs: this.opts.timeoutMs,
      signal,
      secrets: [this.opts.apiKey],
    });
    const data = await readJson<{ data?: { id?: string }[] }>(res, [this.opts.apiKey]);
    return (data.data ?? [])
      .map((m) => m.id ?? '')
      .filter(Boolean)
      .sort();
  }

  async moderate(text: string, signal: AbortSignal): Promise<ModerationResult> {
    if (!this.capabilities('').moderation) throw new ProviderError('unsupported', 'This provider has no moderation service.');
    const res = await providerFetch({
      check: this.check(),
      path: '/moderations',
      method: 'POST',
      headers: this.headers(),
      body: { input: text.slice(0, 8000) },
      timeoutMs: this.opts.timeoutMs,
      signal,
      secrets: [this.opts.apiKey],
    });
    const data = await readJson<{ results?: { flagged?: boolean; categories?: Record<string, boolean> }[] }>(res, [this.opts.apiKey]);
    const r = data.results?.[0];
    if (!r) throw new ProviderError('server', 'The moderation service sent an empty answer.');
    return { flagged: Boolean(r.flagged), categories: Object.entries(r.categories ?? {}).filter(([, v]) => v).map(([k]) => k) };
  }
}
