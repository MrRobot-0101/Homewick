/**
 * Ember tools for Plan my day.
 *
 * The model reads the request into typed fields (validated against the schema here, then again by the planner's
 * routes) and words the answer. Every place, time, price and distance comes from the household server's planner:
 * the tool returns those figures, never asks the model to make them up, and it leaves out the details of any
 * listing whose provider does not allow AI use (the app shows those details locally instead). Adding to the
 * calendar is never done here: the tool links to the plan, where a grown-up previews and confirms it.
 */
import type { AssistantAction, EmberPickPlan, Plan, PlanEditResult, PlanOption } from '@homewick/shared';
import { priceWords } from '../discover/planner/costs.js';
import { dayShort } from '../discover/planner/engine.js';
import { windowFrom } from '../discover/planner/intent.js';
import { oneLine } from './format.js';
import { ToolError, call, need, registerTools, type ToolDef } from './tools.js';

const MODES = [
  'surprise-me', 'try-something-new', 'hidden-gems', 'worth-the-drive', 'new-to-the-area', 'date-night', 'family-time', 'everyone-wins',
  'special-occasion', 'bring-the-dog', 'make-the-most-of-today', 'something-tonight', 'got-an-hour', 'perfect-timing', 'magic-window',
  'on-a-budget', 'free-days-out', 'deal-hunter', 'last-chance', 'rainy-day', 'plan-b', 'take-it-easy', 'stay-at-home', 'road-trip', 'mystery-day-out', 'big-day-out', 'been-there-before',
];
const CHANGES = ['swap-lunch', 'less-walking', 'cheaper', 'bring-the-dog', 'rain'];
// Formats are checked by the planner's routes (zod) after the schema check here.
const HHMM = { type: 'string' as const, maxLength: 5, description: 'Local time, HH:mm.' };

async function allowed(ctx: Parameters<ToolDef['run']>[1]) {
  const info = need(await call<{ settings: { modelAssist: boolean } }>(ctx, 'GET', '/api/discover/planner'), 'planner');
  if (!info.settings.modelAssist) throw new ToolError('Planning in chat is switched off for this household. Plans still work in Discover → Plan my day.');
}

const pounds = (minor: number) => `£${(minor / 100).toFixed(minor % 100 ? 2 : 0)}`;

/** Titles of the stops (in these options) whose listing provider does not allow AI use. */
function restrictedTitles(options: PlanOption[]): string[] {
  return options.flatMap((o) => o.stops.filter((s) => s.kind !== 'home' && !s.details.aiAllowed).map((s) => s.title));
}

/**
 * A line of planner text the model may see: it must not name a listing the provider keeps from AI, and a line about
 * a particular place is only kept when that place is one of the option's own allowed stops.
 */
function safeLine(line: string, o: PlanOption): boolean {
  if (restrictedTitles([o]).some((t) => t && line.includes(t))) return false;
  if (/^This visit misses /.test(line)) return false;
  if (/^The journey to /.test(line)) return o.stops.some((s) => s.kind !== 'home' && s.details.aiAllowed && line.includes(s.title));
  return true;
}

/**
 * Step-free access asked for by someone's profile alone, not by anything said: the planner's words about it stay on the
 * household server.
 */
function fromProfileOnly(p: Plan): boolean {
  const needs = p.assumptions.find((a) => a.key === 'requirements');
  const said = needs?.source === 'you' ? needs.said ?? needs.value : '';
  return !!needs?.value.includes('step-free') && !said.includes('step-free');
}
const STEP_FREE = /step-free/i;

/** How the planner ends the line naming a show at one of its stops (discover/planner/engine.ts). */
const SHOW_LINE = ': check the time on the day';

/**
 * A "still to check" line the model may see: it names neither a stop kept from AI or kept as a surprise, nor a show
 * at a stop unless that show's provider allows AI use.
 */
function safeCheck(line: string, o: PlanOption): boolean {
  if (o.stops.some((s) => s.kind !== 'home' && (!s.details.aiAllowed || s.hidden) && line.includes(s.title))) return false;
  return !line.endsWith(SHOW_LINE) || o.stops.some((s) => s.details.showAiAllowed === true && s.checks.includes(line));
}

/** The option's title is its main place's name: is that a stop still kept as a surprise? */
const surpriseTitle = (o: PlanOption): boolean => o.stops.some((s) => s.hidden && s.title === o.title);

/** What the model may see of one option: listing details only where the provider allows AI use. */
export function forModel(o: PlanOption, people = 0, noStepFree = false) {
  const tell = (line: string) => !noStepFree || !STEP_FREE.test(line);
  const restricted = o.stops.some((s) => s.kind !== 'home' && !s.details.aiAllowed);
  // A picks-only listing is named by its kind only; its own card (under the reply and in the plan) shows the rest.
  const title = (s: PlanOption['stops'][number]) =>
    s.hidden ? 'a mystery stop' : s.details.aiAllowed ? oneLine(s.title, 80) : `a ${s.category && /^[a-z-]{2,20}$/.test(s.category) ? `${s.category} ` : ''}listing from local listings (its card shows the details)`;
  return {
    option: o.id,
    title: restricted ? 'A plan built round local listings' : surpriseTitle(o) ? 'A mystery day out' : oneLine(o.title, 80),
    // A reason built from what the people going like stays on the household server (and one not marked either way).
    ...(o.reasonFromTaste === false ? { why: oneLine(o.reason, 160) } : {}),
    leave: o.leaveAt,
    home: o.returnAt,
    stops: o.stops.filter((s) => s.kind !== 'home').map((s) => `${s.start}–${s.end} ${title(s)}${s.travelFromPrevious ? ` (about ${s.travelFromPrevious.minutes} min ${s.travelFromPrevious.basis === 'estimate' ? 'estimated ' : ''}travel)` : ''}`),
    // Worded exactly as the card words it: "£28 for four", "About £28 for four" or "Price not listed", with what a part-known total leaves out.
    total: priceWords(o.money, people, o.stops.filter((s) => !s.details.aiAllowed).map((s) => s.title)).text,
    unknownCosts: o.money.unknown.length,
    withinBudget: o.money.withinBudget,
    stillToCheck: o.checks.filter((c) => tell(c) && safeCheck(c, o)).slice(0, 3),
    uncertain: o.uncertainty.filter((u) => tell(u) && safeLine(u, o)).slice(0, 3),
  };
}

/** Everyone the plan prices: the people going plus guests. */
const headCount = (p: Plan): number => p.request.memberIds.length + p.request.guests.adults + p.request.guests.children;

/** Plain head counts for who the plan is for (never ages or names). */
function goingWords(p: Plan, members: { id: string; role: string }[]): string {
  const going = members.filter((m) => p.request.memberIds.includes(m.id));
  const kids = going.filter((m) => m.role === 'child').length + p.request.guests.children;
  const adults = going.length - going.filter((m) => m.role === 'child').length + p.request.guests.adults;
  return `${adults} ${adults === 1 ? 'grown-up' : 'grown-ups'}${kids ? `, ${kids} ${kids === 1 ? 'child' : 'children'}` : ', no children'}`;
}

/**
 * One option as a card under Ember's reply (0.9.4): its times, stops and total exactly as the planner worked them out,
 * so every figure Ember mentions is on screen. A picks-only listing is carried by its Discover event id (the card
 * draws the listing itself, with the provider's credit) and never by its title.
 */
export function planPick(p: Plan, o: PlanOption): AssistantAction {
  const cost = (stopId: string): string | null => {
    const lines = o.money.lines.filter((l) => l.stopId === stopId);
    if (!lines.length) return null;
    if (lines.some((l) => l.amountMinor === null)) return 'Cost not known';
    if (lines.every((l) => l.status === 'free')) return 'Free';
    const sum = lines.reduce((a, l) => a + (l.amountMinor ?? 0), 0);
    return `${pounds(sum)}${lines.some((l) => l.status === 'estimate') ? ' (estimate)' : ''}`;
  };
  const restricted = o.stops.some((s) => s.kind !== 'home' && !s.details.aiAllowed);
  const named = !restricted && !surpriseTitle(o);
  const plan: EmberPickPlan = {
    planId: p.id,
    optionId: o.id,
    title: named ? oneLine(o.title, 80) : null,
    date: p.request.date,
    leaveAt: o.leaveAt,
    returnAt: o.returnAt,
    // The same words the model was given, so a listing that may not be named to the model is not named here either.
    total: priceWords(o.money, headCount(p), o.stops.filter((s) => !s.details.aiAllowed).map((s) => s.title)).text,
    totalIncludesEstimates: o.money.estimatedMinor > 0,
    unknownCosts: o.money.unknown.length,
    stops: o.stops
      .filter((s) => s.kind !== 'home')
      .map((s) => ({
        start: s.start,
        end: s.end,
        kind: s.kind === 'meal' ? 'meal' : s.kind === 'break' ? 'break' : 'activity',
        title: s.hidden ? 'Mystery stop' : s.details.aiAllowed ? oneLine(s.title, 80) : null,
        eventId: s.hidden ? null : (s.details.eventId ?? null),
        showing: !s.hidden && s.details.eventId ? s.start : null,
        cost: s.hidden ? null : cost(s.id),
        hoursNote: s.hidden ? null : oneLine(s.details.hoursNote, 120) || null,
      })),
  };
  return { kind: 'pick', label: named ? `Plan: ${oneLine(o.title, 80)}` : restricted ? 'Plan with a local listing' : 'Plan: a mystery day out', url: `/discover/plan/${encodeURIComponent(p.id)}`, pick: { type: 'plan', plan, why: null } };
}

/** The times the model was told, with the other end filled in as the planner's own text reader would. */
function toldWindow(input: Record<string, unknown>): { start: string; end: string } {
  const minutes = (v: unknown): number | null => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(typeof v === 'string' ? v : '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  };
  const hhmm = (n: number) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;
  const words = typeof input.words === 'string' ? input.words : '';
  const modes = Array.isArray(input.modes) ? input.modes : [];
  const dateNight = modes.includes('date-night') || /\bdate night\b/i.test(words);
  const evening = dateNight || modes.includes('something-tonight') || /\b(?:tonight|evening)\b/i.test(words);
  const filled = windowFrom(minutes(input.start), minutes(input.end), { evening, dateNight });
  // A time that cannot be read is passed on as it is, for the planner to turn down.
  return { start: (input.start as string | undefined) ?? hhmm(filled.start), end: (input.end as string | undefined) ?? hhmm(filled.end) };
}

function summary(p: Plan, members: { id: string; role: string }[]) {
  const noStepFree = fromProfileOnly(p);
  return {
    plan: p.id,
    going: goingWords(p, members),
    // Only what the person said or the calendar showed: values taken from their profile or settings stay home.
    assumptions: p.assumptions.filter((a) => a.source === 'you' || a.source === 'calendar').map((a) => `${a.label}: ${a.said ?? a.value}${a.source === 'you' ? '' : ` (${a.source === 'calendar' ? 'from the calendar' : 'assumed'})`}`),
    questions: p.questions.map((q) => q.question),
    // The day, in the app's words, and why if it was not chosen: the reply must say which day it planned.
    day: dayShort(p.request.date),
    ...(p.assumptions.find((a) => a.key === 'date' && a.source === 'default') ? { dayAssumed: (p.assumptions.find((a) => a.key === 'date')!.value.match(/\(assumed[^)]*\)/)?.[0] ?? '(assumed)').replace(/[()]/g, '') } : {}),
    options: p.options.map((o) => forModel(o, headCount(p), noStepFree)),
    ...(p.noFit ? { nothingFits: noStepFree ? p.noFit.reason.replace(', step-free', '') : p.noFit.reason, smallestChanges: p.noFit.suggestions.map((s) => s.label), fallbacks: p.noFit.fallbacks.map((f) => (f.kind === 'at-home' ? `${f.title} (at home)` : 'a lead from local listings (shown in the app)')) } : {}),
    note: 'Each option is shown as a card under your reply with these times, stops and totals. Use only these figures: the only £ amounts you may mention are these totals and a budget the person gave. Refer to a listing stop only as "the listing on the card" with its time; never describe it. Nothing is booked. The family reviews and adds it to the calendar in the app.',
  };
}

export const PLANNER_TOOLS: ToolDef[] = [
  {
    name: 'plan_my_day',
    label: 'Planning…',
    area: 'discover',
    description:
      "Plan an outing or a day for the family with Homewick's planner: up to three feasible plans with times, travel, opening hours, local listings with set times (films, shows, workshops) and an itemised cost for the actual party, each shown as a card under your reply. It already uses the calendar, the weather and who is going (it says how many grown-ups and children): no other lookup is needed. Fill in what the person said; leave out anything they did not say (the planner uses their profile and calendar, and shows its assumptions). For \"a day out\" or \"somewhere special\" use the mode big-day-out; for tonight, something-tonight. Reply with ONE useful sentence first (for example: \"Saturday afternoon looks wet, so I've picked two indoor ideas that fit before swimming.\"): the cards under it carry the evidence, so do not list stops, prices or times again. If the result has dayAssumed, say which day you planned and why. Name the selected showing time when a film or show is in the plan. Quote a price only as the option's total string, which already says \"for four\", \"About\" or \"Price not listed\", and say what a part-known total leaves out. Never invent places, prices, times or distances. Saves a private draft and links to it.",
    schema: {
      type: 'object',
      properties: {
        words: { type: 'string', maxLength: 500, description: "The person's request in their own words." },
        date: { type: 'string', maxLength: 10, description: 'The day, YYYY-MM-DD.' },
        start: HHMM,
        end: { ...HHMM, description: 'When they need to be home, HH:mm.' },
        adults: { type: 'integer', minimum: 1, maximum: 20, description: 'Grown-ups going, including the person asking.' },
        children: { type: 'integer', minimum: 0, maximum: 20 },
        budgetPounds: { type: 'number', minimum: 0, maximum: 10000, description: 'All in, for everyone going.' },
        maxMinutesEachWay: { type: 'integer', minimum: 5, maximum: 240 },
        transport: { type: 'string', enum: ['car', 'public-transport', 'walk', 'cycle'] },
        dog: { type: 'boolean' },
        stepFree: { type: 'boolean' },
        lessWalking: { type: 'boolean' },
        indoors: { type: 'boolean' },
        somethingNew: { type: 'boolean', description: 'They asked for something different.' },
        modes: { type: 'array', items: { type: 'string', enum: MODES }, maxItems: 3 },
      },
      additionalProperties: false,
    },
    async run(input: Record<string, unknown>, ctx) {
      await allowed(ctx);
      const request: Record<string, unknown> = {};
      if (input.date) request.date = input.date;
      if (input.start || input.end) request.window = toldWindow(input);
      if (input.adults !== undefined || input.children !== undefined) {
        // The person asking goes; the rest are guests the planner prices as adults or children.
        request.memberIds = ctx.memberId ? [ctx.memberId] : [];
        request.guests = { adults: Math.max(0, (input.adults as number ?? 1) - 1), children: (input.children as number) ?? 0, childAges: [] };
      }
      if (input.budgetPounds !== undefined) request.budgetMinor = Math.round((input.budgetPounds as number) * 100);
      if (input.maxMinutesEachWay !== undefined) request.maxTravelMinutes = input.maxMinutesEachWay;
      if (input.transport) request.transport = input.transport;
      const reqs: Record<string, boolean> = {};
      for (const [k, v] of [['dog', 'dog'], ['stepFree', 'stepFree'], ['lessWalking', 'lessWalking'], ['indoors', 'indoorOnly']] as const) if (input[k] !== undefined) reqs[v] = input[k] as boolean;
      if (Object.keys(reqs).length) request.requirements = reqs;
      if (input.somethingNew) request.novelty = 'new';
      if (Array.isArray(input.modes)) request.modes = input.modes;
      const p = need(await call<Plan>(ctx, 'POST', '/api/discover/plans', { body: { text: (input.words as string) ?? undefined, request } }), 'plan');
      return {
        data: summary(p, ctx.app.listMembers()),
        actions: [
          ...p.options.slice(0, 3).map((o) => planPick(p, o)),
          { kind: 'link' as const, label: p.options.length ? 'Open the plan' : 'See what would help', url: `/discover/plan/${encodeURIComponent(p.id)}` },
        ],
      };
    },
  },
  {
    name: 'change_plan',
    label: 'Changing the plan…',
    area: 'discover',
    description:
      'Change one thing in a plan made with plan_my_day: swap lunch, less walking, cheaper, bring the dog, or what if it rains. Keeps stops the family locked. If nothing valid fits, the plan stays as it was and the result says why: tell them that plainly.',
    schema: {
      type: 'object',
      properties: {
        plan: { type: 'string', maxLength: 40, description: 'The plan id from plan_my_day.' },
        option: { type: 'string', maxLength: 40, description: 'Which option (from plan_my_day). Default: the chosen one.' },
        change: { type: 'string', enum: CHANGES },
      },
      required: ['plan', 'change'],
      additionalProperties: false,
    },
    async run(input: { plan: string; option?: string; change: string }, ctx) {
      await allowed(ctx);
      const current = need(await call<Plan>(ctx, 'GET', `/api/discover/plans/${encodeURIComponent(input.plan)}`), 'plan');
      if (input.option && !current.options.some((o) => o.id === input.option)) throw new ToolError('That option is not part of this plan.');
      const r = need(await call<PlanEditResult>(ctx, 'POST', `/api/discover/plans/${encodeURIComponent(input.plan)}/edit`, { body: { kind: input.change, version: current.version, optionId: input.option ?? current.chosenOptionId ?? undefined } }), 'change');
      const chosen = r.plan.options.find((o) => o.id === (input.option ?? r.plan.chosenOptionId)) ?? r.plan.options[0];
      // The planner's message names stops, and on a rainy day another place to try; when it names one kept from AI, the model gets a plain one.
      const rainy = current.options.flatMap((o) => (o.rainyAlternative && o.rainyAlternative.aiAllowed !== true ? [o.rainyAlternative.title] : []));
      const hidden = [...restrictedTitles([...current.options, ...r.plan.options]), ...rainy];
      const noStepFree = fromProfileOnly(r.plan);
      const plain = hidden.some((t) => t && r.message.includes(t)) || (noStepFree && STEP_FREE.test(r.message));
      const result = plain ? (r.changed ? 'The plan was changed.' : 'Nothing valid fits, so the plan is unchanged.') : oneLine(r.message, 240);
      return {
        data: { changed: r.changed, result, plan: chosen ? forModel(chosen, 0, noStepFree) : null },
        actions: [{ kind: 'link' as const, label: 'Open the plan', url: `/discover/plan/${encodeURIComponent(input.plan)}` }],
      };
    },
  },
];

registerTools(PLANNER_TOOLS);
