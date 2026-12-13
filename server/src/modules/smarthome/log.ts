/**
 * The smart home's lines in the household activity log. Only grown-ups see them (`adultOnly`):
 * what was switched, set or allowed, and by whom. Never anything about who is home or where
 * people are, and never an address, token or Home Assistant identifier.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ID } from '@homewick/shared';

export interface Who {
  memberId: ID | null;
  name: string;
  viaDisplay: boolean;
}

export interface LogEntry {
  action: string;
  recordType: string;
  recordId: ID | null;
  /** Without the person: "turned on Hallway light". */
  summary: string;
  changes?: { field: string; from: string | null; to: string | null }[];
  /** Repeats of the same key within a minute (a brightness slider) are left out. */
  dedupeKey?: string;
}

const REPEAT_MS = 60_000;

/** Who made a request: the signed-in member, the person who confirmed with their PIN, or the display. */
export function whoOf(app: FastifyInstance, req: FastifyRequest, stepUp?: { memberId: ID; name: string } | null): Who {
  const auth = req.auth;
  if (stepUp) return { memberId: stepUp.memberId, name: stepUp.name, viaDisplay: auth?.role === 'display' };
  if (auth?.memberId) {
    try {
      return { memberId: auth.memberId, name: app.getMember(auth.memberId).name, viaDisplay: false };
    } catch {
      return { memberId: auth.memberId, name: 'Someone', viaDisplay: false };
    }
  }
  const display = (req as unknown as { homewickDisplay?: { name?: unknown } | null }).homewickDisplay;
  const name = typeof display?.name === 'string' && display.name ? `The “${display.name}” wall display` : 'A wall display';
  return { memberId: null, name, viaDisplay: true };
}

export function createLog(app: FastifyInstance) {
  const recent = new Map<string, number>();
  return function log(who: Who, e: LogEntry): void {
    const activity = app.services.activity;
    if (!activity) return;
    if (e.dedupeKey) {
      const key = `${who.memberId ?? 'display'}|${e.dedupeKey}`;
      const now = Date.now();
      const last = recent.get(key);
      if (last !== undefined && now - last < REPEAT_MS) return;
      if (recent.size > 500) recent.clear();
      recent.set(key, now);
    }
    try {
      activity.record({
        module: 'smarthome',
        action: e.action,
        recordType: e.recordType,
        recordId: e.recordId,
        summary: `${who.name} ${e.summary}`,
        ...(e.changes ? { changes: e.changes } : {}),
        url: '/smarthome',
        actor: { memberId: who.memberId, viaDisplay: who.viaDisplay },
        adultOnly: true,
      });
    } catch {
      /* a log line never breaks a control */
    }
  };
}

export type Log = ReturnType<typeof createLog>;
