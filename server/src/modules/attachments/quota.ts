import type { FastifyInstance } from 'fastify';
import type { StorageUsage, StorageUsageLine } from '@homewick/shared';
import { httpError } from '../../core/util.js';

/**
 * The household's storage: what files and photos take up, and the optional limit an admin sets.
 *
 * Counted: attachments (`attachments.size`) and photos (`photos.bytes`: the original plus its two
 * renditions). Files waiting in Recently deleted (`attachments_held`, `photos_held`) are reported
 * but not counted, so deleting something frees room straight away as far as the family can tell.
 * The limit lives in `attachments_settings` (key `quota_bytes`); no row means no limit.
 * Shared by the attachments and photos modules (both upload paths call `check`).
 */

/** Same as the multipart limit in app.ts. */
export const MAX_FILE_BYTES = 40 * 1024 * 1024;
/** What may be on disk for uploads still arriving, beyond the room left: not all of it is kept (a file of a kind Homewick does not store). */
export const ARRIVING_SPARE_BYTES = 2 * MAX_FILE_BYTES;
/** Bytes taken in by uploads that are still going, for each household (by its database). */
const arrivingNow = new WeakMap<object, { bytes: number }>();

/** One upload as it comes in. */
export interface Arriving {
  /** Count what has just been written. Throws the storage-full message once uploads under way hold far more than there is room for. */
  take(bytes: number): void;
  /** A file that is not being kept has been removed. */
  drop(bytes: number): void;
  /** The request is over. */
  end(): void;
}

/** Admins hear about it, and the settings page warns, from this much of the limit. */
export const WARN_AT = 0.9;

const AREA_LABELS: Record<string, string> = {
  photos: 'Photos',
  house: 'Our home',
  money: 'Money',
  vehicles: 'Vehicles',
  renewals: 'Renewals',
  trips: 'Trips',
  pets: 'Pets',
  occasions: 'Occasions',
  meals: 'Meals',
  smarthome: 'Smart home',
  lists: 'Lists',
  chores: 'Chores',
  calendar: 'Calendar',
};
export const areaLabel = (key: string): string => AREA_LABELS[key] ?? (key ? key[0].toUpperCase() + key.slice(1) : 'Other');

/** "840 KB", "1.2 GB" — for messages. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  const mb = bytes / (1024 * 1024);
  if (mb < 1024) return `${mb < 10 ? mb.toFixed(1).replace(/\.0$/, '') : Math.round(mb)} MB`;
  const gb = mb / 1024;
  return `${gb < 10 ? gb.toFixed(1).replace(/\.0$/, '') : Math.round(gb)} GB`;
}

/**
 * HOMEWICK_STORAGE_QUOTA_BYTES: a limit set by whoever runs this server (Homewick Cloud sets it for each household).
 * A whole number of bytes, at least 1 MB; anything else means none. The admin's own limit can sit below it, never above
 * or removed, and while it is set files in Recently deleted count too (otherwise upload-and-delete would pass it).
 */
export function operatorQuotaBytes(): number | null {
  const raw = (process.env.HOMEWICK_STORAGE_QUOTA_BYTES ?? '').trim();
  const n = Number(raw);
  return raw && Number.isSafeInteger(n) && n >= 1024 * 1024 ? n : null;
}

export interface StorageQuota {
  /** The limit that applies: the admin's own, or the server operator's when that is lower (or when there is no other). */
  quotaBytes(): number | null;
  /** Just the limit an admin set here (null: none). */
  storedQuotaBytes(): number | null;
  /** The server operator's limit, if there is one. */
  operatorBytes(): number | null;
  setQuota(bytes: number | null): void;
  /** Bytes counting towards the limit. */
  usedBytes(): number;
  usage(): StorageUsage;
  /** Throw a friendly 409 when `adding` more bytes would go over the limit. Synchronous, so it can run inside the transaction that saves the rows. */
  check(adding: number): void;
  /** Start counting an upload as it arrives, so a full household stops taking it in. */
  arriving(): Arriving;
  /** After an upload: tell the admins once when the household passes 90% of its limit. */
  afterUpload(): void;
}

const sum = (app: FastifyInstance, sql: string): number => {
  try {
    return Number((app.db.prepare(sql).get() as { n: number | null } | undefined)?.n ?? 0);
  } catch {
    return 0; // a table that is not there (a bare test app)
  }
};
const rows = <T>(app: FastifyInstance, sql: string): T[] => {
  try {
    return app.db.prepare(sql).all() as T[];
  } catch {
    return [];
  }
};

export function storageQuota(app: FastifyInstance): StorageQuota {
  const readStored = () => {
    try {
      const row = app.db.prepare("SELECT value FROM attachments_settings WHERE key = 'quota_bytes'").get() as { value: string } | undefined;
      const n = row ? Number(row.value) : NaN;
      return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
    } catch {
      return null;
    }
  };
  const read = (): number | null => {
    const stored = readStored();
    const operator = operatorQuotaBytes();
    return stored === null ? operator : operator === null ? stored : Math.min(stored, operator);
  };
  const heldBytes = () => sum(app, 'SELECT SUM(bytes) AS n FROM attachments_held') + sum(app, 'SELECT SUM(bytes) AS n FROM photos_held');
  const usedBytes = () =>
    sum(app, 'SELECT SUM(size) AS n FROM attachments') + sum(app, 'SELECT SUM(COALESCE(bytes, 0)) AS n FROM photos') + (operatorQuotaBytes() === null ? 0 : heldBytes());

  const self: StorageQuota = {
    quotaBytes: read,
    storedQuotaBytes: readStored,
    operatorBytes: operatorQuotaBytes,
    setQuota(bytes) {
      if (bytes === null) app.db.prepare("DELETE FROM attachments_settings WHERE key = 'quota_bytes'").run();
      else
        app.db
          .prepare(
            "INSERT INTO attachments_settings (key, value, updated_at) VALUES ('quota_bytes', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
          )
          .run(String(Math.floor(bytes)), new Date().toISOString());
    },
    usedBytes,
    usage() {
      const quota = read();
      const used = usedBytes();
      const areas = new Map<string, StorageUsageLine>();
      const add = (map: Map<string, StorageUsageLine>, key: string | null, label: string | null, bytes: number, files: number) => {
        const k = key ?? '';
        const line = map.get(k) ?? { key, label, bytes: 0, files: 0 };
        line.bytes += bytes;
        line.files += files;
        map.set(k, line);
      };
      for (const r of rows<{ area: string; n: number; c: number }>(
        app,
        `SELECT CASE WHEN instr(owner_type, '.') > 0 THEN substr(owner_type, 1, instr(owner_type, '.') - 1) ELSE owner_type END AS area,
                SUM(size) AS n, COUNT(*) AS c FROM attachments GROUP BY area`,
      )) {
        add(areas, r.area, areaLabel(r.area), r.n, r.c);
      }
      const photos = rows<{ n: number | null; c: number }>(app, 'SELECT SUM(COALESCE(bytes, 0)) AS n, COUNT(*) AS c FROM photos')[0];
      if (photos && photos.c > 0) add(areas, 'photos', areaLabel('photos'), Number(photos.n ?? 0), photos.c);

      const people = new Map<string, StorageUsageLine>();
      for (const r of rows<{ who: string | null; n: number | null; c: number }>(
        app,
        `SELECT who, SUM(n) AS n, SUM(c) AS c FROM (
           SELECT uploaded_by AS who, SUM(size) AS n, COUNT(*) AS c FROM attachments GROUP BY uploaded_by
           UNION ALL
           SELECT uploaded_by AS who, SUM(COALESCE(bytes, 0)) AS n, COUNT(*) AS c FROM photos GROUP BY uploaded_by
         ) GROUP BY who`,
      )) {
        add(people, r.who, null, Number(r.n ?? 0), r.c);
      }
      const deleted = heldBytes();
      const fraction = quota ? used / quota : null;
      const biggest = (a: StorageUsageLine, b: StorageUsageLine) => b.bytes - a.bytes || b.files - a.files;
      return {
        quotaBytes: quota,
        operatorQuotaBytes: operatorQuotaBytes(),
        usedBytes: used,
        deletedBytes: deleted,
        fraction,
        warning: fraction !== null && fraction >= WARN_AT,
        full: fraction !== null && fraction >= 1,
        byArea: [...areas.values()].sort(biggest),
        byMember: [...people.values()].sort(biggest),
        maxFileBytes: MAX_FILE_BYTES,
      };
    },
    check(adding) {
      const quota = read();
      if (quota === null) return;
      const used = usedBytes();
      if (used + Math.max(0, adding) <= quota) return;
      const room = Math.max(0, quota - used);
      throw httpError(
        409,
        'storage_full',
        room > 0
          ? `There isn't room for that: the family has ${formatBytes(room)} left of its ${formatBytes(quota)} storage. Delete some old files or photos, or ask an admin to raise the limit in Settings → Storage.`
          : `The family's storage is full (${formatBytes(quota)}). Delete some old files or photos, or ask an admin to raise the limit in Settings → Storage.`,
      );
    },
    arriving() {
      let pool = arrivingNow.get(app.db);
      if (!pool) arrivingNow.set(app.db, (pool = { bytes: 0 }));
      const limit = read();
      const ceiling = limit === null ? Infinity : Math.max(0, limit - usedBytes()) + ARRIVING_SPARE_BYTES;
      let mine = 0;
      const add = (bytes: number) => {
        mine += bytes;
        pool.bytes += bytes;
      };
      return {
        take(bytes) {
          add(bytes);
          if (pool.bytes > ceiling) self.check(pool.bytes);
        },
        drop: (bytes) => add(-bytes),
        end: () => add(-mine),
      };
    },
    afterUpload() {
      const quota = read();
      if (quota === null) return;
      const used = usedBytes();
      if (used < quota * WARN_AT) return;
      const admins = app
        .listMembers()
        .filter((m) => m.role === 'admin')
        .map((m) => m.id);
      if (!admins.length) return;
      void app.services.notify
        ?.send({
          kind: 'system',
          title: 'Storage nearly full',
          body: `Homewick has used ${formatBytes(used)} of the family's ${formatBytes(quota)}. Have a look in Settings → Storage.`,
          url: '/settings/storage',
          memberIds: admins,
          // Once for each limit: raising it (or setting it again) can warn again later.
          dedupeKey: `storage-warning-${quota}`,
          // Ends once the house is below the warning level again (see the handler in index.ts).
          about: { type: 'storage', id: 'quota' },
        })
        .catch((err: unknown) => app.log.error({ err }, 'storage: could not send the warning'));
    },
  };
  return self;
}
