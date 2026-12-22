import { useEffect } from 'react';
import type { StreamMessage } from '@homewick/shared';
import { queryClient } from './queryClient';
import { accessHeadersActive } from '../native/accessHeaders';
import { FetchEventSource } from '../native/eventStream';
import { outbox } from './outbox';
import { syncScreen, syncScreenSoon } from '../pwa/screen';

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
export const liveStreamOpen = (): boolean => streamOpen;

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
          // Something may have been dealt with elsewhere: take down what is still on this device's screen.
          if (msg.topic === 'notifications') syncScreenSoon();
        } catch {
          /* ignore malformed frames */
        }
      };
      es.onerror = () => {
        streamOpen = false;
      };
      es.onopen = () => {
        streamOpen = true;
        // After a reconnect we may have missed messages; refresh everything visible,
        // and send whatever was saved on this device while the connection was down.
        if (reconnected) {
          queryClient.invalidateQueries();
          void outbox.retry();
          syncScreenSoon();
        }
        reconnected = true;
      };
    };
    let reconnected = false;
    open();
    const onVisible = () => {
      if (document.visibilityState === 'visible') void syncScreen();
      if (document.visibilityState === 'visible' && !closed && es?.readyState === EventSource.CLOSED) open();
    };
    // When the app opens.
    void syncScreen();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      closed = true;
      streamOpen = false;
      document.removeEventListener('visibilitychange', onVisible);
      es?.close();
    };
  }, [enabled]);
}
