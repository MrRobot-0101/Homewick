import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ModuleKey, SessionRole, StreamMessage, Topic } from '@homewick/shared';
import type { Bus } from './types.js';

/** The switchable area behind each topic that belongs to one. */
const TOPIC_AREA: Partial<Record<Topic, ModuleKey>> = {
  lists: 'lists', chores: 'chores', albums: 'photos', discover: 'discover', occasions: 'occasions', trips: 'trips', pets: 'pets',
  medicines: 'medicines', house: 'house', smarthome: 'smarthome', vehicles: 'vehicles', money: 'money', renewals: 'renewals', meals: 'meals',
};
/** Topics only grown-ups may hear about (even the fact that these changed says something). */
const ADULT_TOPICS: ReadonlySet<Topic> = new Set<Topic>(['money', 'vehicles', 'renewals', 'medicines', 'house']);
/** Topics a wall display has no use for. */
const NOT_FOR_DISPLAYS: ReadonlySet<Topic> = new Set<Topic>(['activity', 'trash', 'assistant', 'attachments']);

interface Listener {
  sessionId: string | null;
  role: SessionRole | null;
  /** A display's chosen areas (null: all of them). */
  areas: readonly ModuleKey[] | null;
}

/** May this stream hear that `topic` changed? The same people who could open the area. */
export function mayHear(who: Pick<Listener, 'role' | 'areas'>, topic: Topic): boolean {
  if (who.role === 'admin' || who.role === 'adult') return true;
  if (ADULT_TOPICS.has(topic)) return false;
  if (who.role === 'display') {
    if (NOT_FOR_DISPLAYS.has(topic)) return false;
    const area = TOPIC_AREA[topic];
    if (area && who.areas !== null && !who.areas.includes(area)) return false;
  }
  return true;
}

/** Server-sent events fan-out. Clients just learn "topic X changed" and refetch. */
export function createBus(): Bus & { attach(app: FastifyInstance): void; close(): void } {
  // Each open stream and the session it belongs to, so a revoked device's streams can be closed at once.
  const clients = new Map<FastifyReply, Listener>();
  let heartbeat: NodeJS.Timeout | null = null;

  return {
    publish(topic: Topic) {
      const msg: StreamMessage = { topic };
      const frame = `data: ${JSON.stringify(msg)}\n\n`;
      for (const [c, who] of clients) if (mayHear(who, topic)) c.raw.write(frame);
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
        clients.set(reply, { sessionId: req.auth?.sessionId ?? null, role: req.auth?.role ?? null, areas: req.homewickDisplay?.config.areas ?? null });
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
      for (const [c, who] of clients) {
        if (who.sessionId && gone.has(who.sessionId)) {
          c.raw.end();
          clients.delete(c);
        }
      }
    },
  };
}
