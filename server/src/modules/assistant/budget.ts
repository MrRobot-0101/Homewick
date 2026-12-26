/**
 * What Ember may spend. Every paid model call reserves its worst-case cost first, inside one database
 * transaction that also checks the caps, so two requests at once can never both slip under a limit.
 * Afterwards the reservation is settled with the provider's reported usage (or, when it reports none,
 * the estimate, marked as such).
 *
 * Prices are the admin's, per million tokens, in the household's Ember currency. A cloud model with
 * no price cannot be used while a spending cap is set: the cap could not be kept.
 */
import type { FastifyInstance } from 'fastify';
import type { EmberConfig, ID } from '@homewick/shared';
import { localDate } from '../../core/util.js';
import type { EmberStore, UsageKind, UsageRow, UsageTier } from './ember-store.js';
import type { ModelCall } from './providers/index.js';
import type { ChatRequest, Usage } from './providers/types.js';

export interface Pricing {
  inputPerMillion: number;
  outputPerMillion: number;
  /** False for a cloud model without prices: its cost is unknown. */
  known: boolean;
}

export function pricingFor(call: Pick<ModelCall, 'row' | 'model'>): Pricing {
  if (call.row.location === 'local') return { inputPerMillion: 0, outputPerMillion: 0, known: true };
  // Homewick Cloud: the household pays nothing per request here. The gateway holds and enforces the allowance.
  if (call.row.kind === 'homewick-cloud') return { inputPerMillion: 0, outputPerMillion: 0, known: true };
  const m = call.row.models.find((x) => x.id === call.model);
  if (!m || m.inputPricePerMillion === null || m.outputPricePerMillion === null) return { inputPerMillion: 0, outputPerMillion: 0, known: false };
  return { inputPerMillion: m.inputPricePerMillion, outputPerMillion: m.outputPricePerMillion, known: true };
}

export const costOf = (p: Pricing, inputTokens: number, outputTokens: number): number =>
  (inputTokens * p.inputPerMillion + outputTokens * p.outputPerMillion) / 1_000_000;

/** A rough token count: about 3.5 characters a token for English, rounded up. Errs high on purpose. */
export const estimateTokens = (text: string): number => Math.ceil(text.length / 3.5);

export function estimateRequestTokens(req: Pick<ChatRequest, 'system' | 'messages' | 'tools'>): number {
  let chars = req.system.stable.length + req.system.context.length;
  for (const m of req.messages) {
    if (m.role === 'user') chars += m.text.length;
    else if (m.role === 'assistant') chars += m.text.length + JSON.stringify(m.toolCalls ?? []).length;
    else chars += m.results.reduce((n, r) => n + r.content.length, 0) + (m.note?.length ?? 0);
  }
  if (req.tools?.length) chars += JSON.stringify(req.tools).length;
  return Math.ceil(chars / 3.5) + 8 * req.messages.length;
}

export interface Reservation {
  id: ID;
  call: ModelCall;
  pricing: Pricing;
  inputEstimate: number;
}

export type Refusal = { ok: false; code: 'messages' | 'member_messages' | 'background' | 'budget' | 'price' | 'tokens' | 'busy'; message: string };
export type ReserveResult = { ok: true; reservation: Reservation } | Refusal;

/** Usage is taken from a provider only when a real call could have had those figures. */
const MAX_REPORTED_TOKENS = 100_000_000;
const MAX_REPORTED_COST_USD = 1_000;
const inRange = (n: number, max: number): boolean => Number.isFinite(n) && n >= 0 && n <= max;

const SPENT_MESSAGE = "Ember has reached this household's AI spending limit for now. Built-in answers still work, and an admin can change the limit in Settings → Ember.";

export class Budget {
  private inFlight = 0;

  constructor(
    private readonly app: FastifyInstance,
    private readonly ember: EmberStore,
    private readonly now: () => Date,
  ) {}

  private today(): string {
    return localDate(this.app.settings.get().timezone, this.now());
  }

  /** Before a person's message goes to AI: the household's and the member's daily message allowances. */
  checkMessage(config: EmberConfig, memberId: ID, memberDaily: number | null): Refusal | null {
    const day = this.today();
    const household = config.limits.dailyMessages;
    if (household !== null && this.ember.countAi({ localDate: day, kind: 'chat' }) >= household) {
      return { ok: false, code: 'messages', message: 'Ember has answered as many AI messages as this household allows today. Built-in answers still work; try again tomorrow.' };
    }
    const mine = memberDaily ?? config.limits.memberDailyMessages;
    if (this.ember.countAi({ localDate: day, memberId, kind: 'chat' }) >= mine) {
      return { ok: false, code: 'member_messages', message: "You've used today's AI messages with Ember. Built-in answers still work; your allowance starts again tomorrow." };
    }
    return null;
  }

  /** Background AI (briefings): its own daily allowance. */
  checkBackground(config: EmberConfig): Refusal | null {
    if (this.ember.countAi({ localDate: this.today(), kind: 'briefing' }) >= config.limits.backgroundDailyRequests) {
      return { ok: false, code: 'background', message: 'Background AI requests have reached today’s limit.' };
    }
    return null;
  }

  /** Concurrency: at most `maxConcurrent` model calls at once for the household. */
  enter(config: EmberConfig): Refusal | null {
    if (this.inFlight >= config.limits.maxConcurrent) return { ok: false, code: 'busy', message: 'Ember is busy with other requests. Try again in a moment.' };
    this.inFlight++;
    return null;
  }

  leave(): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
  }

  /** Reserve one model call's worst case. Atomic with the cap checks, and for a person's message with the message allowances. */
  reserve(input: {
    config: EmberConfig;
    memberId: ID | null;
    kind: UsageKind;
    tier: UsageTier;
    call: ModelCall;
    request: ChatRequest;
    /** The member's own daily message allowance, when they have one. */
    memberDaily?: number | null;
  }): ReserveResult {
    const { config, call, request } = input;
    const pricing = pricingFor(call);
    const inputEstimate = estimateRequestTokens(request);
    if (inputEstimate > config.limits.maxInputTokens) {
      return { ok: false, code: 'tokens', message: 'That needs more reading than Ember is allowed per message. Try starting a new chat or asking something shorter.' };
    }
    const hasCap = config.limits.monthlySpend !== null || config.limits.dailySpend !== null;
    const day = this.today();
    const month = day.slice(0, 7);
    const base = {
      localDate: day,
      month,
      memberId: input.memberId,
      kind: input.kind,
      tier: input.tier,
      providerId: call.row.id,
      providerLabel: call.row.label,
      model: call.model,
      local: call.row.location === 'local',
      estimatedCost: 0,
      reportedCost: null,
      inputTokens: 0,
      outputTokens: 0,
      usageReported: false,
    };
    if (!pricing.known && hasCap) {
      this.ember.insertUsage({ ...base, status: 'blocked', reservedCost: 0, reason: 'no price' });
      return { ok: false, code: 'price', message: `Ember can't use ${call.row.label} while a spending limit is set, because no price has been entered for that model. An admin can add it in Settings → Ember.` };
    }
    const worst = costOf(pricing, inputEstimate, request.maxOutputTokens);
    return this.ember.transaction((): ReserveResult => {
      // Counted together with the row that uses them up, so each message takes its own place.
      if (input.kind === 'chat' && input.memberId !== null) {
        const used = this.checkMessage(config, input.memberId, input.memberDaily ?? null);
        if (used) return used;
      }
      const over = (cap: number | null, spent: number) => cap !== null && spent + worst > cap;
      if (over(config.limits.dailySpend, this.ember.committed({ localDate: day })) || over(config.limits.monthlySpend, this.ember.committed({ month }))) {
        this.ember.insertUsage({ ...base, status: 'blocked', reservedCost: 0, reason: 'spending limit' });
        return { ok: false, code: 'budget', message: SPENT_MESSAGE };
      }
      const row = this.ember.insertUsage({ ...base, status: 'reserved', reservedCost: worst, reason: pricing.known ? null : 'price unknown' });
      return { ok: true, reservation: { id: row.id, call, pricing, inputEstimate } };
    });
  }

  /**
   * Settle a reservation: the reported usage when there is one, otherwise the estimate. `unheard` is for a call cut
   * off while the model was answering: what it wrote is not known, so the most it could have written is counted.
   */
  settle(res: Reservation, outcome: { ok: boolean; usage: Usage | null; outputText: string; config: EmberConfig; unheard?: number }): UsageRow['estimatedCost'] {
    const usage = outcome.usage && inRange(outcome.usage.inputTokens, MAX_REPORTED_TOKENS) && inRange(outcome.usage.outputTokens, MAX_REPORTED_TOKENS) ? outcome.usage : null;
    const inputTokens = usage?.inputTokens ?? res.inputEstimate;
    const outputTokens = usage?.outputTokens ?? outcome.unheard ?? estimateTokens(outcome.outputText);
    const estimated = costOf(res.pricing, inputTokens, outputTokens);
    // Only OpenRouter reports a price, and in US dollars: used as-is only when Ember counts in dollars.
    const cost = usage?.reportedCostUsd;
    const reported = cost !== undefined && inRange(cost, MAX_REPORTED_COST_USD) && outcome.config.currency === 'USD' ? cost : null;
    this.ember.settleUsage(res.id, {
      status: outcome.ok ? 'ok' : 'failed',
      estimatedCost: estimated,
      reportedCost: reported,
      inputTokens,
      outputTokens,
      usageReported: Boolean(usage),
    });
    this.warn(outcome.config);
    return estimated;
  }

  /** Activity-history warning once a cap passes the warning level (once per day or month). */
  private warn(config: EmberConfig): void {
    const day = this.today();
    const month = day.slice(0, 7);
    const check = (cap: number | null, spent: number, key: string, label: string) => {
      if (cap === null || cap <= 0 || spent < (cap * config.limits.warnAtPercent) / 100) return;
      const now = this.now();
      if (this.ember.cacheGet(key, now.toISOString())) return;
      this.ember.cachePut(key, '1', new Date(now.getTime() + 40 * 86_400_000).toISOString());
      this.ember.log('budget', null, `${label} AI spending has passed ${config.limits.warnAtPercent}% of its limit`);
    };
    check(config.limits.dailySpend, this.ember.committed({ localDate: day }), `warned:${day}`, "Today's");
    check(config.limits.monthlySpend, this.ember.committed({ month }), `warned:${month}`, "This month's");
  }

  /** A message answered without AI, for the dashboard's count. */
  recordBuiltIn(memberId: ID | null, kind: UsageKind): void {
    const day = this.today();
    this.ember.insertUsage({
      localDate: day,
      month: day.slice(0, 7),
      memberId,
      kind,
      tier: 'builtin',
      providerId: null,
      providerLabel: 'Built-in',
      model: '',
      local: true,
      status: 'builtin',
      reservedCost: 0,
      estimatedCost: 0,
      reportedCost: null,
      inputTokens: 0,
      outputTokens: 0,
      usageReported: false,
      reason: null,
    });
  }

  /** At start-up: reservations left by a crash are closed (their worst case stays counted). */
  releaseStale(): void {
    this.ember.releaseStaleReservations(new Date(this.now().getTime() - 10 * 60_000).toISOString());
  }
}
