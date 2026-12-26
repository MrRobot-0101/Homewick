/**
 * Admin tools: built-in backups and restoration tests, the household export, and the guided
 * "finish setting up" steps. (Integration health lives in household.ts: `IntegrationHealth`.)
 */
import type { ID, IsoDateTime } from './index.js';

/* ───────────── Backups ───────────── */

/** `verified` is the only state that counts as a good backup: it was re-opened and checked after it was written. */
export type BackupState = 'running' | 'verified' | 'failed';
/** `pre-upgrade`: made by Homewick itself as it started a newer version, before it updated the database. */
export type BackupKind = 'nightly' | 'manual' | 'pre-upgrade';

export interface BackupRun {
  id: ID;
  kind: BackupKind;
  state: BackupState;
  startedAt: IsoDateTime;
  finishedAt: IsoDateTime | null;
  /** Folder name inside the backup folder (null when it failed before one was kept). */
  name: string | null;
  sizeBytes: number;
  fileCount: number;
  /** Plain words: what went wrong, or what was checked. */
  message: string | null;
  /** Still on disk (retention may have removed it since). */
  onDisk: boolean;
  /** Kept as one of the weekly copies by the retention rules. */
  weekly: boolean;
  /** What it is for, in plain words, when it is not an ordinary backup: "Before updating to 0.5". */
  label?: string | null;
  /**
   * `yes`: protected with the passphrase in use now. `earlier`: protected with one that has since been changed or
   * switched off, so only that passphrase or its recovery key opens it. `no` (or not there): an ordinary backup.
   */
  protection?: 'no' | 'yes' | 'earlier';
}

export interface RestoreTest {
  id: ID;
  /** The backup it restored. */
  backupName: string;
  state: 'running' | 'passed' | 'failed';
  startedAt: IsoDateTime;
  finishedAt: IsoDateTime | null;
  message: string | null;
}

export interface BackupSettings {
  /** Built-in nightly backup switched on. */
  enabled: boolean;
  /** Household-local time the nightly backup runs after, "HH:mm". */
  time: string;
  keepNightly: number;
  keepWeekly: number;
}

export interface BackupOverview {
  settings: BackupSettings;
  /** Where backups are written (BACKUP_DIR). */
  folder: string;
  /** True when the backup folder is on the same disk as the data (a separate disk or volume is safer). */
  sameDiskAsData: boolean | null;
  /** Free space where backups are written, when it can be measured. */
  freeBytes: number | null;
  /** ok = a verified backup in the last ~36 hours and a passed restoration test in the last 8 days. */
  health: 'ok' | 'warning' | 'error' | 'off';
  healthMessage: string;
  lastVerified: BackupRun | null;
  lastAttempt: BackupRun | null;
  lastRestoreTest: RestoreTest | null;
  lastPassedRestoreTest: RestoreTest | null;
  /** `restore`: Homewick Cloud is about to restart to restore a backup. */
  running: 'backup' | 'restore-test' | 'restore' | null;
  /** Backups currently kept on disk, newest first. */
  kept: BackupRun[];
  totalBytes: number;
  /** What each backup holds. */
  included: { what: string; detail: string }[];
  /** Homewick Cloud: backups are run by Homewick Cloud and can be restored here. Null when self-hosted. */
  managed: ManagedBackups | null;
  /** Self-hosted: whether new backups are protected with a passphrase, and since when. Null on Homewick Cloud. */
  protection?: { on: boolean; since: IsoDateTime | null } | null;
  /** Self-hosted: restoring one of these backups. Null on Homewick Cloud and the demo; missing from an older server. */
  homeRestore?: HomeRestore | null;
}

/** The shortest passphrase that protects a backup, in characters. */
export const BACKUP_PASSPHRASE_MIN = 12;
export const BACKUP_PASSPHRASE_MAX = 200;

/** Why this can't be a backup's passphrase, in plain words, or null when it can. */
export function backupPassphraseProblem(passphrase: string): string | null {
  const p = passphrase.trim();
  if (p.length < BACKUP_PASSPHRASE_MIN) return `Use at least ${BACKUP_PASSPHRASE_MIN} characters. Four or five words nobody would guess work well.`;
  if (p.length > BACKUP_PASSPHRASE_MAX) return `Use ${BACKUP_PASSPHRASE_MAX} characters or fewer.`;
  // Whoever finds the disk can try as many guesses as they like: numbers alone, or a few letters over and over, fall quickly.
  if (/^[\d\s]+$/.test(p)) return 'Use words as well as numbers.';
  if (new Set(p.toLowerCase()).size < 5) return 'That is too easy to guess. Use four or five different words.';
  return null;
}

/** `POST /api/admin/backups/protection`: protect new backups with this passphrase. Confirmed with the admin's PIN. */
export interface BackupProtectionInput {
  passphrase: string;
  parentPin?: string;
}
/** The recovery key is in this answer only: Homewick does not keep it. */
export interface BackupProtectionSet {
  recoveryKey: string;
  overview: BackupOverview;
}

/** A restore of a household from one of its local backups, from Settings → Backups. */
export interface BackupRestore {
  id: ID;
  backupName: string;
  /** pending: Homewick is restarting to restore it. */
  state: 'pending' | 'restored' | 'failed';
  requestedAt: IsoDateTime;
  /** Who asked for it (name). */
  requestedBy: string;
  finishedAt: IsoDateTime | null;
  message: string | null;
}

export interface ManagedBackups {
  /** The backup storage allowance for this household, when the host set one. */
  quotaBytes: number | null;
  /** Days of daily backups kept. With an allowance, an older one may go sooner to make room. */
  keepDays: number;
  /** Backups started by hand allowed in any 24 hours, and how many were. */
  manualPerDay: number;
  manualUsed: number;
  /** Whether an admin can restore from here (the host has switched it on); otherwise support restores. */
  restoreAvailable: boolean;
  /** Restores allowed in any 24 hours, and how many were requested. */
  restoresPerDay: number;
  restoresUsed: number;
  /** A restore waiting for Homewick to restart. */
  pendingRestore: BackupRestore | null;
  /** The most recent restore, whatever became of it. */
  lastRestore: BackupRestore | null;
}

/** Restoring on a self-hosted server (HOMEWICK_RESTORE_IN_APP). */
export interface HomeRestore extends Pick<ManagedBackups, 'restoreAvailable' | 'restoresPerDay' | 'restoresUsed' | 'pendingRestore' | 'lastRestore'> {
  /** Days the data a restore replaces is kept. */
  keepDays: number;
  /** The commands that restore on the server instead, with `{backup}` where the backup's name goes. */
  command: string;
}

/** `POST /api/admin/backups/restore` (where restoreAvailable): the admin's PIN confirms it. */
export interface BackupRestoreInput {
  name: string;
  parentPin: string;
  /** Needed for a protected backup: its passphrase or its recovery key. `400 passphrase_required` without one, `403 wrong_passphrase` with another. */
  passphrase?: string;
}

/** `parentPin`: the admin's own PIN, needed when `enabled` turns nightly backups off. */
export type BackupSettingsInput = Partial<BackupSettings> & { parentPin?: string };

/* ───────────── Updates ───────────── */

/**
 * The one-time "Updated to 0.5" notice admins see on Today after the server starts a newer version.
 * `GET /api/admin/update-notice` answers `{ notice }`, null when there is nothing to say (or this admin has
 * closed it); `POST /api/admin/update-notice/dismiss` closes it for the admin who asks.
 */
export interface UpdateNotice {
  /** The version now running, as people say it: "0.5". */
  version: string;
  /** The version the household ran before, when it is known ("0.4"). */
  from: string | null;
  updatedAt: IsoDateTime;
  /** The backup Homewick made before it updated the database, if it made one (a folder in Settings → Backups). */
  backupName: string | null;
  /** Where to read what changed. */
  notesUrl: string;
}

/**
 * Looking for a newer version of Homewick: off until an admin says yes, never on Homewick Cloud or in the demo.
 * `GET /api/admin/update-check`; `PATCH` with `{ enabled }` answers the question or changes the setting;
 * `POST /api/admin/update-check/close` with `{ version }` closes the card for the admin who asks.
 */
export interface UpdateCheckStatus {
  /** False on Homewick Cloud and in the demo: nothing is asked or shown. */
  available: boolean;
  enabled: boolean;
  /** Nobody has answered yet: ask once, on Today. */
  offer: boolean;
  /** The version this server runs. */
  running: string;
  /** When the version file was last read successfully. */
  checkedAt: IsoDateTime | null;
  /** The last try got no usable answer. */
  failed: boolean;
  /** A newer version than the one running, if there is one. */
  update: AvailableUpdate | null;
  /** This admin has closed the card for that version. */
  closed: boolean;
}

export interface AvailableUpdate {
  version: string;
  /** Whether updating brings a security fix. `unknown`: the website does not say. */
  security: 'yes' | 'no' | 'unknown';
  /** What changed, in the website's words. Plain text from outside: never treat it as markup or a link. */
  summary: string | null;
  /** Where to read what changed, and how to update. */
  notesUrl: string;
  guideUrl: string;
  /** The command to run on the server; null when it does not run from the Docker image (see the guide). */
  command: string | null;
}

/* ───────────── Household export ───────────── */

export interface ExportSummary {
  /** One CSV each, plus everything in household.json. */
  tables: { file: string; label: string; rows: number }[];
  photos: { count: number; bytes: number };
  documents: { count: number; bytes: number };
}

/* ───────────── Guided setup ───────────── */

export type OnboardingStepId = 'household' | 'family' | 'permissions' | 'property' | 'vehicles' | 'pets' | 'dietary' | 'ember' | 'integrations' | 'areas';

export interface OnboardingStep {
  id: OnboardingStepId;
  state: 'todo' | 'done' | 'skipped';
  /** A hint that the household already has something here (e.g. a vehicle has been added). */
  hasData: boolean;
}

/** The short checklist on Today after first-run setup, in the order it is shown. */
export type SetupItemId = 'home' | 'bins' | 'family' | 'https' | 'install' | 'notifications' | 'display';

export interface SetupItem {
  id: SetupItemId;
  /**
   * `done` is read from what is really there (a skipped item that has since been done says done).
   * `https` is never `done`: only the browser knows whether its own address is secure, so it leaves the item out there.
   */
  state: 'todo' | 'done' | 'skipped';
}

export interface OnboardingState {
  steps: OnboardingStep[];
  /** The step to pick up from: the first one still to do, or null when every step is done or skipped. */
  current: OnboardingStepId | null;
  /** The "Finish setting up" card was dismissed or every step is done. */
  finished: boolean;
  dismissed: boolean;
  /** The checklist on Today. Null once it is finished or hidden, and for a household set up before it existed. */
  checklist: SetupItem[] | null;
  updatedAt: IsoDateTime | null;
}

export interface OnboardingUpdate {
  step?: OnboardingStepId;
  state?: 'todo' | 'done' | 'skipped';
  dismissed?: boolean;
  /** The checklist: skip an item, or put it back. */
  item?: SetupItemId;
  itemState?: 'todo' | 'skipped';
  /** The person asking has Homewick open as an installed app on their phone. */
  installed?: true;
}
