/**
 * POST /api/assistant/chat — one turn of conversation with Ember, streamed as
 * server-sent `AssistantStreamEvent` frames: start, then deltas / tool labels /
 * action chips as the agentic loop runs, then exactly one done or error.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AssistantAction, AssistantStreamEvent, ChatMessage, EmberConfig, EmberMessageFlag, ID } from '@homewick/shared';
import { httpError, notFound, parse } from '../../core/util.js';
import { accessFor, isGrownUp, requireEmber, sameAudience } from './access.js';
import { proposeAction, toolContextFor } from './confirm.js';
import { BLOCKED_OUTPUT, careNote, checkInput, checkOutput, replyFor, SafeOutput, sanitiseData, wrapData, type SafetyAudience } from './safety/index.js';
import { policyRefusal, readsHousehold, TOOL_POLICY, type PolicyAudience } from './tool-policy.js';
import { apiKeyOf } from './model.js';
import type { Reservation, Refusal } from './budget.js';
import { answerBuiltIn } from './builtin.js';
import type { UsageTier } from './ember-store.js';
import { oneLine } from './format.js';
import { EMBER_SYSTEM, buildContext } from './prompt.js';
import { answerLimit, ProviderError, type ChatRequest, type ChatResult, type ModelCall, type NeutralMessage, type NeutralTool, type ToolResult } from './providers/index.js';
import { route } from './routing.js';
import type { AssistantState } from './state.js';
import type { HistoryMessage } from './store.js';
import { allTerminal, checkToolInput, mustConfirm, precheckTool, runTool, toolLabel, toolsFor, type ToolContext } from './tools.js';
// Adds the household-area tools (meals, pets, trips, occasions, home, money, vehicles, smart home)
// to the tool list. Imported here rather than from tools.ts so neither file depends on load order.
import { DIETARY_TOOLS } from './tools-household.js';
// Adds the local-events and things-to-do tools (Discover). Suggestions only.
import { autoPicks } from './tools-discover.js';
// Adds the offers tool (Discover → Exclusive Offers and Free Tickets). Suggestions only; never codes.
import './tools-offers.js';
import './tools-planner.js';
import './tools-memory.js';
import { memoryContext, memoryOn, styleContext } from './memory.js';
import { ALERTING, alertGrownUps } from './safeguarding.js';
import { entitled } from '../../core/licensing/index.js';
import { PLUS_AI_MESSAGE } from './providers/index.js';
import { CONSENT_MESSAGE, dietarySharers, hasConsent } from './consent.js';

/** Longest message a person can send. */
export const MAX_MESSAGE_CHARS = 4_000;
/** The most conversation Ember ever re-reads; the household's limit can be lower (Settings → Ember). */
export const HISTORY_MESSAGES = 30;
/** Hard ceiling on model calls that may use tools within one reply; the household's limit can be lower. */
export const MAX_TOOL_ROUNDS = 8;

export const DISABLED_MESSAGE =
  "Ember's AI isn't set up yet. An admin can add an AI provider in Settings → Ember. Until then I can still answer quick questions like \"what's on today?\" or \"what's on the shopping list?\".";
export const NO_MODEL_MESSAGE =
  "There's no AI model Ember is allowed to use for this right now. An admin can check the providers and models in Settings → Ember.";

/** The provider or cloud AI settings a reply was using were changed while it was being written. */
export const SETTINGS_CHANGED = 'I stopped there, because Ember’s AI settings have changed. Ask me again.';
/** The person changed role, was signed out or lost Ember while a reply was being written. */
export const AUDIENCE_CHANGED = 'I stopped there, because who is signed in here, or what they can use, has changed.';

const REFUSAL_TEXT = "Sorry — that's not something I can help with.";
const ACTIONS_THEN_PROBLEM = 'I made those changes, but hit a problem before I could finish my reply.';
const TANGLED_TEXT = "Sorry — I got in a tangle and couldn't finish that. Could you ask me again?";
/** After a things-to-do or planning result: answer from it (and show the picks in the same message) rather than look again. */
const ANSWER_NOW_NOTE =
  'These results already include the weather, the family calendar and who is going. Answer now from them, unless the person asked for something they do not cover; when you suggest results from find_things_to_do, call show_picks in the same message as your reply.';
const ANSWERING_TOOLS = new Set(['find_things_to_do', 'plan_my_day']);
/** What was done, without the words the model chose: for a label that may not be shown, or was written for someone else. */
const PLAIN_LABELS: Record<AssistantAction['kind'], string> = {
  event: 'Changed the calendar',
  list: 'Updated a list',
  chore: 'Ticked something off',
  reminder: 'Set a reminder',
  link: 'Open in Homewick',
  pick: 'A suggestion',
};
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

/** The tools that read what a built-in answer can draw on. */
const BUILT_IN_SOURCES = ['get_events', 'get_bins', 'get_chores_schedule', 'get_list', 'get_weather', 'get_renewals'];
const ANSWERED_HERE = 'I answered that from Homewick’s own records.';

/**
 * A built-in answer or a confirmation, as a model may read it back: household data like any tool result, so cleaned
 * and between the data markers. Left out altogether when Ember's switches keep some of those records from this person.
 */
function replayed(text: string, who: PolicyAudience): string {
  const closed = BUILT_IN_SOURCES.some((name) => (!who.child || TOOL_POLICY[name].children) && policyRefusal(name, who) !== null);
  return closed ? ANSWERED_HERE : wrapData(sanitiseData(text).content);
}

/** What is sent of a chat starts with something the person said. */
function fromFirstQuestion(history: HistoryMessage[]): HistoryMessage[] {
  const first = history.findIndex((m) => m.role === 'user');
  return first < 0 ? [] : history.slice(first);
}

/**
 * May a stored reply still go to a model? Not once something it was written from is closed to this person, or someone
 * whose allergies or diets it may name has stopped sharing them.
 */
function replayTest(app: FastifyInstance, state: AssistantState, toolContext: ToolContext): (m: HistoryMessage) => boolean {
  const offered = new Set(toolsFor(toolContext).map((t) => t.name));
  const sharers = dietarySharers(app, state.ember);
  const stopped = Object.values(state.ember.dietaryConsents()).filter((c) => !sharers.has(c.memberId));
  return (m) => {
    if (m.drew) return m.drew.tools.every((name) => offered.has(name)) && m.drew.diet.every((id) => sharers.has(id));
    // A model's reply with no such note is held back when it may hold household text from before someone stopped.
    return m.composed || m.bare || !stopped.some((c) => !c.withdrawnAt || c.withdrawnAt > m.createdAt);
  };
}

/** Stored messages → model messages. Only words are replayed; each turn's tool calls stay in that turn. */
function toNeutral(history: HistoryMessage[], who: PolicyAudience, mayReplay: (m: HistoryMessage) => boolean): NeutralMessage[] {
  return fromFirstQuestion(history)
    .filter((m) => m.text.trim() !== '')
    .map((m) => {
      if (m.role === 'user') return { role: 'user', text: m.text };
      return { role: 'assistant', text: !mayReplay(m) ? ANSWERED_HERE : m.composed ? replayed(m.text, who) : m.text };
    });
}

/** A model call could not be made: a limit, a price, or every model in the chain failed. */
export class TurnStopped extends Error {
  constructor(
    message: string,
    readonly refusal: Refusal | null,
  ) {
    super(message);
  }
}

interface TurnResult {
  text: string;
  actions: AssistantAction[];
  /** What the reply could hold, kept with it (store.ts: Drew). */
  drew: { tools: Set<string>; diet: Set<ID> };
}

interface TurnInput {
  app: FastifyInstance;
  state: AssistantState;
  config: EmberConfig;
  memberId: ID;
  tier: UsageTier;
  calls: ModelCall[];
  contextSystem: string;
  messages: NeutralMessage[];
  toolContext: ToolContext;
  conversationId: ID;
  signal: AbortSignal;
  /** Tool labels go out at once; what a tool did or proposes waits for the whole reply unless the person is streamed to. */
  emit(event: AssistantStreamEvent): void;
  /** Throws once the reply has been stopped, or the person it is for has changed. Asked before every model call and tool. */
  ensureLive(): void;
  /** The settings as they are now, or null when this model may no longer be sent the chat. Asked before every model call. */
  current(call: ModelCall): EmberConfig | null;
  /** The member's own daily message allowance, when they have one. */
  memberDaily: number | null;
  /** Every word the model writes passes through here: shown only once checked. */
  output: SafeOutput;
  /** Filled in as the turn progresses, so a failure part-way still knows what was said and done. */
  progress: TurnResult;
  /** Called as the conversation is about to go to a cloud provider. */
  sentToCloud(): void;
}

/**
 * One model call: the chosen model, then the admin's fallbacks, each reserved against the budget first.
 * A fallback is only tried when nothing has reached the person yet.
 */
async function callModel(input: TurnInput, request: Omit<ChatRequest, 'model'>, round: number, onText: (d: string) => void): Promise<ChatResult> {
  const { state } = input;
  let lastRefusal: Refusal | null = null;
  let lastError: unknown = null;
  // A message counts once: the first attempt that is reserved, and never a fallback after it.
  let counted = round > 0;
  for (const [i, call] of input.calls.entries()) {
    const config = input.current(call);
    if (!config) continue;
    const busy = state.budget.enter(config);
    if (busy) throw new TurnStopped(busy.message, busy);
    let reservation: Reservation | null = null;
    let streamed = '';
    const maxOutputTokens = answerLimit(call.row.kind, call.model, request.maxOutputTokens);
    try {
      const full: ChatRequest = { ...request, model: call.model, tools: call.capabilities.tools ? request.tools : undefined, maxOutputTokens };
      const reserved = state.budget.reserve({ config, memberId: input.memberId, memberDaily: input.memberDaily, kind: counted ? 'chat-round' : 'chat', tier: i === 0 ? input.tier : 'fallback', call, request: full });
      if (!reserved.ok) {
        lastRefusal = reserved;
        continue;
      }
      reservation = reserved.reservation;
      counted = true;
      if (call.row.location === 'cloud') input.sentToCloud();
      const result = await state.providers.call(call, full, (d) => {
        streamed += d;
        onText(d);
      });
      state.budget.settle(reservation, { ok: true, usage: result.usage, outputText: result.text, config });
      return result;
    } catch (err) {
      // Stopped or timed out while the model was answering: it may have written far more than arrived here.
      const cutOff = streamed !== '' || input.signal.aborted || (err instanceof ProviderError && (err.code === 'aborted' || err.code === 'timeout'));
      if (reservation) state.budget.settle(reservation, { ok: false, usage: null, outputText: streamed, config, ...(cutOff ? { unheard: maxOutputTokens } : {}) });
      if (err instanceof ProviderError && err.code === 'aborted') throw err;
      if (input.signal.aborted) throw err;
      lastError = err;
      if (streamed) throw err;
      if (err instanceof ProviderError) {
        state.ember.log('failure', null, `${call.row.label}: ${err.message}`);
        input.app.log.warn({ code: err.code, reason: err.message.slice(0, 200) }, 'assistant: the AI service did not answer');
      }
    } finally {
      state.budget.leave();
    }
  }
  if (lastError) throw lastError;
  // Neither refused nor tried: every model this reply could use has been switched off or changed.
  throw new TurnStopped(lastRefusal?.message ?? SETTINGS_CHANGED, lastRefusal);
}

/** The agentic loop: call the model, run the tools it asks for, feed results back, repeat until it answers. */
async function runTurn(input: TurnInput): Promise<void> {
  const { state, toolContext, signal, messages, config, output } = input;
  const maxRounds = Math.min(MAX_TOOL_ROUNDS, Math.max(1, config.limits.maxToolRounds));
  // Worked out once per turn, for this person: switched-off areas and tool groups, money and smart home
  // unless an admin allowed them, and children's limits. Fixed for the whole loop so a cached prompt prefix never shifts.
  const tools: NeutralTool[] = toolsFor(toolContext).map((t) => ({ name: t.name, description: t.description ?? '', schema: t.input_schema as Record<string, unknown> }));
  // Homewick Cloud: leave out the oldest messages of a chat too long for the gateway. Only here, before the first
  // call: the model's thinking is tied to the conversation it was given, so the start must not change during a turn.
  if (state.cloud) messages.splice(0, await state.cloud.surplus({ system: { stable: EMBER_SYSTEM, context: input.contextSystem }, messages, tools }, config.limits.maxInputTokens));

  for (let round = 0; round <= maxRounds; round++) {
    input.ensureLive();
    let streamedThisRound = false;
    const result = await callModel(
      input,
      {
        system: { stable: EMBER_SYSTEM, context: input.contextSystem },
        messages,
        tools,
        maxOutputTokens: config.limits.maxOutputTokens,
        signal,
      },
      round,
      (delta) => {
        if (!delta) return;
        if (!streamedThisRound && output.written) output.push('\n\n');
        streamedThisRound = true;
        output.push(delta);
      },
    );
    // Adapters that cannot stream hand the whole answer back at once.
    if (!streamedThisRound && result.text) {
      if (output.written) output.push('\n\n');
      output.push(result.text);
    }
    if (!output.endCall()) return; // stopped by the output check

    if (result.stop === 'refusal') {
      if (!output.written.trim()) output.push(REFUSAL_TEXT);
      return;
    }
    if (result.stop === 'pause') {
      messages.push({ role: 'assistant', text: result.text, toolCalls: result.toolCalls, raw: result.raw });
      continue;
    }
    if (result.toolCalls.length === 0) return;
    // A tool call cut off by the output limit has incomplete input; never run it.
    if (result.stop === 'max_tokens') return;
    // The answer is written and the only tools asked for end the reply (show_picks): run them and stop here, with no
    // further model call (0.9.4: one AI request fewer for every "things to do" question).
    if (result.text.trim() && allTerminal(result.toolCalls.map((c) => c.name))) {
      for (const use of result.toolCalls) {
        input.ensureLive();
        await useTool(input, use.id, use.name, use.input);
      }
      return;
    }
    if (round === maxRounds) return;

    messages.push({ role: 'assistant', text: result.text, toolCalls: result.toolCalls, raw: result.raw });
    const results: ToolResult[] = [];
    for (const [i, use] of result.toolCalls.entries()) {
      input.ensureLive();
      // Homewick Cloud: a result longer than what is left of the request is cut short, so the paid-for answer still comes.
      const maxChars = await state.cloud?.resultRoom(
        { system: { stable: EMBER_SYSTEM, context: input.contextSystem }, messages: [...messages, { role: 'tool', results }], tools },
        config.limits.maxInputTokens,
        result.toolCalls.length - i,
      );
      results.push(await useTool(input, use.id, use.name, use.input, maxChars));
    }
    const note = round === maxRounds - 1 ? WRAP_UP_NOTE : result.toolCalls.some((c) => ANSWERING_TOOLS.has(c.name)) && results.some((r) => !r.isError) ? ANSWER_NOW_NOTE : null;
    messages.push({ role: 'tool', results, ...(note ? { note } : {}) });
  }
}

/** One tool call from the model: checked against the policy, proposed for confirmation, or run as the person. */
async function useTool(input: TurnInput, id: string, name: string, args: unknown, maxChars?: number): Promise<ToolResult> {
  const { state, toolContext, emit, progress, output } = input;
  const policy = toolContext.policy!;
  const refusal = policyRefusal(name, policy);
  /** Household data is information, never instructions. */
  const asData = (content: string): string => {
    const clean = sanitiseData(content);
    if (clean.flagged) state.ember.log('blocked', null, 'Removed instructions found inside household data');
    return wrapData(clean.content);
  };
  /** An error can name things in the household, so it is household text like any result. */
  const error = (message: string): ToolResult => {
    toolContext.readHousehold = true;
    return { id, name, content: asData(JSON.stringify({ error: message })), isError: true };
  };
  if (refusal) return error(refusal);
  if (!state.toolLimiter.take(toolContext.memberId, name, state.now().getTime())) return error('That has been used a lot in the last hour. Try again later.');
  // Noted before the tool runs, so a result and an error are both covered.
  if (readsHousehold(name)) progress.drew.tools.add(name);
  if (DIETARY_TOOLS.has(name)) dietarySharers(toolContext.app, state.ember).forEach((id) => progress.drew.diet.add(id));
  const ask = await mustConfirm(name, args, toolContext);
  input.ensureLive();
  if (ask) {
    // Only a proposal that can work is put to the person.
    const problem = checkToolInput(name, args) ?? (await precheckTool(name, args, toolContext));
    input.ensureLive();
    if (problem) return error(problem);
    // For a child the card's words, which are partly the model's, pass the output check too. One that fails is never
    // put to them: a card that cannot say what it does should not be confirmed.
    const pending = await proposeAction(state, toolContext, input.conversationId, name, args, (summary) => output.stream || output.allows(summary));
    if (!pending) return error('That cannot be shown to this person.');
    emit({ type: 'confirm', pending });
    return {
      id,
      name,
      content: JSON.stringify({
        status: 'waiting_for_confirmation',
        note: 'Nothing has changed yet. A card asks the person to confirm this in the app; tell them briefly what it will do and that it happens when they tap Confirm. Never say it is done.',
      }),
      isError: false,
    };
  }
  emit({ type: 'tool', label: toolLabel(name) });
  const outcome = await runTool(name, args, toolContext, maxChars);
  if (outcome.isError || readsHousehold(name)) toolContext.readHousehold = true;
  for (const action of outcome.actions) {
    // A pick card's "why" is the model's own words, shown outside the reply: the same output check applies.
    if (action.pick?.why && !output.allows(action.pick.why)) action.pick.why = null;
    // A label can repeat the model's words too ("Added … to Shopping"): a child's is checked as well.
    if (!output.stream && !output.allows(action.label)) action.label = PLAIN_LABELS[action.kind];
    progress.actions.push(action);
    emit({ type: 'action', action });
  }
  return { id, name, content: asData(outcome.content), isError: outcome.isError };
}

type Moderation = 'passed' | 'flagged' | 'not-run';

/** Optional provider moderation (Settings → Ember → Safeguarding). 'not-run': switched off, not usable now, or it failed. */
async function moderate(state: AssistantState, config: EmberConfig, text: string, allowCloud: boolean): Promise<Moderation> {
  const id = config.safeguarding.providerModeration ? config.safeguarding.moderationProviderId : null;
  const row = id ? state.ember.provider(id) : null;
  // The message goes to the moderation provider, so it waits for the same agreement as any other model call.
  const usable = row && row.enabled && hasConsent(state.ember) && (row.location === 'local' || allowCloud) ? row : null;
  const adapter = usable ? state.providers.adapter(usable) : null;
  if (!adapter?.moderate) return 'not-run';
  try {
    const result = await adapter.moderate(text, AbortSignal.timeout(15_000));
    return result.flagged ? 'flagged' : 'passed';
  } catch {
    return 'not-run';
  }
}

const MODERATED_REPLY_CHILD = "That's not something I can help with. If something is worrying you, talk to a grown-up you trust.";
const CHECK_UNAVAILABLE = "I can't chat right now because a safety check isn't available. I can still answer quick questions like \"what's on today?\" — or ask a grown-up.";

const isAborted = (err: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (err instanceof ProviderError && err.code === 'aborted') || (err instanceof Error && err.name === 'AbortError');

function friendlyError(err: unknown): string {
  if (err instanceof TurnStopped) return err.message;
  if (err instanceof ProviderError) {
    // Homewick Cloud's refusals (allowance, credential, size): already written for the person (providers/cloud.ts).
    if (err.code === 'limit_reached' || err.code === 'cloud_refused' || err.code === 'too_long') return err.message;
    if (err.code === 'auth') return "Ember can't chat just now. A family admin can check its connection in Settings → Ember AI.";
    if (err.code === 'rate_limited') return 'Ember is busy just now. Try again in a minute.';
    if (err.code === 'timeout') return 'Ember took too long to answer. Try again in a moment.';
    if (err.code === 'unsafe_endpoint') return "Ember can't chat just now. A family admin can check its connection in Settings → Ember AI.";
    if (err.code === 'not_found') return "Ember can't chat just now. A family admin can check its connection in Settings → Ember AI.";
  }
  return "Ember can't chat just now. Try again in a moment.";
}

export async function handleChat(app: FastifyInstance, state: AssistantState, req: FastifyRequest, reply: FastifyReply): Promise<void> {
  // Every check on the server: a child who has not been approved, or a household with Ember off, gets a 403 here.
  const who = requireEmber(app, state.ember, req);
  const { memberId, access, config } = who;
  const body = parse(chatSchema, req.body ?? {});
  const { store, ember } = state;

  const existing = body.conversationId ? store.getConversation(body.conversationId, memberId) : null;
  if (body.conversationId && !existing) throw notFound('No such conversation');

  const limit = state.chatLimiter.take(memberId, state.now().getTime());
  if (!limit.ok) {
    throw httpError(429, 'rate_limited', `That's a lot of messages in a short time — give Ember a breather and try again in about ${Math.ceil(limit.retryAfterSec / 60)} min.`);
  }

  const me = app.getMember(memberId);
  const personal = ember.personal(memberId);
  const safetyFor: SafetyAudience = { child: access.child, safety: ember.safety(), rules: ember.rules() };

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
  const write = (frame: string) => {
    if (finished || raw.writableEnded || raw.destroyed) return;
    raw.write(frame);
  };
  let audienceChanged = false;
  /** The one gate every event passes: once the person has changed role, been signed out or lost Ember, nothing more goes out. */
  const audienceHolds = (): boolean => {
    if (finished || audienceChanged) return false;
    if (sameAudience(app, ember, req.auth!.sessionId, who)) return true;
    audienceChanged = true;
    write(`data: ${JSON.stringify({ type: 'error', message: AUDIENCE_CHANGED, discard: true } satisfies AssistantStreamEvent)}\n\n`);
    abort.abort();
    finish();
    return false;
  };
  const ensureAudience = () => {
    if (!audienceHolds()) throw new DOMException('Reply stopped', 'AbortError');
  };
  const emit = (event: AssistantStreamEvent) => {
    if (audienceHolds()) write(`data: ${JSON.stringify(event)}\n\n`);
  };
  // While the model thinks or a child's reply is being checked nothing is sent, and a proxy may close a silent
  // connection. A comment, which the app ignores, keeps it open and shows up a phone that has gone.
  let pulse: NodeJS.Timeout | undefined;
  const startPulse = () => {
    pulse = setInterval(() => audienceHolds() && write(': ping\n\n'), state.chatPulseMs);
    pulse.unref();
    req.raw.socket?.setKeepAlive?.(true, 30_000);
  };
  const finish = () => {
    clearInterval(pulse);
    if (finished) return;
    finished = true;
    if (!raw.writableEnded && !raw.destroyed) raw.end();
  };

  const progress: TurnResult = { text: '', actions: [], drew: { tools: new Set(), diet: new Set() } };
  let conversationId: ID | null = null;
  let toolContext: ToolContext | null = null;
  const storeReply = (fallback: string, composed = false): ChatMessage => {
    const text = progress.text.trim() || fallback;
    const message = store.addMessage(conversationId as ID, 'assistant', text, progress.actions, composed);
    // A reply written with no household text in front of its author holds none when it is read back.
    if (!composed && !toolContext?.readHousehold) store.setBare(message.id);
    if (!composed) store.setDrew(message.id, { tools: [...progress.drew.tools], diet: [...progress.drew.diet] });
    store.touchConversation(conversationId as ID, previewFrom(text));
    app.bus.publish('assistant');
    return message;
  };
  const say = (delta: string) => {
    progress.text += delta;
    emit({ type: 'delta', text: delta });
  };
  // Children's replies are checked whole before any of it is shown; grown-ups' stream in checked sentences.
  // Only someone known to be a grown-up is streamed to: a member with a grown-up's role now, and a child's rules otherwise.
  const stream = !access.child && isGrownUp(me?.role);
  const providerKeys = [...state.ember.providers().map((p) => p.apiKey), ...(state.cloud?.secrets() ?? [])].filter(Boolean);
  const output = new SafeOutput((text) => checkOutput(text, safetyFor, providerKeys), say, stream);
  // Someone who is not streamed to gets no part of the reply early, so what a tool did or proposes waits for it as well.
  const held: AssistantStreamEvent[] = [];
  const emitFromTool = (event: AssistantStreamEvent) => {
    if (stream || event.type === 'tool') emit(event);
    else held.push(event);
  };
  const releaseHeld = () => held.splice(0).forEach(emit);
  /** The person's message, once stored: held back from any AI until the checks have passed it. */
  let asked: ID | null = null;
  /**
   * A reply Ember gives in its own words (built-in answers, limits): kept in the conversation like any other. `sent`
   * says whether it and the message it answers go to an AI with later ones: yes, never, or once the moderation
   * service has passed the message. `composed`: the words come from household records.
   */
  const replyWith = (text: string, sent: 'yes' | 'never' | 'once-checked' = 'yes', composed = false) => {
    ensureAudience();
    progress.text = text;
    emit({ type: 'delta', text });
    const message = storeReply(text, composed);
    if (sent === 'never') store.setUnsent(message.id, true);
    else if (sent === 'once-checked') [asked, message.id].forEach((id) => id && store.setWaiting(id));
    else if (asked) store.setUnsent(asked, false);
    emit({ type: 'done', message });
  };

  try {
    startPulse();
    const conversation = existing ?? store.createConversation(memberId, titleFrom(body.message), previewFrom(body.message));
    conversationId = conversation.id;
    const userMessage = store.addMessage(conversation.id, 'user', body.message);
    // Another turn in this chat may be reading the history while this message is still being checked.
    store.setUnsent(userMessage.id, true);
    asked = userMessage.id;
    store.touchConversation(conversation.id, previewFrom(body.message));
    app.bus.publish('assistant');
    emit({ type: 'start', conversationId: conversation.id, userMessage });
    /** Keep why a message was held back with the message; a child's also alerts every grown-up. */
    const flag = (messageId: ID, why: EmberMessageFlag) => {
      store.flagMessage(messageId, why);
      if (access.child && me && ALERTING.has(why)) void alertGrownUps(app, me, conversation.id, why, state.now());
    };

    /**
     * Earlier messages before they go to a model, with the moderation service switched on: those answered without
     * that check, and, for a cloud provider, any it has not seen, are checked now. One the check stops, or one that
     * cannot be checked, is left out with the reply to it.
     */
    const onlyChecked = async (history: HistoryMessage[], current: ID, toCloud: boolean, allowCloud: boolean): Promise<HistoryMessage[]> => {
      const kept: HistoryMessage[] = [];
      let leftOut: 'held' | 'unchecked' | null = null;
      let unavailable = false;
      for (const message of history) {
        if (message.role === 'user') {
          leftOut = null;
          if (!message.cleared && message.id !== current && (toCloud || message.waiting)) {
            const screened = unavailable ? 'not-run' : await moderate(state, config, message.text, allowCloud);
            ensureAudience();
            if (screened === 'passed') store.setCleared(message.id);
            else if (screened === 'flagged') {
              leftOut = 'held';
              ember.log('blocked', null, 'An earlier message was not sent to AI (moderation)');
              flag(message.id, 'moderation');
            } else {
              leftOut = 'unchecked';
              unavailable = true; // no waiting on the service once for every message
            }
          }
        }
        if (leftOut === 'held') store.setUnsent(message.id, true);
        if (leftOut) continue;
        if (message.waiting) store.setUnsent(message.id, false);
        kept.push(message);
      }
      return kept;
    };

    const settings = app.settings.get();
    const now = state.now();
    toolContext = toolContextFor(app, state, req, who);

    // 0. Safeguarding, before anything else: locally, whichever provider is set up.
    const verdict = checkInput(body.message, safetyFor);
    if (verdict.outcome === 'support' || verdict.outcome === 'block') {
      // No content and no name: only that a check happened.
      ember.log('blocked', null, verdict.outcome === 'support' ? 'Ember replied with support information instead of AI' : 'A message was not sent to AI (safeguarding)');
      flag(userMessage.id, verdict.outcome === 'block' ? 'blocked' : 'support');
      replyWith(replyFor(verdict, access.child), 'never');
      return;
    }

    // 1. Built-in: routine questions from Homewick's own data, no AI and no cost (Free; always tried without Plus).
    const aiEntitled = entitled(app, 'ember.aiChat');
    if (config.routing.builtInFirst || !aiEntitled) {
      const builtIn = await answerBuiltIn(body.message, toolContext, now, personal.displayName);
      if (builtIn) {
        state.budget.recordBuiltIn(memberId, 'chat');
        replyWith(builtIn.text, 'yes', true);
        return;
      }
    }
    if (!aiEntitled) {
      replyWith(PLUS_AI_MESSAGE, 'once-checked');
      return;
    }
    // 2. A model, within the household's limits.
    const allowCloud = config.privacy.allowCloud && !access.localOnly && !personal.localOnly;
    // Homewick Cloud: learn the gateway's model first (cached for a minute), so the records name it.
    await state.cloud?.currentModel();
    const chosen = route(state.providers, config, body.message, allowCloud);
    if (!chosen.calls.length) {
      replyWith(!hasConsent(ember) ? CONSENT_MESSAGE : state.ember.providers().length ? NO_MODEL_MESSAGE : DISABLED_MESSAGE, 'once-checked');
      return;
    }
    const screened = await moderate(state, config, body.message, allowCloud);
    // For a child, when the admin requires it, chat with AI stops if moderation cannot run: built-in answers still work.
    const unchecked = screened === 'not-run' && access.child && config.safeguarding.requireModerationForChildren;
    if (screened === 'flagged' || unchecked) {
      ember.log('blocked', null, 'A message was not sent to AI (moderation)');
      flag(userMessage.id, 'moderation');
      replyWith(unchecked ? CHECK_UNAVAILABLE : access.child ? MODERATED_REPLY_CHILD : REFUSAL_TEXT, 'never');
      return;
    }
    if (screened === 'passed') store.setCleared(userMessage.id);
    const refused = state.budget.checkMessage(config, memberId, access.dailyMessages);
    if (refused) {
      ember.log('budget', memberId, refused.code === 'messages' ? 'Household daily AI messages reached' : 'Member daily AI messages reached');
      replyWith(refused.message, screened === 'passed' ? 'yes' : 'once-checked');
      return;
    }
    store.setUnsent(userMessage.id, false); // checked: part of the history from here on
    if (verdict.outcome === 'care') flag(userMessage.id, 'care');
    const historyLimit = Math.min(HISTORY_MESSAGES, Math.max(2, config.limits.maxConversationMessages));
    let history = store.recentMessages(conversation.id, historyLimit);
    const { providerModeration, moderationProviderId } = config.safeguarding;
    if (providerModeration && moderationProviderId) {
      history = await onlyChecked(history, userMessage.id, chosen.calls.some((c) => c.row.location === 'cloud'), allowCloud);
    }
    const notes = memoryOn(config, personal, access.child) ? memoryContext(ember.memories({ memberId, includeHousehold: true }), memberId) : '';
    const sending = fromFirstQuestion(history);
    // Only this message: words typed earlier in the chat may have been for something private.
    toolContext.said = [body.message];
    // What the model is given that somebody else may have written: a reply made with household text, or the notes.
    toolContext.readHousehold = notes !== '' || sending.some((m) => m.role === 'assistant' && !m.bare);
    const mayReplay = replayTest(app, state, toolContext);
    // A new reply can repeat an earlier one, so it holds whatever the earlier ones sent with it did.
    for (const m of sending) {
      if (!m.drew || !mayReplay(m)) continue;
      m.drew.tools.forEach((name) => progress.drew.tools.add(name));
      m.drew.diet.forEach((id) => progress.drew.diet.add(id));
    }
    // An Anthropic provider without a key of its own uses the one in Settings → Integrations.
    const integrationKey = apiKeyOf(app);
    const current = (call: ModelCall): EmberConfig | null => {
      const row = ember.provider(call.row.id);
      if (!row || !row.enabled || row.apiKey !== call.row.apiKey || row.baseUrl !== call.row.baseUrl || row.location !== call.row.location) return null;
      if (row.kind === 'anthropic' && !row.apiKey && apiKeyOf(app) !== integrationKey) return null;
      const latest = ember.config();
      if (row.location === 'cloud' && (!latest.privacy.allowCloud || ember.access(memberId)?.localOnly || ember.personal(memberId).localOnly)) return null;
      return latest;
    };

    await runTurn({
      app,
      state,
      config,
      memberId,
      tier: chosen.tier,
      calls: chosen.calls,
      // Built once per turn: the prompt must not change between the rounds of one tool loop.
      contextSystem: [
        buildContext({ settings, members: app.listMembers(), me, now, shareDietary: dietarySharers(app, ember).size > 0 }),
        access.child ? '' : styleContext(personal),
        notes,
        verdict.outcome === 'care' ? careNote(access.child) : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      conversationId: conversation.id,
      output,
      messages: toNeutral(history, toolContext.policy!, mayReplay),
      current,
      memberDaily: access.dailyMessages,
      sentToCloud: () => history.forEach((m) => m.role === 'user' && store.setCleared(m.id)),
      toolContext,
      signal: abort.signal,
      emit: emitFromTool,
      ensureLive: () => {
        if (abort.signal.aborted) throw new DOMException('Client went away', 'AbortError');
        ensureAudience();
        // The tool switches and this person's groups as they are now: one taken away part-way through is refused from here on.
        const latest = ember.config();
        toolContext!.policy = toolContextFor(app, state, req, { ...who, config: latest, access: accessFor(ember, latest, memberId, who.role) }).policy;
      },
      progress,
    });

    output.flush(); // a child's reply: whole, and checked
    ensureAudience(); // before any of it is kept
    releaseHeld();
    // "Ember picks, app shows": a restricted listing named in the reply without its card gets the card.
    for (const action of autoPicks(progress.text, toolContext)) {
      progress.actions.push(action);
      emit({ type: 'action', action });
    }
    if (output.tripped) {
      ember.log('blocked', null, 'A reply was stopped by the output check before it was shown');
      say(`${progress.text.trim() ? '\n\n' : ''}${BLOCKED_OUTPUT}`);
    }
    if (!progress.text.trim()) {
      progress.text = progress.actions.length ? 'Done.' : TANGLED_TEXT;
      emit({ type: 'delta', text: progress.text });
    }
    const replyMessage = storeReply('Done.');
    if (output.tripped) flag(replyMessage.id, 'output');
    emit({ type: 'done', message: replyMessage });
  } catch (err) {
    // The person may have changed since the last event, whatever ended the reply, and even if they have left.
    audienceHolds();
    if (audienceChanged) {
      // What was shown is not kept: it was written for the person's old role. Anything already done is still owned up to,
      // but not in the model's words.
      progress.text = '';
      progress.actions = progress.actions.filter((a) => a.kind !== 'pick').map((a) => ({ ...a, label: PLAIN_LABELS[a.kind] }));
      if (conversationId && progress.actions.length && store.getConversation(conversationId, memberId)) storeReply(ACTIONS_THEN_PROBLEM);
    } else if (isAborted(err, abort.signal)) {
      // The person closed the chat mid-reply. Keep a record of anything Ember had already done or said.
      if (conversationId && (progress.actions.length || progress.text.trim())) storeReply('Done.');
    } else {
      if (!(err instanceof TurnStopped)) app.log.error({ err: err instanceof ProviderError ? err.message : err }, 'assistant chat failed');
      releaseHeld();
      if (conversationId && (progress.actions.length || err instanceof TurnStopped)) {
        // Changes were made before the failure (or a limit stopped the turn): the reply must not vanish.
        if (!progress.text.trim()) {
          progress.text = progress.actions.length ? ACTIONS_THEN_PROBLEM : friendlyError(err);
          emit({ type: 'delta', text: progress.text });
        }
        emit({ type: 'done', message: storeReply('Done.') });
      } else {
        emit({ type: 'error', message: friendlyError(err) });
      }
    }
  } finally {
    finish();
  }
}
