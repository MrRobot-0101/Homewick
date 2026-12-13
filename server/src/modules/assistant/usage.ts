/**
 * The usage dashboard's figures: requests, tokens and cost by day, person and model. Built only from
 * ember_usage, which never holds what anyone said. Estimated and provider-reported costs stay separate.
 */
import type { FastifyInstance } from 'fastify';
import type { EmberUsageRow, EmberUsageSummary, IsoDate } from '@homewick/shared';
import { addDays, localDate } from '../../core/util.js';
import { publicProvider } from './providers/index.js';
import type { UsageRow } from './ember-store.js';
import type { AssistantState } from './state.js';

const AI = new Set(['reserved', 'ok', 'failed']);
/** The cost a row counts towards limits: the reservation while in flight, then reported or estimated. */
const committed = (u: UsageRow) => (u.status === 'reserved' ? u.reservedCost : AI.has(u.status) ? (u.reportedCost ?? u.estimatedCost) : 0);
const round = (n: number) => Math.round(n * 10_000) / 10_000;

function group(rows: UsageRow[], keyOf: (u: UsageRow) => string, labelOf: (key: string) => string): EmberUsageRow[] {
  const map = new Map<string, EmberUsageRow>();
  for (const u of rows) {
    const key = keyOf(u);
    const g = map.get(key) ?? { key, label: labelOf(key), requests: 0, inputTokens: 0, outputTokens: 0, estimatedCost: 0, reportedCost: 0 };
    g.requests += 1;
    g.inputTokens += u.inputTokens;
    g.outputTokens += u.outputTokens;
    g.estimatedCost += u.status === 'reserved' ? u.reservedCost : AI.has(u.status) ? u.estimatedCost : 0;
    g.reportedCost += u.reportedCost ?? 0;
    map.set(key, g);
  }
  return [...map.values()].map((g) => ({ ...g, estimatedCost: round(g.estimatedCost), reportedCost: round(g.reportedCost) }));
}

export function usageSummary(app: FastifyInstance, state: AssistantState, days: number): EmberUsageSummary {
  const config = state.ember.config();
  const today = localDate(app.settings.get().timezone, state.now());
  const month = today.slice(0, 7);
  const from = addDays(today, -(days - 1));
  const monthStart = `${month}-01` as IsoDate;
  const all = state.ember.usageSince(from < monthStart ? from : monthStart);
  const rows = all.filter((u) => u.localDate >= from);
  const ai = rows.filter((u) => AI.has(u.status));
  const sum = (list: UsageRow[]) => round(list.reduce((n, u) => n + committed(u), 0));

  const spentToday = sum(all.filter((u) => u.localDate === today));
  const spentThisMonth = sum(all.filter((u) => u.month === month));
  const remaining = (cap: number | null, spent: number) => (cap === null ? null : round(Math.max(0, cap - spent)));

  const names = new Map(app.listMembers().map((m) => [m.id, m.name]));
  const byDay = group(rows, (u) => u.localDate, (k) => k);
  // Every day in range, so the chart has no gaps.
  const days_: EmberUsageRow[] = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(from, i);
    days_.push(byDay.find((r) => r.key === d) ?? { key: d, label: d, requests: 0, inputTokens: 0, outputTokens: 0, estimatedCost: 0, reportedCost: 0 });
  }

  const providers = state.ember.providers().map(publicProvider);
  const warnings: string[] = [];
  const pct = config.limits.warnAtPercent;
  if (config.limits.dailySpend !== null && spentToday >= (config.limits.dailySpend * pct) / 100) warnings.push(`Today's AI spending is past ${pct}% of the daily limit.`);
  if (config.limits.monthlySpend !== null && spentThisMonth >= (config.limits.monthlySpend * pct) / 100) warnings.push(`This month's AI spending is past ${pct}% of the monthly limit.`);
  const noPrice = rows.filter((u) => u.status === 'blocked' && u.reason === 'no price').length;
  if (noPrice) warnings.push(`${noPrice} request${noPrice === 1 ? ' was' : 's were'} refused because a model has no price while a spending limit is set.`);
  for (const p of providers) if (p.enabled && p.health.status === 'error') warnings.push(`${p.label} isn't working: ${p.health.message}`);

  return {
    currency: config.currency,
    today,
    month,
    totals: {
      requests: rows.length,
      builtIn: rows.filter((u) => u.status === 'builtin' || u.status === 'cached').length,
      blocked: rows.filter((u) => u.status === 'blocked').length,
      failed: rows.filter((u) => u.status === 'failed').length,
      inputTokens: ai.reduce((n, u) => n + u.inputTokens, 0),
      outputTokens: ai.reduce((n, u) => n + u.outputTokens, 0),
      estimatedCost: round(ai.reduce((n, u) => n + (u.status === 'reserved' ? u.reservedCost : u.estimatedCost), 0)),
      reportedCost: round(ai.reduce((n, u) => n + (u.reportedCost ?? 0), 0)),
      localRequests: ai.filter((u) => u.local).length,
    },
    spentToday,
    spentThisMonth,
    remainingToday: remaining(config.limits.dailySpend, spentToday),
    remainingThisMonth: remaining(config.limits.monthlySpend, spentThisMonth),
    includesEstimates: ai.some((u) => u.status !== 'reserved' && !u.usageReported && !u.local),
    byDay: days_,
    byMember: group(ai, (u) => u.memberId ?? 'household', (k) => (k === 'household' ? 'Household (briefings)' : (names.get(k) ?? 'Former member'))),
    byModel: group(ai, (u) => `${u.providerLabel}: ${u.model}`, (k) => k),
    providers: providers.map((p) => ({ id: p.id, label: p.label, location: p.location, health: p.health })),
    warnings,
  };
}
