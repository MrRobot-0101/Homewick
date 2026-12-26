import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ModuleKey, SessionRole, StreamMessage, Topic } from '@homewick/shared';
import { withAreas } from './devices.js';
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
  /** Work them out again: a display's areas can follow the panels it shows, which the household can change. */
  areasNow?: () => readonly ModuleKey[] | null;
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

/** A stream whose reader has fallen this far behind (a tablet gone off the wifi) is closed; the app reconnects. */
const MAX_BUFFERED = 64 * 1024;

/**
 * A page reads its data and opens its stream at about the same time. What changed between the two would reach it
 * neither way, so a new stream is first told what changed this recently.
 */
const JUST_CHANGED_MS = 60_000;

/** Take over the answer to `req` as a stream of server-sent events. */
export function startEventStream(req: FastifyRequest, reply: FastifyReply): void {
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
}

/** Write to one stream. False when it is gone or not reading, and should be dropped. */
export function writeFrame(c: FastifyReply, frame: string): boolean {
  const raw = c.raw;
  if (raw.destroyed || raw.writableEnded || raw.writableLength > MAX_BUFFERED) return false;
  try {
    raw.write(frame);
    return true;
  } catch {
    return false;
  }
}

const changed = (topic: Topic): string => `data: ${JSON.stringify({ topic } satisfies StreamMessage)}\n\n`;

/** Server-sent events fan-out. Clients just learn "topic X changed" and refetch. */
export function createBus(): Bus & { attach(app: FastifyInstance): void; close(): void } {
  // Each open stream and the session it belongs to, so a revoked device's streams can be closed at once.
  const clients = new Map<FastifyReply, Listener>();
  const watchers = new Set<(topic: Topic) => void>();
  /** When each topic last changed, on a clock that is never put right. */
  const changedAt = new Map<Topic, number>();
  let heartbeat: NodeJS.Timeout | null = null;
  let closed = false;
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
    if (!writeFrame(c, frame)) drop(c);
  };

  return {
    publish(topic: Topic) {
      const frame = changed(topic);
      changedAt.set(topic, performance.now());
      if (topic === 'settings') {
        for (const who of clients.values()) {
          try {
            if (who.areasNow) who.areas = who.areasNow();
          } catch {
            /* the database is busy: it keeps the areas it had */
          }
        }
      }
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
        startEventStream(req, reply);
        // Asked for while the server is stopping: ended at once, so that stopping does not wait for it.
        if (closed) return void reply.raw.end();
        const sessionId = req.auth?.sessionId ?? null;
        if (sessionId) {
          const mine = [...clients].filter(([, w]) => w.sessionId === sessionId).map(([c]) => c);
          for (const old of mine.slice(0, Math.max(0, mine.length - (MAX_PER_SESSION - 1)))) drop(old);
        }
        const display = req.homewickDisplay?.config;
        const who: Listener = { sessionId, role: req.auth?.role ?? null, areas: display?.areas ?? null, ...(display?.place && { areasNow: () => withAreas(app, display).areas }) };
        clients.set(reply, who);
        for (const [topic, at] of changedAt) if (performance.now() - at < JUST_CHANGED_MS && mayHear(who, topic)) send(reply, changed(topic));
        req.raw.on('close', () => clients.delete(reply));
      });
      const session = app.db.prepare('SELECT 1 FROM sessions WHERE id = ?');
      const signedIn = (id: string): boolean => {
        try {
          return session.get(id) !== undefined;
        } catch {
          return true; // the database is busy: look again next time
        }
      };
      heartbeat = setInterval(() => {
        for (const [c, who] of [...clients]) {
          // Whoever ends a session closes its streams at once (`drop`). The server's own command line is another
          // process and cannot, so a stream whose session has gone is also noticed here.
          if (who.sessionId && !signedIn(who.sessionId)) drop(c);
          else send(c, ': ping\n\n');
        }
      }, 25_000);
      heartbeat.unref();
    },
    close() {
      closed = true;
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
