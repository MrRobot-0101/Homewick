/**
 * The entitlement service: the one place that decides which edition this household has and what it includes.
 * Everything else asks it (`app.entitlements`): the route gate, background jobs, Ember, wall displays and the
 * Settings → Licence page.
 *
 * Where the answer comes from, in order:
 *   1. Demo mode (HOMEWICK_DEMO=1): the synthetic showcase household has every feature. Demo mode refuses any
 *      data folder that is not an empty or demo folder (core/demo.ts), so it can never unlock a real household.
 *   2. A stored signed licence, verified again every time the state is worked out (at start, on import, and
 *      each minute so a trial ends on time). A Homewick Cloud licence (managed hosting only, bound to this
 *      installation, renewed each billing period, with a grace period) wins, then permanent Plus, then a trial.
 *   3. The transition period for households that already used these features before licensing existed.
 *   4. Otherwise Homewick Free.
 *
 * No database flag is ever proof of Plus: only a licence that verifies against a trusted key is. Nothing here
 * talks to the licensing service; Plus keeps working with no connection at all.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import {
  EDITIONS,
  FEATURE_INFO,
  FREE_LIMITS,
  PLUS_FEATURES,
  PLUS_LIMITS,
  isFeatureId,
  type Edition,
  type EditionLimits,
  type FeatureAccess,
  type FeatureId,
  type CloudLicenceState,
  type LicenceDetails,
  type LicenceProblem,
  type LicenceSummary,
  type PlusRequiredDetails,
} from '@homewick/shared';
import type { Migration } from '../types.js';
import { HttpError } from '../util.js';
import { resolveTrust, trustedKeys, type LicenceTrust, type TrustedKey } from './keys.js';
import { CLOUD_GRACE_SECONDS, LicenceError, MAX_TOKEN_LENGTH, inspectLicence, normaliseToken, problemMessage, verifyLicence, type VerifiedLicence } from './verify.js';

export const PORTAL_ORIGIN = 'https://licence.homewick.app';

/**
 * Households that were using Homewick before licensing keep every feature during a transition period, so an
 * update never quietly takes anything away. The end date is a release decision (docs/licensing/migration.md):
 * null = not set yet, pending the owner's approval. Each household is offered a signed permanent Plus licence
 * through the licensing service during the transition (its existing "Grant permanent Plus" action).
 */
export const TRANSITION_ENDS: string | null = null;

/**
 * Only households set up before licensing was released qualify for the transition. Evidence is the household's
 * own data (when its first member was added), recorded once when this update first runs, so installing an old
 * version today and then updating does not qualify. No telemetry: nothing leaves the server.
 * The owner set this to 10 December 2026, 00:00 UTC.
 */
export const LEGACY_CUTOFF = '2026-12-10T00:00:00.000Z';

/** Admins hear this many days before the transition ends (only once TRANSITION_ENDS is set, at least 30 days ahead). */
export const TRANSITION_NOTICE_DAYS = [30, 7, 1];

/** Is this household's first member older than the cutoff? (A malformed date never qualifies.) */
export function qualifiesForTransition(firstMemberAt: string | null, cutoff: string = LEGACY_CUTOFF): boolean {
  if (!firstMemberAt) return false;
  const t = Date.parse(firstMemberAt.includes('T') ? firstMemberAt : `${firstMemberAt.replace(' ', 'T')}Z`);
  return Number.isFinite(t) && t < Date.parse(cutoff);
}

/** A clock set back by up to this much (an ordinary correction) changes nothing; further back cannot extend a trial. */
const ROLLBACK_TOLERANCE_S = 48 * 3600;
/** While running, a forward jump bigger than the time that really passed plus this is not trusted as the new high-water mark. */
const JUMP_TOLERANCE_S = 6 * 3600;

export const licensingMigrations: Migration[] = [
  {
    // Signed licences exactly as issued, never edited. A household that already had members when this
    // update ran is marked as existing, with when its first member joined (the transition checks that against
    // LEGACY_CUTOFF); a new installation runs this before anyone joins, so it records nothing.
    id: 'core-licensing-001',
    sql: `
      CREATE TABLE licence_tokens (
        jti TEXT PRIMARY KEY,
        token TEXT NOT NULL,
        edition TEXT NOT NULL,
        imported_at TEXT NOT NULL,
        imported_by TEXT,
        removed_at TEXT
      );
      CREATE TABLE licence_state (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT INTO licence_state (key, value) SELECT 'existing_household_at', datetime('now') WHERE EXISTS (SELECT 1 FROM members);
      INSERT INTO licence_state (key, value) SELECT 'first_member_at', MIN(created_at) FROM members HAVING COUNT(*) > 0 AND MIN(created_at) IS NOT NULL;
    `,
  },
];

export interface EntitlementState {
  edition: Edition;
  /** The licence giving Plus or the trial now, if any. */
  licence: (VerifiedLicence & { importedAt: string }) | null;
  /** A stored licence that no longer gives anything, and why. */
  lapsed: { licence: VerifiedLicence; problem: LicenceProblem } | null;
  transition: { endsAt: string | null } | null;
}

export interface EntitlementService {
  /** The current edition. */
  edition(): Edition;
  /** Whether a Plus capability is fully available. Unknown names are never available. */
  has(feature: string): boolean;
  /** full, readOnly (existing records can be read and exported) or none. */
  access(feature: string): FeatureAccess;
  /** Throws a 403 `plus_required` unless the capability is fully available. */
  require(feature: FeatureId): void;
  limits(): EditionLimits;
  /** Trial expiry, when a trial is what gives Plus now. */
  trial(): { expiresAt: string; daysLeft: number } | null;
  /** Read-only access to a downgraded capability's existing records. */
  isReadOnly(feature: string): boolean;
  state(): EntitlementState;
  installationId(): string;
  /** Verify and keep a licence. Never replaces a better licence with a worse one; an invalid one changes nothing. */
  importLicence(text: string, memberId: string | null): { message: string };
  /** The signed text of the licence in use (for download), or null. */
  licenceText(): string | null;
  /** Forget the stored licences (moving Plus to another server). Household data is untouched. */
  removeLicences(): void;
  primaryDisplayId(): string | null;
  setPrimaryDisplay(id: string): void;
  /** Work the state out again (at start, after an import, and each minute). Returns true if it changed. */
  refresh(): boolean;
  onChange(listener: () => void): void;
  summary(viewer: { role: string; memberId: string | null; displayId?: string | null }): LicenceSummary;
  trustedKeyIds(): string[];
  /** The trust in use, and why a staging request was refused (logged at start-up). */
  trust(): { trust: LicenceTrust; refused?: string };
  /** Homewick Cloud only (null when self-hosted): the managed licence's state, as the status file reports it. */
  cloud(): CloudLicenceState | null;
}

/** The Cloud engine's side of a managed household (config `cloud`). */
export interface CloudOptions {
  installationId: string;
  licenceFile: string;
  statusFile: string;
  /** Whether first-run setup asks for a setup code (HOMEWICK_SETUP_TOKEN); reported to the Cloud engine. */
  setupCodeRequired?: boolean;
  /**
   * HOMEWICK_CLOUD_RESTORE=1: the host restarts Homewick when it exits with code 75 and keeps BACKUP_DIR on the
   * household's volume, so an admin can restore a local backup from Settings. Off: Settings does not offer it.
   */
  restore?: boolean;
}

/** Whether the household has been set up yet: only that it has, never who or what is in it. */
function householdInitialised(db: Database.Database): boolean {
  try {
    return ((db.prepare('SELECT COUNT(*) AS n FROM members').get() as { n: number }).n ?? 0) > 0;
  } catch {
    return false;
  }
}

/** A 403 for something this edition does not include. */
export function plusRequired(feature: FeatureId, readOnly: boolean): HttpError {
  const info = FEATURE_INFO[feature];
  const details: PlusRequiredDetails = { feature, featureName: info.name, readOnly };
  // "Name: part of Homewick Plus." reads right whether the name is one thing or several ("Local events and offers").
  const message = readOnly
    ? `${info.name}: part of Homewick Plus. Your existing records are kept and you can still view and export them.`
    : `${info.name}: part of Homewick Plus.`;
  return new HttpError(403, 'plus_required', message, details as unknown as Record<string, unknown>);
}

const FULL_EDITIONS: ReadonlySet<Edition> = new Set(['trial', 'plus', 'cloud', 'transition', 'demo']);

export function createEntitlements(
  db: Database.Database,
  opts: {
    demo: boolean;
    trust: LicenceTrust;
    testKeys?: readonly TrustedKey[];
    clock?: () => number;
    /** Tests only: stand-ins for process.env.NODE_ENV and the private staging keys file. */
    nodeEnv?: string;
    stagingKeys?: readonly TrustedKey[];
    /** Tests only: stand-ins for TRANSITION_ENDS and LEGACY_CUTOFF. */
    transitionEnds?: string | null;
    legacyCutoff?: string;
    /** Homewick Cloud (managed hosting): the engine's installation ID, licence file and status file. */
    cloud?: CloudOptions | null;
    /** Where problems that do not stop anything are reported (the server log). */
    warn?: (message: string) => void;
  },
): EntitlementService {
  const cloud = opts.cloud ?? null;
  const warn = opts.warn ?? (() => {});
  const transitionEnds = opts.transitionEnds !== undefined ? opts.transitionEnds : TRANSITION_ENDS;
  const cutoff = opts.legacyCutoff ?? LEGACY_CUTOFF;
  const resolved = resolveTrust(opts.trust, 'nodeEnv' in opts ? opts.nodeEnv : process.env.NODE_ENV, opts.stagingKeys);
  const keys = trustedKeys(resolved.keys, resolved.trust, opts.testKeys);
  const wallClock = opts.clock ?? (() => Math.floor(Date.now() / 1000));
  const listeners: (() => void)[] = [];

  const getState = db.prepare('SELECT value FROM licence_state WHERE key = ?');
  const putState = db.prepare('INSERT INTO licence_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const stateValue = (key: string): string | null => (getState.get(key) as { value: string } | undefined)?.value ?? null;

  // This installation's ID: made once, kept in the database (so it moves with a backup restored elsewhere).
  // In Homewick Cloud the engine names it (its Cloud licences are issued for that ID), and that name wins.
  let installation = stateValue('installation_id');
  if (cloud && installation !== cloud.installationId) {
    if (installation) warn(`Homewick Cloud: installation ID ${installation} replaced by the Cloud engine's ${cloud.installationId}.`);
    installation = cloud.installationId;
    putState.run('installation_id', installation);
  }
  if (!installation) {
    installation = randomUUID();
    putState.run('installation_id', installation);
  }
  const installationId = installation;

  /* Clock: the latest time this server has seen. A trial cannot be stretched by setting the clock back. */
  let highWater = Number(stateValue('clock_high_water') ?? 0);
  let storedHighWater = highWater;
  const HIGH_WATER_WRITE_S = 10 * 60;
  let lastSeen = { wall: wallClock(), mono: performance.now() };
  const observe = () => {
    const now = wallClock();
    const mono = performance.now();
    const elapsed = (mono - lastSeen.mono) / 1000;
    // At start any time is taken; while running, a jump far beyond the time that passed is not (a wrong clock
    // put right a minute later must not end a trial early).
    const plausible = highWater === 0 || now - lastSeen.wall <= elapsed + JUMP_TOLERANCE_S;
    if (plausible && now > highWater) {
      highWater = now;
      // Kept in memory as it moves; written down every few minutes, not every time it is read (a write a minute,
      // for ever, on an SD card). A restart loses at most that much, far less than the tolerance for clock jumps.
      if (highWater - storedHighWater >= HIGH_WATER_WRITE_S) {
        putState.run('clock_high_water', String(highWater));
        storedHighWater = highWater;
      }
    }
    lastSeen = { wall: now, mono };
    return now;
  };
  /** The time trials are judged by: now, unless the clock has gone back further than an ordinary correction. */
  const trialNow = (now: number) => Math.max(now, highWater - ROLLBACK_TOLERANCE_S);

  const rows = () =>
    db.prepare('SELECT jti, token, edition, imported_at FROM licence_tokens WHERE removed_at IS NULL ORDER BY imported_at DESC').all() as {
      jti: string;
      token: string;
      edition: string;
      imported_at: string;
    }[];

  function evaluate(): EntitlementState {
    const now = trialNow(observe());
    let plus: EntitlementState['licence'] = null;
    let trial: EntitlementState['licence'] = null;
    let managed: EntitlementState['licence'] = null;
    let lapsed: EntitlementState['lapsed'] = null;
    for (const r of rows()) {
      try {
        const { licence, problem } = inspectLicence(r.token, keys, installationId, now);
        // A Cloud licence means something only on a Cloud household (and only Cloud licences do there).
        if ((licence.claims.edition === 'cloud') !== (cloud !== null)) continue;
        if (problem) {
          lapsed ??= { licence, problem };
          continue;
        }
        const withDate = { ...licence, importedAt: r.imported_at };
        if (licence.claims.edition === 'cloud') {
          if (!managed || (managed.claims.edition === 'cloud' && licence.claims.exp > managed.claims.exp)) managed = withDate;
        } else if (licence.claims.edition === 'plus') plus ??= withDate;
        else if (!trial || (licence.claims.edition === 'trial' && trial.claims.edition === 'trial' && licence.claims.exp > trial.claims.exp)) trial = withDate;
      } catch {
        // A stored licence that no longer verifies (say, its key was withdrawn): it gives nothing and is kept.
      }
    }
    // Never on Homewick Cloud, where a household's edition comes from its Cloud licence alone.
    const transitionOpen =
      cloud === null &&
      stateValue('existing_household_at') !== null &&
      qualifiesForTransition(stateValue('first_member_at'), cutoff) &&
      (transitionEnds === null || Date.parse(transitionEnds) / 1000 > now);
    const transition = transitionOpen ? { endsAt: transitionEnds } : null;
    if (opts.demo) return { edition: 'demo', licence: null, lapsed: null, transition: null };
    if (managed) return { edition: 'cloud', licence: managed, lapsed: null, transition };
    if (plus) return { edition: 'plus', licence: plus, lapsed: null, transition };
    if (trial) return { edition: 'trial', licence: trial, lapsed: null, transition };
    if (transition) return { edition: 'transition', licence: null, lapsed, transition };
    return { edition: 'free', licence: null, lapsed, transition: null };
  }

  /* ── Homewick Cloud: the engine keeps the current signed licence in a file; Homewick adds it by itself. ── */
  let cloudFileText: string | null = null;
  let cloudFile: CloudLicenceState['lastFile'] = null;
  const isoAt = (seconds: number) => new Date(seconds * 1000).toISOString();

  function syncCloudFile(): void {
    if (!cloud) return;
    const at = isoAt(wallClock());
    let text: string;
    try {
      const st = fs.statSync(cloud.licenceFile);
      if (!st.isFile() || st.size > MAX_TOKEN_LENGTH * 2) {
        cloudFile = { ok: false, problem: 'malformed', message: 'The Cloud licence file is not a licence.', at };
        return;
      }
      text = normaliseToken(fs.readFileSync(cloud.licenceFile, 'utf8'));
    } catch (err) {
      const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
      cloudFile = { ok: false, problem: missing ? 'missing' : 'unreadable', message: missing ? 'No Cloud licence has been delivered yet.' : 'The Cloud licence file could not be read.', at };
      return;
    }
    // Unchanged and already added: nothing to do. A file that failed is tried again (the clock may have been wrong).
    if (text === cloudFileText && cloudFile?.ok) return;
    cloudFileText = text;
    try {
      const { message } = store(text, null);
      cloudFile = { ok: true, problem: null, message, at };
    } catch (err) {
      const problem = err instanceof LicenceError ? err.problem : 'invalid';
      cloudFile = { ok: false, problem, message: err instanceof Error ? err.message : 'This licence could not be added.', at };
      warn(`Homewick Cloud: the licence file was not added (${problem}).`);
    }
  }

  // A managed household picks up whatever the Cloud engine has delivered before anything asks.
  syncCloudFile();
  let current = evaluate();
  let evaluatedAt = wallClock();
  const inGrace = (s: EntitlementState, now: number) => s.licence?.claims.edition === 'cloud' && trialNow(now) >= s.licence.claims.exp;
  /** Whether that last working-out already saw the grace period. */
  let sawGrace = inGrace(current, evaluatedAt);
  const signature = (s: EntitlementState) =>
    `${s.edition}|${s.licence?.claims.jti ?? ''}|${s.lapsed?.problem ?? ''}|${s.transition ? 1 : 0}|${inGrace(s, wallClock()) ? 1 : 0}`;

  function cloudState(): CloudLicenceState | null {
    if (!cloud) return null;
    const l = current.licence;
    const now = trialNow(wallClock());
    if (l && l.claims.edition === 'cloud') {
      return {
        status: now >= l.claims.exp ? 'grace' : 'active',
        subscriptionId: l.claims.subscription_id,
        licenceId: l.claims.jti,
        expiresAt: isoAt(l.claims.exp),
        graceEndsAt: isoAt(l.claims.exp + CLOUD_GRACE_SECONDS),
        lastFile: cloudFile,
      };
    }
    const lapsedCloud = current.lapsed?.licence.claims.edition === 'cloud' ? current.lapsed.licence.claims : null;
    return {
      status: lapsedCloud ? 'lapsed' : 'missing',
      subscriptionId: lapsedCloud?.subscription_id ?? null,
      licenceId: lapsedCloud?.jti ?? null,
      expiresAt: lapsedCloud ? isoAt(lapsedCloud.exp) : null,
      graceEndsAt: lapsedCloud ? isoAt(lapsedCloud.exp + CLOUD_GRACE_SECONDS) : null,
      lastFile: cloudFile,
    };
  }

  /** The Cloud engine reads this to know a household's licence state (written atomically after every check). */
  function writeCloudStatus(): void {
    if (!cloud) return;
    const status = {
      schema: 1,
      installationId,
      edition: current.edition,
      cloud: cloudState(),
      setup: { initialised: householdInitialised(db), setupCodeRequired: cloud.setupCodeRequired ?? false },
      checkedAt: isoAt(wallClock()),
    };
    try {
      fs.mkdirSync(path.dirname(cloud.statusFile), { recursive: true });
      const tmp = `${cloud.statusFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o644 });
      fs.renameSync(tmp, cloud.statusFile);
    } catch {
      warn('Homewick Cloud: the licence status file could not be written.');
    }
  }

  writeCloudStatus();

  function refresh(): boolean {
    const before = signature(current);
    syncCloudFile();
    current = evaluate();
    evaluatedAt = wallClock();
    sawGrace = inGrace(current, evaluatedAt);
    writeCloudStatus();
    const changed = before !== signature(current);
    if (changed) for (const l of listeners) l();
    return changed;
  }

  /**
   * Worked out again when it may have changed: a licence reaching its end (for Cloud, the start of the grace period
   * and then the end of it), or after half a minute.
   */
  function fresh(): EntitlementState {
    const now = wallClock();
    const l = current.licence;
    const over =
      (l?.claims.edition === 'trial' && trialNow(now) >= l.claims.exp) ||
      (l?.claims.edition === 'cloud' && trialNow(now) >= l.claims.exp + CLOUD_GRACE_SECONDS);
    const graceBegan = !sawGrace && inGrace(current, now);
    if (over || graceBegan || now - evaluatedAt >= 30 || now < evaluatedAt) refresh();
    return current;
  }

  const full = () => FULL_EDITIONS.has(fresh().edition);

  function access(feature: string): FeatureAccess {
    if (!isFeatureId(feature)) return 'none';
    if (full()) return 'full';
    return FEATURE_INFO[feature].kind === 'records' ? 'readOnly' : 'none';
  }

  function trial() {
    const state = fresh();
    const l = state.licence;
    if (state.edition !== 'trial' || !l || l.claims.edition !== 'trial') return null;
    const now = trialNow(wallClock());
    return { expiresAt: new Date(l.claims.exp * 1000).toISOString(), daysLeft: Math.max(0, Math.ceil((l.claims.exp - now) / 86_400)) };
  }

  function details(l: VerifiedLicence, importedAt: string): LicenceDetails {
    return {
      edition: l.claims.edition,
      licenceId: l.claims.jti,
      entitlementId: l.claims.sub,
      keyId: l.kid,
      issuedAt: new Date(l.claims.iat * 1000).toISOString(),
      expiresAt: l.claims.edition === 'plus' ? null : new Date(l.claims.exp * 1000).toISOString(),
      importedAt,
    };
  }

  const displayIds = () => (db.prepare('SELECT id FROM display_links ORDER BY created_at, id').all() as { id: string }[]).map((r) => r.id);

  function primaryDisplayId(): string | null {
    const ids = displayIds();
    const chosen = stateValue('primary_display_id');
    if (chosen && ids.includes(chosen)) return chosen;
    return ids[0] ?? null;
  }

  /** Verify a licence in full and keep it. A licence that fails changes nothing at all. Does not re-evaluate. */
  function store(text: string, memberId: string | null): { edition: string; known: boolean; message: string } {
    const token = normaliseToken(String(text ?? ''));
    const now = trialNow(observe());
    const licence = verifyLicence(token, keys, installationId, now);
    const c = licence.claims;
    if (cloud && c.edition !== 'cloud') throw new LicenceError('unsupported', 'This household is on Homewick Cloud, where the licence is managed for you.');
    if (!cloud && c.edition === 'cloud') throw new LicenceError('unsupported', 'This is a Homewick Cloud licence. It works only in Homewick Cloud.');
    if (c.edition === 'trial' && current.licence?.claims.edition === 'plus') {
      throw new LicenceError('invalid', 'This household already has Homewick Plus, so the trial licence was not added.');
    }
    const known = db.prepare('SELECT jti, removed_at FROM licence_tokens WHERE jti = ?').get(c.jti) as { jti: string; removed_at: string | null } | undefined;
    const at = new Date(wallClock() * 1000).toISOString();
    if (known) db.prepare('UPDATE licence_tokens SET removed_at = NULL, imported_at = ?, imported_by = ? WHERE jti = ?').run(at, memberId, c.jti);
    else db.prepare('INSERT INTO licence_tokens (jti, token, edition, imported_at, imported_by) VALUES (?, ?, ?, ?, ?)').run(c.jti, token, c.edition, at, memberId);
    // A newer Plus copy (a replacement the licensing service issued) takes over from older stored copies; they stay in history.
    if (c.edition === 'plus') db.prepare("UPDATE licence_tokens SET removed_at = ? WHERE jti != ? AND removed_at IS NULL AND edition = 'plus'").run(at, c.jti);
    if (c.edition === 'plus') return { edition: 'plus', known: !!known, message: known ? 'This Plus licence was already active. Nothing changed.' : 'Homewick Plus is active. Thank you!' };
    if (c.edition === 'cloud') {
      // A renewal takes over from the periods before it (they stay in history); an older period's licence
      // arriving late is kept but changes nothing, as the latest-ending licence is always the one used.
      const retire = db.prepare('UPDATE licence_tokens SET removed_at = ? WHERE jti = ?');
      for (const r of rows()) {
        if (r.edition !== 'cloud' || r.jti === c.jti) continue;
        const exp = payloadExp(r.token);
        if (exp !== null && exp <= c.exp) retire.run(at, r.jti);
      }
      return { edition: 'cloud', known: !!known, message: known ? 'This Homewick Cloud licence was already active.' : `Homewick Cloud is active until ${isoAt(c.exp).slice(0, 10)}.` };
    }
    return { edition: 'trial', known: !!known, message: '' };
  }

  const service: EntitlementService = {
    edition: () => fresh().edition,
    has: (feature) => access(feature) === 'full',
    access,
    isReadOnly: (feature) => access(feature) === 'readOnly',
    require(feature) {
      const a = access(feature);
      if (a !== 'full') throw plusRequired(feature, a === 'readOnly');
    },
    limits: () => (full() ? PLUS_LIMITS : FREE_LIMITS),
    trial,
    state: () => fresh(),
    installationId: () => installationId,
    trustedKeyIds: () => [...keys.keys()],
    trust: () => ({ trust: resolved.trust, ...(resolved.refused ? { refused: resolved.refused } : {}) }),
    cloud: () => (fresh(), cloudState()),

    importLicence(text, memberId) {
      const result = store(text, memberId);
      refresh();
      if (result.edition !== 'trial') return { message: result.message };
      const t = trial();
      return { message: result.known ? 'This trial licence was already active.' : `Your Plus trial is active${t ? ` until ${t.expiresAt.slice(0, 10)}` : ''}.` };
    },

    licenceText: () => current.licence?.token ?? null,

    removeLicences() {
      db.prepare('UPDATE licence_tokens SET removed_at = ? WHERE removed_at IS NULL').run(new Date(wallClock() * 1000).toISOString());
      refresh();
    },

    primaryDisplayId,
    setPrimaryDisplay(id) {
      if (!displayIds().includes(id)) throw new HttpError(404, 'not_found', 'No such display');
      putState.run('primary_display_id', id);
      for (const l of listeners) l();
    },

    refresh,
    onChange: (l) => void listeners.push(l),

    summary(viewer) {
      fresh();
      const features = Object.fromEntries(PLUS_FEATURES.map((f) => [f, access(f)])) as Record<FeatureId, FeatureAccess>;
      const canManage = viewer.role === 'admin';
      const s: LicenceSummary = {
        edition: current.edition,
        features,
        limits: service.limits(),
        trial: trial(),
        transition: current.transition,
        canManage,
      };
      const managed = cloudState();
      if (managed) s.cloud = viewer.role === 'admin' ? managed : { ...managed, subscriptionId: null, licenceId: null, lastFile: null };
      if (viewer.displayId) {
        const primary = primaryDisplayId();
        s.displayPaused = !full() && primary !== null && viewer.displayId !== primary;
      }
      if (canManage) {
        const portal = (intent: string) => `${PORTAL_ORIGIN}/activate?intent=${intent}${intent === 'trial' ? `&installation_id=${installationId}` : ''}`;
        s.admin = {
          installationId,
          householdSince: stateValue('first_member_at'),
          licence: current.licence ? details(current.licence, current.licence.importedAt) : null,
          lapsed: current.lapsed
            ? {
                edition: current.lapsed.licence.claims.edition,
                problem: current.lapsed.problem,
                expiresAt: current.lapsed.licence.claims.edition === 'plus' ? null : new Date(current.lapsed.licence.claims.exp * 1000).toISOString(),
              }
            : null,
          portal: { trial: portal('trial'), plus: portal('plus'), recover: `${PORTAL_ORIGIN}/activate`, account: `${PORTAL_ORIGIN}/account` },
          primaryDisplayId: primaryDisplayId(),
          trustedKeyIds: [...keys.keys()],
        };
      }
      return s;
    },
  };
  return service;
}

export { LicenceError, problemMessage, EDITIONS };

/** The exp of a stored (already verified) licence, read without verifying it again; null if it has none. */
function payloadExp(token: string): number | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof claims.exp === 'number' ? claims.exp : null;
  } catch {
    return null;
  }
}
