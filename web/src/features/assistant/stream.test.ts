import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AssistantStreamEvent } from '@homewick/shared';
import { streamChat } from './stream';

const EVENTS = [
  { type: 'start', conversationId: 'c1', userMessage: { id: 'm1' } },
  { type: 'delta', text: 'It’s sunny. ' },
  { type: 'delta', text: 'Take a hat 🧢.' },
  { type: 'done', message: { id: 'm2' } },
] as unknown as AssistantStreamEvent[];
/** What the server sends, with its signs of life in between. */
const BODY = EVENTS.map((e) => `: ping\n\ndata: ${JSON.stringify(e)}\n\n`).join('');

function answerWith(body: BodyInit, headers = { 'content-type': 'text/event-stream' }) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { headers })));
}
async function received(): Promise<AssistantStreamEvent[]> {
  const seen: AssistantStreamEvent[] = [];
  await streamChat({ message: 'hi' }, new AbortController().signal, (e) => seen.push(e));
  return seen;
}

describe('a reply on its way to the page', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is the same whether a proxy holds it back until the end or lets it through a byte at a time', async () => {
    answerWith(BODY);
    expect(await received()).toEqual(EVENTS);
    const bytes = new TextEncoder().encode(BODY);
    answerWith(new ReadableStream({ start: (c) => (bytes.forEach((b) => c.enqueue(Uint8Array.of(b))), c.close()) }));
    expect(await received()).toEqual(EVENTS);
  });

  it('gives each part as it comes, and says so when the connection is lost', async () => {
    let send!: ReadableStreamDefaultController<Uint8Array>;
    answerWith(new ReadableStream({ start: (c) => void (send = c) }));
    const seen: AssistantStreamEvent[] = [];
    const over = streamChat({ message: 'hi' }, new AbortController().signal, (e) => seen.push(e));
    send.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(EVENTS[1])}\n\n`));
    await vi.waitFor(() => expect(seen).toEqual([EVENTS[1]]));
    send.error(new TypeError('network error'));
    await expect(over).rejects.toThrow('I lost the connection part-way through.');
  });
});
