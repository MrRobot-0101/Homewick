/**
 * Whether the display can reach Homewick. The live stream cannot answer that alone: a connection that dies without
 * a word (a cable pulled out, a tunnel that stops) still looks open for many minutes. So the display also asks.
 */
export interface ConnectionWatch {
  /** Something looked wrong, or right again: ask now rather than at the next turn. */
  check(): void;
  stop(): void;
}

/** With the health check's own 8 second limit, a lost connection is noticed within about a minute. */
const EVERY_MS = 30_000;
const CONFIRM_MS = 10_000;
const WHILE_LOST_MS = 15_000;

/** Asks regularly, and says when the answer changes. Starts out connected; one failure alone is only a blip. */
export function watchConnection(reachable: () => Promise<boolean>, onChange: (connected: boolean) => void): ConnectionWatch {
  let connected = true;
  let doubtful = false;
  let asking = false;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const ask = async (): Promise<void> => {
    if (asking || stopped) return;
    clearTimeout(timer);
    asking = true;
    const ok = await reachable().catch(() => false);
    asking = false;
    if (stopped) return;
    const lost = !ok && (doubtful || !connected);
    doubtful = !ok && !lost;
    timer = setTimeout(() => void ask(), doubtful ? CONFIRM_MS : lost ? WHILE_LOST_MS : EVERY_MS);
    if (connected === lost) {
      connected = !lost;
      onChange(connected);
    }
  };
  void ask();
  return {
    check: () => {
      // After a first failure the second question waits its turn, so a restart of a few seconds goes unremarked.
      if (!doubtful) void ask();
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
