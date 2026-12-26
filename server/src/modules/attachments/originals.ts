/**
 * Originals are read into memory and cleaned of their location as they are sent, so only a couple are prepared at
 * a time (photos and attached pictures together). Everyone else waits in a line of their own, and the lines take
 * turns, so one person asking for many never holds up someone asking for one.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { HttpError } from '../../core/util.js';

export const ORIGINALS_AT_ONCE = 2;
/** The most one person, and everyone together, may have waiting. A waiting request holds no picture. */
export const ORIGINALS_WAITING_EACH = 60;
export const ORIGINALS_WAITING_ALL = 240;

const BUSY = 'Homewick is busy getting other pictures ready. Try again in a moment.';

export function createFairQueue(limits: { atOnce: number; waitingEach: number; waitingAll: number }) {
  let active = 0;
  let waiting = 0;
  /** Who is waiting, in the order of their next turn. */
  const lines = new Map<string, (() => void)[]>();

  function next(): void {
    while (active < limits.atOnce && waiting > 0) {
      const [who, line] = lines.entries().next().value!;
      const start = line.shift()!;
      lines.delete(who);
      if (line.length) lines.set(who, line); // to the back
      waiting -= 1;
      active += 1;
      start();
    }
  }

  /** Run `work` when it is `who`'s turn. Skipped if `gone` says nobody is waiting for the answer any more. */
  return async function run<T>(who: string, work: () => Promise<T>, gone: () => boolean = () => false): Promise<T> {
    const line = lines.get(who) ?? [];
    if (active >= limits.atOnce && (line.length >= limits.waitingEach || waiting >= limits.waitingAll)) {
      throw new HttpError(503, 'busy', BUSY, { retryAfterSeconds: 10 });
    }
    await new Promise<void>((start) => {
      line.push(start);
      lines.set(who, line);
      waiting += 1;
      next();
    });
    try {
      if (gone()) throw new HttpError(503, 'busy', BUSY);
      return await work();
    } finally {
      active -= 1;
      next();
    }
  };
}

const queues = new WeakMap<FastifyInstance, ReturnType<typeof createFairQueue>>();

/** Prepare one original for whoever is asking, in turn. */
export function prepareOriginal<T>(app: FastifyInstance, req: FastifyRequest, reply: FastifyReply, work: () => Promise<T>): Promise<T> {
  let run = queues.get(app);
  if (!run) queues.set(app, (run = createFairQueue({ atOnce: ORIGINALS_AT_ONCE, waitingEach: ORIGINALS_WAITING_EACH, waitingAll: ORIGINALS_WAITING_ALL })));
  const who = req.auth?.memberId ?? req.auth?.sessionId ?? '';
  return run(who, work, () => reply.raw.destroyed || req.raw.socket.destroyed === true);
}
