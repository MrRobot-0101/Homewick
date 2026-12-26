/**
 * Platform services every area shares: the activity log, recently deleted and household search.
 *
 * `createPlatform(app)` sets `app.services.activity`, `.trash` and `.search` and must run before modules
 * register (they may register trash handlers and search providers in `register()`); `registerPlatform`
 * adds the routes and the daily tidy-up job.
 */
import { optimiseDb } from '../db.js';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { PlatformRetention } from '@homewick/shared';
import type { Migration } from '../types.js';
import { newId, parse } from '../util.js';
import { createActivity, registerActivityRoutes } from './activity.js';
import { whoDid } from './names.js';
import { createRetentionStore, RETENTION_LIMITS } from './retention.js';
import { createSearch, registerSearchRoutes } from './search.js';
import { createTrash, registerTrashRoutes } from './trash.js';

export const platformMigrations: Migration[] = [
  {
    id: 'platform-001-activity-trash',
    sql: `
      CREATE TABLE platform_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE platform_activity (
        id TEXT PRIMARY KEY,
        at TEXT NOT NULL,
        member_id TEXT,
        via_display INTEGER NOT NULL DEFAULT 0,
        module TEXT NOT NULL,
        action TEXT NOT NULL,
        record_type TEXT NOT NULL,
        record_id TEXT,
        summary TEXT NOT NULL,
        changes TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        admin_only INTEGER NOT NULL DEFAULT 0,
        adult_only INTEGER NOT NULL DEFAULT 0,
        hidden_from TEXT NOT NULL DEFAULT '[]',
        member_ids TEXT NOT NULL DEFAULT '[]'
      );
      CREATE INDEX platform_activity_at ON platform_activity (at DESC, id DESC);
      CREATE INDEX platform_activity_module ON platform_activity (module, at DESC);
      CREATE INDEX platform_activity_member ON platform_activity (member_id, at DESC);
      CREATE TABLE platform_trash (
        id TEXT PRIMARY KEY,
        module TEXT NOT NULL,
        record_type TEXT NOT NULL,
        record_id TEXT NOT NULL,
        title TEXT NOT NULL,
        snapshot TEXT NOT NULL,
        deleted_at TEXT NOT NULL,
        deleted_by TEXT,
        via_display INTEGER NOT NULL DEFAULT 0,
        purge_at TEXT NOT NULL,
        admin_only INTEGER NOT NULL DEFAULT 0,
        adult_only INTEGER NOT NULL DEFAULT 0,
        hidden_from TEXT NOT NULL DEFAULT '[]',
        member_ids TEXT NOT NULL DEFAULT '[]',
        children_may_restore INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX platform_trash_record ON platform_trash (record_type, record_id);
      CREATE INDEX platform_trash_purge ON platform_trash (purge_at);
    `,
  },
  {
    // Only adds a column: lines by someone who has since left read "Former member" (their id is gone).
    id: 'platform-002-activity-former-member',
    sql: `ALTER TABLE platform_activity ADD COLUMN former_member INTEGER NOT NULL DEFAULT 0;`,
  },
];

export type Platform = ReturnType<typeof createPlatform>;

const instances = new WeakMap<FastifyInstance, Platform>();
/** The platform of an app (tests and the tidy-up job use it). */
export const platformOf = (app: FastifyInstance): Platform | undefined => instances.get(app);

export { whoDid };

export function createPlatform(app: FastifyInstance) {
  const retention = createRetentionStore(app.db);
  const activity = createActivity(app);
  const trash = createTrash(app, retention);
  const search = createSearch(app);
  app.services.activity = activity.service;
  app.services.trash = trash.service;
  app.services.search = search.service;
  const p = { retention, activity, trash, search };
  instances.set(app, p);
  // Someone leaves the family: their history stays (the lines still read "Finn did …", shown as by a former
  // member), but their id goes.
  // Restrictions that name them are left as they were, so something private to them stays private.
  app.services.members?.onRemoved((memberId) => {
    app.db.prepare('UPDATE platform_activity SET member_id = NULL, former_member = 1 WHERE member_id = ?').run(memberId);
    // Lines about them (their sign-ins, their profile) keep their words but no longer point at them.
    app.db.prepare('UPDATE platform_activity SET record_id = NULL WHERE record_id = ?').run(memberId);
    app.db.prepare(`UPDATE platform_activity SET url = NULL WHERE instr(url, ?) > 0`).run(memberId);
    app.db.prepare('UPDATE platform_trash SET deleted_by = NULL WHERE deleted_by = ?').run(memberId);
  });
  return p;
}

const retentionInput = z
  .object({
    activityDays: z.number().int().min(RETENTION_LIMITS.activityDays[0]).max(RETENTION_LIMITS.activityDays[1]),
    trashDays: z.number().int().min(RETENTION_LIMITS.trashDays[0]).max(RETENTION_LIMITS.trashDays[1]),
  })
  .partial()
  .extend({ parentPin: z.unknown().optional() })
  .strict();

/** Tell the other admins that history is now kept for less time, naming what changed. */
function alertShorter(app: FastifyInstance, who: { id: string; name: string }, before: PlatformRetention, next: PlatformRetention): void {
  const deleted = next.trashDays < before.trashDays;
  const kept = [deleted && `deleted things for ${days(next.trashDays)}`, next.activityDays < before.activityDays && `the activity log for ${days(next.activityDays)}`].filter(Boolean).join(' and ');
  try {
    const admins = app
      .listMembers()
      .filter((m) => m.role === 'admin')
      .map((m) => m.id);
    void Promise.resolve(
      app.services.notify?.send({
        kind: 'system',
        title: 'History is now kept for less time',
        body: `${who.name} set Homewick to keep ${kept}. Anything older is removed for good at the next daily tidy-up.`,
        url: deleted ? '/settings/recently-deleted' : '/settings/activity',
        memberIds: admins,
        exceptMemberId: who.id,
        dedupeKey: `retention-shorter-${newId()}`,
      }),
    ).catch(() => undefined);
  } catch {
    /* a notification that can't be sent never undoes the change */
  }
}
const days = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Old activity and expired deleted things go. Returns what was removed. */
export async function tidyPlatform(p: Platform, now = new Date()): Promise<{ activity: number; trash: number }> {
  const r = p.retention.get();
  return { activity: p.activity.prune(r.activityDays, now), trash: await p.trash.purgeExpired(now) };
}

export function registerPlatform(app: FastifyInstance, p: Platform): void {
  registerActivityRoutes(app, p.activity);
  registerTrashRoutes(app, p.trash);
  registerSearchRoutes(app, p.search);

  app.get('/api/platform/retention', { config: { adult: true } }, async (): Promise<PlatformRetention> => p.retention.get());
  app.put('/api/platform/retention', { config: { admin: true } }, async (req): Promise<PlatformRetention> => {
    const { parentPin, ...patch } = parse(retentionInput, req.body ?? {});
    const before = p.retention.get();
    const wanted = { ...before, ...patch };
    // Keeping either for less time removes things for good at the next tidy-up, so it takes the admin's PIN.
    const shorter = wanted.activityDays < before.activityDays || wanted.trashDays < before.trashDays;
    const who = shorter ? app.homewickAuth.confirmParent(req, parentPin) : null;
    const next = p.retention.set(wanted);
    if (next.trashDays !== before.trashDays) p.trash.reschedule(next.trashDays);
    app.services.activity?.record({
      module: 'platform',
      action: 'updated',
      recordType: 'platform.retention',
      recordId: null,
      summary: `${whoDid(app, req)} changed how long Homewick keeps history`,
      changes: [
        { field: 'Activity kept (days)', from: String(before.activityDays), to: String(next.activityDays) },
        { field: 'Recently deleted kept (days)', from: String(before.trashDays), to: String(next.trashDays) },
      ],
      actor: req,
      adultOnly: true,
    });
    if (who) alertShorter(app, who, before, next);
    app.bus.publish('trash');
    return next;
  });

  // Once a day (and soon after start): drop activity past its year and purge what has waited long enough.
  app.scheduler.every(
    'platform-tidy',
    24 * 60 * 60_000,
    () => {
      tidyPlatform(p);
      optimiseDb(app.db);
    },
    { runAtStart: true },
  );
}
