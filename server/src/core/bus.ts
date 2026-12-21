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
  const watchers = new Set<(topic: Topic) => void>();
  let heartbeat: NodeJS.Timeout | null = null;
  /** A stream whose reader has fallen this far behind (a tablet gone off the wifi) is closed; the app reconnects. */
  const MAX_BUFFERED = 64 * 1024;
  /** Streams one session may hold open at once (tabs on one device); the oldest is closed beyond this. */
  const MAX_PER_SESSION = 6;
  const drop = (c: FastifyReply) => {
    clients.delete(c);
    try {
      c.raw.end();
    } catch {
      /* already gone */
    }
  };
  /** Write to one stream; a stream that is gone or not reading is dropped, and never stops the others. */
  const send = (c: FastifyReply, frame: string) => {
    const raw = c.raw;
    if (raw.destroyed || raw.writableEnded || raw.writableLength > MAX_BUFFERED) return drop(c);
    try {
      raw.write(frame);
    } catch {
      drop(c);
    }
  };

  return {
    publish(topic: Topic) {
      const msg: StreamMessage = { topic };
      const frame = `data: ${JSON.stringify(msg)}\n\n`;
      for (const [c, who] of clients) if (mayHear(who, topic)) send(c, frame);
      for (const watch of watchers) {
        try {
          watch(topic);
        } catch {
          /* a watcher's trouble must never stop the change that was being announced */
        }
      }
    },
    watch(fn) {
      watchers.add(fn);
      return () => void watchers.delete(fn);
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
        // Notice a peer that vanished without closing (no FIN): the operating system probes the idle connection.
        req.raw.socket?.setKeepAlive(true, 30_000);
        const sessionId = req.auth?.sessionId ?? null;
        if (sessionId) {
          const mine = [...clients].filter(([, w]) => w.sessionId === sessionId).map(([c]) => c);
          for (const old of mine.slice(0, Math.max(0, mine.length - (MAX_PER_SESSION - 1)))) drop(old);
        }
        clients.set(reply, { sessionId, role: req.auth?.role ?? null, areas: req.homewickDisplay?.config.areas ?? null });
        req.raw.on('close', () => clients.delete(reply));
      });
      heartbeat = setInterval(() => {
        for (const c of [...clients.keys()]) send(c, ': ping\n\n');
      }, 25_000);
      heartbeat.unref();
    },
    close() {
      if (heartbeat) clearInterval(heartbeat);
      for (const c of [...clients.keys()]) drop(c);
    },
    drop(sessionIds) {
      const gone = new Set(sessionIds);
      for (const [c, who] of clients) {
        if (who.sessionId && gone.has(who.sessionId)) drop(c);
      }
    },
  };
}
