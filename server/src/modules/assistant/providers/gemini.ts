/** Google Gemini (Generative Language API, generateContent). */
import type { EmberProviderLocation } from '@homewick/shared';
import { PROVIDER_CATALOG } from './catalog.js';
import { providerFetch, readJson, sseEvents, type EndpointCheck } from './endpoint.js';
import {
  ProviderError,
  type ChatRequest,
  type ChatResult,
  type NeutralMessage,
  type ProviderAdapter,
  type ProviderCapabilities,
  type StopReason,
  type ToolCall,
} from './types.js';

export interface GeminiOptions {
  apiKey: string;
  timeoutMs: number;
  modelCaps?: (model: string) => Partial<ProviderCapabilities>;
}

/** `thoughtSignature`: Gemini 3 refuses a function call sent back without the one it came with. */
type Part = { thoughtSignature?: string } & (
  | { text: string }
  | { functionCall: { name: string; args: unknown; id?: string } }
  | { functionResponse: { name: string; response: unknown; id?: string } }
);

interface Content {
  role: 'user' | 'model';
  parts: Part[];
}

/** A model id is put in the URL path, so only plain ids are accepted. */
export function safeModelId(model: string): string {
  const id = model.replace(/^models\//, '');
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(id)) throw new ProviderError('bad_request', 'That model name has characters Homewick will not send.');
  return id;
}

const ALLOWED_SCHEMA_KEYS = new Set(['type', 'description', 'enum', 'properties', 'required', 'items', 'minItems', 'maxItems', 'nullable', 'minimum', 'maximum']);

/** Gemini accepts an OpenAPI subset: no additionalProperties, single types (nullable instead of "null"). */
export function geminiSchema(schema: unknown): unknown {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (!ALLOWED_SCHEMA_KEYS.has(key)) continue;
    if (key === 'type' && Array.isArray(value)) {
      const types = value.filter((t) => t !== 'null');
      out.type = types[0] ?? 'string';
      if (types.length !== value.length) out.nullable = true;
    } else if (key === 'properties' && value && typeof value === 'object') {
      out.properties = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, geminiSchema(v)]));
    } else if (key === 'items') out.items = geminiSchema(value);
    else out[key] = value;
  }
  return out;
}

export function toGeminiContents(messages: NeutralMessage[]): Content[] {
  const out: Content[] = [];
  /** Ids Gemini gave its own function calls: the answers to those name them. */
  const givenIds = new Set<string>();
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', parts: [{ text: m.text }] });
    else if (m.role === 'assistant' && m.raw?.kind === 'gemini') {
      // The model's own parts, in order, with their signatures.
      const parts = m.raw.content as Part[];
      for (const p of parts) if ('functionCall' in p && p.functionCall.id) givenIds.add(p.functionCall.id);
      out.push({ role: 'model', parts });
    } else if (m.role === 'assistant') {
      const parts: Part[] = [];
      if (m.text) parts.push({ text: m.text });
      for (const c of m.toolCalls ?? []) parts.push({ functionCall: { name: c.name, args: c.input ?? {} } });
      if (parts.length) out.push({ role: 'model', parts });
    } else {
      const parts: Part[] = m.results.map((r) => {
        let response: unknown;
        try {
          response = r.isError ? { error: r.content } : { result: JSON.parse(r.content) };
        } catch {
          response = { result: r.content };
        }
        return { functionResponse: { name: r.name, response, ...(givenIds.has(r.id) ? { id: r.id } : {}) } };
      });
      if (m.note) parts.push({ text: m.note });
      out.push({ role: 'user', parts });
    }
  }
  return out;
}

const STOPS: Record<string, StopReason> = {
  STOP: 'end',
  MAX_TOKENS: 'max_tokens',
  SAFETY: 'refusal',
  RECITATION: 'refusal',
  PROHIBITED_CONTENT: 'refusal',
  BLOCKLIST: 'refusal',
  SPII: 'refusal',
};

interface GeminiResponse {
  candidates?: { content?: { parts?: Part[] }; finishReason?: string }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
}

export class GeminiAdapter implements ProviderAdapter {
  readonly kind = 'gemini' as const;
  readonly location: EmberProviderLocation = 'cloud';

  constructor(private readonly opts: GeminiOptions) {}

  private check(): EndpointCheck {
    return { kind: 'gemini', location: 'cloud', baseUrl: PROVIDER_CATALOG.gemini.defaultBaseUrl };
  }

  capabilities(model: string): ProviderCapabilities {
    return { ...PROVIDER_CATALOG.gemini.capabilities, ...(this.opts.modelCaps?.(model) ?? {}) };
  }

  async chat(request: ChatRequest, onText?: (delta: string) => void): Promise<ChatResult> {
    const caps = this.capabilities(request.model);
    const model = safeModelId(request.model);
    const stream = caps.streaming && Boolean(onText);
    const body: Record<string, unknown> = {
      systemInstruction: { parts: [{ text: `${request.system.stable}\n\n${request.system.context}` }] },
      contents: toGeminiContents(request.messages),
      generationConfig: { maxOutputTokens: request.maxOutputTokens },
    };
    if (caps.tools && request.tools?.length) {
      body.tools = [{ functionDeclarations: request.tools.map((t) => ({ name: t.name, description: t.description, parameters: geminiSchema(t.schema) })) }];
    }
    const res = await providerFetch({
      check: this.check(),
      path: `/models/${model}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
      method: 'POST',
      headers: { 'x-goog-api-key': this.opts.apiKey },
      body,
      timeoutMs: this.opts.timeoutMs,
      signal: request.signal,
      secrets: [this.opts.apiKey],
    });
    if (!stream) return this.toResult([await readJson<GeminiResponse>(res, [this.opts.apiKey])]);
    const chunks: GeminiResponse[] = [];
    for await (const data of sseEvents(res)) {
      let chunk: GeminiResponse;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      chunks.push(chunk);
      for (const part of chunk.candidates?.[0]?.content?.parts ?? []) if ('text' in part && part.text) onText!(part.text);
    }
    return this.toResult(chunks);
  }

  private toResult(chunks: GeminiResponse[]): ChatResult {
    let text = '';
    const toolCalls: ToolCall[] = [];
    const parts: Part[] = [];
    let finish = '';
    let usage: ChatResult['usage'] = null;
    let blocked = false;
    for (const c of chunks) {
      if (c.promptFeedback?.blockReason) blocked = true;
      const cand = c.candidates?.[0];
      for (const part of cand?.content?.parts ?? []) {
        if ('text' in part && part.text) text += part.text;
        if (!('text' in part) || part.text || part.thoughtSignature) parts.push(part);
        if ('functionCall' in part) toolCalls.push({ id: part.functionCall.id ?? `call_${toolCalls.length}`, name: part.functionCall.name, input: part.functionCall.args ?? {} });
      }
      if (cand?.finishReason) finish = cand.finishReason;
      if (c.usageMetadata?.promptTokenCount !== undefined) {
        usage = {
          inputTokens: c.usageMetadata.promptTokenCount,
          outputTokens: (c.usageMetadata.candidatesTokenCount ?? 0) + (c.usageMetadata.thoughtsTokenCount ?? 0),
        };
      }
    }
    return {
      text,
      toolCalls,
      stop: blocked ? 'refusal' : toolCalls.length ? 'tool_use' : (STOPS[finish] ?? (finish ? 'other' : 'end')),
      usage,
      ...(toolCalls.length ? { raw: { kind: 'gemini' as const, content: parts } } : {}),
    };
  }

  async listModels(signal: AbortSignal): Promise<string[]> {
    const res = await providerFetch({
      check: this.check(),
      path: '/models?pageSize=200',
      method: 'GET',
      headers: { 'x-goog-api-key': this.opts.apiKey },
      timeoutMs: this.opts.timeoutMs,
      signal,
      secrets: [this.opts.apiKey],
    });
    const data = await readJson<{ models?: { name?: string; supportedGenerationMethods?: string[] }[] }>(res, [this.opts.apiKey]);
    return (data.models ?? [])
      .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
      .map((m) => (m.name ?? '').replace(/^models\//, ''))
      .filter(Boolean)
      .sort();
  }
}
