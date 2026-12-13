import { useEffect } from 'react';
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
      es.onopen = () => {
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
      document.removeEventListener('visibilitychange', onVisible);
      es?.close();
    };
  }, [enabled]);
}
