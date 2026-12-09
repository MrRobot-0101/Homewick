/**
 * The entitlement service: the one place that decides which edition this household has and what it includes.
 * Everything else asks it (`app.entitlements`): the route gate, background jobs, Ember, wall displays and the
 * Settings → Licence page.
 *
 * Where the answer comes from, in order:
 *   1. Demo mode (HEARTH_DEMO=1): the synthetic showcase household has every feature. Demo mode refuses any
 *      data folder that is not an empty or demo folder (core/demo.ts), so it can never unlock a real household.
 *   2. A stored signed licence, verified again every time the state is worked out (at start, on import, and
 *      each minute so a trial ends on time). Permanent Plus wins over a trial.
 *   3. The transition period for households that already used these features before licensing existed.
 *   4. Otherwise Homewick Free.
 *
 * No database flag is ever proof of Plus: only a licence that verifies against a trusted key is. Nothing here
 * talks to the licensing service; Plus keeps working with no connection at all.
 */
import { randomUUID } from 'node:crypto';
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
  type LicenceDetails,
  type LicenceProblem,
  type LicenceSummary,
  type PlusRequiredDetails,
} from '@hearth/shared';
import type { Migration } from '../types.js';
import { HttpError } from '../util.js';
import { resolveTrust, trustedKeys, type LicenceTrust, type TrustedKey } from './keys.js';
import { LicenceError, inspectLicence, normaliseToken, problemMessage, verifyLicence, type VerifiedLicence } from './verify.js';

export const PORTAL_ORIGIN = 'https://licence.homewick.app';

/**
 * Households that were using Homewick before licensing keep every feature during a transition period, so an
 * update never quietly takes anything away. The end date is a release decision (docs/licensing/MIGRATION.md):
 * null = not set yet, pending the owner's approval. Each household is offered a signed permanent Plus licence
 * through the licensing service during the transition (its existing "Grant permanent Plus" action).
 */
export const TRANSITION_ENDS: string | null = null;

/**
 * Only households set up before licensing was released qualify for the transition. Evidence is the household's
 * own data (when its first member was added), recorded once when this update first runs, so installing an old
 * version today and then updating does not qualify. No telemetry: nothing leaves the server.
 * Set to the licensing release date at release (docs/licensing/release-checklist.md). Provisional until then.
 */
export const LEGACY_CUTOFF = '2027-01-01T00:00:00.000Z';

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
}

/** A 403 for something this edition does not include. */
export function plusRequired(feature: FeatureId, readOnly: boolean): HttpError {
  const info = FEATURE_INFO[feature];
  const details: PlusRequiredDetails = { feature, featureName: info.name, readOnly };
  const message = readOnly
    ? `${info.name} is part of Homewick Plus. Your existing records are kept and you can still view and export them.`
    : `${info.name} is part of Homewick Plus.`;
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
  },
): EntitlementService {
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
  let installation = stateValue('installation_id');
  if (!installation) {
    installation = randomUUID();
    putState.run('installation_id', installation);
  }
  const installationId = installation;

  /* Clock: the latest time this server has seen. A trial cannot be stretched by setting the clock back. */
  let highWater = Number(stateValue('clock_high_water') ?? 0);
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
      putState.run('clock_high_water', String(highWater));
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
    let lapsed: EntitlementState['lapsed'] = null;
    for (const r of rows()) {
      try {
        const { licence, problem } = inspectLicence(r.token, keys, installationId, now);
        if (problem) {
          lapsed ??= { licence, problem };
          continue;
        }
        const withDate = { ...licence, importedAt: r.imported_at };
        if (licence.claims.edition === 'plus') plus ??= withDate;
        else if (!trial || (licence.claims.edition === 'trial' && trial.claims.edition === 'trial' && licence.claims.exp > trial.claims.exp)) trial = withDate;
      } catch {
        // A stored licence that no longer verifies (say, its key was withdrawn): it gives nothing and is kept.
      }
    }
    const transitionOpen =
      stateValue('existing_household_at') !== null &&
      qualifiesForTransition(stateValue('first_member_at'), cutoff) &&
      (transitionEnds === null || Date.parse(transitionEnds) / 1000 > now);
    const transition = transitionOpen ? { endsAt: transitionEnds } : null;
    if (opts.demo) return { edition: 'demo', licence: null, lapsed: null, transition: null };
    if (plus) return { edition: 'plus', licence: plus, lapsed: null, transition };
    if (trial) return { edition: 'trial', licence: trial, lapsed: null, transition };
    if (transition) return { edition: 'transition', licence: null, lapsed, transition };
    return { edition: 'free', licence: null, lapsed, transition: null };
  }

  let current = evaluate();
  let evaluatedAt = wallClock();
  const signature = (s: EntitlementState) => `${s.edition}|${s.licence?.claims.jti ?? ''}|${s.lapsed?.problem ?? ''}|${s.transition ? 1 : 0}`;

  function refresh(): boolean {
    const before = signature(current);
    current = evaluate();
    evaluatedAt = wallClock();
    const changed = before !== signature(current);
    if (changed) for (const l of listeners) l();
    return changed;
  }

  /** Worked out again when it may have changed: a trial reaching its end, or after half a minute. */
  function fresh(): EntitlementState {
    const now = wallClock();
    const l = current.licence;
    const trialOver = l?.claims.edition === 'trial' && trialNow(now) >= l.claims.exp;
    if (trialOver || now - evaluatedAt >= 30 || now < evaluatedAt) refresh();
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
      expiresAt: l.claims.edition === 'trial' ? new Date(l.claims.exp * 1000).toISOString() : null,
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

    importLicence(text, memberId) {
      const token = normaliseToken(String(text ?? ''));
      const now = trialNow(observe());
      // Verified in full first: a licence that fails changes nothing at all.
      const licence = verifyLicence(token, keys, installationId, now);
      const c = licence.claims;
      const before = current;
      if (c.edition === 'trial' && before.licence?.claims.edition === 'plus') {
        throw new LicenceError('invalid', 'This household already has Homewick Plus, so the trial licence was not added.');
      }
      const known = db.prepare('SELECT jti, removed_at FROM licence_tokens WHERE jti = ?').get(c.jti) as { jti: string; removed_at: string | null } | undefined;
      const at = new Date(wallClock() * 1000).toISOString();
      if (known) db.prepare('UPDATE licence_tokens SET removed_at = NULL, imported_at = ?, imported_by = ? WHERE jti = ?').run(at, memberId, c.jti);
      else db.prepare('INSERT INTO licence_tokens (jti, token, edition, imported_at, imported_by) VALUES (?, ?, ?, ?, ?)').run(c.jti, token, c.edition, at, memberId);
      // A newer Plus copy (a replacement the licensing service issued) takes over from older stored copies; they stay in history.
      if (c.edition === 'plus') db.prepare("UPDATE licence_tokens SET removed_at = ? WHERE jti != ? AND removed_at IS NULL AND edition = 'plus'").run(at, c.jti);
      refresh();
      if (c.edition === 'plus') return { message: known ? 'This Plus licence was already active. Nothing changed.' : 'Homewick Plus is active. Thank you!' };
      const t = trial();
      return { message: known ? 'This trial licence was already active.' : `Your Plus trial is active${t ? ` until ${t.expiresAt.slice(0, 10)}` : ''}.` };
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
                expiresAt: current.lapsed.licence.claims.edition === 'trial' ? new Date(current.lapsed.licence.claims.exp * 1000).toISOString() : null,
              }
            : null,
          portal: { trial: portal('trial'), plus: portal('plus'), recover: `${PORTAL_ORIGIN}/activate` },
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
