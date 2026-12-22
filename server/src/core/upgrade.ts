/**
 * Updating by pulling a new image: what the server does as it starts, before any migration runs.
 *
 * `docker compose pull && docker compose up -d` is the whole update (docs/INSTALL.md, "Updating"). The data
 * safety lives here, so it holds however Homewick was started:
 *
 *   1. Which version last ran on this database? It is kept under `app-version` in `backup_settings` (a key/value
 *      table every database has had since 0.3; no schema change). A database without it was last run by 0.4 or
 *      earlier.
 *   2. Before migrating, if the database was last run by an OLDER version (or by an unknown one and there are
 *      migrations to apply), make a `pre-upgrade` backup with the built-in backup machinery, verify it exactly
 *      as the nightly backups are verified, and label it "Before updating to 0.5". If it cannot be made, stop
 *      (UpgradeRefused; index.ts exits with 1) without touching the data. Docker restarts the container, so it
 *      tries again; the household can go back to the previous version meanwhile.
 *   3. A database last run by a NEWER version is refused, never opened silently: an older version cannot know
 *      what the newer one's migrations changed, and would write to tables and columns it does not understand.
 *      The message names the backup made before that update and how to restore it.
 *      HOMEWICK_ALLOW_DOWNGRADE=1 starts anyway, for someone who knows better.
 *   4. After the migrations, record the version (and the backup) so admins get a one-time "Updated to 0.5"
 *      notice on Today, which says when a backup was made first.
 *
 * Going back to the previous version: pin its image (HOMEWICK_TAG=0.4 in .env) and restore the backup made
 * before the update, as docs/INSTALL.md describes.
 */
import type Database from 'better-sqlite3';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { UpdateNotice } from '@homewick/shared';
import { appVersion, backupStamp, makeVerifiedBackup, type VerifiedBackup } from './backup.js';
import { readProtection, type Protection } from './backup-protection.js';
import type { Migration } from './types.js';
import { httpError, newId, nowIso } from './util.js';
import { envValue } from './env.js';

/** The `backup_settings` key that holds the VersionRecord. */
export const VERSION_KEY = 'app-version';

/** What happened in each release, by version ("0.5"). */
export const RELEASE_NOTES_URL = 'https://github.com/MrRobot-0101/Homewick/blob/v{version}/CHANGELOG.md#{anchor}';

/** The changelog the demo links to (the same one). */
export const PUBLIC_RELEASE_NOTES_URL = 'https://github.com/MrRobot-0101/Homewick/blob/v{version}/CHANGELOG.md#{anchor}';

/** The notes for one version ("0.6"): "## 0.6" is #06 on GitHub. */
export function releaseNotesUrl(version: string, env: NodeJS.ProcessEnv = process.env): string {
  return (envValue('HOMEWICK_DEMO', env) === '1' ? PUBLIC_RELEASE_NOTES_URL : RELEASE_NOTES_URL).replace('{version}', version).replace('{anchor}', version.replace(/\./g, ''));
}

/** How long the "Updated to …" notice stays on Today for an admin who has not closed it. */
const NOTICE_DAYS = 30;

export interface VersionRecord {
  /** The version that last started on this database, as package.json says it: "0.5.0". */
  version: string;
  /** The version before it: null on a new household, "unknown" when it was 0.4 or earlier (nothing was recorded). */
  previous: string | null;
  /** When `version` first started on this database. */
  updatedAt: string;
  /** The backup made before updating to `version`, if one was. */
  backup: string | null;
  /** Admins who have closed the "Updated to …" notice. */
  seenBy: string[];
}

/** A pre-release suffix, "-rc.2": alpha < beta < rc, then by number (the same order as scripts/release-tags.mjs). */
const PRERELEASE_SUFFIX = /^(.*)-(alpha|beta|rc)\.([1-9]\d*)$/;
const PRERELEASE_RANK: Record<string, number> = { alpha: 0, beta: 1, rc: 2 };

/** "0.5.0" → [0, 5, 0]; a pre-release such as "1.0.0-rc.1" gives its numbers too ([1, 0, 0]); anything else → null. */
export function parseVersion(v: string | null | undefined): number[] | null {
  if (!v) return null;
  const core = PRERELEASE_SUFFIX.exec(v.trim())?.[1] ?? v.trim();
  if (!/^\d+(\.\d+)*$/.test(core)) return null;
  return core.split('.').map(Number);
}

/** [rank, number] for "1.0.0-rc.1"; null for a stable version. Only call it on something parseVersion accepts. */
function prereleaseOf(v: string): [number, number] | null {
  const m = PRERELEASE_SUFFIX.exec(v.trim());
  return m ? [PRERELEASE_RANK[m[2]!]!, Number(m[3])] : null;
}

/**
 * Negative, zero or positive as `a` is older than, the same as or newer than `b`; null when either is not a version.
 * A pre-release is older than the release it leads up to (1.0.0-rc.1 < 1.0.0) and newer than every earlier release.
 * So a household last run by 1.0.0-beta.1 is never silently opened by 0.9.8, and moving from a pre-release to the
 * stable release counts as an update (with the backup before it).
 */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): number | null {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  const pa = prereleaseOf(a!);
  const pb = prereleaseOf(b!);
  if (!pa && !pb) return 0;
  if (!pa) return 1;
  if (!pb) return -1;
  return pa[0] - pb[0] || pa[1] - pb[1];
}

/** As people say it: "0.5.0" → "0.5", "1.2.3" stays. */
export function shortVersion(v: string): string {
  return /^\d+\.\d+\.0$/.test(v) ? v.slice(0, -2) : v;
}

/** The stored record, or null when there is none (a new household, or one last run by 0.4 or earlier). Never throws. */
export function readVersionRecord(db: Database.Database): VersionRecord | null {
  try {
    const row = db.prepare('SELECT value FROM backup_settings WHERE key = ?').get(VERSION_KEY) as { value: string } | undefined;
    if (!row) return null;
    const v = JSON.parse(row.value) as Partial<VersionRecord>;
    if (typeof v.version !== 'string') return null;
    return {
      version: v.version,
      previous: typeof v.previous === 'string' ? v.previous : null,
      updatedAt: typeof v.updatedAt === 'string' ? v.updatedAt : '',
      backup: typeof v.backup === 'string' ? v.backup : null,
      seenBy: Array.isArray(v.seenBy) ? v.seenBy.filter((x): x is string => typeof x === 'string') : [],
    };
  } catch {
    return null; // no backup_settings table yet (before 0.3), or an unreadable value
  }
}

function writeVersionRecord(db: Database.Database, record: VersionRecord): void {
  db.prepare('INSERT INTO backup_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(VERSION_KEY, JSON.stringify(record));
}

/* ───────────────────────────── Before the migrations ───────────────────────────── */

export interface StartupPlan {
  /**
   * first-run: a new, empty database. same: the version that last ran. upgrade: an older version (or 0.4 and
   * earlier, which recorded none) last ran. downgrade: a newer version last ran. unversioned: this server
   * cannot tell its own version (package.json missing), so nothing is compared or recorded.
   */
  kind: 'first-run' | 'same' | 'upgrade' | 'downgrade' | 'unversioned';
  /** This server's version. */
  current: string;
  /** What the database says, if anything. */
  stored: VersionRecord | null;
  /** Migrations not yet applied to this database. */
  pending: string[];
  /** Make a pre-upgrade backup before migrating. */
  backup: boolean;
}

/** Decide what this start is. Reads only; safe on a database of any version. */
export function planStartup(db: Database.Database, migrations: Migration[], current: string = appVersion()): StartupPlan {
  const applied = new Set((db.prepare('SELECT id FROM _migrations').all() as { id: string }[]).map((r) => r.id));
  const pending = migrations.map((m) => m.id).filter((id) => !applied.has(id));
  const stored = readVersionRecord(db);
  const base = { current, stored, pending };
  if (applied.size === 0) return { ...base, kind: 'first-run', backup: false };
  if (!parseVersion(current)) return { ...base, kind: 'unversioned', backup: pending.length > 0 };
  if (!stored) return { ...base, kind: 'upgrade', backup: pending.length > 0 };
  const cmp = compareVersions(stored.version, current);
  if (cmp === null) return { ...base, kind: 'upgrade', backup: pending.length > 0 };
  if (cmp < 0) return { ...base, kind: 'upgrade', backup: true };
  if (cmp > 0) return { ...base, kind: 'downgrade', backup: false };
  return { ...base, kind: 'same', backup: false };
}

/** The server must not start: nothing was changed. index.ts prints the message and exits with 1. */
export class UpgradeRefused extends Error {
  readonly exitCode = 1;
  constructor(message: string) {
    super(message);
    this.name = 'UpgradeRefused';
  }
}

export interface PreparedStartup {
  plan: StartupPlan;
  /** The pre-upgrade backup, when one was made. */
  backup: (VerifiedBackup & { startedAt: string; finishedAt: string }) | null;
}

/** The household's time zone, read before any migration (for the backup folder's name). */
function householdTimezone(db: Database.Database): string {
  try {
    const row = db.prepare(`SELECT value FROM settings WHERE key = 'household'`).get() as { value: string } | undefined;
    const tz = row ? (JSON.parse(row.value) as { timezone?: unknown }).timezone : undefined;
    if (typeof tz === 'string' && tz) {
      new Intl.DateTimeFormat('en-GB', { timeZone: tz });
      return tz;
    }
  } catch {
    /* no settings yet, or not a zone this server knows */
  }
  return 'Europe/London';
}

const fromText = (stored: VersionRecord | null) => (stored ? shortVersion(stored.version) : 'an earlier version');

/**
 * Run before the migrations. Makes and verifies the pre-upgrade backup when the plan needs one; throws
 * UpgradeRefused, leaving the database untouched, if it cannot be made or the database is newer than this server.
 */
export async function prepareStartup(opts: {
  db: Database.Database;
  dataDir: string;
  backupDir: string;
  migrations: Migration[];
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
  current?: string;
  allowDowngrade?: boolean;
  /** Homewick Cloud looks after its own backups: never protected with a passphrase. */
  cloud?: boolean;
  /** How to protect the backup made before an update. Left out: as the database itself says. */
  protection?: () => Protection | null;
}): Promise<PreparedStartup> {
  const { db, log } = opts;
  const plan = planStartup(db, opts.migrations, opts.current ?? appVersion());
  const to = shortVersion(plan.current);

  if (plan.kind === 'downgrade') {
    const newer = shortVersion(plan.stored!.version);
    if (opts.allowDowngrade) {
      log.warn(`This household's data was last used by Homewick ${newer}; starting Homewick ${to} on it anyway because HOMEWICK_ALLOW_DOWNGRADE=1.`);
      return { plan, backup: null };
    }
    const backup = plan.stored!.backup;
    throw new UpgradeRefused(
      [
        `Homewick ${to} has not started: this household's data was last used by Homewick ${newer}, which is newer.`,
        `An older version cannot safely use data a newer one has updated, so nothing was changed.`,
        `To carry on with ${newer}: remove HOMEWICK_TAG from .env (or set it to ${newer}), then  docker compose up -d`,
        backup
          ? `To go back to ${to} with the data as it was before the update, restore the backup ${backup} (in the backup folder, ${opts.backupDir}): see "Going back to the previous version" in docs/INSTALL.md.`
          : `To go back to ${to}, restore a backup made before the update to ${newer}: see "Going back to the previous version" in docs/INSTALL.md.`,
      ].join('\n'),
    );
  }

  if (!plan.backup) return { plan, backup: null };

  const label = plan.kind === 'unversioned' ? 'Before updating the database' : `Before updating to ${to}`;
  log.info(`Updating this household from ${fromText(plan.stored)} to Homewick ${to} (${plan.pending.length} database update${plan.pending.length === 1 ? '' : 's'}): making a verified backup first, in ${opts.backupDir}`);
  const startedAt = nowIso();
  let made: VerifiedBackup;
  try {
    made = await makeVerifiedBackup({
      db,
      dataDir: opts.dataDir,
      backupDir: opts.backupDir,
      kind: 'pre-upgrade',
      localStamp: backupStamp(householdTimezone(db)),
      label,
      protection: opts.cloud ? null : opts.protection ? opts.protection() : readProtection(db),
    });
  } catch (err) {
    const reason = ((err as Error).message || 'the backup failed').slice(0, 300);
    throw new UpgradeRefused(
      [
        `Homewick ${to} has not started: it could not make the backup it takes before updating this household's data from ${fromText(plan.stored)}, so the data was not changed.`,
        `Why: ${reason}`,
        reason.includes('integrity check')
          ? `The household's database is probably damaged: see "If the database fails its check" in docs/BACKUP.md, which says how to mend it. Then start Homewick again.`
          : `Fix that (for example, free some space in the backup folder, ${opts.backupDir}) and start Homewick again, or go back to the version you had: see "Updating" in docs/INSTALL.md.`,
      ].join('\n'),
    );
  }
  const backup = { ...made, startedAt, finishedAt: nowIso() };
  log.info(`${label}: backup ${made.manifest.name} made and verified (${made.checked.tables} tables, ${made.checked.files} files). Updating the database now.`);
  return { plan, backup };
}

/* ───────────────────────────── After the migrations ───────────────────────────── */

/** Record this start: the version (on a new household or an update) and the pre-upgrade backup in the backups list. */
export function recordStartup(db: Database.Database, prepared: PreparedStartup): void {
  const { plan, backup } = prepared;
  if (backup) {
    const m = backup.manifest;
    db.prepare(
      `INSERT INTO backup_runs (id, kind, state, started_at, finished_at, name, size_bytes, file_count, message) VALUES (?, 'pre-upgrade', 'verified', ?, ?, ?, ?, ?, ?)`,
    ).run(newId(), backup.startedAt, backup.finishedAt, m.name, m.totals.bytes, m.totals.files, `${m.label ?? 'Before updating'}. ${backup.message}`);
  }
  if (plan.kind === 'first-run' || plan.kind === 'upgrade') {
    writeVersionRecord(db, {
      version: plan.current,
      previous: plan.kind === 'first-run' ? null : (plan.stored?.version ?? 'unknown'),
      updatedAt: nowIso(),
      backup: backup?.manifest.name ?? null,
      seenBy: [],
    });
  }
}

/* ───────────────────────────── The notice ───────────────────────────── */

/** What an admin is told after an update, or null. */
export function updateNotice(record: VersionRecord | null, memberId: string | null, now: Date = new Date()): UpdateNotice | null {
  if (!record || record.previous === null || !memberId || record.seenBy.includes(memberId)) return null;
  if (record.previous !== 'unknown' && (compareVersions(record.previous, record.version) ?? 0) >= 0) return null;
  if (record.updatedAt && now.getTime() - Date.parse(record.updatedAt) > NOTICE_DAYS * 86_400_000) return null;
  const version = shortVersion(record.version);
  return {
    version,
    from: record.previous === 'unknown' ? null : shortVersion(record.previous),
    updatedAt: record.updatedAt,
    backupName: record.backup,
    notesUrl: releaseNotesUrl(version),
  };
}

export function registerUpdateNotice(app: FastifyInstance): void {
  app.get('/api/admin/update-notice', { config: { admin: true } }, async (req): Promise<{ notice: UpdateNotice | null }> => ({
    notice: updateNotice(readVersionRecord(app.db), req.auth?.memberId ?? null),
  }));

  /** Close the notice for the admin who asks (each admin sees it once). */
  app.post('/api/admin/update-notice/dismiss', { config: { admin: true } }, async (req): Promise<{ notice: UpdateNotice | null }> => {
    const memberId = req.auth?.memberId;
    if (!memberId) throw httpError(403, 'forbidden', 'Only a family member can close this');
    const record = readVersionRecord(app.db);
    if (record && !record.seenBy.includes(memberId)) {
      writeVersionRecord(app.db, { ...record, seenBy: [...record.seenBy, memberId] });
      app.bus.publish('settings');
    }
    return { notice: null };
  });
}
