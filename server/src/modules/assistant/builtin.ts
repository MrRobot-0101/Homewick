/**
 * Built-in answers: routine questions answered from Homewick's own data, with no AI and no cost.
 * Deliberately narrow: only short, unambiguous questions match; anything else goes to the model.
 * Each answer reads through the same tools (and so the same permissions) as Ember's AI would.
 */
import type { FastifyInstance } from 'fastify';
import type { BriefingKind } from '@homewick/shared';
import { composeRules, gatherFacts } from './briefing.js';
import { runTool, type ToolContext } from './tools.js';

export interface BuiltInAnswer {
  intent: string;
  text: string;
}

/** Lower case, no punctuation, no "hey Ember" or "please". */
export function normaliseQuestion(raw: string, name = 'ember'): string {
  const n = raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[’‘]/g, "'")
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const who = name.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, '');
  return n
    .replace(new RegExp(`^(?:(?:hey|hi|ok|okay) )?(?:${who}|ember)\\b ?`), '')
    .replace(/^(?:can you |could you |please )?(?:tell me |show me )?/, '')
    .replace(/ please$/, '')
    .trim();
}

type Intent = { intent: string; answer: (ctx: ToolContext, app: FastifyInstance, now: Date) => Promise<string | null> };

const briefing = (kind: BriefingKind, fromToday = false) => async (ctx: ToolContext, app: FastifyInstance, now: Date) => {
  const facts = await gatherFacts(app, { kind, memberId: ctx.memberId, now, fromToday });
  const composed = composeRules(facts);
  return `**${composed.headline}**\n\n${composed.text}`;
};

async function tool<T>(name: string, input: unknown, ctx: ToolContext): Promise<T | null> {
  const out = await runTool(name, input, ctx);
  if (out.isError) return null;
  try {
    return JSON.parse(out.content) as T;
  } catch {
    return null;
  }
}

const listAnswer = (listName: string) => async (ctx: ToolContext) => {
  const data = await tool<{ list: string; open: { text: string; quantity?: string }[]; note?: string }>('get_list', { list: listName }, ctx);
  if (!data) return null;
  if (!data.open.length) return `The ${data.list} list is empty.`;
  const items = data.open.map((i) => `- ${i.text}${i.quantity ? ` (${i.quantity})` : ''}`).join('\n');
  return `On the ${data.list} list (${data.open.length}):\n${items}${data.note ? `\n\n${data.note}` : ''}`;
};

interface Collection {
  date: string;
  day: string;
  bins: string[];
  alreadyPutOut?: boolean;
  movedFromUsualDay?: boolean;
  estimated?: boolean;
  notes?: { text: string; link?: string }[];
}

/** What is special about a collection, in a few words. */
const binFlags = (c: Collection): string[] =>
  [c.alreadyPutOut ? 'already put out' : '', c.movedFromUsualDay ? 'moved from the usual day' : '', c.estimated ? 'date is an estimate' : ''].filter(Boolean);

async function bins(ctx: ToolContext): Promise<string | null> {
  const data = await tool<{ collections: Collection[] }>('get_bins', { days: 21 }, ctx);
  if (!data) return null;
  if (!data.collections.length) return 'No bin collections are listed for the next three weeks. Bin days can be set up in Settings → Bins.';
  const [next, ...rest] = data.collections;
  const after = rest.slice(0, 2);
  const flags = binFlags(next).join(', ');
  const lines = [`Next bin day: **${next.day}**: ${next.bins.join(', ')}.${flags ? ` ${flags[0].toUpperCase()}${flags.slice(1)}.` : ''}`];
  if (after.length) lines.push(`After that: ${after.map((c) => `${c.day} (${[c.bins.join(', '), ...binFlags(c)].join(' – ')})`).join('; ')}.`);
  // Bank holiday cautions and council notices, in their own words.
  for (const c of [next, ...after]) for (const n of c.notes ?? []) lines.push(`${c.day}: ${n.text}${n.link ? ` ${n.link}` : ''}`);
  return lines.join('\n');
}

async function weather(ctx: ToolContext): Promise<string | null> {
  const w = await tool<{
    available: boolean;
    location?: string;
    units?: string;
    now?: { summary: string; temp: number };
    daily?: { day: string; summary: string; min: number; max: number; rainChance: number | null }[];
  }>('get_weather', {}, ctx);
  if (!w) return null;
  if (!w.available) return 'No forecast is available right now. The household location may need setting in Settings.';
  const deg = w.units?.startsWith('°F') ? '°F' : '°C';
  const today = w.daily?.[0];
  const parts: string[] = [];
  if (w.now) parts.push(`Now${w.location ? " in " + w.location : ""}: ${w.now.summary.toLowerCase()}, ${w.now.temp}${deg}.`);
  if (today) parts.push(`Today: ${today.summary.toLowerCase()}, ${today.min}–${today.max}${deg}${today.rainChance == null ? '' : `, ${today.rainChance}% chance of rain`}.`);
  const tomorrow = w.daily?.[1];
  if (tomorrow) parts.push(`Tomorrow: ${tomorrow.summary.toLowerCase()}, ${tomorrow.min}–${tomorrow.max}${deg}.`);
  return parts.join('\n') || null;
}

const HELP =
  "I can answer quick questions from Homewick on my own: what's on today, tomorrow or this week, the shopping or to-do list, bin day and the weather. " +
  'For anything else (planning, adding things, ideas) I use the AI model your household has set up.';

const PATTERNS: [RegExp, Intent][] = [
  [/^(?:what(?:'s| is) on |what do (?:i|we) have on |what(?:'s| is) happening |my day |plans? for )?today$|^what(?:'s| is) (?:on |happening )?today$/, { intent: 'today', answer: briefing('morning') }],
  [/^(?:what(?:'s| is) (?:on |happening )?|what do (?:i|we) have on |plans? for )tomorrow$/, { intent: 'tomorrow', answer: briefing('evening') }],
  [/^(?:what(?:'s| is) (?:on |happening )?|what do (?:i|we) have on )this week$/, { intent: 'week', answer: briefing('weekly', true) }],
  [/^(?:the )?week ahead$/, { intent: 'week', answer: briefing('weekly') }],
  [/^(?:what(?:'s| is) on |read |show )?(?:the |my |our )?shopping(?: list)?$|^what do (?:i|we) need (?:from|at) the shops?$/, { intent: 'shopping', answer: listAnswer('Shopping') }],
  [/^(?:what(?:'s| is) on |read |show )?(?:the |my |our )?to ?do(?: list)?$/, { intent: 'todo', answer: listAnswer('To-do') }],
  [/^(?:when(?:'s| is) |which )?(?:the )?(?:next )?bins?(?: day| collection| go out| going out| this week)?$|^which bins? (?:go|goes) out$/, { intent: 'bins', answer: bins }],
  [/^(?:what(?:'s| is) the )?weather(?: like)?(?: today| now)?$|^(?:is it|will it) (?:going to )?rain(?: today)?$/, { intent: 'weather', answer: weather }],
  [/^(?:help|what can you do|what do you do)$/, { intent: 'help', answer: async () => HELP }],
];

/** The intent a message matches, if any. Exported for tests. */
export function matchIntent(message: string, name?: string): Intent | null {
  if (message.length > 80) return null;
  const q = normaliseQuestion(message, name);
  for (const [re, intent] of PATTERNS) if (re.test(q)) return intent;
  return null;
}

export async function answerBuiltIn(message: string, ctx: ToolContext, now: Date, name?: string): Promise<BuiltInAnswer | null> {
  const intent = matchIntent(message, name);
  if (!intent) return null;
  try {
    const text = await intent.answer(ctx, ctx.app, now);
    return text ? { intent: intent.intent, text } : null;
  } catch {
    return null; // let the model try instead
  }
}
