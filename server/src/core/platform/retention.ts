/** How long the activity log and recently deleted keep things. Stored in the platform's own key/value table. */
import type Database from 'better-sqlite3';
import type { PlatformRetention } from '@homewick/shared';

export const DEFAULT_RETENTION: PlatformRetention = { activityDays: 365, trashDays: 30 };
export const RETENTION_LIMITS = { activityDays: [30, 3650], trashDays: [1, 365] } as const;

const clamp = (n: unknown, [lo, hi]: readonly [number, number], fallback: number): number =>
  typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fallback;

export function createRetentionStore(db: Database.Database) {
  const read = db.prepare('SELECT value FROM platform_settings WHERE key = ?');
  const write = db.prepare(
    'INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  );
  return {
    get(): PlatformRetention {
      const row = read.get('retention') as { value: string } | undefined;
      let stored: Partial<PlatformRetention> = {};
      try {
        stored = row ? (JSON.parse(row.value) as Partial<PlatformRetention>) : {};
      } catch {
        stored = {};
      }
      return {
        activityDays: clamp(stored.activityDays, RETENTION_LIMITS.activityDays, DEFAULT_RETENTION.activityDays),
        trashDays: clamp(stored.trashDays, RETENTION_LIMITS.trashDays, DEFAULT_RETENTION.trashDays),
      };
    },
    set(next: PlatformRetention): PlatformRetention {
      const clean: PlatformRetention = {
        activityDays: clamp(next.activityDays, RETENTION_LIMITS.activityDays, DEFAULT_RETENTION.activityDays),
        trashDays: clamp(next.trashDays, RETENTION_LIMITS.trashDays, DEFAULT_RETENTION.trashDays),
      };
      write.run('retention', JSON.stringify(clean), new Date().toISOString());
      return clean;
    },
  };
}
export type RetentionStore = ReturnType<typeof createRetentionStore>;
