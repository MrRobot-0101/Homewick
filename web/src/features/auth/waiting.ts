/**
 * How a device waits for a family admin's answer without asking over and over.
 *
 * It holds one live connection open (`GET /api/stream/device`, server/src/core/device-wait.ts), hears the answer the
 * moment it is given, and only then asks for its status, which is also when it collects its credential. When there is
 * no such connection (an older server, a proxy that holds messages back, Homewick restarting) it asks now and then:
 * quickly at first, then less and less often.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DeviceWaitMessage } from '@homewick/shared';
import { streamRetryDelay } from '../../lib/realtime';
import { accessHeadersActive } from '../../native/accessHeaders';
import { FetchEventSource } from '../../native/eventStream';

const SECOND = 1_000;
const MIN = 60 * SECOND;

/** The server speaks at once. A connection that has said nothing by now goes through something that holds messages back. */
export const FIRST_WORD_MS = 5 * SECOND;
/** The server repeats itself every 25 seconds. A connection quiet for this long has died without a word. */
export const QUIET_MS = MIN;
/** A wall display whose browser says the page is hidden: some kiosk browsers always say so. */
export const HIDDEN_DISPLAY_MS = MIN;

/** A check with no answer by now is given up, and the next one starts afresh. */
export const CHECK_MS = 15 * SECOND;

/** Without a live connection: how long until the next check, for a page that has been asking for `asking` ms. Up to a quarter more or less, so that devices do not all ask at once. */
export function nextCheck(asking: number, random = Math.random()): number {
  const base = asking < MIN ? 4 * SECOND : asking < 10 * MIN ? 10 * SECOND : asking < 60 * MIN ? 30 * SECOND : MIN;
  return base * (0.75 + random / 2);
}

/**
 * Wait for the answer; `check` asks for this device's status. Nothing is sent while the page is hidden, except by a
 * wall display (`display`), which then checks once a minute. Returns what stops it.
 */
export function waitForAnswer(check: () => Promise<unknown>, display: boolean): () => void {
  let stopped = false;
  let stream: EventSource | FetchEventSource | null = null;
  /** The next check, or the end of the connection's patience. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** When asking started, or started again. */
  let since = Date.now();
  let failures = 0;
  let listenAgainAt = 0;
  /** The connection open now has said something: it works. */
  let heard = false;

  const hidden = () => document.visibilityState === 'hidden';
  const hangUp = () => {
    clearTimeout(timer);
    stream?.close();
    stream = null;
  };
  const askIn = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void ask(), ms);
  };
  /** Ask for the status, then go on waiting: with a live connection if it is time to try one, by asking again if not. */
  const ask = async (again?: number) => {
    await check().catch(() => undefined);
    if (stopped || stream) return;
    if (hidden()) {
      if (display) askIn(HIDDEN_DISPLAY_MS);
      return;
    }
    if (again === undefined && Date.now() >= listenAgainAt) return listen();
    askIn(again ?? nextCheck(Date.now() - since));
  };
  const lost = () => {
    hangUp();
    if (heard) {
      // It was working until now: start again with quick checks.
      since = Date.now();
      failures = 0;
    }
    listenAgainAt = Date.now() + streamRetryDelay(failures++);
    askIn(nextCheck(Date.now() - since));
  };
  const listen = () => {
    hangUp();
    heard = false;
    // EventSource cannot send the access headers some proxies ask for (see lib/realtime.ts).
    const es = accessHeadersActive() ? new FetchEventSource('/api/stream/device') : new EventSource('/api/stream/device');
    stream = es;
    timer = setTimeout(lost, FIRST_WORD_MS);
    es.onmessage = (e: { data: string }) => {
      if (stream !== es) return;
      let status: DeviceWaitMessage['status'];
      try {
        status = (JSON.parse(e.data) as DeviceWaitMessage).status;
      } catch {
        return;
      }
      heard = true;
      clearTimeout(timer);
      if (status === 'pending') {
        timer = setTimeout(lost, QUIET_MS);
        return;
      }
      hangUp();
      since = Date.now();
      listenAgainAt = Date.now() + streamRetryDelay(0);
      // Answered. This page moves on with the check, unless that check was sent just before the answer: then once more.
      void ask(SECOND);
    };
    es.onerror = () => {
      if (stream === es) lost();
    };
  };

  const onVisibility = () => {
    hangUp();
    if (hidden()) {
      if (display) askIn(HIDDEN_DISPLAY_MS);
      return;
    }
    // Back on the screen: it may have been answered in the meantime.
    since = Date.now();
    failures = 0;
    listenAgainAt = 0;
    void ask();
  };
  document.addEventListener('visibilitychange', onVisibility);
  if (!hidden()) listen();
  else if (display) askIn(HIDDEN_DISPLAY_MS);

  return () => {
    stopped = true;
    hangUp();
    document.removeEventListener('visibilitychange', onVisibility);
  };
}

/** While `waiting`, keep this device's status up to date (see `waitForAnswer`). */
export function useWaitForAnswer(waiting: boolean, display: boolean): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!waiting) return;
    let unanswered = false;
    const check = async () => {
      // Joins a check that is already on its way: two at once could both try to collect the credential, and one
      // would be told this device is unknown. Only a check that was given up is replaced.
      const answer = qc.refetchQueries({ queryKey: ['auth-status'], exact: true }, { cancelRefetch: unanswered });
      unanswered = true;
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([answer.then(() => (unanswered = false)), new Promise((done) => (giveUp = setTimeout(done, CHECK_MS)))]);
      clearTimeout(giveUp);
    };
    return waitForAnswer(check, display);
  }, [waiting, display, qc]);
}
