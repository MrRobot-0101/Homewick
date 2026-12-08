/**
 * A small stand-in for `EventSource` that reads a server-sent event stream
 * with `fetch`, for the one case where `EventSource` cannot be used: inside
 * the Android app when the server sits behind a proxy that wants access
 * headers on every request (see ./accessHeaders). `EventSource` has no way to
 * send request headers; `fetch` does, and ./accessHeaders adds them.
 *
 * It behaves like `EventSource` in the ways `lib/realtime.ts` relies on:
 *  - `onopen` each time a connection is established, `onmessage` for every
 *    unnamed ("message") event, with the same `data` string;
 *  - a dropped or unreachable connection is retried after the stream's
 *    `retry:` delay (3 seconds by default), for ever, sending `Last-Event-ID`;
 *  - an answer that is not an event stream (for example the proxy refusing
 *    the request with 401/403) ends it: `readyState` becomes CLOSED and nothing
 *    is retried until the caller opens a new one.
 *
 * One deliberate difference: 502/503/504 are retried like a dropped
 * connection. Behind a proxy that is what "the server is restarting" looks
 * like; a bare `EventSource` talking to Homewick directly would see a refused
 * connection there and retry too.
 */

export interface StreamMessageEvent {
  readonly data: string;
  readonly lastEventId: string;
}

const DEFAULT_RETRY_MS = 3_000;
const TEMPORARY = new Set([502, 503, 504]);

export class FetchEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;

  readyState: number = FetchEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((event: StreamMessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;

  private readonly url: string;
  private controller: AbortController | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryMs = DEFAULT_RETRY_MS;
  private lastEventId = '';

  constructor(url: string) {
    this.url = url;
    void this.connect();
  }

  /** Stop for good. Safe to call more than once. */
  close(): void {
    this.readyState = FetchEventSource.CLOSED;
    clearTimeout(this.timer);
    this.controller?.abort();
    this.controller = null;
  }

  private get closed(): boolean {
    return this.readyState === FetchEventSource.CLOSED;
  }

  private async connect(): Promise<void> {
    if (this.closed) return;
    this.readyState = FetchEventSource.CONNECTING;
    const controller = new AbortController();
    this.controller = controller;

    let res: Response;
    try {
      res = await fetch(this.url, {
        headers: { Accept: 'text/event-stream', ...(this.lastEventId ? { 'Last-Event-ID': this.lastEventId } : {}) },
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch {
      this.reconnectLater();
      return;
    }
    if (this.closed) return;

    if (TEMPORARY.has(res.status)) {
      void res.body?.cancel().catch(() => undefined);
      this.reconnectLater();
      return;
    }
    const type = res.headers.get('content-type') ?? '';
    if (res.status !== 200 || !/^text\/event-stream\b/i.test(type.trim()) || !res.body) {
      void res.body?.cancel().catch(() => undefined);
      this.fail();
      return;
    }

    this.readyState = FetchEventSource.OPEN;
    this.emit(() => this.onopen?.());

    try {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parse = this.parser();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parse(decoder.decode(value, { stream: true }));
        if (this.closed) return;
      }
    } catch {
      /* the connection dropped: reconnect below */
    }
    this.reconnectLater();
  }

  private reconnectLater(): void {
    if (this.closed) return;
    this.readyState = FetchEventSource.CONNECTING;
    this.emit(() => this.onerror?.());
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.connect(), this.retryMs);
  }

  private fail(): void {
    if (this.closed) return;
    this.readyState = FetchEventSource.CLOSED;
    this.controller = null;
    this.emit(() => this.onerror?.());
  }

  /** A handler that throws must not take the stream down with it. */
  private emit(fn: () => void): void {
    try {
      fn();
    } catch (err) {
      queueMicrotask(() => {
        throw err;
      });
    }
  }

  /**
   * The event-stream format (HTML Standard §9.2.6): lines end with CRLF, LF or
   * CR; a blank line dispatches the event collected so far.
   */
  private parser(): (chunk: string) => void {
    let buffer = '';
    let first = true;
    let data: string[] = [];
    let eventType = '';
    let id = this.lastEventId;

    const line = (text: string): void => {
      if (text === '') {
        this.lastEventId = id;
        if (data.length > 0 && (eventType === '' || eventType === 'message')) {
          const event: StreamMessageEvent = { data: data.join('\n'), lastEventId: id };
          this.emit(() => this.onmessage?.(event));
        }
        data = [];
        eventType = '';
        return;
      }
      if (text.startsWith(':')) return; // a comment, e.g. the server's keep-alive ping
      const colon = text.indexOf(':');
      const field = colon === -1 ? text : text.slice(0, colon);
      let value = colon === -1 ? '' : text.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'data') data.push(value);
      else if (field === 'event') eventType = value;
      else if (field === 'id') {
        if (!value.includes('\0')) id = value;
      } else if (field === 'retry') {
        // Kept within sane bounds so a stray "retry: 0" cannot turn into a request storm.
        if (/^\d+$/.test(value)) this.retryMs = Math.min(Math.max(Number(value), 1_000), 60_000);
      }
    };

    return (chunk: string): void => {
      buffer += chunk;
      if (first && buffer.length > 0) {
        first = false;
        if (buffer.charCodeAt(0) === 0xfeff) buffer = buffer.slice(1);
      }
      for (;;) {
        const match = /\r\n|\n|\r/.exec(buffer);
        if (!match) break;
        // A lone CR at the very end may be the first half of a CRLF still on its way.
        if (match[0] === '\r' && match.index === buffer.length - 1) break;
        line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
        if (this.closed) return;
      }
    };
  }
}
