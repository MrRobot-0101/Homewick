/**
 * The live connection of a device waiting to be approved (`GET /api/stream/device`), so that it need not keep asking.
 *
 * The device is told what `GET /api/auth/status` would tell it, and nothing more: that its own request is waiting,
 * and then how it ended. The message carries no credential. The device still collects that itself, once, with its
 * next status check (core/trust.ts `standing`), which is also all an older app does.
 *
 * The first message comes at once and is repeated every 25 seconds, so the device can tell a working connection from
 * one that a proxy holds back or that has died, and go back to asking (web/src/features/auth/waiting.ts).
 *
 * The address starts with /api/stream because many households' proxies already leave that alone.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { DeviceStatus, DeviceTrust, DeviceWaitMessage } from '@homewick/shared';
import { startEventStream, writeFrame } from './bus.js';
import { httpError, nowIso } from './util.js';

/** Connections one waiting device may hold: a few tabs of the same browser. */
export const MAX_PER_DEVICE = 3;
/** And everybody together: anyone who knows the address can ask for a code. Beyond this a device asks now and then instead. */
export const MAX_WAITING = 300;
const REPEAT_MS = 25_000;
/** Tabs of one browser are told one after another: the first to check gets the credential, and the next then has it too. */
const NEXT_TAB_MS = 1_500;
/** The longest a timer can wait (about 24 days). */
const MAX_TIMER_MS = 2 ** 31 - 1;

interface Waiting {
  deviceId: string;
  expiry: NodeJS.Timeout | undefined;
  told: boolean;
}

export interface DeviceWait {
  /** A request was answered, cancelled or replaced: tell the devices whose requests are no longer waiting. */
  look(): void;
}

/** `requestHash` finds the hash of the request token a browser holds, or null. */
export function registerDeviceWait(app: FastifyInstance, requestHash: (cookies: Record<string, string | undefined>) => string | null): DeviceWait {
  const waiting = new Map<FastifyReply, Waiting>();
  const byHash = app.db.prepare('SELECT id, status, expires_at FROM devices WHERE request_hash = ?');
  const byId = app.db.prepare('SELECT id, status, expires_at FROM devices WHERE id = ?');
  type Row = { id: string; status: DeviceStatus; expires_at: string | null };
  /** How a request stands now, whether or not the tidy-up has marked it as expired yet. */
  const statusOf = (r: Row | undefined): DeviceTrust['status'] => (!r ? 'none' : r.status === 'pending' && r.expires_at && r.expires_at < nowIso() ? 'expired' : r.status);

  const forget = (c: FastifyReply) => {
    clearTimeout(waiting.get(c)?.expiry);
    waiting.delete(c);
  };
  const end = (c: FastifyReply) => {
    forget(c);
    try {
      c.raw.end();
    } catch {
      /* already gone */
    }
  };
  const tell = (c: FastifyReply, status: DeviceTrust['status']) => {
    const msg: DeviceWaitMessage = { status };
    // After an answer there is nothing left to wait for.
    if (!writeFrame(c, `data: ${JSON.stringify(msg)}\n\n`) || status !== 'pending') end(c);
  };

  const look = (repeat = false) => {
    const told = new Map<string, number>();
    for (const [c, w] of [...waiting]) {
      if (w.told) continue;
      let status: DeviceTrust['status'];
      try {
        status = statusOf(byId.get(w.deviceId) as Row | undefined);
      } catch {
        continue; // the database is busy: look again next time
      }
      if (status === 'pending') {
        if (repeat) tell(c, status);
        continue;
      }
      w.told = true;
      const before = told.get(w.deviceId) ?? 0;
      told.set(w.deviceId, before + 1);
      if (before === 0) tell(c, status);
      else setTimeout(() => waiting.has(c) && tell(c, status), before * NEXT_TAB_MS).unref();
    }
  };

  app.get('/api/stream/device', { config: { public: true } }, (req, reply) => {
    const hash = requestHash(req.cookies);
    const row = hash ? (byHash.get(hash) as Row | undefined) : undefined;
    if (!row) throw httpError(404, 'not_waiting', 'This device has not asked to be approved.');
    if (waiting.size >= MAX_WAITING || [...waiting.values()].filter((w) => w.deviceId === row.id).length >= MAX_PER_DEVICE) {
      throw httpError(429, 'too_many_requests', 'Too many devices are waiting. Try again later.');
    }
    startEventStream(req, reply);
    const status = statusOf(row);
    // Just after its time is up, so that the answer is "expired" and not "still waiting".
    const left = row.expires_at ? Date.parse(row.expires_at) - Date.now() + 50 : MAX_TIMER_MS;
    const expiry = status === 'pending' ? setTimeout(() => look(), Math.min(left, MAX_TIMER_MS)) : undefined;
    expiry?.unref();
    waiting.set(reply, { deviceId: row.id, expiry, told: status !== 'pending' });
    req.raw.on('close', () => forget(reply));
    tell(reply, status);
  });

  const repeat = setInterval(() => look(true), REPEAT_MS);
  repeat.unref();
  // Before the server waits for its open connections to end, or it would wait for these.
  app.addHook('preClose', async () => {
    clearInterval(repeat);
    for (const c of [...waiting.keys()]) end(c);
  });

  return { look: () => look() };
}
