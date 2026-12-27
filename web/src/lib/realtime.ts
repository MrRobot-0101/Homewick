import { useEffect, useSyncExternalStore } from 'react';
import type { Query, QueryKey } from '@tanstack/react-query';
import type { StreamMessage, Topic } from '@homewick/shared';
import { queryClient } from './queryClient';
import { accessHeadersActive } from '../native/accessHeaders';
import { FetchEventSource } from '../native/eventStream';
import { outbox } from './outbox';
import { syncScreen, syncScreenSoon } from '../pwa/screen';
import { checkAlbumCopies } from '../pwa';

/**
 * What a topic makes out of date besides its own queries. Ember's household briefing is rewritten when the calendar
 * or the bins change, but a wall display never hears the `assistant` topic (that would give away that someone is using Ember),
 * so it asks again when it hears about that change itself.
 */
const ALSO_STALE: Partial<Record<Topic, QueryKey[]>> = {
  events: [['assistant', 'briefing', 'household']],
  bins: [['assistant', 'briefing', 'household']],
  // Google Calendar connected or disconnected.
  feeds: [['settings', 'integrations']],
};

/**
 * Whether the live stream is connected right now. While it is, every change reaches the app as it happens, so
 * screens that also poll (the wall display) can poll far less often.
 */
let streamOpen = false;
export const liveStreamOpen = (): boolean => streamOpen;

let openedAt = 0;
let reopen: (() => void) | null = null;
const streamListeners = new Set<() => void>();

/** Hear when the live stream connects or drops. */
export function onLiveStreamChange(fn: () => void): () => void {
  streamListeners.add(fn);
  return () => void streamListeners.delete(fn);
}

/** `liveStreamOpen()` for a component: it draws again when the connection drops or comes back. */
export const useLiveStreamOpen = (): boolean => useSyncExternalStore(onLiveStreamChange, liveStreamOpen, liveStreamOpen);

function setStreamOpen(open: boolean): void {
  if (open) openedAt = Date.now();
  if (open === streamOpen) return;
  streamOpen = open;
  streamListeners.forEach((fn) => fn());
}

/**
 * The connection was lost at `lostAt` and is back: start a new stream, unless one has connected since. A stream that
 * died without a word still looks open, and would never deliver anything again.
 */
export function renewLiveStream(lostAt: number): void {
  if (!streamOpen || openedAt <= lostAt) reopen?.();
}

/** How long to wait before asking again for a stream that was refused: 5 seconds, doubling to 2 minutes, plus up to half as much again so that a household's screens do not all ask at once. */
export const streamRetryDelay = (failures: number, random = Math.random()): number => Math.min(5_000 * 2 ** failures, 120_000) * (1 + random / 2);

/** First reads that will be done again as soon as they are answered. */
const again = new WeakSet<Query>();

/**
 * Something changed: read every query under `queryKey` again. A query still on its first read is not started afresh
 * by that, it goes on waiting for the answer already on its way, which may be from before the change. So it is read
 * once more after that answer.
 */
export function refresh(queryKey: QueryKey): void {
  const first = queryClient.getQueryCache().findAll({ queryKey, fetchStatus: 'fetching', predicate: (q) => q.state.data === undefined && !again.has(q) });
  void queryClient.invalidateQueries({ queryKey });
  for (const query of first) {
    again.add(query);
    const answered = () => {
      again.delete(query);
      void queryClient.invalidateQueries({ predicate: (q) => q === query });
    };
    // A read that failed has nothing out of date to show, and is tried again in its own time.
    query.promise?.then(answered, () => again.delete(query));
  }
}

/**
 * Subscribes to the server's SSE stream while mounted and invalidates every
 * query whose key starts with the changed topic. So: always make the FIRST
 * element of a query key the Topic it depends on, e.g. ['events', from, to].
 */
export function useRealtime(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | FetchEventSource | null = null;
    let closed = false;
    let failures = 0;
    /** Something may have changed while there was no stream. */
    let missed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      clearTimeout(retry);
      es?.close();
      // Only inside the Android app, behind a proxy that wants an access header on every request:
      // EventSource cannot send request headers, so the same stream is read with fetch instead.
      es = accessHeadersActive() ? new FetchEventSource('/api/stream') : new EventSource('/api/stream');
      es.onmessage = (e: { data: string }) => {
        try {
          const msg = JSON.parse(e.data) as StreamMessage;
          refresh([msg.topic]);
          for (const queryKey of ALSO_STALE[msg.topic] ?? []) refresh(queryKey);
          // Something may have been dealt with elsewhere: take down what is still on this device's screen.
          if (msg.topic === 'notifications') syncScreenSoon();
          if (msg.topic === 'albums') void checkAlbumCopies();
        } catch {
          /* ignore malformed frames */
        }
      };
      es.onerror = () => {
        missed = true;
        setStreamOpen(false);
        // CONNECTING means it is trying again by itself. CLOSED means it was refused and has given up. This device
        // may have been signed out, so check, or the page would go on showing the family's data. Or a proxy or
        // tunnel answered for a server that is restarting, so ask again later: nothing else would on a wall display.
        if (es?.readyState !== EventSource.CLOSED) return;
        void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
        clearTimeout(retry);
        retry = setTimeout(open, streamRetryDelay(failures++));
      };
      es.onopen = () => {
        failures = 0;
        setStreamOpen(true);
        // After a reconnect we may have missed messages; refresh everything visible,
        // and send whatever was saved on this device while the connection was down.
        if (missed) {
          queryClient.invalidateQueries();
          void outbox.retry();
          syncScreenSoon();
          void checkAlbumCopies();
        }
        missed = false;
      };
    };
    open();
    reopen = () => {
      missed = true;
      setStreamOpen(false);
      open();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncScreen();
      if (document.visibilityState === 'visible' && !closed && es?.readyState === EventSource.CLOSED) open();
    };
    // When the app opens.
    void syncScreen();
    void checkAlbumCopies();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      closed = true;
      reopen = null;
      clearTimeout(retry);
      setStreamOpen(false);
      document.removeEventListener('visibilitychange', onVisible);
      es?.close();
    };
  }, [enabled]);
}
