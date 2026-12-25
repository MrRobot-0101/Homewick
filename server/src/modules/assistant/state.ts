/** Per-app assistant state: persistence plus the seams tests replace (model client, internal HTTP, clock). */
import type { FastifyInstance, InjectOptions } from 'fastify';
import { defaultClientFactory, type LlmClientFactory } from './model.js';
import type { AssistantStore } from './store.js';
import { createEmberStore, type EmberStore } from './ember-store.js';
import { ProviderService } from './providers/index.js';
import { CloudAi, gatewayOf, managedStore } from './providers/cloud.js';
import { Budget } from './budget.js';
import { ToolRateLimiter } from './tool-policy.js';

/** How Ember's tools call Homewick's own routes. Defaults to `app.inject`. */
export type InjectFn = (opts: InjectOptions) => Promise<{ statusCode: number; body: string }>;

/** Sliding-window limiter, in memory (per server process). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
  ) {}

  /** Records a hit when allowed. `retryAfterSec` says how long until the next one would be. */
  take(key: string, now: number): { ok: boolean; retryAfterSec: number } {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((recent[0] + this.windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    return { ok: true, retryAfterSec: 0 };
  }
}

export interface AssistantState {
  store: AssistantStore;
  /** Builds the model client for an API key. Tests swap in a scripted fake. */
  llmFactory: LlmClientFactory;
  /** Internal HTTP used by tools. Tests can wrap it to stand in for modules that are not there. */
  inject: InjectFn;
  /** The clock, for anything time-dependent. */
  now: () => Date;
  /** Models that rejected the full request shape and are now sent the lean one. */
  leanModels: Set<string>;
  chatLimiter: RateLimiter;
  generateLimiter: RateLimiter;
  /** Guards against overlapping background ticks. */
  tickRunning: boolean;
  /** The household day Ember's records were last pruned (retention), so it runs once a day. */
  prunedOn?: string;
  /** Ember 2.0 settings, providers, usage and rules. */
  ember: EmberStore;
  /** Homewick Cloud's managed provider, or null on a self-hosted server (providers/cloud.ts). */
  cloud: CloudAi | null;
  providers: ProviderService;
  budget: Budget;
  toolLimiter: ToolRateLimiter;
  /** How often an open reply sends a sign of life and checks who it is for (chat.ts). */
  chatPulseMs: number;
  /** Counts changes to the calendar and the bins since the server started, so the wall display's briefing is rewritten after one. */
  eventsVersion: number;
  /** `eventsVersion` when the household (wall display) briefing was last written. */
  householdBriefingVersion: number;
}

/** Chat: 30 messages per member per 10 minutes. */
export const CHAT_RATE = { max: 30, windowMs: 10 * 60_000 };
/** On-demand briefings: 12 per member per 10 minutes. */
export const GENERATE_RATE = { max: 12, windowMs: 10 * 60_000 };

/** Shorter than any usual proxy's limit on a silent connection (30 to 100 seconds). */
export const CHAT_PULSE_MS = 5_000;

const states = new WeakMap<FastifyInstance, AssistantState>();

export function initState(app: FastifyInstance, store: AssistantStore): AssistantState {
  const state: AssistantState = {
    store,
    llmFactory: defaultClientFactory,
    inject: async (opts) => {
      const res = await app.inject(opts);
      return { statusCode: res.statusCode, body: res.body };
    },
    now: () => new Date(),
    leanModels: new Set(),
    chatLimiter: new RateLimiter(CHAT_RATE.max, CHAT_RATE.windowMs),
    generateLimiter: new RateLimiter(GENERATE_RATE.max, GENERATE_RATE.windowMs),
    tickRunning: false,
    ember: createEmberStore(app.db),
    cloud: null,
    providers: null as unknown as ProviderService,
    budget: null as unknown as Budget,
    toolLimiter: new ToolRateLimiter(),
    chatPulseMs: CHAT_PULSE_MS,
    eventsVersion: 0,
    householdBriefingVersion: 0,
  };
  // Homewick Cloud: decided by the server's environment alone, never by anything saved or sent.
  const gateway = gatewayOf(app);
  if (gateway) {
    state.cloud = new CloudAi(app, gateway, () => state.now().getTime());
    state.ember = managedStore(state.ember, state.cloud);
  }
  state.providers = new ProviderService({
    app,
    store: state.ember,
    cloud: state.cloud,
    // Read at call time: tests and the demo swap the client factory after start-up.
    llmFactory: () => state.llmFactory,
    leanModels: state.leanModels,
  });
  state.budget = new Budget(app, state.ember, () => state.now());
  states.set(app, state);
  return state;
}

/** The assistant's state for an app — throws if the module has not registered on it. */
export function assistantState(app: FastifyInstance): AssistantState {
  const state = states.get(app);
  if (!state) throw new Error('assistant module is not registered on this app');
  return state;
}
