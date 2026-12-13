import type { ApiError, AssistantStreamEvent, ChatInput } from '@homewick/shared';

/** A failure worth showing to the person as Ember's own words. */
export class ChatStreamError extends Error {}

/** Every event the server sends. Typed as a record so a new event type cannot be left out (0.6 dropped 'confirm'). */
const KNOWN: Record<AssistantStreamEvent['type'], true> = { start: true, delta: true, tool: true, action: true, confirm: true, done: true, error: true };
const EVENT_TYPES = new Set<string>(Object.keys(KNOWN));

/**
 * Incremental parser for a `text/event-stream` body carrying `data: <json>` frames.
 * Feed it decoded text in whatever chunks the network delivers; frames split across
 * chunks (even mid-character-pair for CRLF) are reassembled.
 */
export function createSseParser(onEvent: (event: AssistantStreamEvent) => void) {
  let buffer = '';

  const emit = (frame: string) => {
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (!line.startsWith('data:')) continue; // comments (":"), "event:", "id:", "retry:" are not used by the contract
      data.push(line.slice(5).replace(/^ /, ''));
    }
    if (!data.length) return;
    try {
      const parsed = JSON.parse(data.join('\n')) as { type?: unknown };
      if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string' && EVENT_TYPES.has(parsed.type)) onEvent(parsed as AssistantStreamEvent);
    } catch {
      /* skip a malformed frame rather than abandon the whole reply */
    }
  };

  const drain = () => {
    for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      if (frame.trim()) emit(frame);
    }
  };

  return {
    push(chunk: string) {
      // Hold back a dangling "\r" so a CRLF split across chunks still normalises to one "\n".
      const text = buffer + chunk;
      const held = text.endsWith('\r') ? '\r' : '';
      buffer = (held ? text.slice(0, -1) : text).replace(/\r\n?/g, '\n');
      drain();
      buffer += held;
    },
    /** Call once the body ends: tolerates a final frame without its blank line. */
    end() {
      buffer = buffer.replace(/\r\n?/g, '\n');
      drain();
      if (buffer.trim()) emit(buffer);
      buffer = '';
    },
  };
}

export const isAbortError = (err: unknown): boolean => err instanceof DOMException && err.name === 'AbortError';

/**
 * POST /api/assistant/chat and deliver each `AssistantStreamEvent` as it arrives.
 * Resolves when the body ends; rejects with `ChatStreamError` (speakable message)
 * or an AbortError when `signal` fires.
 */
export async function streamChat(input: ChatInput, signal: AbortSignal, onEvent: (event: AssistantStreamEvent) => void): Promise<void> {
  let res: Response;
  try {
    res = await fetch('/api/assistant/chat', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(input),
      signal,
    });
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ChatStreamError("I can't reach Homewick just now. Check your connection and try again.");
  }

  if (!res.ok) {
    let body: ApiError | undefined;
    try {
      body = (await res.json()) as ApiError;
    } catch {
      /* not JSON */
    }
    if (res.status === 401 && body?.error === 'unauthenticated') window.dispatchEvent(new Event('homewick:unauthenticated'));
    throw new ChatStreamError(body?.message || (res.status === 404 ? "I'm not quite set up on this Homewick yet." : 'Something went wrong on my side.'));
  }

  const parser = createSseParser(onEvent);
  if (!res.body) {
    parser.push(await res.text());
    parser.end();
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
    }
    parser.push(decoder.decode());
    parser.end();
  } catch (err) {
    if (isAbortError(err) || signal.aborted) throw new DOMException('Aborted', 'AbortError');
    throw new ChatStreamError('I lost the connection part-way through.');
  } finally {
    reader.releaseLock();
  }
}
