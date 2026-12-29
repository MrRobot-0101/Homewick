/**
 * Demo mode: Ember's replies are simulated on this server. No AI service is contacted.
 *
 * The simulated client speaks the same small protocol as the real one (`LlmClient`), so the
 * whole chat loop runs as usual: for a question about plans or the weather it calls Ember's own
 * read-only tools (`get_events`, `get_weather`) against the demo household and words the answer
 * from what they return; anything else gets a friendly canned reply. Every reply ends by saying
 * it is simulated. Briefings in demo mode are the rules-based ones (see `composeAi`).
 */
import type { FastifyInstance } from 'fastify';
import { addDays, localDate } from '../../core/util.js';
import type { LlmClient, LlmClientFactory, LlmMessage, LlmMessageParam, LlmRequest } from './model.js';

export const SIMULATED_NOTE = '(Simulated reply: this demo household does not use a real AI service.)';
/** Stands in for an API key on a demo server, so the chat route treats Ember as switched on. */
export const SIMULATED_KEY = 'demo-simulated';

type Block = { type: string; text?: string; id?: string; name?: string; input?: unknown; tool_use_id?: string; content?: unknown };

const blocksOf = (m: LlmMessageParam | undefined): Block[] => (!m ? [] : typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content as Block[]));

function lastUserText(messages: LlmMessageParam[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    const text = blocksOf(messages[i])
      .filter((b) => b.type === 'text' && b.text)
      .map((b) => b.text)
      .join(' ');
    if (text.trim()) return text;
  }
  return '';
}

const message = (content: Block[], stop: 'end_turn' | 'tool_use'): LlmMessage =>
  ({
    id: `msg_demo_${Math.random().toString(36).slice(2, 10)}`,
    type: 'message',
    role: 'assistant',
    model: 'simulated',
    content,
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
  }) as unknown as LlmMessage;

const parseJson = (raw: unknown): Record<string, unknown> => {
  const text = typeof raw === 'string' ? raw : Array.isArray(raw) ? (raw as Block[]).map((b) => b.text ?? '').join('') : '';
  try {
    const value = JSON.parse(text) as unknown;
    return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

const timeOf = (start: unknown): string => (typeof start === 'string' ? (/T(\d\d:\d\d)/.exec(start)?.[1] ?? '') : '');

function wordEvents(data: Record<string, unknown>, when: string): string {
  const events = Array.isArray(data.events) ? (data.events as Record<string, unknown>[]) : [];
  if (!events.length) return `Nothing is on the calendar ${when}. A rare quiet one!`;
  const lines = events.slice(0, 8).map((e) => {
    const time = e.allDay ? 'All day' : timeOf(e.start);
    const who = Array.isArray(e.who) ? ` (${(e.who as string[]).join(', ')})` : '';
    const day = when === 'this week' && typeof e.day === 'string' ? `${e.day}, ` : '';
    return `- ${day}${time ? `${time} ` : ''}**${String(e.title)}**${who}`;
  });
  const more = events.length > 8 ? `\n…and ${events.length - 8} more.` : '';
  return `Here's what's on ${when}:\n${lines.join('\n')}${more}`;
}

function wordWeather(data: Record<string, unknown>): string {
  if (data.available === false) return "I can't see a forecast just now.";
  const now = data.now as { summary?: string; temp?: number } | undefined;
  const days = Array.isArray(data.daily) ? (data.daily as { day?: string; summary?: string; min?: number; max?: number; rainChance?: number | null }[]) : [];
  const parts: string[] = [];
  if (now) parts.push(`Right now it's ${String(now.summary ?? '').toLowerCase()} and ${now.temp}°.`);
  for (const d of days.slice(0, 3)) parts.push(`- **${d.day}**: ${d.summary}, ${d.min}° to ${d.max}°${d.rainChance == null ? '' : `, ${d.rainChance}% chance of rain`}`);
  const wet = days.slice(0, 3).find((d) => (d.rainChance ?? 0) >= 50);
  if (wet) parts.push(`\nTake a coat on ${wet.day}.`);
  return parts.join('\n');
}

const CANNED: [RegExp, string][] = [
  [/\b(hello|hi|hey|morning|evening)\b/i, "Hello! I'm Ember. Ask me what's on today, about the weather, or what's for dinner."],
  [/\b(dinner|tea|eat|meal|cook)\b/i, "Tonight's plan is on the Meals page, and the shopping list already has what's missing. Want me to add anything to it?"],
  [/\b(shopping|buy|list)\b/i, 'I can add things to the shopping list for you. In this demo the list on the Lists page has the week’s shop so far.'],
  [/\b(bin|bins|recycling)\b/i, 'Bin day is on the Today page: general waste and recycling take turns, and the food caddy goes out every week.'],
  [/\b(thank|thanks|cheers)\b/i, "You're welcome!"],
];

function reply(request: LlmRequest, today: string): LlmMessage {
  const messages = request.messages;
  const last = messages[messages.length - 1];
  const results = blocksOf(last).filter((b) => b.type === 'tool_result');
  if (results.length) {
    // Second round: word the answer from what the tool found.
    const previous = blocksOf(messages[messages.length - 2]);
    const use = previous.find((b) => b.type === 'tool_use' && b.id === results[0].tool_use_id);
    const data = parseJson(results[0].content);
    const input = (use?.input ?? {}) as { from?: string; to?: string };
    const when = input.from === today && input.to === today ? 'today' : input.from === addDays(today, 1) ? 'tomorrow' : 'this week';
    const text = use?.name === 'get_weather' ? wordWeather(data) : wordEvents(data, when);
    return message([{ type: 'text', text: `${text}\n\n${SIMULATED_NOTE}` }], 'end_turn');
  }

  const asked = lastUserText(messages);
  const offered = new Set((request.tools ?? []).map((t) => (t as { name: string }).name));
  const tool = (name: string, input: Record<string, unknown>): LlmMessage =>
    message([{ type: 'tool_use', id: `toolu_demo_${Math.random().toString(36).slice(2, 10)}`, name, input }], 'tool_use');
  if (offered.has('get_weather') && /\b(weather|rain|umbrella|coat|sunny|forecast|cold|warm|wet)\b/i.test(asked)) return tool('get_weather', {});
  if (offered.has('get_events') && /\b(today|tonight|tomorrow|week|weekend|plans|calendar|busy|on)\b/i.test(asked)) {
    if (/\btomorrow\b/i.test(asked)) return tool('get_events', { from: addDays(today, 1), to: addDays(today, 1) });
    if (/\b(week|weekend)\b/i.test(asked)) return tool('get_events', { from: today, to: addDays(today, 6) });
    return tool('get_events', { from: today, to: today });
  }
  const canned = CANNED.find(([pattern]) => pattern.test(asked))?.[1] ?? "That's a good question. In this demo my replies are simulated, so try asking what's on today, tomorrow or this week, or about the weather.";
  return message([{ type: 'text', text: `${canned}\n\n${SIMULATED_NOTE}` }], 'end_turn');
}

/** A client that answers from the demo household and canned words, streaming them a few at a time. */
export function simulatedClientFactory(app: FastifyInstance): LlmClientFactory {
  return (): LlmClient => ({
    stream(request) {
      const listeners: ((delta: string) => void)[] = [];
      const final = (async () => {
        const today = localDate(app.settings.get().timezone);
        const msg = reply(request, today);
        await new Promise((r) => setTimeout(r, 120));
        for (const block of msg.content as Block[]) {
          if (block.type !== 'text' || !block.text) continue;
          const words = block.text.match(/\S+\s*/g) ?? [];
          for (let i = 0; i < words.length; i += 4) {
            const delta = words.slice(i, i + 4).join('');
            for (const l of listeners) l(delta);
            await new Promise((r) => setTimeout(r, 25));
          }
        }
        return msg;
      })();
      return { onText: (l) => void listeners.push(l), finalMessage: () => final };
    },
  });
}
