import type { FastifyInstance, FastifyReply } from 'fastify';
import type { StreamMessage, Topic } from '@homewick/shared';
import type { Bus } from './types.js';

/** Server-sent events fan-out. Clients just learn "topic X changed" and refetch. */
export function createBus(): Bus & { attach(app: FastifyInstance): void; close(): void } {
  // Each open stream and the session it belongs to, so a revoked device's streams can be closed at once.
  const clients = new Map<FastifyReply, string | null>();
  let heartbeat: NodeJS.Timeout | null = null;

  return {
    publish(topic: Topic) {
      const msg: StreamMessage = { topic };
      const frame = `data: ${JSON.stringify(msg)}\n\n`;
      for (const c of clients.keys()) c.raw.write(frame);
    },
    attach(app) {
      app.get('/api/stream', (req, reply) => {
        reply.hijack();
        reply.raw.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        reply.raw.write('retry: 3000\n\n');
        clients.set(reply, req.auth?.sessionId ?? null);
        req.raw.on('close', () => clients.delete(reply));
      });
      heartbeat = setInterval(() => {
        for (const c of clients.keys()) c.raw.write(': ping\n\n');
      }, 25_000);
      heartbeat.unref();
    },
    close() {
      if (heartbeat) clearInterval(heartbeat);
      for (const c of clients.keys()) c.raw.end();
      clients.clear();
    },
    drop(sessionIds) {
      const gone = new Set(sessionIds);
      for (const [c, id] of clients) {
        if (id && gone.has(id)) {
          c.raw.end();
          clients.delete(c);
        }
      }
    },
  };
}
