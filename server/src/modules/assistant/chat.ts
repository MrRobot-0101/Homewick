/**
 * POST /api/assistant/chat — one turn of conversation with Ember, streamed as
 * server-sent `AssistantStreamEvent` frames: start, then deltas / tool labels /
 * action chips as the agentic loop runs, then exactly one done or error.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AssistantAction, AssistantStreamEvent, ChatMessage, ID, Role } from '@hearth/shared';
import { forbidden, httpError, localDate, notFound, parse } from '../../core/util.js';
import { oneLine } from './format.js';
import {
  CHAT_EFFORT,
  CHAT_MAX_TOKENS,
  apiKeyOf,
  buildRequest,
  friendlyModelError,
  trackHealth,
  isAbort,
  isApiError,
  isBadRequest,
  resolveModel,
  toolUsesOf,
  type LlmClient,
  type LlmContentBlockParam,
  type LlmMessage,
  type LlmMessageParam,
} from './model.js';
import { EMBER_SYSTEM, buildContext } from './prompt.js';
import type { AssistantState } from './state.js';
import { runTool, toolLabel, toolsFor, type ToolContext } from './tools.js';
// Adds the household-area tools (meals, pets, trips, occasions, home, money, vehicles, smart home)
// to the tool list. Imported here rather than from tools.ts so neither file depends on load order.
import './tools-household.js';
// Adds the local-events tool (Discover → What's On). Suggestions only.
import './tools-discover.js';
// Adds the offers tool (Discover → Exclusive Offers and Free Tickets). Suggestions only; never codes.
import './tools-offers.js';
import { SIMULATED_KEY } from './demo.js';

/** Longest message a person can send. */
export const MAX_MESSAGE_CHARS = 4_000;
/** How much of the conversation Ember re-reads each turn. */
export const HISTORY_MESSAGES = 30;
/** Model calls that may use tools within one reply; one more is allowed to wrap up in words. */
export const MAX_TOOL_ROUNDS = 8;

export const DISABLED_MESSAGE =
  "I'm not switched on yet. An admin needs to add an Anthropic API key in Settings → Integrations — then I can chat, look things up and make changes for you. Briefings still work in the meantime.";

const REFUSAL_TEXT = "Sorry — that's not something I can help with.";
const TANGLED_TEXT = "Sorry — I got in a tangle and couldn't finish that. Could you ask me again?";
const WRAP_UP_NOTE =
  'That was the last tool call available for this reply. Answer the person now with what you have, and say plainly if anything is unfinished.';

const chatSchema = z.object({
  conversationId: z.string().min(1).max(64).optional(),
  message: z
    .string()
    .transform((s) => s.trim())
    .pipe(z.string().min(1, 'Say something first').max(MAX_MESSAGE_CHARS, `Messages can be at most ${MAX_MESSAGE_CHARS} characters`)),
});

const titleFrom = (message: string): string => oneLine(message, 60) || 'New chat';
const previewFrom = (text: string): string => oneLine(text.replace(/\*\*/g, '').replace(/^\s*- /gm, ''), 120);

/** Stored messages → API messages. Only words are replayed; each turn's tool calls stay in that turn. */
function toApiMessages(history: ChatMessage[]): LlmMessageParam[] {
  const trimmed = [...history];
  while (trimmed.length && trimmed[0].role !== 'user') trimmed.shift();
  return trimmed.filter((m) => m.text.trim() !== '').map((m) => ({ role: m.role, content: m.text }));
}

interface TurnResult {
  text: string;
  actions: AssistantAction[];
}

interface TurnInput {
  app: FastifyInstance;
  state: AssistantState;
  client: LlmClient;
  model: string;
  contextSystem: string;
  messages: LlmMessageParam[];
  toolContext: ToolContext;
  signal: AbortSignal;
  emit(event: AssistantStreamEvent): void;
  /** Filled in as the turn progresses, so a failure part-way still knows what was said and done. */
  progress: TurnResult;
}

/** The agentic loop: stream the model, run the tools it asks for, feed results back, repeat until it answers. */
async function runTurn(input: TurnInput): Promise<void> {
  const { state, client, model, messages, toolContext, signal, emit, progress } = input;
  let lean = state.leanModels.has(model);
  let reissues = 0;
  // Worked out once per turn, for this person: tools from switched-off areas and grown-ups-only tools
  // for a child are left out. Fixed for the whole tool loop so the cached prompt prefix never shifts.
  const tools = toolsFor(toolContext);

  const say = (delta: string) => {
    progress.text += delta;
    emit({ type: 'delta', text: delta });
  };

  for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
    const request = buildRequest({
      model,
      stableSystem: EMBER_SYSTEM,
      contextSystem: input.contextSystem,
      messages,
      tools,
      maxTokens: CHAT_MAX_TOKENS,
      effort: CHAT_EFFORT,
      lean,
    });

    let streamedThisRound = false;
    let message: LlmMessage;
    try {
      const stream = client.stream(request, { signal });
      stream.onText((delta) => {
        if (!delta) return;
        if (!streamedThisRound && progress.text) say('\n\n');
        streamedThisRound = true;
        say(delta);
      });
      message = await trackHealth(input.app, stream.finalMessage(), signal);
      if (lean) state.leanModels.add(model);
      reissues = 0;
    } catch (err) {
      if (isAbort(err, signal)) throw err;
      if (isBadRequest(err) && !lean && round === 0 && !streamedThisRound) {
        // An older model or a gateway rejected a newer request field: retry with the long-standing shape.
        lean = true;
        round--;
        continue;
      }
      // Typed API errors are final. Anything else is a dropped connection or a tool input the
      // SDK could not parse — re-issue the round, unless words have already reached the screen.
      if (isApiError(err) || streamedThisRound || reissues++ >= 2) throw err;
      round--;
      continue;
    }

    if (message.stop_reason === 'refusal') {
      if (!progress.text.trim()) say(REFUSAL_TEXT);
      return;
    }
    if (message.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: message.content });
      continue;
    }

    const toolUses = toolUsesOf(message);
    if (toolUses.length === 0) return;
    // A tool call cut off by the output limit has incomplete input; never run it.
    if (message.stop_reason === 'max_tokens' || round === MAX_TOOL_ROUNDS) return;

    messages.push({ role: 'assistant', content: message.content });
    const results: LlmContentBlockParam[] = [];
    for (const use of toolUses) {
      if (signal.aborted) throw new DOMException('Client went away', 'AbortError');
      emit({ type: 'tool', label: toolLabel(use.name) });
      const outcome = await runTool(use.name, use.input, toolContext);
      for (const action of outcome.actions) {
        progress.actions.push(action);
        emit({ type: 'action', action });
      }
      results.push({
        type: 'tool_result',
        tool_use_id: use.id,
        content: outcome.content,
        ...(outcome.isError ? { is_error: true } : {}),
      });
    }
    if (round === MAX_TOOL_ROUNDS - 1) results.push({ type: 'text', text: WRAP_UP_NOTE });
    messages.push({ role: 'user', content: results });
  }
}

function forwardHeaders(req: FastifyRequest): Record<string, string> {
  const headers: Record<string, string> = {};
  if (typeof req.headers.cookie === 'string') headers.cookie = req.headers.cookie;
  if (typeof req.headers.authorization === 'string') headers.authorization = req.headers.authorization;
  return headers;
}

export async function handleChat(app: FastifyInstance, state: AssistantState, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  const auth = req.auth;
  if (!auth || auth.role === 'display' || !auth.memberId) throw forbidden("The wall display can't chat with Ember — open Homewick on a phone to talk to her.");
  const memberId: ID = auth.memberId;
  const role = auth.role as Role;
  const body = parse(chatSchema, req.body ?? {});
  const { store } = state;

  const existing = body.conversationId ? store.getConversation(body.conversationId, memberId) : null;
  if (body.conversationId && !existing) throw notFound('No such conversation');

  const limit = state.chatLimiter.take(memberId, state.now().getTime());
  if (!limit.ok) {
    throw httpError(429, 'rate_limited', `That's a lot of messages in a short time — give Ember a breather and try again in about ${Math.ceil(limit.retryAfterSec / 60)} min.`);
  }

  const me = app.getMember(memberId);
  // A demo server answers with simulated replies (./demo.ts) and never needs a real key.
  const apiKey = app.config.demo ? SIMULATED_KEY : apiKeyOf(app);

  // From here on the response is a stream.
  reply.hijack();
  const raw = reply.raw;
  raw.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  let finished = false;
  const abort = new AbortController();
  raw.on('close', () => {
    if (!finished) abort.abort();
  });
  const emit = (event: AssistantStreamEvent) => {
    if (finished || raw.writableEnded || raw.destroyed) return;
    raw.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    if (!raw.writableEnded && !raw.destroyed) raw.end();
  };

  if (!apiKey) {
    emit({ type: 'error', message: DISABLED_MESSAGE });
    finish();
    return;
  }

  const progress: TurnResult = { text: '', actions: [] };
  let conversationId: ID | null = null;
  const storeReply = (fallback: string): ChatMessage => {
    const text = progress.text.trim() || fallback;
    const message = store.addMessage(conversationId as ID, 'assistant', text, progress.actions);
    store.touchConversation(conversationId as ID, previewFrom(text));
    app.bus.publish('assistant');
    return message;
  };

  try {
    const conversation = existing ?? store.createConversation(memberId, titleFrom(body.message), previewFrom(body.message));
    conversationId = conversation.id;
    const userMessage = store.addMessage(conversation.id, 'user', body.message);
    store.touchConversation(conversation.id, previewFrom(body.message));
    app.bus.publish('assistant');
    emit({ type: 'start', conversationId: conversation.id, userMessage });

    const settings = app.settings.get();
    const now = state.now();
    const toolContext: ToolContext = {
      app,
      inject: state.inject,
      headers: forwardHeaders(req),
      memberId,
      role,
      tz: settings.timezone,
      timeFormat: settings.timeFormat,
      today: localDate(settings.timezone, now),
      cache: new Map(),
    };

    await runTurn({
      app,
      state,
      client: state.llmFactory(apiKey),
      model: resolveModel(app),
      // Built once per turn: the prompt must not change between the rounds of one tool loop.
      contextSystem: buildContext({ settings, members: app.listMembers(), me, now }),
      messages: toApiMessages(store.recentMessages(conversation.id, HISTORY_MESSAGES)),
      toolContext,
      signal: abort.signal,
      emit,
      progress,
    });

    if (!progress.text.trim()) {
      progress.text = progress.actions.length ? 'Done.' : TANGLED_TEXT;
      emit({ type: 'delta', text: progress.text });
    }
    emit({ type: 'done', message: storeReply('Done.') });
  } catch (err) {
    if (isAbort(err, abort.signal)) {
      // The person closed the chat mid-reply. Keep a record of anything Ember had already done or said.
      if (conversationId && (progress.actions.length || progress.text.trim())) storeReply('Done.');
    } else {
      app.log.error({ err }, 'assistant chat failed');
      if (conversationId && progress.actions.length) {
        // Changes were made before the failure: the reply must not vanish along with the chips.
        if (!progress.text.trim()) {
          progress.text = 'I made those changes, but hit a problem before I could finish my reply.';
          emit({ type: 'delta', text: progress.text });
        }
        emit({ type: 'done', message: storeReply('Done.') });
      } else {
        emit({ type: 'error', message: friendlyModelError(err) });
      }
    }
  } finally {
    finish();
  }
}
