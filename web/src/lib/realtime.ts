import { useEffect, useSyncExternalStore } from 'react';
import type { StreamMessage } from '@homewick/shared';
import { queryClient } from './queryClient';
import { accessHeadersActive } from '../native/accessHeaders';
import { FetchEventSource } from '../native/eventStream';
import { outbox } from './outbox';

/**
 * Subscribes to the server's SSE stream while mounted and invalidates every
 * query whose key starts with the changed topic. So: always make the FIRST
 * element of a query key the Topic it depends on, e.g. ['events', from, to].
 */
/**
 * Whether the live stream is connected right now. While it is, every change reaches the app as it happens, so
 * screens that also poll (the wall display) can poll far less often.
 */
let streamOpen = false;
const streamListeners = new Set<() => void>();
export const liveStreamOpen = (): boolean => streamOpen;

function setStreamOpen(open: boolean): void {
  if (open === streamOpen) return;
  streamOpen = open;
  for (const changed of streamListeners) changed();
}

const onStreamChange = (changed: () => void): (() => void) => {
  streamListeners.add(changed);
  return () => void streamListeners.delete(changed);
};

/** `liveStreamOpen()` for a component: it draws again when the connection drops or comes back. */
export const useLiveStreamOpen = (): boolean => useSyncExternalStore(onStreamChange, liveStreamOpen, liveStreamOpen);

export function useRealtime(enabled: boolean): void {
  useEffect(() => {
    if (!enabled) return;
    let es: EventSource | FetchEventSource | null = null;
    let closed = false;
    const open = () => {
      // Only inside the Android app, behind a proxy that wants an access header on every request:
      // EventSource cannot send request headers, so the same stream is read with fetch instead.
      es = accessHeadersActive() ? new FetchEventSource('/api/stream') : new EventSource('/api/stream');
      es.onmessage = (e: { data: string }) => {
        try {
          const msg = JSON.parse(e.data) as StreamMessage;
          queryClient.invalidateQueries({ queryKey: [msg.topic] });
        } catch {
          /* ignore malformed frames */
        }
      };
      es.onerror = () => {
        setStreamOpen(false);
        // CONNECTING means it is trying again by itself. CLOSED means the server refused it and it has given up:
        // most likely this device has been signed out, so check, or the page would go on showing the family's data.
        if (es?.readyState === EventSource.CLOSED) void queryClient.invalidateQueries({ queryKey: ['auth-status'] });
      };
      es.onopen = () => {
        setStreamOpen(true);
        // After a reconnect we may have missed messages; refresh everything visible,
        // and send whatever was saved on this device while the connection was down.
        if (reconnected) {
          queryClient.invalidateQueries();
          void outbox.retry();
        }
        reconnected = true;
      };
    };
    let reconnected = false;
    open();
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !closed && es?.readyState === EventSource.CLOSED) open();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      closed = true;
      setStreamOpen(false);
      document.removeEventListener('visibilitychange', onVisible);
      es?.close();
    };
  }, [enabled]);
}
